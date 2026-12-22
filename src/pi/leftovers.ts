// @sigil implements design/pi-driver.sigil PiDriver (leftover processes)
//
// Finds the processes a child run left behind, kills them when a stop ended the run, and says what it found.
// A process belongs to the task when its environment holds the run tag the driver gave the child, which every
// descendant inherits even after it is reparented away from pi. macOS shows that environment for the user's own
// processes except Apple-signed binaries, so a worktree task also matches, narrowly, by working directory.
import { execFile } from 'node:child_process';
import { readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { LeftoverProcess, LeftoverReport } from '../core/types.js';
import { RUN_TASK_ENV, realPathOf } from '../core/identity.js';

const run = promisify(execFile);

/** At most this many processes of each kind go into a report, and a command is cut to this many characters. */
const REPORT_ENTRIES = 5;
const COMMAND_LIMIT = 100;
/** How long the default grace between SIGTERM and SIGKILL lasts, and how long a SIGKILLed process gets to go. */
export const LEFTOVER_GRACE_MS = 3000;
const KILL_WAIT_MS = 1000;
const POLL_MS = 50;

/** One process of the user as the inspector sees it. */
export interface ProcessInfo {
  pid: number;
  ppid: number;
  /** The state column of ps: a leading Z is a zombie. */
  state: string;
  rssKb: number;
  /** The start time as ps prints it. Two readings of one process agree; a reused PID differs. */
  startTime: string;
  command: string;
  /** The `NAME=value` entries of its environment, or null when it could not be read. */
  environment: string[] | null;
}

/** What the sweep needs of the machine, so a test can supply a fake one. Every method may throw. */
export interface ProcessInspector {
  /** The user's own processes, each with its environment when readable. */
  list(): Promise<ProcessInfo[]>;
  /** The working directories of the given processes that could be read. */
  workingDirectories(pids: readonly number[]): Promise<Map<number, string>>;
  /** The state and start time of one process, or null when it is gone. */
  probe(pid: number): Promise<{ state: string; startTime: string } | null>;
  signal(pid: number, signal: NodeJS.Signals): void;
}

/** What to look for: the task, who must never match, and the worktree for the narrow fallback. */
export interface LeftoverQuery {
  taskId: string;
  /** Never a candidate: this process and the dead pi, beside the ancestors the sweep works out itself. */
  excludePids: readonly number[];
  /** The real path of the worktree of a worktree task. Absent for a shared workspace, which has no fallback. */
  worktree?: string;
}

export interface Leftover {
  info: ProcessInfo;
  byWorkingDirectory: boolean;
}

/** True when a platform the inspector reads is the one running. */
function supportedPlatform(): boolean {
  return process.platform === 'darwin' || process.platform === 'linux';
}

/**
 * Decide which processes belong to the task. In order, the first rule that decides wins: never PID 1 or below,
 * this process, its ancestors, the dead pi or a zombie; a readable environment holding the tag belongs, one
 * without it does not; an unreadable one belongs only for a worktree task, when its parent is PID 1 and its
 * working directory is inside the worktree.
 */
export async function findLeftovers(inspector: ProcessInspector, query: LeftoverQuery): Promise<Leftover[]> {
  const processes = await inspector.list();
  const parentOf = new Map(processes.map((p) => [p.pid, p.ppid]));
  // This process and everything above it, so a parent session or a shell around us is never touched.
  const ancestors = new Set<number>();
  for (let pid = process.pid; pid > 1 && !ancestors.has(pid); pid = parentOf.get(pid) ?? 0) ancestors.add(pid);
  const never = new Set<number>([...query.excludePids, ...ancestors]);
  const tag = `${RUN_TASK_ENV}=${query.taskId}`;
  const candidates = processes.filter((p) => p.pid > 1 && !never.has(p.pid) && !p.state.startsWith('Z'));
  const found: Leftover[] = [];
  const unreadable: ProcessInfo[] = [];
  for (const p of candidates) {
    if (p.environment === null) unreadable.push(p);
    else if (p.environment.includes(tag)) found.push({ info: p, byWorkingDirectory: false });
  }
  const fallback = unreadable.filter((p) => p.ppid === 1);
  if (query.worktree !== undefined && fallback.length > 0) {
    const cwds = await inspector.workingDirectories(fallback.map((p) => p.pid)).catch(() => new Map<number, string>());
    for (const p of fallback) {
      const cwd = cwds.get(p.pid);
      if (cwd !== undefined && inside(cwd, query.worktree)) found.push({ info: p, byWorkingDirectory: true });
    }
  }
  return found.sort((a, b) => a.info.pid - b.info.pid);
}

function inside(directory: string, root: string): boolean {
  const real = realPathOf(directory);
  return real === root || real.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}


/** True while the process the target was found as still runs: same start time and not a zombie. */
async function stillRuns(inspector: ProcessInspector, target: ProcessInfo): Promise<boolean> {
  const now = await inspector.probe(target.pid).catch(() => null);
  return now !== null && !now.state.startsWith('Z') && now.startTime === target.startTime;
}

/** How many times the cleanup looks again for tagged processes that appeared after the first look. */
const RESCAN_ROUNDS = 3;

/** Two readings of one process agree on this; a reused PID does not. */
const identityOf = (info: ProcessInfo): string => `${info.pid}:${info.startTime}`;

/**
 * Kill what was found: SIGTERM first, so a long job can write its checkpoint and release its devices, then
 * SIGKILL to what is still there after the grace. Each signal goes to one PID, never a group, after a check that
 * the PID still names the process that was found. A process that cannot be signalled but still runs is reported
 * running. Then, up to RESCAN_ROUNDS times, `rescan` looks again for tagged processes that were not found at
 * first, such as a replacement worker a leftover supervisor started when another worker died; each gets SIGKILL
 * at once, since what started it is gone. Returns the processes that are gone and those still running.
 */
export async function killLeftovers(
  inspector: ProcessInspector,
  found: readonly Leftover[],
  graceMs: number,
  rescan?: () => Promise<Leftover[]>,
): Promise<{ killed: Leftover[]; running: Leftover[] }> {
  const signalled: Leftover[] = [];
  const refused: Leftover[] = [];
  // A PID reused between the scan and now is somebody else's.
  const same = await Promise.all(found.map((target) => stillRuns(inspector, target.info)));
  for (const target of found.filter((_, i) => same[i])) {
    try {
      inspector.signal(target.info.pid, 'SIGTERM');
      signalled.push(target);
    } catch {
      // Gone already, or not ours to signal. Only a process that still runs is worth reporting.
      if (await stillRuns(inspector, target.info)) refused.push(target);
    }
  }
  let alive = await waitUntilGone(inspector, signalled, graceMs);
  for (const target of alive) {
    if (!(await stillRuns(inspector, target.info))) continue;
    try {
      inspector.signal(target.info.pid, 'SIGKILL');
    } catch {
      // It went between the check and the signal, or it cannot be signalled and stays in the running list.
    }
  }
  alive = await waitUntilGone(inspector, alive, KILL_WAIT_MS);

  const known = new Set(found.map((target) => identityOf(target.info)));
  for (let round = 0; rescan !== undefined && round < RESCAN_ROUNDS; round += 1) {
    const fresh = (await rescan().catch(() => [])).filter((target) => !known.has(identityOf(target.info)));
    if (fresh.length === 0) break;
    const hit: Leftover[] = [];
    for (const target of fresh) {
      known.add(identityOf(target.info));
      if (!(await stillRuns(inspector, target.info))) continue;
      try {
        inspector.signal(target.info.pid, 'SIGKILL');
        signalled.push(target);
        hit.push(target);
      } catch {
        if (await stillRuns(inspector, target.info)) refused.push(target);
      }
    }
    alive = [...alive, ...(await waitUntilGone(inspector, hit, KILL_WAIT_MS))];
  }

  const survivors = new Set(alive);
  return { killed: signalled.filter((t) => !survivors.has(t)), running: [...alive, ...refused] };
}

/** The targets that still run after up to `ms`, polling often so a quick exit ends the wait at once. */
async function waitUntilGone(inspector: ProcessInspector, targets: readonly Leftover[], ms: number): Promise<Leftover[]> {
  let alive = [...targets];
  const end = Date.now() + ms;
  while (alive.length > 0) {
    const running = await Promise.all(alive.map((target) => stillRuns(inspector, target.info)));
    alive = alive.filter((_, i) => running[i]);
    if (alive.length === 0 || Date.now() >= end) break;
    await sleep(Math.min(POLL_MS, Math.max(1, end - Date.now())));
  }
  return alive;
}

/** One command line as it is stored: control characters out, one line, cut. A command line can hold a secret. */
export function cleanCommand(command: string): string {
  const oneLine = command.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return oneLine.length > COMMAND_LIMIT ? `${oneLine.slice(0, COMMAND_LIMIT - 1)}…` : oneLine;
}

function entryOf(target: Leftover): LeftoverProcess {
  return {
    pid: target.info.pid,
    command: cleanCommand(target.info.command),
    memoryKb: target.info.rssKb,
    ...(target.byWorkingDirectory ? { byWorkingDirectory: true as const } : {}),
  };
}

/** The report of a sweep, cut and capped here, once: no uncut command line is ever stored. */
export function buildReport(killed: readonly Leftover[], running: readonly Leftover[]): LeftoverReport | undefined {
  if (killed.length === 0 && running.length === 0) return undefined;
  const killedMore = killed.length - REPORT_ENTRIES;
  const runningMore = running.length - REPORT_ENTRIES;
  return {
    killed: killed.slice(0, REPORT_ENTRIES).map(entryOf),
    ...(killedMore > 0 ? { killedMore } : {}),
    running: running.slice(0, REPORT_ENTRIES).map(entryOf),
    ...(runningMore > 0 ? { runningMore } : {}),
  };
}

// ---- the readers of the machine ---------------------------------------------------------------------------

const PLAIN_ROW = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d{1,2}:\d\d:\d\d\s+\d{4})\s+(.*)$/;

