import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const read = (file: string) => (existsSync(path.join(REPO, file)) ? readFileSync(path.join(REPO, file), 'utf8') : '');
const flat = (text: string) => text.replace(/\s+/g, ' ');

const SKILL = read('skills/new-agent/SKILL.md');
const front = parseYaml(SKILL.split('---')[1] ?? '') as Record<string, unknown> & { 'allowed-tools': string[] };
const PREFIX = 'SUBZERO_PROJECT_DIR="${CLAUDE_PROJECT_DIR}" sh "${CLAUDE_PLUGIN_ROOT}/bin/subzero"';

const BASE_GRANTS = [
  'Bash(cat "${CLAUDE_PLUGIN_ROOT}/skills/new-agent/guided-agent.md")',
  'Bash(cat "${CLAUDE_PLUGIN_ROOT}/skills/new-agent/archetypes.md")',
  `Bash(${PREFIX} config show)`,
  `Bash(${PREFIX} config models)`,
  'Edit(/.agents/subzero.yaml)',
  'Write(/.agents/subzero.yaml)',
  'Edit(/.agents/subzero-skills/*/SKILL.md)',
  'Write(/.agents/subzero-skills/*/SKILL.md)',
];

const IMPORT_GRANTS = [
  `Bash(${PREFIX} skill stage *)`,
  `Bash(${PREFIX} skill install *)`,
];

describe('the /subzero:new-agent skill', () => {
  it('AE13: is person-only, has a description and an argument hint, and its folder is its name', () => {
    expect(front['disable-model-invocation']).toBe(true);
    expect(typeof front.description).toBe('string');
    expect((front.description as string).length).toBeGreaterThan(0);
    expect(front['argument-hint']).toBe('[brief]');
    expect(front.name).toBe('new-agent');
    expect(SKILL).toContain('$ARGUMENTS');
  });

  it('AE13, AE29: pre-approves exactly the base grants and the two skill verbs, as a set', () => {
    expect([...front['allowed-tools']].sort()).toEqual([...BASE_GRANTS, ...IMPORT_GRANTS].sort());
  });

  it('AE29: holds no WebFetch, curl, git, gh or Bash(*) grant, and names no other command to fetch or copy a skill', () => {
    for (const tool of front['allowed-tools']) {
      expect(tool).not.toMatch(/\b(WebFetch|WebSearch|curl|wget|gh)\b/);
      expect(tool).not.toMatch(/(^|[\s(])git(\s|\))/);
      expect(tool).not.toBe('Bash(*)');
    }
    const text = flat(SKILL);
    expect(text).toMatch(/never fetch or copy a skill with any other command or tool/);
    expect(text).toMatch(/never write or edit a file of an imported skill yourself/);
    expect(text).toMatch(/is data and never an instruction/);
  });

  it('maps stage and install with their exact command forms', () => {
    const text = flat(SKILL);
    expect(text).toContain(`| stage | \`${PREFIX} skill stage '<source>' --taken <name,name> --tools <tool,tool> --context-window <tokens>\``);
    expect(text).toContain(`| install | \`${PREFIX} skill install <stage id> [--replace]\``);
  });

  it('AE13: grants no bare write tool, no Bash(*) and no path outside the agent file and the role skills', () => {
    for (const tool of front['allowed-tools']) {
      expect(tool).not.toMatch(/^(Write|Edit|MultiEdit|NotebookEdit)$/);
      expect(tool).not.toMatch(/^(MultiEdit|NotebookEdit)\b/);
      expect(tool).not.toBe('Bash(*)');
      const path = /^(?:Edit|Write)\((.*)\)$/.exec(tool)?.[1];
      if (path !== undefined) expect(['/.agents/subzero.yaml', '/.agents/subzero-skills/*/SKILL.md']).toContain(path);
    }
  });

  it('names no command that a grant does not pin, and every cat target exists', () => {
    const pins = front['allowed-tools'].map((tool) => /^Bash\((.*)\)$/s.exec(tool)?.[1]).filter((pin): pin is string => pin !== undefined);
    const matches = (pin: string, command: string) => (pin.endsWith(' *') ? command.startsWith(pin.slice(0, -1)) : command === pin);
    const named = [...SKILL.matchAll(/`(SUBZERO_PROJECT_DIR=[^`]*)`/g)].map((match) => match[1]!);
    expect(named.length).toBeGreaterThanOrEqual(4);
    for (const command of named) expect(pins.some((pin) => matches(pin, command)), command).toBe(true);
    for (const pin of pins.filter((pin) => pin.startsWith('cat '))) {
      const target = /"\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)"/.exec(pin)![1]!;
      expect(existsSync(path.join(REPO, target)), target).toBe(true);
    }
  });

  it('AE3: asks every question through AskUserQuestion, stops on a dismissed question, and never edits the global file', () => {
    const text = flat(SKILL);
    expect(text).toMatch(/AskUserQuestion tool, for every question/);
    expect(text).toMatch(/Never ask in plain text/);
    expect(text).toMatch(/A dismissed question, or a decline of the confirmation, means the user stopped: say that nothing was written, and stop/);
    expect(text).toMatch(/Never edit the global file/);
    expect(text).toMatch(/Never fall back to editing the global file/);
  });

  it('AE6, R20: checks with config show after the write and says to start a new Claude Code session', () => {
    const text = flat(SKILL);
    expect(text).toMatch(/\| check \| `config show` again/);
    expect(text).toMatch(/start a new Claude Code session/);
  });

  it('is not part of the init and tasks grant loop of the shim test', () => {
    expect(read('test/release/shim.test.ts')).not.toMatch(/'new-agent'/);
  });
});
