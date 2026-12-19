import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAgent } from '../../src/config/agent-config.js';
import { IDENTITY_ENV, RUN_TASK_ENV, attachAssignments, attachCommand, childEnvNames, childRpcArgs, identityOf, launchArgs, piEnvironment, piExtensionsOf } from '../../src/pi/launch.js';
import { makeProject, tempDir } from '../helpers.js';

describe('piExtensionsOf (the pi section of the child host options)', () => {
  afterEach(() => vi.restoreAllMocks());

  function fileIn(dir: string, relative: string): string {
    const file = path.join(dir, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'export default function () {}\n');
    return file;
  }

  it('is no extension when the options hold none', () => {
    expect(piExtensionsOf(undefined)).toEqual({ files: [] });
    expect(piExtensionsOf({})).toEqual({ files: [] });
    expect(piExtensionsOf({ extensions: null })).toEqual({ files: [] });
    expect(piExtensionsOf({ extensions: [] })).toEqual({ files: [] });
  });

  it('keeps absolute paths in order, expands ~/ and drops duplicates', () => {
    const home = tempDir('subzero-home-');
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    const a = fileIn(home, '.pi/ext/index.ts');
    const b = fileIn(tempDir(), 'b.ts');
    expect(piExtensionsOf({ extensions: [b, '~/.pi/ext/index.ts', a] })).toEqual({ files: [b, a] });
  });

  it('names the path of an entry that is no file, so the models of that extension never just show as unknown', () => {
    const dir = tempDir();
    const gone = path.join(dir, 'gone.ts');
    expect(piExtensionsOf({ extensions: [gone] }).problem).toContain(gone);
    expect(piExtensionsOf({ extensions: [dir] }).problem).toContain(dir);
    expect(piExtensionsOf({ extensions: [fileIn(dir, 'ok.ts'), gone] })).toMatchObject({ files: [], problem: expect.stringContaining(gone) });
  });

  it('refuses a key other than extensions, so a misspelled key is not ignored', () => {
    expect(piExtensionsOf({ extension: ['/x.ts'] })).toMatchObject({ files: [], problem: expect.stringContaining('"extension"') });
    expect(piExtensionsOf({ extensions: [], other: 1 }).problem).toContain('"other"');
  });

  it('refuses a bad shape in one line that says where it was written', () => {
    const shapes: Record<string, unknown> = {
      'a list that is not a list': 'ext.ts',
      'an entry that is not a string': [5],
      'an empty entry': [''],
      'a relative path': ['ext/index.ts'],
      'a dotted path': ['./ext.ts'],
      'a bare ~': ['~'],
    };
    for (const [name, extensions] of Object.entries(shapes)) {
      const { files, problem } = piExtensionsOf({ extensions });
      expect(files, name).toEqual([]);
      expect(problem, name).toMatch(/hosts\.pi\.extensions in the global file/);
    }
  });
});

