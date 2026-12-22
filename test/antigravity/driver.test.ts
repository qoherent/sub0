import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { ANTIGRAVITY_HOST, AntigravityDriver } from '../../src/antigravity/driver.js';
import { runCli } from '../../src/cli/cli.js';
import { SessionMissingError } from '../../src/core/types.js';
import { Kernel } from '../../src/kernel/kernel.js';
import { DelegationService } from '../../src/service/delegation-service.js';
import { SetupService } from '../../src/service/setup-service.js';
import { PI_HOST, PiDriver } from '../../src/pi/driver.js';

const FAKE_AGY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fake-agy.mjs');
const dirs: string[] = [];

function makeTempProject(yaml: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'subzero-agy-driver-'));
  dirs.push(dir);
  mkdirSync(path.join(dir, '.agents'), { recursive: true });
  writeFileSync(path.join(dir, '.agents', 'subzero.yaml'), yaml);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('AntigravityDriver integration', () => {
  it('propagates SUBZERO_* env vars, resumes via --resume, and logs host: antigravity in settles.jsonl', async () => {
    const root = makeTempProject([
      'models:',
      '  tiers:',
      '    medium: { host: antigravity, model: gemini-4-hydrogen-low, thinking: low }',
      'agents:',
      '  critic:',
      '    description: Read-only critic on Antigravity',
      '    tier: medium',
      '    tools: [read, grep, find, ls]',
    ].join('\n'));
    const logFile = path.join(root, 'fake-agy.jsonl');

    const kernel = new Kernel();
    const agyDriver = new AntigravityDriver({
      agyCommand: [process.execPath, FAKE_AGY],
      env: { ...process.env, FAKE_AGY_LOG: logFile },
    });
    delete (agyDriver as unknown as { options: { env: NodeJS.ProcessEnv } }).options.env.GEMINI_API_KEY;
    kernel.registerChildDriver(PI_HOST, new PiDriver());
    kernel.registerChildDriver(ANTIGRAVITY_HOST, agyDriver);

    const service = new DelegationService({
      env: { SUBZERO_PROJECT_DIR: root },
      kernel,
      roots: () => [],
      warn: () => {},
    });
    try {
      const first = await service.delegate(
        { agent: 'critic', briefText: 'audit patch', parentSessionId: 'sess-1', meta: { role: 'critic' } },
        { wait: true },
      );
      expect(first.kind).toBe('result');
      if (first.kind !== 'result') return;
      expect(first.result.status).toBe('completed');
      expect(first.result.summary).toContain('fake reply turn 1: audit patch');

      const second = await service.continue(
        { taskId: first.result.taskId, message: 'check edge case', parentSessionId: 'sess-1' },
        { wait: true },
      );
      expect(second.kind).toBe('new_turn');

      const calls = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(calls).toHaveLength(2);
      expect(calls[0]).toMatchObject({
        SUBZERO_AGENT_NAME: 'critic',
        SUBZERO_TASK_ID: first.result.taskId,
        SUBZERO_PROJECT_ROOT: realpathSync(root),
        SUBZERO_RUN_TASK: first.result.taskId,
      });
      expect(calls[0].GEMINI_API_KEY).toBeUndefined();
      expect(calls[1].args).toContain('--resume=conv-fake-1');

      await new Promise((r) => setTimeout(r, 20));
      const settles = readFileSync(path.join(root, '.agents', 'subzero', 'settles.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(settles[0]).toMatchObject({
        host: 'antigravity',
        agent: 'critic',
        status: 'completed',
        meta: { role: 'critic' },
      });
    } finally {
      await service.shutdown(1000);
    }
  });

  it('lists models and supports SetupService with explicit host: antigravity alongside pi', async () => {
    const root = makeTempProject('models: {}\n');
    const kernel = new Kernel();
    kernel.registerChildDriver(PI_HOST, new PiDriver());
    kernel.registerChildDriver(ANTIGRAVITY_HOST, new AntigravityDriver({ agyCommand: [process.execPath, FAKE_AGY] }));

    const setup = new SetupService({ kernel, projectRoot: root, host: 'antigravity' });
    const listed = await setup.models();
    expect(listed.host).toBe('antigravity');
    expect(listed.models.map((m) => m.name)).toContain('gemini-4-neon-high');
  });

  it('fails fast on auth failure without hanging', async () => {
    const root = makeTempProject([
      'models:',
      '  tiers:',
      '    medium: { host: antigravity, model: gemini-4-hydrogen-low, thinking: low }',
      'agents:',
      '  critic:',
      '    description: Read-only critic',
      '    tier: medium',
      '    tools: [read, grep]',
    ].join('\n'));
    const kernel = new Kernel();
    kernel.registerChildDriver(
      ANTIGRAVITY_HOST,
      new AntigravityDriver({
        agyCommand: [process.execPath, FAKE_AGY],
        env: { ...process.env, FAKE_AGY_AUTH_FAIL: '1' },
      }),
    );
    const service = new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel, roots: () => [], warn: () => {} });
    try {
      const reply = await service.delegate({ agent: 'critic', briefText: 'hi', parentSessionId: 's' }, { wait: true });
      expect(reply.kind).toBe('result');
      if (reply.kind !== 'result') return;
      expect(reply.result.status).toBe('failed');
      expect(reply.result.message).toContain('agy login');
    } finally {
      await service.shutdown(1000);
    }
  });

  it('emits live_status, handles pre-aborted checkModel, throws SessionMissingError on missing resume, and resolves medium host in CLI config', async () => {
    const root = makeTempProject([
      'models:',
      '  tiers:',
      '    medium: { host: antigravity, model: gemini-4-hydrogen-low, thinking: low }',
      'agents:',
      '  critic:',
      '    description: Read-only critic',
      '    tier: medium',
      '    tools: [read, grep]',
    ].join('\n'));
    const agyDriver = new AntigravityDriver({ agyCommand: [process.execPath, FAKE_AGY] });
    const events: string[] = [];
    const run = agyDriver.port.start(
      {
        taskId: 'sz-live01',
        agent: {
          name: 'critic',
          host: 'antigravity',
          model: 'gemini-4-hydrogen-low',
          thinking: 'low',
          skills: [],
          tools: ['read', 'grep'],
          parallel: null,
        },
        brief: 'ping',
        projectRoot: root,
        sessionsFolder: path.join(root, '.agents', 'subzero', 'sessions'),
        driverFilesFolder: path.join(root, '.agents', 'subzero', 'tasks', 'sz-live01'),
      },
      (e) => events.push(e.kind),
    );
    const out = await run.outcome;
    expect(out.status).toBe('completed');
    expect(events).toContain('live_status');

    // Pre-aborted checkModel returns cancelled without spawning agy.
    const ac = new AbortController();
    ac.abort();
    const checked = await agyDriver.checkModel({
      model: 'gemini-4-hydrogen-low',
      thinking: 'low',
      projectRoot: root,
      signal: ac.signal,
    });
    expect(checked).toMatchObject({ ok: false, kind: 'cancelled' });

    // Missing conversation file throws SessionMissingError.
    expect(() =>
      agyDriver.port.resume!(
        {
          taskId: 'sz-miss01',
          agent: {
            name: 'critic',
            host: 'antigravity',
            model: 'gemini-4-hydrogen-low',
            thinking: 'low',
            skills: [],
            tools: ['read'],
            parallel: null,
          },
          brief: 'follow up',
          projectRoot: root,
          sessionsFolder: path.join(root, '.agents', 'subzero', 'sessions'),
          driverFilesFolder: path.join(root, '.agents', 'subzero', 'tasks', 'sz-miss01'),
        },
        'follow up',
        () => {},
      ),
    ).toThrow(SessionMissingError);

    // CLI config show with 2 registered hosts auto-selects the existing medium tier host.
    const kernel = new Kernel();
    kernel.registerChildDriver(PI_HOST, new PiDriver());
    kernel.registerChildDriver(ANTIGRAVITY_HOST, agyDriver);
    let stdout = '';
    const code = await runCli(
      ['config', 'show'],
      { out: (t) => { stdout += `${t}\n`; }, err: () => {} },
      { kernel, env: { ...process.env, SUBZERO_PROJECT_DIR: root } },
    );
    expect(code).toBe(0);
    expect(JSON.parse(stdout).host).toBe('antigravity');
  });
});
