import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SystemProcesses,
  buildReport,
  cleanCommand,
  findLeftovers,
  killLeftovers,
  pairWithEnvironment,
  parseExtendedRows,
  parseLsof,
  parsePlainRows,
  type Leftover,
  type ProcessInfo,
  type ProcessInspector,
} from '../../src/pi/leftovers.js';
import { isAlive, tempDir, until } from '../helpers.js';

const started: number[] = [];
afterEach(() => {
  for (const pid of started.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // gone
    }
  }
});

/** A long-lived node whose shell has exited, so it is reparented away from its starter, carrying the given environment. */
function reparentedNode(env: Record<string, string>, cwd?: string): number {
  const out = spawnSync('sh', ['-c', '"$0" -e "setInterval(() => {}, 1000)" </dev/null >/dev/null 2>&1 & echo $!', process.execPath], {
    env: { ...process.env, ...env },
    ...(cwd !== undefined ? { cwd } : {}),
    encoding: 'utf8',
  });
  const pid = Number(out.stdout.trim());
  started.push(pid);
  return pid;
}

describe('leftovers: the machine', () => {
  it('finds a reparented node child of a run by its environment tag, and not one with the tag of another task', async () => {
    const mine = reparentedNode({ SUBZERO_RUN_TASK: 'sz-itestt' });
    const other = reparentedNode({ SUBZERO_RUN_TASK: 'sz-others' });
    const untagged = reparentedNode({});
    const found = await findLeftovers(new SystemProcesses(), { taskId: 'sz-itestt', excludePids: [] });
    expect(found.map((f) => f.info.pid)).toEqual([mine]);
    expect(found[0]!.byWorkingDirectory).toBe(false);
    expect(found[0]!.info.command).toContain('setInterval');
    expect(found[0]!.info.ppid).toBe(1);
    expect(found[0]!.info.rssKb).toBeGreaterThan(0);
    void other;
    void untagged;
  });

  it('kills what it found with SIGTERM, and says it killed it', async () => {
    const pid = reparentedNode({ SUBZERO_RUN_TASK: 'sz-itestk' });
    const inspector = new SystemProcesses();
    const found = await findLeftovers(inspector, { taskId: 'sz-itestk', excludePids: [] });
    const { killed, running } = await killLeftovers(inspector, found, 3000);
    expect(killed.map((k) => k.info.pid)).toEqual([pid]);
    expect(running).toEqual([]);
    await until(() => !isAlive(pid));
  });

  it('matches by working directory only for a worktree and when the environment is unreadable (macOS hides Apple binaries)', async () => {
    // node is readable everywhere, so the fallback cannot apply to it: a node in the worktree without the tag is not matched.
    const worktree = realpathSync(tempDir());
    mkdirSync(path.join(worktree, 'sub'));
    reparentedNode({}, path.join(worktree, 'sub'));
    const found = await findLeftovers(new SystemProcesses(), { taskId: 'sz-itestw', excludePids: [], worktree });
    expect(found).toEqual([]);
  });

  it('reports processes of its own user only, with a start time that two reads of one process agree on', async () => {
    const inspector = new SystemProcesses();
    const rows = await inspector.list();
    expect(rows.length).toBeGreaterThan(0);
    const me = rows.find((r) => r.pid === process.pid)!;
    expect(me.environment).not.toBeNull();
    expect(await inspector.probe(process.pid)).toEqual({ state: expect.any(String), startTime: me.startTime });
    expect(await inspector.probe(2_000_000)).toBeNull();
    void execFileSync;
  });

  it('reads the process table under a non-English locale', async () => {
    const saved = { LC_ALL: process.env.LC_ALL, LANG: process.env.LANG };
    process.env.LC_ALL = 'de_DE.UTF-8';
    process.env.LANG = 'de_DE.UTF-8';
    try {
      const inspector = new SystemProcesses();
      const me = (await inspector.list()).find((r) => r.pid === process.pid);
      expect(me).toBeDefined();
      expect(await inspector.probe(process.pid)).toEqual({ state: expect.any(String), startTime: me!.startTime });
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('gives up on a ps or lsof call that outlasts its limit, so a hung one cannot hold a run open', async () => {
    await expect(new SystemProcesses(1).list()).rejects.toThrow();
  });
});

// ---- the platform-neutral cases, against a fake inspector -----------------------------------------------

function info(pid: number, extra: Partial<ProcessInfo> = {}): ProcessInfo {
  return { pid, ppid: 1, state: 'S', rssKb: 1024, startTime: `t${pid}`, command: `proc ${pid}`, environment: [], ...extra };
}

/** A fake machine: processes that can be signalled, die on the signals it is told to honor, and whose directories are known. */
function fake(processes: ProcessInfo[], options: { cwds?: Record<number, string>; honor?: Record<number, NodeJS.Signals[]>; reuse?: number[] } = {}) {
  const alive = new Map(processes.map((p) => [p.pid, { ...p }]));
  const sent: [number, string][] = [];
  const inspector: ProcessInspector = {
    list: async () => [...alive.values()],
    workingDirectories: async (pids) => new Map(pids.flatMap((pid) => (options.cwds?.[pid] !== undefined ? [[pid, options.cwds[pid]!] as [number, string]] : []))),
    probe: async (pid) => {
      const p = alive.get(pid);
      return p === undefined ? null : { state: p.state, startTime: p.startTime };
    },
    signal: (pid, signal) => {
      sent.push([pid, signal]);
      if (!alive.has(pid)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      if ((options.honor?.[pid] ?? ['SIGTERM', 'SIGKILL']).includes(signal)) alive.delete(pid);
    },
  };
  return { inspector, sent, alive };
}

const TAG = 'SUBZERO_RUN_TASK=sz-aaaaaa';
const wrap = async (processes: ProcessInfo[], query: Partial<Parameters<typeof findLeftovers>[1]> = {}, options = {}) => {
  const machine = fake(processes, options);
  const found = await findLeftovers(machine.inspector, { taskId: 'sz-aaaaaa', excludePids: [], ...query });
  return { found: found.map((f) => [f.info.pid, f.byWorkingDirectory] as const), machine };
};

describe('leftovers: membership', () => {
  it('matches a readable environment that holds the tag, and rejects the tag of another task or text in the arguments', async () => {
    const { found } = await wrap([
      info(10, { environment: ['A=1', TAG] }),
      info(11, { environment: ['SUBZERO_RUN_TASK=sz-bbbbbb'] }),
      info(12, { command: `python ${TAG}`, environment: ['A=1'] }),
      info(13, { environment: [`X=${TAG}`] }),
    ]);
    expect(found).toEqual([[10, false]]);
  });

  it('matches an unreadable environment only for a worktree task, with parent 1 and a working directory inside the real worktree', async () => {
    const worktree = realpathSync(tempDir());
    const processes = [
      info(20, { environment: null }),
      info(21, { environment: null, ppid: 500 }),
      info(22, { environment: null }),
      info(23, { environment: [] }),
    ];
    const cwds = { 20: path.join(worktree, 'deep', 'er'), 21: worktree, 22: '/elsewhere', 23: worktree };
    expect((await wrap(processes, { worktree }, { cwds })).found).toEqual([[20, true]]);
    expect((await wrap(processes, {}, { cwds })).found).toEqual([]);
  });

  it('never matches a human shell in the worktree: readable environment without the tag, or a parent that is not PID 1', async () => {
    const worktree = realpathSync(tempDir());
    const { found } = await wrap([info(30, { ppid: 400, environment: [] }), info(31, { ppid: 400, environment: null })], { worktree }, { cwds: { 30: worktree, 31: worktree } });
    expect(found).toEqual([]);
  });

  it('is never PID 1 or below, this process, its parent, the dead pi, a zombie', async () => {
    const tagged = { environment: [TAG] };
    const { found } = await wrap(
      [
        info(1, tagged),
        info(process.pid, { ...tagged, ppid: process.ppid }),
        info(process.ppid, { ...tagged, ppid: 1 }),
        info(40, tagged),
        info(41, { ...tagged, state: 'Z' }),
        info(42, tagged),
      ],
      { excludePids: [40] },
    );
    expect(found).toEqual([[42, false]]);
  });

  it('a failed listing rejects, so the driver can warn and report nothing', async () => {
    const machine = fake([]);
    machine.inspector.list = async () => {
      throw new Error('ps failed');
    };
    await expect(findLeftovers(machine.inspector, { taskId: 'sz-aaaaaa', excludePids: [] })).rejects.toThrow('ps failed');
  });
});

describe('leftovers: killing', () => {
  const target = (p: ProcessInfo): Leftover => ({ info: p, byWorkingDirectory: false });

  it('a target that exits on SIGTERM never gets SIGKILL and is reported killed', async () => {
    const machine = fake([info(50)]);
    const result = await killLeftovers(machine.inspector, [target(info(50))], 500);
    expect(machine.sent).toEqual([[50, 'SIGTERM']]);
    expect(result.killed.map((k) => k.info.pid)).toEqual([50]);
    expect(result.running).toEqual([]);
  });

  it('a target that ignores SIGTERM gets SIGKILL after the grace and is reported killed', async () => {
    const machine = fake([info(51)], { honor: { 51: ['SIGKILL'] } });
    const started = Date.now();
    const result = await killLeftovers(machine.inspector, [target(info(51))], 200);
    expect(machine.sent).toEqual([[51, 'SIGTERM'], [51, 'SIGKILL']]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(190);
    expect(result.killed.map((k) => k.info.pid)).toEqual([51]);
  });

  it('a target that survives SIGKILL is reported running', async () => {
    const machine = fake([info(52)], { honor: { 52: [] } });
    const result = await killLeftovers(machine.inspector, [target(info(52))], 100);
    expect(machine.sent.map(([, s]) => s)).toEqual(['SIGTERM', 'SIGKILL']);
    expect(result.killed).toEqual([]);
    expect(result.running.map((r) => r.info.pid)).toEqual([52]);
  }, 10_000);

  it('skips a PID whose start time changed before SIGTERM or between SIGTERM and SIGKILL, and does not call it killed', async () => {
    const before = fake([info(53, { startTime: 'reused' })]);
    expect((await killLeftovers(before.inspector, [target(info(53))], 100)).killed).toEqual([]);
    expect(before.sent).toEqual([]);

    const between = fake([info(54)], { honor: { 54: [] } });
    const probe = between.inspector.probe;
    let probes = 0;
    between.inspector.probe = async (pid) => {
      probes += 1;
      // After the SIGTERM the PID names another process.
      return probes > 2 ? { state: 'S', startTime: 'someone else' } : probe(pid);
    };
    const result = await killLeftovers(between.inspector, [target(info(54))], 100);
    expect(between.sent).toEqual([[54, 'SIGTERM']]);
    expect(result.running).toEqual([]);
  });

  it('does not count a process that disappears before the signal', async () => {
    const machine = fake([]);
    expect((await killLeftovers(machine.inspector, [target(info(55))], 100)).killed).toEqual([]);
  });

  it('reports a process it was not allowed to signal as still running, and one that vanished as nothing', async () => {
    const machine = fake([info(56), info(57)]);
    const signal = machine.inspector.signal;
    machine.inspector.signal = (pid, sig) => {
      if (pid === 56) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      if (pid === 57) {
        machine.alive.delete(57);
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      }
      signal(pid, sig);
    };
    const result = await killLeftovers(machine.inspector, [target(info(56)), target(info(57))], 100);
    expect(result.running.map((r) => r.info.pid)).toEqual([56]);
    expect(result.killed).toEqual([]);
  });

  it('looks again and kills a replacement worker that started after the first look', async () => {
    const machine = fake([info(60)]);
    const replacement = info(61);
    // The first worker's exit starts the replacement, as a supervisor would.
    const signal = machine.inspector.signal;
    machine.inspector.signal = (pid, sig) => {
      signal(pid, sig);
      if (pid === 60) machine.alive.set(61, { ...replacement });
    };
    const rescan = async () => [...machine.alive.values()].filter((p) => p.pid >= 60).map(target);
    const result = await killLeftovers(machine.inspector, [target(info(60))], 200, rescan);
    expect(machine.sent).toEqual([[60, 'SIGTERM'], [61, 'SIGKILL']]);
    expect(result.killed.map((k) => k.info.pid).sort()).toEqual([60, 61]);
    expect(result.running).toEqual([]);
  });

  it('stops looking again after a bounded number of rounds when workers keep coming back', async () => {
    const machine = fake([info(70)]);
    let next = 71;
    const rescan = async () => {
      const worker = info(next);
      next += 1;
      machine.alive.set(worker.pid, { ...worker });
      return [target(worker)];
    };
    const result = await killLeftovers(machine.inspector, [target(info(70))], 100, rescan);
    // The original and three rounds of one worker each: never an endless chase.
    expect(result.killed.map((k) => k.info.pid)).toEqual([70, 71, 72, 73]);
    expect(machine.sent.filter(([, s]) => s === 'SIGKILL')).toHaveLength(3);
  });

  it('survives a rescan that fails, with what it already killed', async () => {
    const machine = fake([info(80)]);
    const result = await killLeftovers(machine.inspector, [target(info(80))], 100, async () => {
      throw new Error('ps failed');
    });
    expect(result.killed.map((k) => k.info.pid)).toEqual([80]);
  });
});

describe('leftovers: the report', () => {
  const target = (pid: number, command = `cmd ${pid}`): Leftover => ({ info: info(pid, { command }), byWorkingDirectory: pid === 99 });

  it('cuts a command to 100 characters on one line and strips control characters', () => {
    const cleaned = cleanCommand(`python\n${'x'.repeat(300)}\u0007`);
    expect(cleaned).toHaveLength(100);
    expect(cleaned).not.toMatch(/[\n\u0007]/);
    expect(cleaned.startsWith('python x')).toBe(true);
    expect(cleanCommand('pytest -x')).toBe('pytest -x');
  });

  it('caps each block at five entries and counts the rest, once', () => {
    const report = buildReport([1, 2, 3, 4, 5, 6, 7].map((p) => target(p, 'a'.repeat(300))), [target(99)])!;
    expect(report.killed).toHaveLength(5);
    expect(report.killedMore).toBe(2);
    expect(report.running).toEqual([{ pid: 99, command: 'cmd 99', memoryKb: 1024, byWorkingDirectory: true }]);
    expect(report).not.toHaveProperty('runningMore');
    expect(report.killed.every((k) => k.command.length === 100)).toBe(true);
    expect(buildReport([], [])).toBeUndefined();
  });
});

describe('leftovers: reading ps and lsof output', () => {
  const plain = [
    '  101     1 S     38928 Fri Dec 18 19:02:38 2026     node -e setInterval(()=>{},1000)',
    '  102   101 Z         0 Fri Dec 18  9:02:38 2026     (defunct)',
    '  103     1 S      2048 Fri Dec 18 19:02:39 2026     /bin/sleep 100',
    'garbage',
  ].join('\n');

  it('parses the plain rows, dropping one that does not fit', () => {
    const rows = parsePlainRows(plain);
    expect(rows.map((r) => [r.pid, r.ppid, r.state, r.rssKb])).toEqual([[101, 1, 'S', 38928], [102, 101, 'Z', 0], [103, 1, 'S', 2048]]);
    expect(rows[0]!.startTime).toBe('Fri Dec 18 19:02:38 2026');
    expect(rows[1]!.startTime).toBe('Fri Dec 18 9:02:38 2026');
    expect(rows[0]!.command).toBe('node -e setInterval(()=>{},1000)');
  });

  it('takes the suffix of an -E row as the environment, and a row that does not extend its plain row as unreadable', () => {
    const extended = parseExtendedRows(
      [
        ' 101 node -e setInterval(()=>{},1000) HOME=/Users/a SUBZERO_RUN_TASK=sz-aaaaaa PATH=/bin',
        ' 103 /bin/sleep 100',
        ' 102 (defunct) X=1',
      ].join('\n'),
    );
    const paired = pairWithEnvironment(parsePlainRows(plain), extended);
    expect(paired.find((p) => p.pid === 101)!.environment).toEqual(['HOME=/Users/a', 'SUBZERO_RUN_TASK=sz-aaaaaa', 'PATH=/bin']);
    // Apple-signed: the row is the plain row, so nothing is readable.
    expect(paired.find((p) => p.pid === 103)!.environment).toBeNull();
    expect(paired.find((p) => p.pid === 102)!.environment).toEqual(['X=1']);
  });

  it('reads the working directories of a partial lsof listing', () => {
    expect(parseLsof('p101\nfcwd\nn/work/tree\np103\nfcwd\nn/other\n')).toEqual(new Map([[101, '/work/tree'], [103, '/other']]));
  });
});