describe('launch spec', () => {
  it('uses exactly the isolation flag set and never --session', () => {
    const root = makeProject();
    const agent = getAgent(root, 'helper');
    const args = launchArgs({ taskId: 'sz-abcdef', agent, overlaySkills: ['/o/alpha', '/o/beta'], sessionsFolder: '/p/.agents/subzero/sessions' });
    expect(args).toEqual([
      '--mode', 'rpc', '--offline', '-na', '-ne', '-nc', '-np', '--no-themes', '-ns',
      '--skill', '/o/alpha', '--skill', '/o/beta',
      '--model', 'local/qwen', '--thinking', 'high', '--tools', 'read,write',
      '--session-dir', '/p/.agents/subzero/sessions', '--session-id', 'sz-abcdef',
      '--name', 'subzero:helper:sz-abcdef',
    ]);
    expect(args).not.toContain('--session');
  });

  it('builds the children\'s RPC isolation flags in one place, which every child run starts with', () => {
    expect(childRpcArgs()).toEqual(['--mode', 'rpc', '--offline', '-na', '-ne', '-nc', '-np', '--no-themes', '-ns']);
    const root = makeProject();
    const args = launchArgs({ taskId: 'sz-abcdef', agent: getAgent(root, 'helper'), overlaySkills: [], sessionsFolder: '/s' });
    expect(args.slice(0, childRpcArgs().length)).toEqual(childRpcArgs());
  });

  it('adds -e <path> for each extension right after the isolation flags, keeping -ne, and nothing when there are none', () => {
    expect(childRpcArgs([])).toEqual(childRpcArgs());
    expect(childRpcArgs(['/e/one.ts', '/e/two.ts'])).toEqual([
      '--mode', 'rpc', '--offline', '-na', '-ne', '-nc', '-np', '--no-themes', '-ns',
      '-e', '/e/one.ts', '-e', '/e/two.ts',
    ]);
    const root = makeProject();
    const args = launchArgs({ taskId: 'sz-abcdef', agent: getAgent(root, 'helper'), overlaySkills: ['/o/alpha'], sessionsFolder: '/s', piExtensions: ['/e/one.ts'] });
    expect(args.slice(0, 11)).toEqual([...childRpcArgs(), '-e', '/e/one.ts']);
    expect(args.slice(11, 13)).toEqual(['--skill', '/o/alpha']);
    expect(args).toContain('-ne');
    expect(launchArgs({ taskId: 'sz-abcdef', agent: getAgent(root, 'helper'), overlaySkills: [], sessionsFolder: '/s' })).not.toContain('-e');
  });

  it('keeps the -e flags in the attach command, which reopens the child with the same extensions', () => {
    const command = ['pi', '--mode', 'rpc', '--offline', '-ne', '-e', '/e/one.ts', '--session-dir', '/s', '--session-id', 'sz-abcdef'];
    const attach = attachCommand({ command, cwd: '/p', envNames: [], version: '0.87.0', skillFolders: [], thinkingLevel: 'high' });
    expect(attach).toEqual(['pi', '--offline', '-ne', '-e', '/e/one.ts', '--session-dir', '/s', '--session-id', 'sz-abcdef']);
  });

  it('builds the attach command without --mode rpc and without --session', () => {
    const command = ['pi', '--mode', 'rpc', '--offline', '--session-dir', '/s', '--session-id', 'sz-abcdef', '--session', '/x'];
    const attach = attachCommand({ command, cwd: '/p', envNames: [], version: '0.87.0', skillFolders: [], thinkingLevel: 'high' });
    expect(attach).toEqual(['pi', '--offline', '--session-dir', '/s', '--session-id', 'sz-abcdef']);
  });
});

