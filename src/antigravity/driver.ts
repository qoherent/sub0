// @sigil implements design/antigravity-driver.sigil AntigravityDriver
//
// Starts a headless `agy` CLI child turn using `--output-format stream-json` and `--print=<prompt>`,
// persists the captured conversation ID under `<driverFilesFolder>/agy-session.json` for `--resume`,
// shares the SUBZERO_* identity and SUBZERO_RUN_TASK contract with PiDriver, and cleans up leftover
// child processes on cancel/timeout/settlement.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { identityOf, realPathOf } from '../core/identity.js';
import {
  SessionMissingError,
  unavailableUsage,
  type ChildDriver,
  type ChildOutcome,
  type ChildPort,
  type ChildRun,
  type ChildRunRequest,
  type DomainEvent,
  type FailureKind,
  type LaunchSpec,
  type LeftoverReport,
  type StarterTools,
} from '../core/types.js';
import { LEFTOVER_GRACE_MS, SystemProcesses, buildReport, findLeftovers, killLeftovers, type ProcessInspector } from '../pi/leftovers.js';
import { agyArgs, agyEnvNames, agyEnvironment, parseAgyHostOptions } from './launch.js';
import { agyCommandOf, checkAgyModel, checkAgyPrerequisites, listAgyModels } from './models.js';
import { AgyStreamParser } from './stream-json.js';

/** The host name under which an entry point registers AntigravityDriver with Kernel. */
export const ANTIGRAVITY_HOST = 'antigravity';

const SESSION_FILE = 'agy-session.json';
const STDERR_TAIL_LIMIT = 4000;
const KILL_WAIT_MS = 2000;
const MAX_TIMER_MS = 2_147_483_647;
const AUTH_ERROR = /(not (logged|signed) in|unauthenticated|agy login|unauthorized)/i;

export interface AntigravityDriverOptions {
  agyCommand?: string[];
  env?: NodeJS.ProcessEnv;
  killWaitMs?: number;
  listTimeoutMs?: number;
  checkTimeoutMs?: number;
  leftoverGraceMs?: number;
  processes?: ProcessInspector;
  log?: (message: string) => void;
}

function readConversationId(driverFilesFolder: string): string | undefined {
  const file = path.join(driverFilesFolder, SESSION_FILE);
  if (!existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { conversationId?: unknown };
    return typeof parsed.conversationId === 'string' && parsed.conversationId.length > 0 ? parsed.conversationId : undefined;
  } catch {
    return undefined;
  }
}

function writeConversationId(driverFilesFolder: string, conversationId: string): void {
  mkdirSync(driverFilesFolder, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(driverFilesFolder, SESSION_FILE), `${JSON.stringify({ conversationId })}\n`, { mode: 0o600 });
}

class AgyChildRun implements ChildRun {
  readonly outcome: Promise<ChildOutcome>;
  private resolveOutcome!: (outcome: ChildOutcome) => void;
  private child: ChildProcess | undefined;
  private settled = false;
  private closing = false;
  private cancelled = false;
  private timedOutKind: 'timeout' | 'idle_timeout' | undefined;
  private wallTimer: NodeJS.Timeout | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private killTimer: NodeJS.Timeout | undefined;
  private stderrTail = '';
  private readonly outDecoder = new StringDecoder('utf8');
  private readonly errDecoder = new StringDecoder('utf8');
  private lastEventAt = new Date().toISOString();
  private lastLiveEmitMs = 0;
  private activeTool: { tool: string; startedAt: string } | undefined;
  private readonly parser = new AgyStreamParser();
  private readonly startedAt = Date.now();
  private readonly cwd: string;

  constructor(
    private readonly request: ChildRunRequest,
    private readonly prompt: string,
    private readonly conversationId: string | undefined,
    private readonly options: AntigravityDriverOptions,
    private readonly onEvent: (event: DomainEvent) => void,
    private readonly onDone: () => void,
  ) {
    this.cwd = request.workingDirectory ?? request.projectRoot;
    this.outcome = new Promise<ChildOutcome>((resolve) => {
      this.resolveOutcome = resolve;
    });
    this.launch();
  }

