import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { LoadError, loadCatalog, type AgentCatalog } from '../../src/config/agent-config.js';
import { tempDir, useGlobalConfig } from '../helpers.js';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const read = (file: string) => (existsSync(path.join(REPO, file)) ? readFileSync(path.join(REPO, file), 'utf8') : '');
const flat = (text: string) => text.replace(/\s+/g, ' ');

const GUIDE = read('skills/new-agent/guided-agent.md');
const ARCHETYPES = read('skills/new-agent/archetypes.md');
const STARTER = () => ({ general: ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'], fallback: ['read', 'grep', 'find', 'ls'] });

const TIERS = `models:
  tiers:
    small: { host: pi, model: local/s, thinking: low }
    medium: { host: pi, model: local/m, thinking: medium }
    large: { host: pi, model: local/l, thinking: high }
`;

function load(yaml: string, tiers = TIERS): AgentCatalog {
  const root = tempDir('subzero-guide-');
  mkdirSync(path.join(root, '.agents'), { recursive: true });
  writeFileSync(path.join(root, '.agents', 'subzero.yaml'), `${tiers}${yaml}`);
  return loadCatalog(root, { starterAgents: STARTER });
}

const exampleEntry = () => /```yaml\n(agents:[\s\S]*?)\n```/.exec(GUIDE)?.[1] + '\n';

describe('the shared new-agent guide', () => {
  beforeEach(() => {
    useGlobalConfig('routing:\n  hook: false\n');
  });

  const rules = flat(GUIDE.split('## Steps')[0] ?? '');

  it('AE3, AE4: states each standing rule', () => {
    expect(rules).toMatch(/Ask every question with the ask step/);
    expect(rules).toMatch(/On Claude Code, never end your turn until the flow is finished or the user stops it/);
    expect(rules).toMatch(/On pi, ask in chat and wait for the reply/);
    expect(rules).toMatch(/A dismissed question, or a "no", means the user stopped: say that nothing was written, and stop/);
    expect(rules).toMatch(/Never edit `~\/\.agents\/subzero\.yaml`/);
    expect(rules).toMatch(/Never write `models\.tiers`, `models\.parallel` or `enabled`/);
    expect(rules).toMatch(/confirm once/);
    expect(rules).toMatch(/write only what the proposal showed/);
    expect(rules).toMatch(/Never overwrite a file or entry that the proposal did not mark as replaced/);
    expect(rules).toMatch(/Stop and report when a command is denied or fails/);
  });

  it('names every step the parents map', () => {
    for (const step of ['show', 'models', 'read', 'ask', 'write', 'check']) expect(GUIDE).toContain(`**${step}**`);
  });

  it('R6: sends a project init has not set up to init, shows a refused error, and stops when switched off', () => {
    const step = flat(GUIDE.slice(GUIDE.indexOf('### 1.'), GUIDE.indexOf('### 2.')));
    expect(step).toMatch(/`no-file`, `repairable` or `repair-other-first`, or the `medium` tier is missing/);
    expect(step).toContain('/subzero:init');
    expect(step).toContain('/subzero init');
    expect(step).toMatch(/`refused`: show the load error unchanged\. Tell the user to fix the file by hand or move it aside/);
    expect(step).toMatch(/`enabled: false`/);
  });

  it('AE5: carries each required role skill sentence, the pytest example and the description rule', () => {
    const text = flat(GUIDE);
    for (const sentence of [
      'You are read-only. Do not edit or write files.',
      'Do not build throwaway prototypes, in /tmp or anywhere else.',
      'Stay inside the scope of the brief.',
      'Reply concisely and stop when your answer is ready.',
      'Edit with relative paths.',
      'Read files that git does not track through ${SUBZERO_PROJECT_ROOT}, for example ${SUBZERO_PROJECT_ROOT}/.venv/bin/pytest.',
    ]) {
      expect(text).toContain(sentence);
    }
    expect(text).toMatch(/100 characters or fewer/);
    expect(text).toMatch(/`name`, equal to the folder name/);
  });

  it('AE7: asks update or rename when the agent exists and changes nothing before the answer', () => {
    expect(flat(GUIDE)).toMatch(/ask whether to update it or choose another name, and change nothing before the answer/);
  });

  it('AE8, AE16: takes every value from archetypes.md, scales, keeps read-only roles read-only and replaces an unconfigured tier', () => {
    const text = flat(GUIDE);
    expect(text).toMatch(/Fill `description`, `skills`, `tools`, `workspace`, `tier`, `idle_timeout`, `max_turns` and `max_tokens` from the preset/);
    expect(text).toMatch(/Apply the scaling section of `archetypes\.md`/);
    expect(text).toMatch(/A read-only archetype never gets `edit` or `write`/);
    expect(text).toMatch(/When the preset's tier is not configured, use the nearest configured tier/);
    expect(ARCHETYPES).toMatch(/^## Scaling/m);
  });

  it('holds none of the archetype numbers', () => {
    for (const number of ['40,000,000', '20,000,000', '30,000,000', '40000000', '20000000', '30000000', 'max_turns: 140', 'max_turns: 50', 'max_turns: 80']) {
      expect(GUIDE).not.toContain(number);
    }
  });

  it('AE6: says to validate after the write, repair at most twice and stop with the file state', () => {
    const step = flat(GUIDE.slice(GUIDE.indexOf('### 12.'), GUIDE.indexOf('### 13.')));
    expect(step).toMatch(/at most twice/);
    expect(step).toMatch(/After a third failure, stop, report the load error and the state of the files, and do not keep editing/);
    expect(step).toMatch(/`SKILL\.md` with a non-empty `description` and a `name` equal to the folder name/);
  });

  it('R8: writes the smallest edit and nothing under the skills folders a parent loads', () => {
    const step = flat(GUIDE.slice(GUIDE.indexOf('### 11.'), GUIDE.indexOf('### 12.')));
    expect(step).toMatch(/Leave every other line and comment as it is/);
    expect(step).toMatch(/Write nothing under `\.claude\/skills\/`, `\.agents\/skills\/` or `\.agents\/subzero\/`/);
    expect(step).toContain('`<name>: subzero-skills/<name>`');
  });

  it('R20: says a new session on Claude Code and no new session on pi', () => {
    const step = flat(GUIDE.slice(GUIDE.indexOf('### 13.')));
    expect(step).toMatch(/on Claude Code, start a new session/);
    expect(step).toMatch(/on pi, nothing, because the extension rebuilds the agent list/);
  });

  it('the example entry loads and reads back its values', () => {
    const catalog = load(exampleEntry());
    const entry = catalog.entries.get('rust-test-runner')!;
    expect(entry).toMatchObject({ workspace: 'shared', tier: 'medium', idleTimeout: 1500, maxTurns: 60, maxTokens: 12_000_000 });
    expect(entry.skills.map((skill) => skill.name)).toEqual(['rust-test-runner']);
    expect(entry.skills[0]!.folder).toMatch(/\.agents[\\/]subzero-skills[\\/]rust-test-runner$/);
    expect(entry.description!.length).toBeLessThanOrEqual(100);
  });

  it('the example with a tier the project lacks fails and the error names the tier', () => {
    const missing = exampleEntry().replace('tier: medium', 'tier: gigantic');
    expect(() => load(missing)).toThrow(LoadError);
    expect(() => load(missing)).toThrow(/gigantic/);
  });

  it('has no em dash and none of the banned words, and stays within the kickoff budget with archetypes.md', () => {
    expect(GUIDE).not.toContain('—');
    expect(GUIDE).not.toMatch(/\b(seamless(ly)?|powerful|robust|leverage|supercharge|effortless(ly)?|cutting-edge)\b/i);
    expect(GUIDE.length + ARCHETYPES.length).toBeLessThan(20_000);
  });
});