describe('piExtensionsOf with named extensions (the agent opts in by name)', () => {
  const GLOBAL = '/home/u/.agents/subzero.yaml';

  function fileIn(dir: string, relative: string): string {
    const file = path.join(dir, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'export default function () {}\n');
    return file;
  }

  it('loads the always-on files first and then the names the agent lists, in its order', () => {
    const dir = tempDir();
    const always = fileIn(dir, 'always.ts');
    const egg = fileIn(dir, 'egg.ts');
    const web = fileIn(dir, 'web.ts');
    const options = { extensions: [always], named_extensions: { 'egg-memory': egg, web } };
    expect(piExtensionsOf(options, ['web', 'egg-memory'], GLOBAL)).toEqual({ files: [always, web, egg] });
  });

  it('loads the always-on files alone for an agent that lists no name', () => {
    const dir = tempDir();
    const always = fileIn(dir, 'always.ts');
    const egg = fileIn(dir, 'egg.ts');
    const options = { extensions: [always], named_extensions: { 'egg-memory': egg } };
    expect(piExtensionsOf(options, [], GLOBAL)).toEqual({ files: [always] });
    expect(piExtensionsOf(options)).toEqual({ files: [always] });
  });

  it('names the extension and the global file when a listed name is not defined', () => {
    const options = { named_extensions: { other: fileIn(tempDir(), 'o.ts') } };
    const { files, problem } = piExtensionsOf(options, ['egg-memory'], GLOBAL);
    expect(files).toEqual([]);
    expect(problem).toContain('egg-memory');
    expect(problem).toContain(GLOBAL);
    expect(piExtensionsOf(undefined, ['egg-memory'], GLOBAL).problem).toContain('egg-memory');
  });

  it('names the extension, its file and the global file when the file does not exist', () => {
    const gone = path.join(tempDir(), 'gone.ts');
    const { files, problem } = piExtensionsOf({ named_extensions: { 'egg-memory': gone } }, ['egg-memory'], GLOBAL);
    expect(files).toEqual([]);
    expect(problem).toContain('egg-memory');
    expect(problem).toContain(gone);
    expect(problem).toContain(GLOBAL);
  });

  it('says that extensions are named, not given as paths, for an item that looks like a path', () => {
    for (const item of ['./tools/evil.ts', '/abs/evil.ts', '~/evil.ts', 'a/b']) {
      const { problem } = piExtensionsOf({}, [item], GLOBAL);
      expect(problem, item).toContain(item);
      expect(problem, item).toMatch(/named, not given as paths/);
    }
    expect(piExtensionsOf({}, ['egg-memory'], GLOBAL).problem).not.toMatch(/named, not given as paths/);
  });

  it('loads a file once when a named entry repeats an always-on file, also through a symbolic link, or two names reach one file', () => {
    const dir = tempDir();
    const always = fileIn(dir, 'always.ts');
    const link = path.join(dir, 'link.ts');
    symlinkSync(always, link);
    const other = fileIn(dir, 'other.ts');
    const options = { extensions: [always], named_extensions: { same: always, 'via-link': link, one: other, two: other } };
    expect(piExtensionsOf(options, ['same', 'via-link', 'one', 'two'], GLOBAL)).toEqual({ files: [always, other] });
  });

  it('does not check the file of a named entry that the agent does not list', () => {
    const dir = tempDir();
    const ok = fileIn(dir, 'ok.ts');
    const options = { named_extensions: { listed: ok, unlisted: path.join(dir, 'gone.ts') } };
    expect(piExtensionsOf(options, ['listed'], GLOBAL)).toEqual({ files: [ok] });
    expect(piExtensionsOf(options, [], GLOBAL)).toEqual({ files: [] });
  });

  it('refuses a malformed map for every run, also one that lists no name', () => {
    const dir = tempDir();
    const ok = fileIn(dir, 'ok.ts');
    const shapes: Record<string, unknown> = {
      'a map that is a list': [ok],
      'a key with capitals': { 'Egg Memory': ok },
      'a key that is a path': { './x': ok },
      'a value that is not a string': { egg: 5 },
      'a relative path': { egg: 'ext/index.ts' },
    };
    for (const [name, named_extensions] of Object.entries(shapes)) {
      const { files, problem } = piExtensionsOf({ named_extensions }, [], GLOBAL);
      expect(files, name).toEqual([]);
      expect(problem, name).toMatch(/named_extensions/);
    }
  });

  it('still refuses an unknown key under hosts.pi and names both known keys', () => {
    const { problem } = piExtensionsOf({ extension: [] }, [], GLOBAL);
    expect(problem).toContain('"extension"');
    expect(problem).toMatch(/extensions.*named_extensions|named_extensions.*extensions/);
  });
});