  private clearTimers(): void {
    if (this.wallTimer) { clearTimeout(this.wallTimer); this.wallTimer = undefined; }
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = undefined; }
    if (this.killTimer) { clearTimeout(this.killTimer); this.killTimer = undefined; }
  }

  private resetIdleTimer(): void {
    const secs = this.request.agent.idleTimeout;
    if (secs === undefined || this.settled) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const ms = Math.min(Math.max(1, Math.round(secs * 1000)), MAX_TIMER_MS);
    this.idleTimer = setTimeout(() => {
      if (this.settled) return;
      this.timedOutKind = 'idle_timeout';
      this.stopProcess();
    }, ms);
    this.idleTimer.unref();
  }

  private startWallTimer(): void {
    const secs = this.request.agent.timeout;
    if (secs === undefined) return;
    const ms = Math.min(Math.max(1, Math.round(secs * 1000)), MAX_TIMER_MS);
    this.wallTimer = setTimeout(() => {
      if (this.settled) return;
      this.timedOutKind = 'timeout';
      this.stopProcess();
    }, ms);
    this.wallTimer.unref();
  }

  private signalProcess(signal: NodeJS.Signals): void {
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    if (child.pid !== undefined && process.platform !== 'win32') {
      try { process.kill(-child.pid, signal); return; } catch { /* Fall back to direct child signal. */ }
    }
    try { child.kill(signal); } catch { /* Already exited. */ }
  }

  private stopProcess(): void {
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    this.signalProcess('SIGTERM');
    if (!this.killTimer) {
      this.killTimer = setTimeout(() => {
        if (child.exitCode === null) this.signalProcess('SIGKILL');
      }, this.options.killWaitMs ?? KILL_WAIT_MS);
      this.killTimer.unref();
    }
  }

  cancel(): void {
    if (this.settled || this.closing || this.cancelled) return;
    this.cancelled = true;
    this.stopProcess();
  }

  killImmediate(): void {
    if (this.settled) return;
    this.cancelled = true;
    this.clearTimers();
    this.signalProcess('SIGKILL');
  }

  private emitLive(force = false): void {
    const now = Date.now();
    if (!force && now - this.lastLiveEmitMs < 5000) return;
    this.lastLiveEmitMs = now;
    const summary = this.parser.summary();
    this.onEvent({
      kind: 'live_status',
      status: {
        piTurns: summary.turns ?? 1,
        ...(this.activeTool !== undefined ? { activeTool: this.activeTool } : {}),
        lastEventAt: this.lastEventAt,
        tokens: summary.usage.totalTokens,
        contextPercent: summary.usage.contextPercent,
        updatedAt: new Date(now).toISOString(),
      },
    });
  }

  private appendStderr(text: string): void {
    this.stderrTail += text;
    if (this.stderrTail.length > STDERR_TAIL_LIMIT) {
      this.stderrTail = this.stderrTail.slice(-STDERR_TAIL_LIMIT);
    }
  }

  private launch(): void {
    const parsedOpts = parseAgyHostOptions(this.request.childHostOptions);
    if ('error' in parsedOpts) {
      this.finish({
        status: 'failed',
        failureKind: 'error',
        message: parsedOpts.error,
        lastAssistantText: null,
        usage: unavailableUsage('run failed before agy started'),
      });
      return;
    }

    const command = agyCommandOf(this.options.agyCommand);
    const [bin, ...lead] = command;
    const args = agyArgs({
      agent: this.request.agent,
      prompt: this.prompt,
      workingDirectory: this.cwd,
      hostConfig: parsedOpts.config,
      ...(this.conversationId !== undefined ? { conversationId: this.conversationId } : {}),
    });

    const launchSpec: LaunchSpec = {
      command: [bin!, ...lead, ...args.map((a) => (a.startsWith('--print=') ? '--print=<prompt>' : a))],
      envNames: agyEnvNames(),
      cwd: this.cwd,
      version: { unavailable: 'not cached' },
      skillFolders: [],
      thinkingLevel: this.request.agent.thinking,
    };
    this.onEvent({ kind: 'run_started', launchSpec });

    const env = agyEnvironment(this.options.env ?? process.env, {
      identity: identityOf(this.request.agent, this.request.taskId, this.request.projectRoot),
      runTask: this.request.taskId,
    });

    let child: ChildProcess;
    try {
      child = spawn(bin!, [...lead, ...args], {
        cwd: this.cwd,
        env,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const msg = code === 'ENOENT'
        ? 'agy CLI is not installed or not on PATH. Install it and sign in with `agy login`.'
        : (err as Error).message;
      this.finish({
        status: 'failed',
        failureKind: 'crashed',
        message: msg,
        lastAssistantText: null,
        usage: unavailableUsage('agy failed to spawn'),
      });
      return;
    }

    this.child = child;
    this.startWallTimer();
    this.resetIdleTimer();

    child.stdout?.on('data', (chunk) => {
      this.resetIdleTimer();
      this.lastEventAt = new Date().toISOString();
      const text = typeof chunk === 'string' ? chunk : this.outDecoder.write(chunk);
      const events = this.parser.push(text);
      let sawPrompt = false;
      for (const event of events) {
        if (event.kind === 'prompt_sent') sawPrompt = true;
        if (event.kind === 'tool_activity') {
          this.activeTool = event.phase === 'start' ? { tool: event.tool, startedAt: this.lastEventAt } : undefined;
        }
        this.onEvent(event);
      }
      this.emitLive(sawPrompt);
    });
    child.stderr?.on('data', (chunk) => {
      this.resetIdleTimer();
      this.lastEventAt = new Date().toISOString();
      const text = typeof chunk === 'string' ? chunk : this.errDecoder.write(chunk);
      this.appendStderr(text);
    });
    child.on('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      const msg = code === 'ENOENT'
        ? 'agy CLI is not installed or not on PATH. Install it and sign in with `agy login`.'
        : err.message;
      this.finish({
        status: 'failed',
        failureKind: 'crashed',
        message: msg,
        lastAssistantText: null,
        usage: unavailableUsage('agy failed to launch'),
      });
    });
    child.on('close', (code, signal) => {
      void this.onClose(code, signal);
    });
  }

  private async onClose(code: number | null, signal: string | null): Promise<void> {
    if (this.settled || this.closing) return;
    this.closing = true;
    this.clearTimers();
    this.parser.push(this.outDecoder.end());
    this.appendStderr(this.errDecoder.end());
    for (const event of this.parser.flush()) this.onEvent(event);
    this.onEvent({ kind: 'run_exited', code, signal });
    if (this.stderrTail.trim()) this.onEvent({ kind: 'stderr_tail', text: this.stderrTail.trim() });

    const summary = this.parser.summary();
    if (summary.conversationId !== undefined) {
      try {
        writeConversationId(this.request.driverFilesFolder, summary.conversationId);
      } catch (err) {
        this.options.log?.(`subzero: could not persist agy conversation id: ${(err as Error).message}`);
      }
    }

    const cancelled = this.cancelled;
    const timedOutKind = this.timedOutKind;
    const stopped = cancelled || timedOutKind !== undefined;
    let leftovers: LeftoverReport | undefined;
    try {
      const inspector = this.options.processes ?? new SystemProcesses();
      const wd = this.request.workingDirectory;
      const worktree = wd !== undefined && path.resolve(wd) !== path.resolve(this.request.projectRoot)
        ? realPathOf(wd)
        : undefined;
      const query = {
        taskId: this.request.taskId,
        excludePids: this.child?.pid !== undefined ? [this.child.pid] : [],
        ...(worktree !== undefined ? { worktree } : {}),
      };
      const found = await findLeftovers(inspector, query);
      if (stopped && found.length > 0) {
        const res = await killLeftovers(
          inspector,
          found,
          this.options.leftoverGraceMs ?? LEFTOVER_GRACE_MS,
          () => findLeftovers(inspector, query),
        );
        leftovers = buildReport(res.killed, res.running);
      } else if (found.length > 0) {
        leftovers = buildReport([], found);
      }
    } catch {
      // Leftover sweep failures never mask the turn's actual outcome.
    }

    if (cancelled) {
      this.finish({
        status: 'cancelled',
        lastAssistantText: summary.response,
        usage: summary.usage,
        ...(leftovers ? { leftovers } : {}),
      });
      return;
    }

    if (timedOutKind !== undefined) {
      const secs = timedOutKind === 'timeout' ? this.request.agent.timeout : this.request.agent.idleTimeout;
      this.finish({
        status: 'failed',
        failureKind: timedOutKind,
        message: `${timedOutKind} after ${secs}s`,
        lastAssistantText: summary.response,
        usage: summary.usage,
        ...(leftovers ? { leftovers } : {}),
      });
      return;
    }

    if (
      code === 0 &&
      summary.errorMessage === undefined &&
      (summary.status === 'SUCCESS' || (summary.status === undefined && summary.response !== null))
    ) {
      this.finish({
        status: 'completed',
        lastAssistantText: summary.response,
        usage: summary.usage,
        ...(leftovers ? { leftovers } : {}),
      });
      return;
    }

    const rawDetail = (summary.errorMessage || this.stderrTail || `agy exited with code ${code}`).trim();
    const authHint = AUTH_ERROR.test(rawDetail) && !/agy login/i.test(rawDetail) ? ' Run `agy login` to authenticate.' : '';
    const failureKind: FailureKind = summary.status && summary.status !== 'SUCCESS' ? 'error' : 'crashed';
    this.finish({
      status: 'failed',
      failureKind,
      message: `${rawDetail}${authHint}`.slice(0, 300),
      lastAssistantText: summary.response,
      usage: summary.usage,
      ...(leftovers ? { leftovers } : {}),
    });
  }

  private finish(outcome: ChildOutcome): void {
    if (this.settled) return;
    this.settled = true;
    this.clearTimers();
    this.onDone();
    this.resolveOutcome(outcome);
  }
}