/** Parse the rows of `ps -o pid=,ppid=,stat=,rss=,lstart=,command=`. A row that does not fit is dropped. */
export function parsePlainRows(text: string): Omit<ProcessInfo, 'environment'>[] {
  const rows: Omit<ProcessInfo, 'environment'>[] = [];
  for (const line of text.split('\n')) {
    const m = PLAIN_ROW.exec(line);
    if (m === null) continue;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), state: m[3]!, rssKb: Number(m[4]), startTime: m[5]!.replace(/\s+/g, ' '), command: m[6]!.trimEnd() });
  }
  return rows;
}

/**
 * Pair a plain listing with the `ps -E` listing of the same processes. `ps -E` prints the environment of a
 * process as a suffix of its command line, so a row that extends its plain row by a space and more holds the
 * environment, split on spaces. A row that does not extend its plain row, or is missing, is unreadable.
 */
export function pairWithEnvironment(plain: Omit<ProcessInfo, 'environment'>[], extended: ReadonlyMap<number, string>): ProcessInfo[] {
  return plain.map((row) => {
    const full = extended.get(row.pid);
    const environment = full !== undefined && full.length > row.command.length && full.startsWith(`${row.command} `) ? full.slice(row.command.length + 1).split(' ').filter(Boolean) : null;
    return { ...row, environment };
  });
}