describe('piEnvironment (the environment of every pi process of the driver)', () => {
  const IDENTITY = { agentName: 'critic', taskId: 'sz-abc123', projectRoot: '/work/proj' };

  it('names the three identity variables', () => {
    expect([...IDENTITY_ENV]).toEqual(['SUBZERO_AGENT_NAME', 'SUBZERO_TASK_ID', 'SUBZERO_PROJECT_ROOT']);
  });

  it('adds the identity and the child variables to the inherited environment', () => {
    const env = piEnvironment({ PATH: '/bin', HOME: '/h' }, { identity: IDENTITY });
    expect(env).toEqual({
      PATH: '/bin', HOME: '/h', PI_OFFLINE: '1', PI_TELEMETRY: '0',
      SUBZERO_AGENT_NAME: 'critic', SUBZERO_TASK_ID: 'sz-abc123', SUBZERO_PROJECT_ROOT: '/work/proj',
    });
  });

  it('replaces identity variables the parent already has', () => {
    const env = piEnvironment({ SUBZERO_AGENT_NAME: 'builder', SUBZERO_TASK_ID: 'sz-old', SUBZERO_PROJECT_ROOT: '/other' }, { identity: IDENTITY });
    expect(env.SUBZERO_AGENT_NAME).toBe('critic');
    expect(env.SUBZERO_TASK_ID).toBe('sz-abc123');
    expect(env.SUBZERO_PROJECT_ROOT).toBe('/work/proj');
  });

  it('removes all three identity variables when there is no identity, and keeps the child variables', () => {
    const env = piEnvironment({ PATH: '/bin', SUBZERO_AGENT_NAME: 'builder', SUBZERO_TASK_ID: 'sz-old', SUBZERO_PROJECT_ROOT: '/other' });
    expect(env).toEqual({ PATH: '/bin', PI_OFFLINE: '1', PI_TELEMETRY: '0' });
    for (const name of IDENTITY_ENV) expect(name in env).toBe(false);
  });

  it('can leave out the child variables for a process that never had them, still removing the identity', () => {
    const env = piEnvironment({ PATH: '/bin', SUBZERO_AGENT_NAME: 'builder' }, { childEnv: false });
    expect(env).toEqual({ PATH: '/bin' });
  });

  it('does not change the environment it was given', () => {
    const inherited = { PATH: '/bin', SUBZERO_AGENT_NAME: 'builder' };
    piEnvironment(inherited, { identity: IDENTITY });
    expect(inherited).toEqual({ PATH: '/bin', SUBZERO_AGENT_NAME: 'builder' });
  });
});

describe('identityOf (who a child run is)', () => {
  it('uses the bare entry name, never the tier suffix', () => {
    const agent = { name: 'critic:large', entryName: 'critic' } as Parameters<typeof identityOf>[0];
    expect(identityOf(agent, 'sz-abc123', '/work/proj')).toEqual({ agentName: 'critic', taskId: 'sz-abc123', projectRoot: '/work/proj' });
  });

  it('falls back to the definition name for a task record written before the entry name was kept', () => {
    const agent = { name: 'critic' } as Parameters<typeof identityOf>[0];
    expect(identityOf(agent, 'sz-abc123', '/p').agentName).toBe('critic');
  });
});

describe('the run tag SUBZERO_RUN_TASK', () => {
  const IDENTITY = { agentName: 'critic', taskId: 'sz-abc123', projectRoot: '/work/proj' };

  it('is not one of the identity variables', () => {
    expect(RUN_TASK_ENV).toBe('SUBZERO_RUN_TASK');
    expect([...IDENTITY_ENV]).not.toContain(RUN_TASK_ENV);
  });

  it('is set to the task id for a child run, and on a resumed turn too', () => {
    const env = piEnvironment({ PATH: '/bin' }, { identity: IDENTITY, runTask: 'sz-abc123' });
    expect(env.SUBZERO_RUN_TASK).toBe('sz-abc123');
    expect(piEnvironment({ PATH: '/bin' }, { identity: IDENTITY, runTask: 'sz-abc123' }).SUBZERO_RUN_TASK).toBe('sz-abc123');
  });

  it('replaces an inherited value, and is removed when no run tag is asked for', () => {
    expect(piEnvironment({ SUBZERO_RUN_TASK: 'sz-old000' }, { identity: IDENTITY, runTask: 'sz-abc123' }).SUBZERO_RUN_TASK).toBe('sz-abc123');
    for (const options of [{}, { childEnv: false }, { identity: IDENTITY }]) {
      expect('SUBZERO_RUN_TASK' in piEnvironment({ SUBZERO_RUN_TASK: 'sz-old000' }, options)).toBe(false);
    }
  });

  it('is never in the attach assignments', () => {
    expect(attachAssignments(IDENTITY)).not.toHaveProperty('SUBZERO_RUN_TASK');
  });

  it('is named, and never valued, in the names of a child run', () => {
    expect(childEnvNames()).toEqual(['PI_OFFLINE', 'PI_TELEMETRY', 'SUBZERO_AGENT_NAME', 'SUBZERO_TASK_ID', 'SUBZERO_PROJECT_ROOT', 'SUBZERO_RUN_TASK']);
  });
});
