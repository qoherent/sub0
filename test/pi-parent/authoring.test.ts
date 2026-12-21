import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { registerPiExtension } from '../../src/pi-parent/extension.js';
import { KICKOFF_BUDGET } from '../../src/pi-parent/authoring.js';
import { DelegationService } from '../../src/service/delegation-service.js';
import { fakePi } from './fake-pi-api.js';
import { FAKE_PI_COMMAND, fakePiEnv, piKernel, tempDir, useGlobalConfig } from '../helpers.js';

const TIERS = 'models:\n  tiers:\n    small: { host: pi, model: local/qwen, thinking: low }\n    medium: { host: pi, model: local/qwen, thinking: medium }\n';

/** A project root whose agent file holds the text given; null writes no file. */
function project(yaml: string | null): string {
  const root = tempDir('subzero-authoring-');
  if (yaml !== null) {
    mkdirSync(path.join(root, '.agents'), { recursive: true });
    writeFileSync(path.join(root, '.agents', 'subzero.yaml'), yaml);
  }
  return root;
}

/** A pi session with subzero loaded, on a kernel whose pi is the scripted fake. */
async function session(root: string, mode: 'tui' | 'print' = 'tui', piCommand: string[] = FAKE_PI_COMMAND, ownFile?: string) {
  const child = fakePiEnv();
  const fake = fakePi(root, mode);
  const { kernel } = piKernel({ piCommand, env: child.env, piAgentDir: tempDir(), killWaitMs: 300, log: () => {} });
  registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel, warn: () => {} }), () => {}, ownFile, kernel);
  await fake.emit('session_start');
  return { fake };
}

