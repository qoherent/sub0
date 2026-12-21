import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  LoadError,
  MissingAgentFileError,
  ProjectDisabledError,
  THINKING_LEVELS,
  globalFile,
  loadAgentFile,
  loadCatalog,
  resolveAgent,
} from '../../src/config/agent-config.js';
import { piExtensionsOf } from '../../src/pi/launch.js';
import { tempDir, useGlobalConfig } from '../helpers.js';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const read = (file: string) => (existsSync(path.join(REPO, file)) ? readFileSync(path.join(REPO, file), 'utf8') : '');
const flat = (text: string) => text.replace(/\s+/g, ' ');

const DOC_RAW = read('docs/configuration.md');
const DOC = flat(DOC_RAW);
const README = flat(read('README.md'));
const CHANGELOG = flat(read('CHANGELOG.md'));
const STARTER = () => ({ general: ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'], fallback: ['read', 'grep', 'find', 'ls'] });

/** A project whose agent file is the given text. */
function projectWith(yaml: string): string {
  const root = tempDir('subzero-configdoc-');
  mkdirSync(path.join(root, '.agents'), { recursive: true });
  writeFileSync(path.join(root, '.agents', 'subzero.yaml'), yaml);
  return root;
}

/** The first yaml code block after a heading. */
function yamlAfter(heading: string): string {
  const start = DOC_RAW.indexOf(heading);
  const open = DOC_RAW.indexOf('```yaml\n', start);
  const close = DOC_RAW.indexOf('\n```', open);
  return start === -1 || open === -1 ? '' : DOC_RAW.slice(open + 8, close + 1);
}

/** The README's section with that title. */
function sectionRaw(title: string): string {
  const text = read('README.md');
  const start = text.indexOf(`## ${title}\n`);
  const end = text.indexOf('\n## ', start + 1);
  return start === -1 ? '' : text.slice(start, end === -1 ? undefined : end);
}

/** The text of one `## ` section of the page, from its heading to the next one. */
function sectionOfDoc(heading: string): string {
  const start = DOC_RAW.indexOf(`## ${heading}`);
  const end = DOC_RAW.indexOf('\n## ', start + 1);
  return start === -1 ? '' : DOC_RAW.slice(start, end === -1 ? undefined : end);
}

/** The yaml code blocks of a section, in order. */
function yamlBlocks(heading: string): string[] {
  return [...sectionOfDoc(heading).matchAll(/```yaml\n([\s\S]*?)\n```/g)].map((match) => match[1]! + '\n');
}

const GLOBAL_SECTION = 'The global file: one setup for every project';

const MINIMAL = `
models:
  tiers:
    medium: { host: pi, model: local/x, thinking: low }
agents:
  general: { tools: [read], timeout: 5 }
  fallback: { tools: [read], timeout: 5 }
`;

describe('docs/configuration.md', () => {
  it('exists and the README links to it', () => {
    expect(DOC_RAW).not.toBe('');
    expect(README).toMatch(/\]\((\.\/)?docs\/configuration\.md\)/);
  });

  it('has a complete example that loads and resolves as the page says', () => {
    const root = projectWith(yamlAfter('## A complete example'));
    const catalog = loadAgentFile(root);
    expect([...catalog.tiers.keys()]).toEqual(['small', 'medium']);
    expect([...catalog.entries.keys()]).toEqual(['general', 'fallback', 'file-facts']);
    // The limit belongs to one whole model id, not to its provider.
    expect(catalog.limits.get('local/qwen3-coder-30b')).toBe(1);
    expect(catalog.limits.has('local')).toBe(false);
    expect(catalog.routing).toEqual({ hook: true, genericAgents: ['general-purpose', 'claude'] });
    // The agent's own tier is medium, with its thinking overridden to high.
    const facts = resolveAgent(catalog, 'file-facts');
    expect(facts).toMatchObject({ model: 'local/qwen3-coder-30b', thinking: 'high', timeout: 120 });
    // General on a named tier runs that tier, recorded as general:medium.
    expect(resolveAgent(catalog, undefined, { tier: 'medium' })).toMatchObject({ name: 'general:medium', thinking: 'medium' });
    expect(resolveAgent(catalog, undefined)).toMatchObject({ name: 'general', thinking: 'medium' });
  });

  describe('the global file', () => {
    const [globalYaml, projectYaml] = yamlBlocks(GLOBAL_SECTION);
    const disabledYaml = yamlBlocks(GLOBAL_SECTION).find((block) => block.startsWith('enabled:'));

    it('has an example pair that merges as the page says', () => {
      useGlobalConfig(globalYaml!);
      const catalog = loadCatalog(projectWith(projectYaml!), { starterAgents: STARTER });
      // The project's medium replaces model and thinking together, and its `small:` removes the inherited tier.
      expect([...catalog.tiers.keys()]).toEqual(['medium']);
      expect(catalog.tiers.get('medium')).toEqual({ host: 'pi', model: 'local/qwen3-coder-30b', thinking: 'high' });
      // The limit of the model is inherited, and the routing key too.
      expect(catalog.limits.get('local/qwen3-coder-30b')).toBe(1);
      expect(catalog.routing.hook).toBe(true);
      // Built-in agents fill general and fallback without an execution timeout.
      expect(DOC).toContain('no execution timeout');
      expect(catalog.entries.get('general')).toMatchObject({ skills: [], tools: STARTER().general });
      expect(catalog.entries.get('fallback')).toMatchObject({ skills: [], tools: STARTER().fallback });
    });

    it('turns subzero on with no project file, and a project agent replaces the built-in one', () => {
      useGlobalConfig(globalYaml!);
      const bare = tempDir('subzero-configdoc-');
      expect([...loadCatalog(bare, { starterAgents: STARTER }).entries.keys()]).toEqual(['general', 'fallback']);
      const own = projectWith('agents:\n  general: { tools: [read], timeout: 9 }\n');
      expect(loadCatalog(own, { starterAgents: STARTER }).entries.get('general')).toMatchObject({ timeout: 9, tools: ['read'] });
      expect(DOC).toMatch(/has a `medium` tier \| none \| On, with the built-in agents/);
    });

    it('is off with no medium tier in the global file and no project file', () => {
      useGlobalConfig('routing:\n  hook: false\n');
      expect(() => loadCatalog(tempDir('subzero-configdoc-'), { starterAgents: STARTER })).toThrow(MissingAgentFileError);
      expect(DOC).toMatch(/no `medium` tier \| none \| Off, as before/);
    });

    it('is switched off by enabled: false before the global file is read', () => {
      expect(disabledYaml).toBe('enabled: false\n');
      useGlobalConfig('this is: [not valid\n');
      expect(() => loadCatalog(projectWith(disabledYaml!), { starterAgents: STARTER })).toThrow(ProjectDisabledError);
      expect(DOC).toMatch(/The global file is not read/);
      // Without it, the broken global file fails the project, and the error names that file.
      const path_ = useGlobalConfig('this is: [not valid\n');
      expect(() => loadCatalog(projectWith(projectYaml!), { starterAgents: STARTER })).toThrow(`global file is malformed: ${path_}`);
      // A project file with no medium tier anywhere is still a load error.
      useGlobalConfig('routing:\n  hook: true\n');
      expect(() => loadCatalog(projectWith('routing: { hook: true }\n'), { starterAgents: STARTER })).toThrow(LoadError);
    });

    it('holds only models.tiers, models.parallel, routing, await, hosts.pi.extensions and hosts.pi.named_extensions, and an error names the file and the key', () => {
      for (const key of ['models.tiers', 'models.parallel', 'routing', 'await', 'hosts.pi.extensions', 'hosts.pi.named_extensions']) expect(sectionOfDoc(GLOBAL_SECTION)).toContain(key);
      const file = useGlobalConfig('agents:\n  a: { tools: [read], timeout: 5 }\n');
      expect(() => loadCatalog(projectWith(MINIMAL), { starterAgents: STARTER })).toThrow(`not "agents": ${file}`);
      for (const [yaml, fragment] of [
        ['skills: {}\n', '"skills"'],
        ['enabled: true\n', '"enabled"'],
        ['version: 1\n', '"version"'],
        ['models:\n  other: 1\n', '"models.other"'],
      ] as const) {
        const where = useGlobalConfig(yaml);
        expect(() => loadCatalog(projectWith(MINIMAL), { starterAgents: STARTER })).toThrow(`${fragment}: ${where}`);
      }
      expect(DOC).toMatch(/Any other key, such as `agents`, `skills` or `enabled`, is a load error that names the file and the key/);
    });

    it('documents hosts.pi.extensions with an example that loads, and the global-only rule, the dialog warning and where it loads', () => {
      const text = flat(sectionOfDoc(GLOBAL_SECTION));
      const example = yamlBlocks(GLOBAL_SECTION).find((block) => block.includes('extensions:'))!;
      expect(example).toBe('# ~/.agents/subzero.yaml\nhosts:\n  pi:\n    extensions:\n      - ~/.pi/reggiellm-pi/index.ts\n');
      // The example loads once the file it names exists, and the path is expanded from the home folder.
      const home = tempDir('subzero-confighome-');
      mkdirSync(path.join(home, '.pi', 'reggiellm-pi'), { recursive: true });
      writeFileSync(path.join(home, '.pi', 'reggiellm-pi', 'index.ts'), '');
      const homedir = vi.spyOn(os, 'homedir').mockReturnValue(home);
      try {
        const fileAtDefaultPlace = path.join(home, '.agents', 'subzero.yaml');
        mkdirSync(path.dirname(fileAtDefaultPlace), { recursive: true });
        writeFileSync(fileAtDefaultPlace, `${globalYaml!}${example}`);
        vi.stubEnv('SUBZERO_GLOBAL_CONFIG', '');
        const catalog = loadCatalog(tempDir('subzero-configdoc-'), { starterAgents: STARTER });
        expect(catalog.childHostOptions.pi?.extensions).toEqual(['~/.pi/reggiellm-pi/index.ts']);
        // The pi driver expands the path from the home folder when it starts pi.
        expect(piExtensionsOf(catalog.childHostOptions.pi).files).toEqual([path.join(home, '.pi', 'reggiellm-pi', 'index.ts')]);
        // Named by the environment, the same text loads: the environment is trusted.
        vi.stubEnv('SUBZERO_GLOBAL_CONFIG', fileAtDefaultPlace + '.copy');
        writeFileSync(fileAtDefaultPlace + '.copy', `${globalYaml!}${example}`);
        expect(loadCatalog(tempDir('subzero-configdoc-'), { starterAgents: STARTER }).childHostOptions.pi?.extensions).toEqual(['~/.pi/reggiellm-pi/index.ts']);
      } finally {
        vi.unstubAllEnvs();
        homedir.mockRestore();
      }
      // A project file may not hold it.
      useGlobalConfig(globalYaml!);
      expect(() => loadCatalog(projectWith(`hosts:\n  pi:\n    extensions: []\n${MINIMAL}`), { starterAgents: STARTER })).toThrow(/global file only/);
      expect(text).toMatch(/A project file that holds a `hosts` key is a load error that names the project file/);
      expect(text).toMatch(/a repository must not be able to load code into your children/);
      expect(text).toMatch(/child runs cancel select, confirm, input and editor dialogs/);
      expect(text).toMatch(/model listing and model checks have their own deadlines/);
      expect(text).toMatch(/Child runs, the model listing of guided init \(`subzero config models`\) and the model check \(`subzero config check`\)/);
      expect(text).toMatch(/absolute or starts with `~\/`/);
      expect(text).toMatch(/Whether the file exists is not checked when the config loads/);
      expect(text).toMatch(/Subzero\s+trusts the process environment as a whole/);
      expect(text).toMatch(/no sandbox against an extension/);
      expect(DOC).toMatch(/Only `models.tiers`, `models.parallel`,\s+`routing`, `hosts.pi.extensions` and `hosts.pi.named_extensions`/);
      expect(CHANGELOG).toContain('`hosts.pi.extensions`');
      expect(flat(read('docs/target-claude-pi.md'))).toContain('`hosts.pi.extensions` of the global file');
    });

    it('documents named_extensions with examples that load, resolve an agent by name and fail for a name nobody defines', () => {
      const named = yamlBlocks(GLOBAL_SECTION).find((block) => block.includes('named_extensions:'))!;
      const agentBlock = yamlBlocks(GLOBAL_SECTION).find((block) => block.includes('extensions: [egg-memory]'))!;
      expect(named).toBe('# ~/.agents/subzero.yaml\nhosts:\n  pi:\n    named_extensions:\n      egg-memory: ~/.pi/pi-egg-memory/index.ts\n');
      const home = tempDir('subzero-confighome-');
      mkdirSync(path.join(home, '.pi', 'pi-egg-memory'), { recursive: true });
      writeFileSync(path.join(home, '.pi', 'pi-egg-memory', 'index.ts'), '');
      const homedir = vi.spyOn(os, 'homedir').mockReturnValue(home);
      try {
        const fileAtDefaultPlace = path.join(home, '.agents', 'subzero.yaml');
        mkdirSync(path.dirname(fileAtDefaultPlace), { recursive: true });
        writeFileSync(fileAtDefaultPlace, `${globalYaml!}${named}`);
        vi.stubEnv('SUBZERO_GLOBAL_CONFIG', '');
        // The agent example adds `critic` to the project's agents.
        const root = projectWith(MINIMAL + agentBlock.split('agents:\n')[1]!);
        const catalog = loadCatalog(root, { starterAgents: STARTER });
        const critic = resolveAgent(catalog, 'critic');
        expect(critic.extensions).toEqual(['egg-memory']);
        const egg = path.join(home, '.pi', 'pi-egg-memory', 'index.ts');
        expect(piExtensionsOf(catalog.childHostOptions.pi, critic.extensions).files).toEqual([egg]);
        // An agent that lists no name loads none of them, and a name nobody defines fails with a message that names it.
        expect(piExtensionsOf(catalog.childHostOptions.pi, resolveAgent(catalog, 'general').extensions).files).toEqual([]);
        expect(piExtensionsOf(catalog.childHostOptions.pi, ['nobody']).problem).toContain('"nobody"');
      } finally {
        vi.unstubAllEnvs();
        homedir.mockRestore();
      }
      const text = flat(sectionOfDoc(GLOBAL_SECTION));
      expect(text).toMatch(/The project file is committed and shared, so it can only pick from the entries in your global file and can never give a path/);
      expect(text).toMatch(/pi's `--tools` filters extension tools|applies that list to the tools an extension registers/);
      expect(text).toMatch(/can bypass the extension/);
      expect(CHANGELOG).toContain('`hosts.pi.named_extensions`');
    });

    it('merges limits by model, ignores an inherited limit nothing uses, and keeps an own unused limit an error', () => {
      useGlobalConfig('models:\n  tiers:\n    medium: { host: pi, model: local/x, thinking: low }\n  parallel:\n    local/x: 2\n');
      // The project keeps the model: the limit is inherited.
      const kept = projectWith('models:\n  tiers:\n    small: { host: pi, model: local/x, thinking: off }\n');
      expect(loadCatalog(kept, { starterAgents: STARTER }).limits.get('local/x')).toBe(2);
      // The project moves to another model: the inherited limit is ignored there.
      const moved = projectWith('models:\n  tiers:\n    medium: { host: pi, model: other/y, thinking: low }\n');
      expect(loadCatalog(moved, { starterAgents: STARTER }).limits.size).toBe(0);
      // A limit belongs to the whole id: another model of the same provider does not share it.
      const sibling = projectWith('models:\n  tiers:\n    medium: { host: pi, model: local/z, thinking: low }\n');
      expect(loadCatalog(sibling, { starterAgents: STARTER }).limits.size).toBe(0);
      // The project's own entry replaces the global one, and an empty value removes it.
      const replaced = projectWith('models:\n  parallel:\n    local/x: 5\n');
      expect(loadCatalog(replaced, { starterAgents: STARTER }).limits.get('local/x')).toBe(5);
      const removed = projectWith('models:\n  parallel:\n    local/x:\n');
      expect(loadCatalog(removed, { starterAgents: STARTER }).limits.size).toBe(0);
      // A limit the project writes itself for a model nothing uses is a load error naming the model, with the text the page quotes.
      const own = projectWith('models:\n  tiers:\n    medium: { host: pi, model: other/y, thinking: low }\n  parallel:\n    local/x: 1\n');
      expect(() => loadCatalog(own, { starterAgents: STARTER })).toThrow('model "local/x": no tier or tier override uses it, so it cannot have a parallel limit');
      expect(DOC).toContain('model "<id>": no tier or tier override uses it, so it cannot have a parallel limit');
      // The removal entry is refused in the global file.
      useGlobalConfig('models:\n  tiers:\n    large:\n');
      expect(() => loadCatalog(moved, { starterAgents: STARTER })).toThrow(/removal entry is only accepted in the agent file/);
      expect(DOC).toMatch(/Only the project file accepts this; in the global file it is an error/);
      expect(DOC).toMatch(/`large:` under `models.tiers`, or `local\/qwen3-coder-30b:` under `models.parallel`/);
    });

    it('fails delegation, naming the host, when the child driver has no starter tools', () => {
      useGlobalConfig(globalYaml!);
      expect(() => loadCatalog(tempDir('subzero-configdoc-'), { starterAgents: () => undefined })).toThrow(/host "pi" offers no starter tools/);
      expect(DOC).toContain('`offers no starter tools`');
    });

    it('names the environment variable, and the loader reads it as a full path with empty as unset', () => {
      expect(DOC).toMatch(/\| `SUBZERO_GLOBAL_CONFIG` \| The full path of the global file[^|]*empty value counts as unset/);
      expect(globalFile({ SUBZERO_GLOBAL_CONFIG: '/x/global.yaml' })).toBe('/x/global.yaml');
      expect(globalFile({ SUBZERO_GLOBAL_CONFIG: '' })).toBe(globalFile({}));
      expect(globalFile({})).toMatch(/\.agents[\\/]subzero\.yaml$/);
      expect(DOC).toContain('`~/.agents/subzero.yaml`');
    });

    it('documents the behavior change, the opt-out and the session-start caveat', () => {
      const text = flat(sectionOfDoc(GLOBAL_SECTION));
      expect(text).toMatch(/turns subzero on in every project, with or without a project file/);
      expect(text).toMatch(/`enabled: false`/);
      expect(text).toMatch(/start a new session for the routing text/);
      expect(text).toMatch(/In pi the tier text refreshes at once after a guided write/);
      expect(text).toMatch(/the config file/);
    });
  });

  it('lists the thinking levels the loader accepts', () => {
    for (const level of THINKING_LEVELS) expect(DOC).toContain(`\`${level}\``);
  });

  it('names every key of a tier, an agent, the routing block and the await block', () => {
    for (const key of ['host', 'model', 'thinking', 'description', 'tools', 'timeout', 'idle_timeout', 'max_turns', 'max_tokens', 'skills', 'tier', 'tiers', 'hook', 'generic_agents', 'parallel', 'enabled', 'require_agent', 'await', 'heartbeat', 'max_heartbeat']) {
      expect(DOC, key).toContain(`\`${key}\``);
    }
  });

  describe('the await block', () => {
    const AWAIT_SECTION = 'await: how long a pi await waits';

    it('has an example that loads, and the key reads back as the page says', () => {
      const example = yamlBlocks(AWAIT_SECTION)[0]!;
      expect(example).toBe('await:\n  heartbeat: 600\n');
      useGlobalConfig('routing:\n  hook: true\n');
      expect(loadCatalog(projectWith(MINIMAL + example), { starterAgents: STARTER }).awaitSettings).toEqual({ heartbeat: 600 });
      expect(loadCatalog(projectWith(MINIMAL), { starterAgents: STARTER }).awaitSettings).toEqual({ heartbeat: 600 });
    });

    it('states the default, the range, the wider values for long jobs and that the model cannot set it', () => {
      const text = flat(sectionOfDoc(AWAIT_SECTION));
      expect(text).toMatch(/\| `heartbeat` \| `600` \|/);
      expect(text).toContain('The default heartbeat is 600 seconds, which is 10 minutes.');
      expect(text).toContain('A positive number, at most `2147483`.');
      expect(text).toMatch(/a value such as `1800` or `3600`/);
      expect(text).toContain('The interval is not a tool parameter, so the pi tool call line shows no timeout and the model cannot send one.');
      expect(text).toContain('It stops nothing.');
    });

    it('has a max_heartbeat example that loads, and states the default ceiling, the activity rule and the way to the old behavior', () => {
      const example = yamlBlocks(AWAIT_SECTION)[1]!;
      expect(example).toBe('await:\n  heartbeat: 600\n  max_heartbeat: 3600\n');
      useGlobalConfig('routing:\n  hook: true\n');
      expect(loadCatalog(projectWith(MINIMAL + example), { starterAgents: STARTER }).awaitSettings).toEqual({ heartbeat: 600, maxHeartbeat: 3600 });
      const text = flat(sectionOfDoc(AWAIT_SECTION));
      expect(text).toMatch(/\| `max_heartbeat` \| 3 × `heartbeat` \|/);
      expect(text).toContain('the ceiling is 3 × `heartbeat` (at most `2147483`)');
      expect(text).toContain('in the last 60 seconds');
      expect(text).toContain('Set `max_heartbeat` equal to `heartbeat`');
      expect(text).toContain('Queued tasks are left out of the check');
    });

    it("says that Claude Code's await is not affected and that the block merges by key like routing", () => {
      const text = flat(sectionOfDoc(AWAIT_SECTION));
      expect(text).toContain("Claude Code's `await` is not affected.");
      expect(text).toContain('ignores this block');
      expect(text).toMatch(/merges by key like `routing`: a project value replaces the global one/);
      expect(DOC).toContain('limits by model id, and routing and `await` by key.');
      useGlobalConfig('await:\n  heartbeat: 1800\n');
      expect(loadCatalog(projectWith(MINIMAL), { starterAgents: STARTER }).awaitSettings.heartbeat).toBe(1800);
      expect(loadCatalog(projectWith(`${MINIMAL}await: { heartbeat: 90 }\n`), { starterAgents: STARTER }).awaitSettings.heartbeat).toBe(90);
    });

    it('names the await messages and the updated global keys in the Errors table, as the loader says them', () => {
      const errors = flat(sectionOfDoc('Errors you may see'));
      const cases: [string, string][] = [
        ['await: must be a map', 'await: 5\n'],
        ['await: unknown key "interval"', 'await: { interval: 5 }\n'],
        ['await: heartbeat must be a positive number of seconds, at most 2147483', 'await: { heartbeat: 0 }\n'],
        ['await: max_heartbeat must be a positive number of seconds, at most 2147483', 'await: { max_heartbeat: 0 }\n'],
      ];
      for (const [message, yaml] of cases) {
        expect(() => loadAgentFile(projectWith(MINIMAL + yaml))).toThrow(message);
        expect(errors, message).toContain(`\`${message.replace('"interval"', '"<key>"')}\``);
      }
      expect(errors).toContain('`await: max_heartbeat (<max>) must be at least heartbeat (<heartbeat>)`');
      expect(() => loadCatalog(projectWith(`${MINIMAL}await: { heartbeat: 600, max_heartbeat: 300 }\n`), { starterAgents: STARTER })).toThrow(/await: max_heartbeat \(300\) must be at least heartbeat \(600\)/);
      expect(errors).toContain('a key other than `models.tiers`, `models.parallel`, `routing`, `await` and `hosts`');
      const where = useGlobalConfig('agents: {}\n');
      expect(() => loadCatalog(projectWith(MINIMAL), { starterAgents: STARTER })).toThrow(/models\.tiers, models\.parallel, routing, await and hosts/);
      expect(where).toBeTruthy();
    });

    it('tells the changelog that a global file with await needs this version', () => {
      expect(CHANGELOG).toMatch(/global file that holds `await` needs this version/);
    });

    it('tells the changelog that an older subzero refuses a global file with max_heartbeat', () => {
      expect(CHANGELOG).toMatch(/global file that holds `await\.max_heartbeat` is rejected with an unknown-key error by older subzero versions/);
    });
  });

  describe('the changelog entry for the starter limits', () => {
    const unreleased = CHANGELOG.slice(CHANGELOG.indexOf('## Unreleased'), CHANGELOG.indexOf('## 0.2.0-preview.4'));

    it('has an Unreleased heading above the released preview.4', () => {
      expect(CHANGELOG.indexOf('## Unreleased')).toBeGreaterThan(-1);
      expect(CHANGELOG.indexOf('## Unreleased')).toBeLessThan(CHANGELOG.indexOf('## 0.2.0-preview.4'));
    });

    it('states the starter values and that no starter carries idle_timeout', () => {
      expect(unreleased).toMatch(/`max_turns` and `max_tokens` of 140 and 40,000,000 for `general` and 50 and 20,000,000 for `fallback`/);
      expect(unreleased).toMatch(/No starter entry carries `idle_timeout`/);
    });

    it('says existing files, the built-ins and the await default are unchanged', () => {
      expect(unreleased).toMatch(/Existing project files, the built-in agents \(which still carry no limit\) and the `await` default are unchanged/);
    });

    it('says versions before 0.2.0-preview.3 reject a file written by this version', () => {
      expect(unreleased).toMatch(/rejected with an unknown-key error by versions before 0\.2\.0-preview\.3/);
    });
  });

  describe('writing an agent with new-agent', () => {
    const SECTION = 'Writing an agent with `new-agent`';
    const section = () => flat(sectionOfDoc(SECTION));

    it('names both command forms and says only the person can start it', () => {
      expect(section()).toContain('`/subzero:new-agent`');
      expect(section()).toContain('`/subzero new-agent`');
      expect(section()).toMatch(/Only you can start it: the model cannot/);
    });

    it('says it stops for a project init has not set up, shows every file and asks once', () => {
      expect(section()).toMatch(/stops, writing nothing, for a project that `init` has not set up/);
      expect(section()).toMatch(/shows every file it would write and asks once/);
      expect(section()).toMatch(/A declined confirmation writes nothing/);
    });

    it('says what it writes and what it never writes', () => {
      expect(section()).toContain('`.agents/subzero.yaml`');
      expect(section()).toContain('`.agents/subzero-skills/<role>/SKILL.md`');
      expect(section()).toMatch(/It never writes the global file, `models\.tiers` or `models\.parallel`/);
    });

    it('says what to do next on each parent', () => {
      expect(section()).toMatch(/start a new Claude Code session/);
      expect(section()).toMatch(/pi rebuilds the agent list of the `subagent` tool after the run/);
    });

    it('links to archetypes.md, and the link resolves', () => {
      expect(section()).toContain('(../skills/new-agent/archetypes.md)');
      expect(existsSync(path.resolve(REPO, 'docs', '../skills/new-agent/archetypes.md'))).toBe(true);
    });

    it('is mentioned in the skills section, and the README names both commands and links to the section', () => {
      expect(flat(sectionOfDoc('`skills`: folders an agent loads'))).toContain('`.agents/subzero-skills/<role>/SKILL.md`');
      const readme = flat(read('README.md'));
      expect(readme).toContain('`/subzero:new-agent`');
      expect(readme).toContain('`/subzero new-agent`');
      expect(readme).toContain('docs/configuration.md#writing-an-agent-with-new-agent');
    });
  });

  describe('building an agent on an existing skill', () => {
    const SECTION = 'Writing an agent with `new-agent`';
    const section = () => flat(sectionOfDoc(SECTION));

    it('names the two source forms and refuses the rest', () => {
      expect(section()).toContain('`github.com` folder link of a public repository');
      expect(section()).toMatch(/a branch, a tag or a full 40-character commit id/);
      expect(section()).toMatch(/starts with `\/`, `~\/`, `\.\/` or `\.\.\/`/);
      expect(section()).toMatch(/A bare skill name, another host, a repository root and a link to one file are refused, and nothing is written/);
    });

    it('says what an import copies, shows, records and that the copy is meant to be committed', () => {
      expect(section()).toMatch(/Every file of the folder, unchanged and scripts included/);
      expect(section()).toMatch(/A link inside the source is never followed out of it/);
      expect(section()).toMatch(/each file with its size, and flags/);
      expect(section()).toMatch(/Nothing is written until the one confirmation/);
      expect(section()).toMatch(/A comment above the `skills:` entry names the source and the commit/);
      expect(section()).toMatch(/It is meant to be committed with the agent file/);
      expect(section()).toMatch(/Nothing is fetched again after the copy/);
    });

    it('says the flags are not a security scan, and names the limits and the two commands', () => {
      expect(section()).toMatch(/The flags are not a security scan/);
      expect(section()).toMatch(/more than 200 files or 5 MiB is refused/);
      expect(section()).toMatch(/Only `github\.com` is read, over `https` and without credentials/);
      expect(section()).toContain('`subzero skill stage <source>`');
      expect(section()).toContain('`subzero skill install <stage id>`');
      expect(section()).toContain('`dist/skill-source.js`');
    });

    it('is mentioned in the README with the with skill form, and in the changelog with the two verbs and the second pi file', () => {
      expect(flat(read('README.md'))).toMatch(/add `with skill: <source>` to the brief/);
      const unreleased = CHANGELOG.slice(CHANGELOG.indexOf('## Unreleased'), CHANGELOG.indexOf('## 0.2.0-preview.4'));
      expect(unreleased).toMatch(/`new-agent` can build an agent on an existing skill/);
      expect(unreleased).toContain('`subzero skill stage` and `subzero skill install`');
      expect(unreleased).toContain('`dist/skill-source.js`');
      expect(unreleased).toMatch(/the flags are not a security scan/);
    });
  });

  describe('the changelog entry for new-agent', () => {
    const unreleased = CHANGELOG.slice(CHANGELOG.indexOf('## Unreleased'), CHANGELOG.indexOf('## 0.2.0-preview.4'));

    it('names the command on both parents and says it is person-only', () => {
      expect(unreleased).toContain('`/subzero:new-agent`');
      expect(unreleased).toContain('`/subzero new-agent [brief]`');
      expect(unreleased).toMatch(/person-only/);
    });

    it('names the files it writes and the role skill folder', () => {
      expect(unreleased).toContain('`.agents/subzero.yaml`');
      expect(unreleased).toContain('`.agents/subzero-skills/<role>/`');
    });

    it('says it never touches the global file, models.tiers or models.parallel', () => {
      expect(unreleased).toMatch(/never touches the global file, `models\.tiers` or `models\.parallel`/);
    });

    it('says the pi agent list refreshes after the run', () => {
      expect(unreleased).toMatch(/on pi the `subagent` agent list refreshes after the run/);
    });
  });

  describe('containing a runaway child', () => {
    const KINDS = ['idle_timeout', 'max_turns', 'max_tokens'];

    it('says the limits are off unless set, per turn, and that max_tokens counts cache reads', () => {
      const text = flat(sectionOfDoc('Containing a runaway child'));
      expect(text).toContain('All of them are off unless you set them');
      expect(text).toContain('a delivered steering message does not reset them');
      expect(text).toContain('so `max_tokens` counts cache reads');
      expect(text).toContain('A child at 491K context spends about 0.5M tokens a round');
      expect(text).toContain('PYTHONUNBUFFERED=1');
    });

    it('says the built-ins carry none, init writes two of the keys and never idle_timeout, and links the archetypes', () => {
      const raw = sectionOfDoc('Containing a runaway child');
      const text = flat(raw);
      expect(text).not.toContain('suggests none');
      expect(text).toContain('the built-in agents carry none');
      expect(text).toMatch(/they carry `max_turns` and `max_tokens`, never `idle_timeout`/);
      expect(raw).toContain('(../skills/new-agent/archetypes.md)');
    });

    it('loads the page example and reads back 140 turns and 40000000 tokens', () => {
      const [first] = yamlBlocks('Containing a runaway child');
      const catalog = loadCatalog(projectWith(`${MINIMAL.split('agents:')[0]}${first!}`), { starterAgents: STARTER });
      expect(catalog.entries.get('builder')).toMatchObject({ maxTurns: 140, maxTokens: 40000000, idleTimeout: 1800 });
    });

    it('names the three failure kinds in the settle-event row and the troubleshooting table', () => {
      const event = flat(sectionOfDoc('The settle event (pi)'));
      const errors = flat(sectionOfDoc('Errors you may see'));
      for (const kind of KINDS) {
        expect(event, kind).toContain(`\`${kind}\``);
        expect(errors, kind).toContain(`\`failure: ${kind}\``);
      }
    });

    it('documents each validation message', () => {
      expect(DOC).toContain('`<agent>: idle_timeout must be a positive number of seconds`');
      expect(DOC).toContain('`<agent>: max_turns must be a positive whole number`');
      expect(DOC).toContain('`<agent>: max_tokens must be a positive whole number`');
    });

    it('tells an extension that a run carries one more internal variable', () => {
      expect(flat(sectionOfDoc('What a child run tells an extension'))).toContain('`SUBZERO_RUN_TASK`');
    });
  });

  describe('the starter limits', () => {
    it('Built-in agents says the built-ins carry no limit and gives the starter values', () => {
      const text = flat(sectionOfDoc('Built-in agents'));
      expect(text).toMatch(/they carry no `idle_timeout`, `max_turns` or `max_tokens`/);
      expect(text).toMatch(/\| `general` \| 140 \| 40000000 \| none \|/);
      expect(text).toMatch(/\| `fallback` \| 50 \| 20000000 \| none \|/);
      expect(text).toContain('a short idle limit would stop it');
      expect(text).toContain('An entry that is already in your file is never changed');
    });

    it('Writing the file with init says the quick path writes the limits and the report names them', () => {
      const text = flat(sectionOfDoc('Writing the file with `init`'));
      expect(text).toMatch(/`general` gets `max_turns: 140` and `max_tokens: 40000000`, and `fallback` gets 50 and 20000000/);
      expect(text).toContain('The report of the command names the limits it wrote');
      expect(text).toContain('It writes tiers and limits only, never agents');
    });

    it('the README quick-path paragraph mentions the limits', () => {
      expect(README).toMatch(/`general` and `fallback` entries it adds carry `max_turns` and `max_tokens` limits \(140 turns and 40M tokens, and 50 turns and 20M tokens\)/);
    });
  });

  describe('Not supported yet', () => {
    it('top-level keys that the loader does not read are ignored, not rejected', () => {
      const root = projectWith(`version: 1\ndefaults: { timeout: 99 }\nbogus: true\n${MINIMAL}  a:\n    description: d\n    tools: [read]\n    timeout: 5\n`);
      expect(() => loadAgentFile(root)).not.toThrow();
      expect(DOC).toMatch(/Unknown top-level keys are ignored, not rejected/);
    });

    it('defaults.timeout does not give an agent a timeout', () => {
      const root = projectWith(`defaults: { timeout: 99 }\n${MINIMAL}  a:\n    description: d\n    tools: [read]\n`);
      expect(resolveAgent(loadAgentFile(root), 'a').timeout).toBeUndefined();
    });

    it.each(['instructions', 'permissions', 'delegates', 'expose', 'result', 'output', 'process', 'record', 'retention'])(
      'the agent field %s is an unknown-key error',
      (key) => {
        const root = projectWith(`${MINIMAL}  a:\n    description: d\n    tools: [read]\n    timeout: 5\n    ${key}: x\n`);
        expect(() => loadAgentFile(root)).toThrow(new RegExp(`unknown key "${key}"`));
        expect(DOC).toContain(`\`${key}\``);
      },
    );

    it('lists only the personal override file and skill-shipped agents as unsupported layering', () => {
      const notSupported = flat(sectionOfDoc('Not supported yet'));
      expect(notSupported).toMatch(/A personal override file and skill-shipped agents/);
      expect(notSupported).toContain('.agents/subzero.local.yaml');
      expect(notSupported).not.toMatch(/no user file/i);
      expect(notSupported).not.toMatch(/no `enabled: false`/i);
    });

    it('an entry of models.parallel is a positive whole number and nothing else', () => {
      for (const value of ['0', '1.5', '"2"', '{ parallel: 1 }']) {
        const root = projectWith(MINIMAL.replace('agents:', `  parallel:\n    local/x: ${value}\nagents:`));
        expect(() => loadAgentFile(root), value).toThrow('model "local/x": parallel must be a positive whole number');
      }
      expect(DOC).toContain('An entry under `models.parallel` is a number and nothing else');
      expect(DOC).toContain('`model "<id>": parallel must be a positive whole number`');
    });
  });

  describe('models.parallel and the removed endpoints key', () => {
    const LIMITS = '## `models.parallel`: limits per model';
    const OLD_KEY = 'endpoints:';

    it('documents models.parallel with an example that loads, and the limit is shared by the tiers that name the model', () => {
      expect(DOC_RAW).toContain(LIMITS);
      const example = yamlAfter(LIMITS);
      expect(example).toContain('parallel:');
      const catalog = loadAgentFile(projectWith(`${example}${MINIMAL.replace(/^[\s\S]*?agents:/, 'agents:')}`));
      expect([...catalog.tiers.keys()]).toEqual(['small', 'medium']);
      // Both tiers name the model, and the one limit belongs to the whole id.
      expect([...catalog.limits]).toEqual([['r9700/Qwen3.8', 1]]);
      const section = flat(sectionOfDoc('`models.parallel`: limits per model'));
      expect(section).toMatch(/every tier that names it shares the limit/);
      expect(section).toMatch(/A model with no entry has no limit\. That includes the model of a continued task/);
      expect(section).toMatch(/The count is per process/);
      expect(section).toMatch(/A limit in the global file that no tier of the project uses is ignored in that project/);
    });

    it('documents endpoints only as removed, and its example fails with the error text the page quotes', () => {
      const example = yamlAfter('### `endpoints:` is a load error');
      expect(example).toBe('endpoints:\n  local:\n    parallel: 1\n');
      // The agent file: the merged configuration's models are listed with each old limit.
      const root = projectWith(`${example}${MINIMAL}`);
      const file = path.join(root, '.agents', 'subzero.yaml');
      let message = '';
      try {
        loadAgentFile(root);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toContain(`the agent file holds "endpoints:", which "models.parallel" replaced, in ${file}`);
      expect(message).toContain('endpoint local (limit 1) covered local/x');
      expect(message).toContain('/subzero:init in Claude Code or /subzero init in pi');
      const section = flat(sectionOfDoc('`models.parallel`: limits per model'));
      expect(section).toMatch(/The error names the file, says that `models.parallel` replaced it, lists each old limit with the models it covered, and points to guided init/);
      expect(section).toMatch(/Guided init repairs the file\. It pre-fills each listed model's limit with the old value, shows the diff, and writes only after you confirm/);
      expect(section).toMatch(/repairs that one first, in its own confirmed step/);
      expect(section).toMatch(/`init <model>` does not repair it/);
      // The global file: only the global file's own tiers' models are listed.
      const global = useGlobalConfig(`models:\n  tiers:\n    medium: { host: pi, model: local/g, thinking: low }\n${example}`);
      const own = projectWith('models:\n  tiers:\n    small: { host: pi, model: local/p, thinking: off }\n');
      let globalMessage = '';
      try {
        loadCatalog(own, { starterAgents: STARTER });
      } catch (err) {
        globalMessage = (err as Error).message;
      }
      expect(globalMessage).toContain(`the global file holds "endpoints:", which "models.parallel" replaced, in ${global}`);
      expect(globalMessage).toContain('covered local/g');
      expect(globalMessage).not.toContain('local/p');
      // No page text presents the key as accepted: every mention of it is in the removed-key section, the error table or the init text.
      const outside = DOC_RAW.replace(sectionOfDoc('`models.parallel`: limits per model'), '');
      for (const line of outside.split('\n').filter((l) => l.includes(OLD_KEY) || l.includes('`endpoints`'))) {
        expect(line, line).toMatch(/load error|fails to load|holds|replaced|old|repair|init|still|every|If you|message|error/i);
      }
      expect(DOC).toContain('`the agent file holds "endpoints:"` (or `the global file holds ...`)');
      expect(CHANGELOG).toMatch(/Behavior change: the `endpoints:` key is removed\. A file that holds it fails to load until guided init repairs it/);
      expect(README).toContain('the `endpoints:` key of earlier previews is gone');
    });

    it('names the command flags guided init uses for limits', () => {
      expect(DOC).toContain('`--limit <model>=<n>` and `--no-limit <model>`');
      expect(CHANGELOG).toContain('`--limit <model>=<n>` and `--no-limit <model>`');
    });
  });

  describe('Errors you may see', () => {
    const cases: [string, string][] = [
      ['agent file is malformed', 'agents: [\n'],
      ['the medium tier is required in models.tiers', 'agents:\n  general:\n    tools: [read]\n    timeout: 5\n'],
      ['description is required', `${MINIMAL}  a:\n    tools: [read]\n    timeout: 5\n`],
      ['model cannot be set on an agent', `${MINIMAL}  a:\n    description: d\n    tools: [read]\n    timeout: 5\n    model: x/y\n`],
      ['unknown key "color"', `${MINIMAL}  a:\n    description: d\n    tools: [read]\n    timeout: 5\n    color: red\n`],
      ['timeout must be a positive number of seconds', `${MINIMAL}  a:\n    description: d\n    tools: [read]\n    timeout: 0\n`],
      ['skill "nope" is not in the skills map', `${MINIMAL}  a:\n    description: d\n    tools: [read]\n    timeout: 5\n    skills: [nope]\n`],
      ['no tier or tier override uses it', MINIMAL.replace('agents:', '  parallel:\n    zzz/y: 1\nagents:')],
      ['the agent file holds "endpoints:"', `endpoints:\n  zzz: { parallel: 1 }\n${MINIMAL}`],
    ];
    it.each(cases)('the message "%s" is what the loader says', (fragment, yaml) => {
      expect(() => loadAgentFile(projectWith(yaml))).toThrow(fragment);
      // The table quotes the start of each message, with the agent name left as a placeholder.
      const quoted = fragment.replace('"nope"', '"<name>"').replace('"color"', '"<key>"').replace(/^model |^description /, '');
      expect(DOC, fragment).toContain(quoted.split(' ').slice(0, 3).join(' '));
    });

    it('a missing file reads "agent file is missing" and names init in both parents', () => {
      expect(() => loadAgentFile(tempDir('subzero-configdoc-'))).toThrow(/agent file is missing.*\/subzero:init in Claude Code or \/subzero init in pi/);
      expect(DOC).toMatch(/`agent file is missing` \|[^|]*`\/subzero:init` in Claude Code or `\/subzero init` in pi/);
    });

    it('an unknown agent and an unknown tier read as the table says', () => {
      const catalog = loadAgentFile(projectWith(`${MINIMAL}  a:\n    description: d\n    tools: [read]\n    timeout: 5\n`));
      expect(() => resolveAgent(catalog, 'nope')).toThrow(/unknown agent "nope"/);
      expect(() => resolveAgent(catalog, 'a', { tier: 'huge' })).toThrow(/unknown tier "huge"/);
      expect(() => resolveAgent(catalog, 'a', { supportedHosts: ['codex'] })).toThrow(/runs on the host "pi"/);
    });
  });

  it('presents guided init in both parents first, then the quick path, and names the config commands', () => {
    const start = DOC.indexOf('## Writing the file with `init`');
    const init = DOC.slice(start, DOC.indexOf('## Environment variables'));
    expect(start).toBeGreaterThanOrEqual(0);
    expect(init).toMatch(/guided setup: `\/subzero:init` in Claude Code, or `\/subzero init` in pi/);
    expect(init.indexOf('/subzero:init <model>')).toBeGreaterThan(init.indexOf('guided setup'));
    expect(init).toMatch(/only after you confirm/);
    for (const command of ['models', 'show', 'check', 'preview', 'apply']) expect(init).toContain(`\`${command}\``);
    expect(init).toContain('`subzero config`');
    // The scope choice, the source marks, and what init writes.
    expect(init).toMatch(/asks first whether the models are for every project or only this one/);
    expect(init).toMatch(/creates it when it is missing/);
    expect(init).toMatch(/reads out what this project keeps its own/);
    expect(init).toMatch(/tiers and limits only, never agents/);
    expect(init).toMatch(/`--scope global\|project` \(default `project`\), and apply must repeat the preview's scope/);
    expect(init).toMatch(/`config show` marks each tier and limit as coming from the global file or from the project/);
    expect(init).toMatch(/`init <model>` is unchanged by the global file. It writes the project file/);
    expect(init).toMatch(/add `small` or `large` afterwards, run guided init/i);
    expect(init).toMatch(/checked against this project only: another project whose agents use a tier you remove, or whose own limit belongs to a model you move away from, may fail to load until it is fixed/);
    expect(init).toMatch(/defaults it offers are the tiers and limits that come from the global file/);
    expect(init).toMatch(/A write of the global file also needs a new session in every other open project/);
    expect(init).toMatch(/It writes the project file only, never the global file/);
  });

  it('tells the README and the CHANGELOG about the one-time setup and the behavior change', () => {
    const setup = flat(sectionRaw('Set up a model'));
    expect(setup).toMatch(/whether the models are for every project or only this one/);
    expect(setup).toContain('~/.agents/subzero.yaml');
    expect(setup).toMatch(/`enabled: false`/);
    expect(README).toMatch(/global file has a `medium` tier, subzero is on in every project/);
    expect(CHANGELOG).toContain('SUBZERO_GLOBAL_CONFIG');
    expect(CHANGELOG).toMatch(/Behavior change: a global file with a `medium` tier turns subzero on in every project/);
    expect(CHANGELOG).toContain('`enabled: false`');
    expect(CHANGELOG).toContain('--scope global|project');
  });

  it('links only to files that exist, and carries no dash pileups or banned words', () => {
    for (const link of [...DOC_RAW.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]!)) {
      if (/^[a-z]+:/i.test(link) || link.startsWith('#')) continue;
      expect(existsSync(path.resolve(REPO, 'docs', link.split('#')[0]!)), `links to ${link}`).toBe(true);
    }
    expect(DOC_RAW).not.toContain('—');
    expect(DOC_RAW).not.toMatch(/\b(seamless(ly)?|powerful|robust|leverage|supercharge|effortless(ly)?|cutting-edge)\b/i);
  });
});

describe('worktree documentation', () => {
  const worktrees = flat(sectionOfDoc('Worktrees: a child in a git worktree of its own'));

  it('documents the workspace key in the agents table, with its values and the load error', () => {
    const agents = flat(sectionOfDoc('`agents`: what you can ask for by name'));
    expect(agents).toMatch(/`workspace` \| no \| Where the agent's children work: `shared` \(the project root, the default\) or `worktree`/);
    expect(agents).toMatch(/Any other value is a load error that names the agent/);
  });

  it('explains how to ask for a worktree, what happens, the discard rules and the failure', () => {
    expect(worktrees).toMatch(/`workspace: "worktree"` \(or `"shared"`\) on Claude Code's `delegate`, `worktree: true` \(or `false`\) on pi's `subagent`/);
    expect(worktrees).toMatch(/A request wins over the agent in either direction/);
    expect(worktrees).toContain('`subzero/<task id>`');
    expect(worktrees).toContain('.agents/subzero/worktrees/<task id>/');
    expect(worktrees).toMatch(/does not see the root's uncommitted edits/);
    expect(worktrees).toMatch(/`SUBZERO_PROJECT_ROOT` still names the shared project root/);
    expect(worktrees).toMatch(/A task that changed nothing .* removed at once/);
    expect(worktrees).toMatch(/A crash, an abandoned task or a forced shutdown commits nothing/);
    expect(worktrees).toMatch(/never falls back to the shared root/);
    expect(worktrees).toMatch(/`subzero discard <task id> \[--force\]`/);
    expect(worktrees).toMatch(/A squash or rebase merge is not seen as merged/);
    expect(worktrees).toMatch(/A parent's tools reach only the tasks of their own conversation; the command line reaches any task/);
  });

  it('lists every limit a person needs before relying on a worktree', () => {
    expect(worktrees).toMatch(/tracked files only: no `node_modules`, build output or `.env`/);
    expect(worktrees).toMatch(/Submodules, Git LFS and sparse checkouts are not supported/);
    expect(worktrees).toMatch(/use relative paths/);
    expect(worktrees).toMatch(/`git add -A` commits anything git does not ignore/);
    expect(worktrees).toMatch(/Each parallel builder costs a full checkout/);
    expect(worktrees).toMatch(/`git clean -ffdx` in the root deletes them/);
    expect(worktrees).toMatch(/stale lock .* Remove the lock file/);
    expect(worktrees).toMatch(/Running subzero itself inside a worktree is not supported/);
    expect(worktrees).toMatch(/let a cloned repository make subzero create branches and commits in your repository/);
  });

  it('is announced in the README, the status page and the CHANGELOG, and the README still keeps Claude worktree spawns on Claude', () => {
    expect(README).toMatch(/worktree[^.]*fork[^.]*(stay|stays) on Claude/is);
    expect(README).toContain('/subzero discard <id>');
    expect(read('docs/status.md')).toMatch(/Per-child git worktree isolation \| Built on both parents/);
    expect(CHANGELOG).toMatch(/Git worktrees for parallel writers/);
  });
});

describe('agent list documentation', () => {
  const agents = flat(sectionOfDoc('`agents`: what you can ask for by name'));

  it('explains what the parent sees, with the bounds, the omissions, the refresh and the prompt exposure', () => {
    expect(agents).toContain('### What the parent sees');
    expect(agents).toMatch(/Every agent except `general` and `fallback`/);
    expect(agents).toMatch(/The global file cannot define agents/);
    expect(agents).toMatch(/At most 10 agents are listed, each description is cut to 100 characters and each name to 40/);
    expect(agents).toMatch(/last line says how many are not shown/);
    expect(agents).toMatch(/Claude Code rebuilds the text at every tool listing/);
    expect(agents).toMatch(/pi rebuilds it at the start of a session and after an init write/);
    expect(agents).toMatch(/The text reaches the parent's prompt/);
  });

  it('records that a long or spaced name is listed in altered form and is then not callable', () => {
    expect(agents).toMatch(/Known limit: a long or spaced name is listed in altered form/);
    expect(agents).toMatch(/runs the read-only `fallback` agent/);
  });

  it('no longer says that Claude does not see the agents, or that workspace is an unsupported agent field', () => {
    expect(DOC).not.toMatch(/Claude does not see your agents/);
    expect(DOC).not.toMatch(/not shown to Claude in this preview/);
    const unsupported = flat(sectionOfDoc('Not supported yet'));
    expect(unsupported).toMatch(/\*\*Agent fields\*\* `instructions`/);
    expect(unsupported).not.toMatch(/`workspace`/);
  });

  it('records the change in the changelog', () => {
    expect(CHANGELOG).toMatch(/The parent sees your agents/);
  });
});

describe('settle event and priority documentation', () => {
  const limits = flat(sectionOfDoc('`models.parallel`: limits per model'));
  const event = flat(sectionOfDoc('The settle event (pi)'));

  it('says how priority orders the queue, and what it never does', () => {
    expect(limits).toContain('### Priority: which waiting task starts first');
    expect(limits).toMatch(/optional `priority` of `low`, `normal` or `high`/);
    expect(limits).toMatch(/highest priority starts first, and tasks of equal priority start in the order they queued/);
    expect(limits).toMatch(/never stops, pauses or replaces a child that is already running/);
    expect(limits).toMatch(/`low` task can wait without bound/);
    expect(limits).toMatch(/refused with an error that names them/);
  });

  it('no longer calls the queue only first come first served', () => {
    expect(limits).not.toMatch(/waits as queued, first come first served/);
    expect(flat(read('docs/design.md'))).not.toMatch(/released first come first served/);
  });

  it('names the channel, every field and the version', () => {
    expect(event).toContain('pi.events.on(\'subzero:turn-settled\'');
    for (const field of ['version', 'sessionId', 'taskId', 'turn', 'agent', 'status', 'failureKind', 'message', 'durationMs', 'usage', 'workspace', 'meta']) {
      expect(event).toContain(`\`${field}\``);
    }
    expect(event).toMatch(/\| `version` \| `1` \|/);
  });

  it('says when it fires and when it does not, and that Claude Code has none', () => {
    expect(event).toMatch(/Claude Code has no structured event/);
    expect(event).toMatch(/including a turn that a `subzero_await` call collected/);
    expect(event).toMatch(/abandoned across a reload/);
    expect(event).toMatch(/holds none of the child's own text/);
    expect(event).toMatch(/never absent/);
  });

  it('states the metadata bounds and that the child never sees it', () => {
    expect(event).toMatch(/at most 8 keys, keys of 1 to 40 letters, digits, `_`, `\.` or `-`, and values of at most 200 characters/);
    expect(event).toMatch(/never given to the child/);
    expect(event).toMatch(/`delegate` on Claude Code takes no `meta`/);
  });

  it('records both changes in the changelog and the status page', () => {
    expect(CHANGELOG).toMatch(/A structured event for each ended turn \(pi\)/);
    expect(CHANGELOG).toMatch(/Priority for waiting tasks/);
    expect(flat(read('docs/status.md'))).toMatch(/Settle event and queue priority/);
  });
});