/** The extended rows of `ps -E -o pid=,command=` by PID. */
export function parseExtendedRows(text: string): Map<number, string> {
  const rows = new Map<number, string>();
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m !== null) rows.set(Number(m[1]), m[2]!.trimEnd());
  }
  return rows;
}

/** The names of the working directories in `lsof -Fpn` output, by PID. */
export function parseLsof(text: string): Map<number, string> {
  const dirs = new Map<number, string>();
  let pid: number | undefined;
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid !== undefined) dirs.set(pid, line.slice(1));
  }
  return dirs;
}

/** The longest a `ps` or `lsof` call may take. A hung one, such as `lsof` on a stale mount, must not hold a run open. */
const COMMAND_TIMEOUT_MS = 10_000;

/**
 * Output of a command that may exit 1 with a partial listing, as `lsof` does for a PID it cannot read. It runs in
 * the C locale, so the start time of a process is always printed in the form `PLAIN_ROW` reads, and it is killed
 * when it outlasts `timeoutMs`.
 */
async function outputOf(program: string, args: string[], timeoutMs: number): Promise<string> {
  try {
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    return (await run(program, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env, timeout: timeoutMs, killSignal: 'SIGKILL' })).stdout;
  } catch (err) {
    const failed = err as { stdout?: unknown; code?: unknown };
    if (failed.code === 1 && typeof failed.stdout === 'string') return failed.stdout;
    throw err;
  }
}

const PLAIN_COLUMNS = 'pid=,ppid=,stat=,rss=,lstart=,command=';

function uid(): string {
  return String(process.getuid?.() ?? '');
}

/** The inspector of the running machine: `ps`, `lsof` and `/proc`. Throws on a platform it does not read. */
export class SystemProcesses implements ProcessInspector {
  constructor(private readonly commandTimeoutMs: number = COMMAND_TIMEOUT_MS) {}

  async list(): Promise<ProcessInfo[]> {
    if (!supportedPlatform()) throw new Error(`leftover processes are not looked for on ${process.platform}`);
    const plainText = outputOf('ps', ['-ww', '-u', uid(), '-o', PLAIN_COLUMNS], this.commandTimeoutMs);
    const plain = parsePlainRows(await plainText);
    if (plain.length === 0) throw new Error('ps printed no process row that could be read');
    if (process.platform === 'linux') {
      return plain.map((row) => ({ ...row, environment: readProcEnvironment(row.pid) }));
    }
    const extendedText = outputOf('ps', ['-E', '-ww', '-u', uid(), '-o', 'pid=,command='], this.commandTimeoutMs);
    return pairWithEnvironment(plain, parseExtendedRows(await extendedText));
  }

  async workingDirectories(pids: readonly number[]): Promise<Map<number, string>> {
    if (process.platform === 'linux') {
      const dirs = new Map<number, string>();
      for (const pid of pids) {
        try {
          dirs.set(pid, readlinkSync(`/proc/${pid}/cwd`));
        } catch {
          // Not readable: it stays unattributed.
        }
      }
      return dirs;
    }
    return pids.length === 0 ? new Map() : parseLsof(await outputOf('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')], this.commandTimeoutMs));
  }

  async probe(pid: number): Promise<{ state: string; startTime: string } | null> {
    try {
      const rows = parsePlainRows(await outputOf('ps', ['-ww', '-p', String(pid), '-o', PLAIN_COLUMNS], this.commandTimeoutMs));
      const row = rows.find((r) => r.pid === pid);
      return row === undefined ? null : { state: row.state, startTime: row.startTime };
    } catch {
      // ps exits 1 when no process matches.
      return null;
    }
  }

  signal(pid: number, signal: NodeJS.Signals): void {
    process.kill(pid, signal);
  }
}

function readProcEnvironment(pid: number): string[] | null {
  try {
    return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter(Boolean);
  } catch {
    return null;
  }
}