describe('pi /subzero new-agent', () => {
  beforeEach(() => {
    useGlobalConfig('');
  });

  it('AE12: sends exactly one kickoff with the guide, the archetypes, the tiers and the brief, and registers no tool', async () => {
    const { fake } = await session(project(TIERS));
    const toolsBefore = [...fake.tools.keys()].sort();
    const activeBefore = fake.activeTools().sort();
    await fake.command('subzero', 'new-agent rust test runner');
    expect(fake.userMessages).toHaveLength(1);
    const kickoff = String(fake.userMessages[0]);
    expect(kickoff).toContain('# Guided new-agent');
    expect(kickoff).toContain('# Agent archetypes');
    expect(kickoff).toContain('- small: local/qwen (thinking low, context window 131072)');
    expect(kickoff).toContain('- medium: local/qwen (thinking medium, context window 131072)');
    expect(kickoff).toMatch(/## The brief[\s\S]*rust test runner/);
    expect([...fake.tools.keys()].sort()).toEqual(toolsBefore);
    expect(fake.activeTools().sort()).toEqual(activeBefore);
  });

  it('asks for the goal when no brief was given', async () => {
    const { fake } = await session(project(TIERS));
    await fake.command('subzero', 'new-agent');
    expect(String(fake.userMessages[0])).toMatch(/No brief was given: ask for the goal/);
  });

  it('holds the pi mapping: ask in chat and wait, read, write and edit, and the check when the run ends', async () => {
    const { fake } = await session(project(TIERS));
    await fake.command('subzero', 'new-agent');
    const kickoff = String(fake.userMessages[0]);
    expect(kickoff).toMatch(/ask in plain chat, one question at a time, and wait for the reply/);
    expect(kickoff).toContain("pi's `read` tool");
    expect(kickoff).toContain("pi's `write` tool");
    expect(kickoff).toContain("pi's `edit` tool");
    expect(kickoff).toMatch(/subzero checks the file by itself when your run ends/);
  });

  it('stays within the kickoff budget', async () => {
    const { fake } = await session(project(TIERS));
    await fake.command('subzero', 'new-agent');
    expect(String(fake.userMessages[0]).length).toBeLessThanOrEqual(KICKOFF_BUDGET);
  });

  describe('AE14: refuses, sends no kickoff and writes nothing', () => {
    const run = async (yaml: string | null, mode: 'tui' | 'print' = 'tui') => {
      const root = project(yaml);
      const { fake } = await session(root, mode);
      await fake.command('subzero', 'new-agent');
      expect(fake.userMessages).toEqual([]);
      return { fake, root, said: fake.notifications.join('\n') };
    };

    it('with no agent file, naming /subzero init', async () => {
      expect((await run(null)).said).toContain('/subzero init');
    });

    it('with an endpoints: map in the file (repairable), naming /subzero init', async () => {
      const { said } = await run(`${TIERS}endpoints:\n  local:\n    parallel: 1\n`);
      expect(said).toContain('/subzero init');
    });

    it('with no medium tier, naming /subzero init', async () => {
      expect((await run('models:\n  tiers:\n    small: { host: pi, model: local/qwen, thinking: low }\n')).said).toContain('/subzero init');
    });

    it('with a file that fails to load, showing the error unchanged and not naming init', async () => {
      const { said } = await run('models: [unclosed\n');
      expect(said).toMatch(/fix the agent file by hand or move it aside/i);
      expect(said).not.toContain('/subzero init');
    });

    it('with enabled: false, saying the project is switched off and not naming init', async () => {
      const { said } = await run(`enabled: false\n${TIERS}`);
      expect(said).toMatch(/switched off for this project/);
      expect(said).not.toContain('/subzero init');
    });

    it('without a user interface', async () => {
      const errors: string[] = [];
      const write = process.stderr.write;
      process.stderr.write = ((chunk: string) => { errors.push(String(chunk)); return true; }) as typeof process.stderr.write;
      try {
        const root = project(TIERS);
        const { fake } = await session(root, 'print');
        await fake.command('subzero', 'new-agent');
        expect(fake.userMessages).toEqual([]);
      } finally {
        process.stderr.write = write;
      }
      expect(errors.join('')).toMatch(/interactive UI/);
    });

    it('while the agent is running', async () => {
      const { fake } = await session(project(TIERS));
      fake.setIdle(false);
      await fake.command('subzero', 'new-agent');
      expect(fake.userMessages).toEqual([]);
      expect(fake.notifications.join('\n')).toMatch(/agent/);
    });

    it('writes no file when it refuses', async () => {
      const { root } = await run(null);
      expect(existsSync(path.join(root, '.agents'))).toBe(false);
    });
  });

  it('a model listing that fails still sends the kickoff and says the context windows are unavailable', async () => {
    const { fake } = await session(project(TIERS), 'tui', [process.execPath, '-e', 'process.exit(1)']);
    await fake.command('subzero', 'new-agent');
    expect(fake.userMessages).toHaveLength(1);
    const kickoff = String(fake.userMessages[0]);
    expect(kickoff).toMatch(/The model listing is unavailable, so the context windows are unknown/);
    expect(kickoff).toContain('context window unknown');
  });

  it('lists new-agent in the usage line and keeps every existing entry', async () => {
    const { fake } = await session(project(TIERS));
    await fake.command('subzero', 'attach 1 2 3');
    const usage = fake.notifications.at(-1)!;
    expect(usage).toContain('new-agent [brief]');
    for (const entry of ['attach <id>', 'cancel [id]', 'discard <id> [--force]', 'init [<model>']) expect(usage).toContain(entry);
  });
});

describe('the import mapping of /subzero new-agent', () => {
  beforeEach(() => {
    useGlobalConfig('');
  });

  /** An extension file with a skill-source.js beside it, or without one. */
  function installed(withScript: boolean): string {
    const folder = path.join(tempDir('subzero-pkg-'), 'it has space', 'dist');
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'pi-extension.js'), '// extension\n');
    if (withScript) writeFileSync(path.join(folder, 'skill-source.js'), '// skill source\n');
    return path.join(folder, 'pi-extension.js');
  }

  it('AE28: with skill-source.js beside the extension, the kickoff gives both command lines with its absolute path and the project root, and registers no tool', async () => {
    const own = installed(true);
    const root = project(TIERS);
    const { fake } = await session(root, 'tui', FAKE_PI_COMMAND, own);
    const before = [...fake.tools.keys()].sort();
    await fake.command('subzero', 'new-agent security review with skill: https://github.com/octo/skills/tree/main/skills/sec');
    const kickoff = String(fake.userMessages[0]);
    const script = path.join(path.dirname(own), 'skill-source.js');
    expect(kickoff).toContain(`SUBZERO_PROJECT_DIR='${root}' node '${script}' stage '<source>' --taken <name,name> --tools <tool,tool> --context-window <tokens>`);
    expect(kickoff).toContain(`SUBZERO_PROJECT_DIR='${root}' node '${script}' install <stage id> [--replace]`);
    expect(kickoff).toContain('### 9a. An existing skill');
    expect(kickoff).toContain('### 9b. Stage the skill');
    expect(kickoff).toContain('Run no other command to fetch or copy a skill');
    expect(kickoff).not.toContain('unavailable in this install');
    expect([...fake.tools.keys()].sort()).toEqual(before);
  });

  it('with no skill-source.js beside the extension, the kickoff cuts the import steps, holds no command line and says the import is unavailable', async () => {
    const { fake } = await session(project(TIERS), 'tui', FAKE_PI_COMMAND, installed(false));
    await fake.command('subzero', 'new-agent');
    const kickoff = String(fake.userMessages[0]);
    expect(kickoff).toContain('Importing an existing skill is unavailable in this install');
    expect(kickoff).not.toContain('skill-source.js');
    expect(kickoff).not.toContain('### 9a.');
    expect(kickoff).not.toContain('### 9b.');
    expect(kickoff).not.toContain('<!-- import:');
    expect(kickoff).toContain('### 10. The proposal and the confirmation');
    const rest = kickoff.replace(/Importing an existing skill is unavailable in this install[^\n]*/, '');
    expect(rest).not.toMatch(/\*\*stage\*\*|\*\*install\*\*|imported|existing skill|skill stage|skill install/i);
  });

  it('stays within the kickoff budget with the import steps included', async () => {
    const { fake } = await session(project(TIERS), 'tui', FAKE_PI_COMMAND, installed(true));
    await fake.command('subzero', 'new-agent');
    expect(String(fake.userMessages[0]).length).toBeLessThanOrEqual(KICKOFF_BUDGET);
  });

  it('quotes a project root with a quote in it', async () => {
    const own = installed(true);
    const root = project(TIERS);
    const odd = path.join(path.dirname(root), `it's`);
    mkdirSync(path.join(odd, '.agents'), { recursive: true });
    writeFileSync(path.join(odd, '.agents', 'subzero.yaml'), TIERS);
    const { fake } = await session(odd, 'tui', FAKE_PI_COMMAND, own);
    await fake.command('subzero', 'new-agent');
    expect(String(fake.userMessages[0])).toContain(`SUBZERO_PROJECT_DIR='${odd.replace(/'/g, `'\\''`)}'`);
  });
});