export class AntigravityDriver implements ChildDriver {
  private readonly live = new Set<AgyChildRun>();

  readonly port: ChildPort = {
    start: (request, onEvent) => this.start(request, onEvent),
    resume: (request, message, onEvent) => this.resume(request, message, onEvent),
    steers: false,
  };

  constructor(private readonly options: AntigravityDriverOptions = {}) {}

  starterTools(): StarterTools {
    return {
      general: ['read', 'edit', 'write', 'bash'],
      fallback: ['read', 'grep', 'find', 'ls'],
    };
  }

  prerequisites = (): string | undefined => {
    return checkAgyPrerequisites(agyCommandOf(this.options.agyCommand), this.options.env ?? process.env);
  };

  listModels = async () => {
    return await listAgyModels(
      agyCommandOf(this.options.agyCommand),
      this.options.env ?? process.env,
      this.options.listTimeoutMs,
    );
  };

  checkModel = async (request: Parameters<NonNullable<ChildDriver['checkModel']>>[0]) => {
    return await checkAgyModel(
      agyCommandOf(this.options.agyCommand),
      request,
      this.options.env ?? process.env,
      this.options.checkTimeoutMs,
    );
  };

  private track(run: AgyChildRun): ChildRun {
    this.live.add(run);
    void run.outcome.finally(() => this.live.delete(run));
    return run;
  }

  private start(request: ChildRunRequest, onEvent: (event: DomainEvent) => void): ChildRun {
    return this.track(new AgyChildRun(request, request.brief, undefined, this.options, onEvent, () => {}));
  }

  private resume(request: ChildRunRequest, message: string, onEvent: (event: DomainEvent) => void): ChildRun {
    const conversationId = readConversationId(request.driverFilesFolder);
    if (conversationId === undefined) throw new SessionMissingError(request.taskId);
    return this.track(new AgyChildRun(request, message, conversationId, this.options, onEvent, () => {}));
  }

  killAll(): void {
    for (const run of this.live) run.killImmediate();
  }
}
