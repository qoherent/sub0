// @sigil implements design/task-core.sigil TaskCore
//
// Runs each task on one child through the child port and keeps it in the task
// record. A task is a list of turns; each turn is one input (the brief or a
// follow-up message) with its own child run and its own result. TaskCore imports
// no child driver: its caller hands it the port of the host of the agent
// definition, and TaskCore hands the port the project root, the sessions folder
// and the driver-files folder of the task on each start.
import type { AgentDefinition, Workspace } from '../config/agent-config.js';
import type { StopReason, TaskRecordWriter, TurnFile } from '../store/task-store.js';
import { newTaskId } from './ids.js';
import {
  ENDED_STATES,
  SessionMissingError,
  type CapturedWorkspace,
  type ChildHostOptionsSource,
  type ChildOutcome,
  type ChildPort,
  type ChildRun,
  type ChildRunRequest,
  type ChildRunState,
  type DeliveryOutcome,
  type DomainEvent,
  type PreparedWorkspace,
  type Result,
  type SteerAnswer,
  type TaskMeta,
  type WorkspaceFacts,
  type WorkspacePort,
  type WorkspaceBase,
  type WorkspaceRecord,
  unavailableUsage,
} from './types.js';

export interface TaskRequest {
  agent: AgentDefinition;
  brief: string;
  /** The child port of the host of the agent definition. */
  port: ChildPort;
  /** Asked at each run start for the global file's options for the child host of the agent definition, which go to the child port. */
  childHostOptionsSource?: ChildHostOptionsSource;
  parentSessionId?: string;
  /** The model tier the task was delegated at; kept in the task record. */
  tier?: string;
  /** Where the child works; absent means shared. Kept in the task record. */
  workspace?: Workspace;
  /** Where a worktree task starts: the ref to show and the commit it resolved to; kept in the task record for every turn. */
  base?: WorkspaceBase;
  /** Caller metadata; kept in the task record and never given to the child port. */
  meta?: TaskMeta;
}

export interface TaskCoreOptions {
  projectRoot: string;
  store: TaskRecordWriter;
  /** The workspace port of this process, which a worktree task needs before each child run. */
  workspace?: WorkspacePort;
  warn?: (message: string) => void;
  /**
   * Called for a turn that TaskCore opens on its own, for follow-up messages a run left unread or
   * held; the caller admits it to its queue and releases it. Absent, TaskCore releases it at once.
   */
  onTurnOpened?: (task: Task, turn: Turn) => void;
}

/** What a follow-up message became. */
export interface FollowUpReply {
  outcome: DeliveryOutcome;
  /** The turn the message opened, which its caller releases; set for the outcome new turn. */
  turn?: Turn;
  /** How many messages of an abandoned turn were replayed ahead of this one. */
  replayed?: number;
  /** Another process claimed the turn first, so nothing was written and the caller may read the record again. */
  taken?: true;
  /** The caller refused to open a turn, with its reason, so nothing was written. */
  refused?: string;
}

type Listener<T> = (value: T) => void;

/** How the child run of a turn is told what to do first. */
type Prompt = { kind: 'brief' } | { kind: 'resume'; message: string };

/** How long a settling run waits for steering messages still in flight before it is built into a result. */
const STEER_DRAIN_MS = 1000;

/** The state a settled run ends in, by the status of its result. */
function stateOfResult(result: Result): ChildRunState {
  return result.status === 'failed' ? 'Failed' : result.status === 'cancelled' ? 'Cancelled' : 'Settled';
}

/** One turn of a task: one input, one child run, one result. */
export class Turn {
  readonly result: Promise<Result>;
  /** True for a turn loaded from a record that holds no result: its process died. */
  readonly abandoned: boolean;
  private stateValue: ChildRunState = 'Pending';
  private run: ChildRun | null = null;
  private finalResult: Result | undefined;
  private resolveResult!: (result: Result) => void;
  private readonly eventListeners = new Set<Listener<DomainEvent>>();
  private readonly stateListeners = new Set<Listener<ChildRunState>>();
  private startedMs: number | null = null;
  private startedIso: string | null = null;
  /** Messages held for a run that has not sent its prompt, in the order received. */
  private held: string[] = [];
  /** Messages that a steer answered "settled" for, which open the next turn. */
  private leftover: string[] = [];
  /** Messages that no child received and none will. */
  private undelivered: string[] = [];
  /** A cancel was asked for: a run that still settles cleanly opens no next turn. */
  private cancelRequested = false;
  /** The first failed write of a live status was warned about, and the rest are not. */
  private liveWarned = false;
  /** Held messages handed to turn steering whose answer has not come back yet. */
  private readonly unanswered = new Set<{ message: string }>();
  /** Steering messages are sent one at a time, so a late message never overtakes a held one. */
  private chain: Promise<unknown> = Promise.resolve();
  /** What the workspace port made ready for this turn's child run, once it has. */
  private prepared: PreparedWorkspace | undefined;

  constructor(
    private readonly task: Task,
    readonly number: number,
    readonly enqueuedAt: string,
    private prompt: Prompt,
    held: string[] = [],
    loaded?: { startedAt?: string; result?: Result },
    /** Whether this turn was opened by messages held for the one before it. */
    readonly viaHeld = false,
  ) {
    this.held = [...held];
    this.result = new Promise((resolve) => (this.resolveResult = resolve));
    if (loaded !== undefined) {
      this.abandoned = loaded.result === undefined;
      this.startedIso = loaded.startedAt ?? null;
      if (loaded.result !== undefined) {
        this.finalResult = loaded.result;
        this.resolveResult(loaded.result);
        this.stateValue = stateOfResult(loaded.result);
      } else {
        this.stateValue = 'Cancelled';
      }
    } else {
      this.abandoned = false;
    }
  }

  get state(): ChildRunState {
    return this.stateValue;
  }

  /** When the caller released the child run, or null while it is Pending. Never read from the launch spec. */
  get startedAt(): string | null {
    return this.startedIso;
  }

  /** The result once the child run has ended, or undefined while it runs. */
  get settledResult(): Result | undefined {
    return this.finalResult;
  }

  /** How many state listeners are attached; a settled turn the limiter watched holds none of its own. */
  get stateListenerCount(): number {
    return this.stateListeners.size;
  }

  onEvent(listener: Listener<DomainEvent>): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onStateChange(listener: Listener<ChildRunState>): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private setState(state: ChildRunState): void {
    if (this.stateValue === state) return;
    this.stateValue = state;
    for (const listener of this.stateListeners) listener(state);
  }

  /** Hold a message for this turn until its child run sends its prompt. */
  hold(message: string): void {
    this.held.push(message);
  }

  /** Release a Pending child run: the prompt goes to the child port and the run starts. */
  release(): void {
    if (this.stateValue !== 'Pending') return;
    // The start time is taken at the release, before any listener sees the new state.
    this.startedMs = Date.now();
    this.startedIso = new Date(this.startedMs).toISOString();
    try {
      this.task.core.store.writeStartTime(this.task.taskId, this.startedIso, this.number);
    } catch (err) {
      this.task.core.warn(`could not record the start time of ${this.task.taskId}: ${(err as Error).message}`);
    }
    this.setState('Starting');
    try {
      this.run = this.task.workspaceRecord.kind === 'worktree' ? this.startInWorkspace() : this.startRun();
    } catch (err) {
      this.finish(this.failedResult(`could not start the child run: ${(err as Error).message}`));
      return;
    }
    this.run.outcome.then(
      (outcome) => void this.settle(outcome),
      (err: unknown) => void this.settle(null, this.failedResult(`child driver failed: ${String(err)}`)),
    );
  }

  /**
   * Start the child run of a worktree task: ask the workspace port to prepare the worktree, then start the child
   * port in its working directory. A cancel that arrives while the port prepares aborts the preparation, and the
   * continuation never starts a child for a turn that already has a result.
   */
  private startInWorkspace(): ChildRun {
    const controller = new AbortController();
    let inner: ChildRun | null = null;
    const cancelled = (message?: string): ChildOutcome => ({ lastAssistantText: null, status: 'cancelled', usage: unavailableUsage('the run was cancelled before it started'), ...(message !== undefined ? { message } : {}) });
    const failure = (message: string): ChildOutcome => ({
      lastAssistantText: null,
      status: 'failed',
      failureKind: 'error',
      message,
      usage: unavailableUsage('no child run started'),
    });
    const outcome = (async (): Promise<ChildOutcome> => {
      const port = this.task.core.workspace;
      if (port === undefined) return failure('this process has no workspace support');
      const record = this.task.workspaceRecord;
      const startCommit = record.removed === true || record.discarded === true ? undefined : record.startCommit;
      let prepared: PreparedWorkspace;
      try {
        prepared = await port.prepare(this.task.taskId, {
          ...(startCommit !== undefined ? { startCommit } : {}),
          ...(record.base !== undefined ? { base: record.base.commit } : {}),
          signal: controller.signal,
        });
      } catch (err) {
        if (controller.signal.aborted) {
          const cleanupFailure = err instanceof Error && 'cleanupFailure' in err && typeof err.cleanupFailure === 'string';
          return cancelled(cleanupFailure ? err.message : undefined);
        }
        return failure((err as Error).message);
      }
      this.prepared = prepared;
      // A turn that reuses the worktree finds its record already right, so it writes nothing.
      const kept = this.task.workspaceRecord;
      if (kept.path !== prepared.path || kept.branch !== prepared.branch || kept.startCommit !== prepared.startCommit || kept.removed === true || kept.discarded === true) {
        this.task.recordWorkspace({
          kind: 'worktree',
          path: prepared.path,
          branch: prepared.branch,
          startCommit: prepared.startCommit,
          ...(kept.base !== undefined ? { base: kept.base } : {}),
        });
      }
      if (this.finalResult !== undefined || controller.signal.aborted) return cancelled();
      try {
        inner = this.startRun(prepared.workingDirectory);
      } catch (err) {
        return { ...failure(`could not start the child run: ${(err as Error).message}`), failureKind: 'crashed' };
      }
      return inner.outcome;
    })();
    const steers = this.task.port.steers === true;
    return {
      outcome,
      cancel: () => {
        controller.abort();
        inner?.cancel();
      },
      ...(steers ? { steer: async (message: string): Promise<SteerAnswer> => (inner?.steer !== undefined ? inner.steer(message) : 'stopping') } : {}),
    };
  }

  private startRun(workingDirectory?: string): ChildRun {
    const request = this.task.requestFor(workingDirectory);
    const onEvent = (event: DomainEvent) => this.handleEvent(event);
    const { port } = this.task;
    if (this.prompt.kind === 'resume' && port.resume !== undefined) {
      try {
        return port.resume(request, this.prompt.message, onEvent);
      } catch (err) {
        if (!(err instanceof SessionMissingError)) throw err;
        // The child session is gone: start again with the brief, and hold the message that opened the turn.
        this.held.unshift(this.prompt.message);
        this.prompt = { kind: 'brief' };
        this.markBriefPrompt();
      }
    }
    return port.start(request, onEvent);
  }

  /** The turn file of a turn released with the brief as its prompt says so. */
  private markBriefPrompt(): void {
    try {
      this.task.core.store.writeBriefPrompt(this.task.taskId, this.number);
    } catch (err) {
      this.task.core.warn(`could not record the prompt of ${this.task.taskId}: ${(err as Error).message}`);
    }
  }

  /**
   * Cancel the turn. A Pending run never starts a child and ends with no summary and no session
   * usage; a live run is cancelled through the child port. A reason is kept in the turn file.
   */
  cancel(reason?: StopReason): Promise<Result> {
    if (this.finalResult === undefined) this.cancelRequested = true;
    if (reason !== undefined && this.finalResult === undefined) {
      try {
        this.task.core.store.writeStopReason(this.task.taskId, this.number, reason);
      } catch (err) {
        this.task.core.warn(`could not record why ${this.task.taskId} stopped: ${(err as Error).message}`);
      }
    }
    if (this.stateValue === 'Pending') {
      this.finish(this.baseResult('cancelled'));
    } else if (!ENDED_STATES.has(this.stateValue)) {
      this.run?.cancel();
    }
    return this.result;
  }

  /** Record cancellation when a child did not stop before shutdown's deadline. */
  forceCancel(): void {
    if (this.finalResult === undefined) this.finish(this.baseResult('cancelled'));
  }

  /** Give the live run a steering message, behind any message already on its way. */
  steer(message: string): Promise<SteerAnswer | 'unsupported'> {
    const sent = this.chain.then(() => this.sendSteer(message));
    this.chain = sent.catch(() => undefined);
    return sent;
  }

  private async sendSteer(message: string): Promise<SteerAnswer | 'unsupported'> {
    if (this.run?.steer === undefined) return 'unsupported';
    if (this.finalResult !== undefined) return 'settled';
    try {
      return await this.run.steer(message);
    } catch (err) {
      this.task.core.warn(`could not steer ${this.task.taskId}: ${(err as Error).message}`);
      return 'stopping';
    }
  }

  private handleEvent(event: DomainEvent): void {
    if (this.finalResult !== undefined) return;
    if (event.kind === 'live_status') {
      // A running turn's status lives in its turn file: a five-hour run would add thousands of log lines.
      try {
        this.task.core.store.writeLive(this.task.taskId, this.number, event.status);
      } catch (err) {
        if (!this.liveWarned) this.task.core.warn(`could not record the live status of ${this.task.taskId}: ${(err as Error).message}`);
        this.liveWarned = true;
      }
      for (const listener of this.eventListeners) listener(event);
      return;
    }
    try {
      this.task.core.store.appendEvent(this.task.taskId, event, this.number);
      // The launch spec goes into the task record as it is, unread.
      if (event.kind === 'run_started') this.task.core.store.writeLaunchSpec(this.task.taskId, event.launchSpec);
    } catch (err) {
      this.task.core.warn(`could not record an event of ${this.task.taskId}: ${(err as Error).message}`);
    }
    if (event.kind === 'prompt_sent') {
      this.task.promptEver = true;
      this.setState('Live');
      this.flushHeld();
    }
    for (const listener of this.eventListeners) listener(event);
  }

  /** Hand each held message to turn steering, in the order received. */
  private flushHeld(): void {
    const batch = this.held.splice(0);
    for (const message of batch) {
      const entry = { message };
      this.unanswered.add(entry);
      void this.steer(message).then((answer) => {
        // An answer after the result was built is ignored: the result already counted the message.
        if (!this.unanswered.delete(entry)) return;
        if (answer === 'settled') this.leftover.push(message);
        else if (answer !== 'delivered') this.undelivered.push(message);
        // A delivered message is on record at once; a settled one is, once the next turn holds it.
        else this.recordHandled(message, 'delivered');
      });
    }
  }

  /** Record in the event log that a held message of this turn reached a child or the next turn. */
  private recordHandled(text: string, answer: 'delivered' | 'settled'): void {
    try {
      this.task.core.store.appendEvent(this.task.taskId, { kind: 'held_message_handled', text, answer }, this.number);
    } catch (err) {
      this.task.core.warn(`could not record that a message reached ${this.task.taskId}: ${(err as Error).message}`);
    }
  }

  /** The run ended: let steering messages in flight answer, then build the result. */
  private async settle(outcome: ChildOutcome | null, failed?: Result): Promise<void> {
    let drain: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([this.chain, new Promise((r) => (drain = setTimeout(r, STEER_DRAIN_MS)))]);
    } finally {
      clearTimeout(drain);
    }
    const workspace = await this.captureWorkspace();
    if (failed !== undefined) this.finish(failed, undefined, [], workspace);
    else this.finish(this.buildResult(outcome!), outcome!.sessionFile, outcome!.unreadSteers, workspace);
  }

  /**
   * Ask the workspace port to record what the ended child run left, and turn its answer into the facts of the
   * result. Nothing is asked for a turn that never prepared a worktree or that a forced cancel already ended.
   */
  private async captureWorkspace(): Promise<WorkspaceFacts | undefined> {
    const { prepared } = this;
    const port = this.task.core.workspace;
    if (prepared === undefined || port === undefined || this.finalResult !== undefined) return undefined;
    let captured: CapturedWorkspace;
    try {
      captured = await port.capture(this.task.taskId, prepared.startCommit);
    } catch (err) {
      captured = { changed: true, removed: false, note: `could not capture the worktree: ${(err as Error).message}` };
    }
    const { base } = this.task.workspaceRecord;
    if (captured.removed) this.task.recordWorkspace({ kind: 'worktree', removed: true, ...(base !== undefined ? { base } : {}) });
    return {
      kind: 'worktree',
      path: prepared.path,
      branch: prepared.branch,
      startCommit: prepared.startCommit,
      ...(base !== undefined ? { base: base.ref } : {}),
      ...(captured.commit !== undefined ? { commit: captured.commit } : {}),
      changed: captured.changed,
      ...(prepared.dirtyRoot ? { dirtyRoot: true } : {}),
      ...(captured.removed ? { removed: true } : {}),
      ...(captured.note !== undefined ? { note: captured.note } : {}),
    };
  }

  private baseResult(status: Result['status']): Result {
    return { taskId: this.task.taskId, ...(this.number >= 2 ? { turn: this.number } : {}), agent: this.task.agent.name, status };
  }

  private buildResult(outcome: ChildOutcome): Result {
    const result: Result = {
      ...this.baseResult(outcome.status),
      // The summary is the child's whole last assistant message, never cut.
      summary: outcome.lastAssistantText ?? '',
      usage: outcome.usage,
    };
    if (outcome.status === 'failed') {
      result.failureKind = outcome.failureKind ?? 'error';
    }
    if ((outcome.status === 'failed' || outcome.status === 'cancelled') && outcome.message !== undefined) result.message = outcome.message;
    if (this.startedMs !== null) result.durationMs = Date.now() - this.startedMs;
    if (outcome.leftovers !== undefined) result.leftovers = outcome.leftovers;
    return result;
  }

  private failedResult(message: string): Result {
    return {
      ...this.baseResult('failed'),
      summary: '',
      usage: unavailableUsage('the child driver reported no usage'),
      failureKind: 'crashed',
      message,
    };
  }

  /**
   * The final step: exactly one result per turn, written to the task record. Messages that a run
   * left unread or held open the next turn only after the result is written, so the earlier turn
   * comes first in the record and no two runs of a task are live at once.
   */
  private finish(base: Result, sessionFile?: string, unreadSteers: string[] = [], workspace?: WorkspaceFacts): void {
    if (this.finalResult !== undefined) return;
    const result: Result = workspace !== undefined ? { ...base, workspace } : base;
    const waiting = [...unreadSteers, ...this.leftover, ...this.held];
    // A run that settles cleanly after a cancel was asked for opens no next turn: the cancel wins the race.
    const opens = (result.status === 'completed' || result.status === 'truncated') && !this.cancelRequested;
    // A held message whose steer answer did not come back within the drain counts as not delivered.
    const lost = (opens ? this.undelivered.length : waiting.length + this.undelivered.length) + this.unanswered.size;
    this.unanswered.clear();
    const final: Result = lost > 0 ? { ...result, heldNotDelivered: lost } : result;
    this.finalResult = final;
    this.held = [];
    try {
      this.task.core.store.writeResult(this.task.taskId, final, { ...(sessionFile !== undefined ? { sessionFile } : {}), turn: this.number });
    } catch (err) {
      this.task.core.warn(`could not write the result of ${this.task.taskId}: ${(err as Error).message}`);
    }
    if (opens && waiting.length > 0 && this.task.openFollowOn(waiting)) {
      for (const message of this.leftover) this.recordHandled(message, 'settled');
    }
    this.setState(stateOfResult(final));
    // The state is terminal: handleEvent returns once the result is set, so no listener hears more.
    this.eventListeners.clear();
    this.stateListeners.clear();
    this.resolveResult(final);
  }
}

/** One task: its frozen agent definition, its brief and its turns. */
export class Task {
  readonly taskId: string;
  readonly agent: AgentDefinition;
  readonly createdAt: string;
  /** The turns this process knows of, oldest first; a loaded task holds only its latest. */
  readonly turns: Turn[] = [];
  /** True once any child of the task was sent its prompt, which means the task has a child session. */
  promptEver = false;


  constructor(
    readonly core: TaskCore,
    taskId: string,
    agent: AgentDefinition,
    private readonly brief: string,
    readonly port: ChildPort,
    createdAt: string,
    private readonly childHostOptionsSource?: ChildHostOptionsSource,
    /** Where the task works, as its task record keeps it. */
    public workspaceRecord: WorkspaceRecord = { kind: 'shared' },
    /** The caller metadata of the task, as its task record keeps it. */
    readonly meta?: TaskMeta,
  ) {
    this.taskId = taskId;
    this.agent = agent;
    this.createdAt = createdAt;
  }

  /** Keep the workspace of the task in memory and in its task record. */
  recordWorkspace(update: WorkspaceRecord): void {
    this.workspaceRecord = update;
    try {
      this.core.store.writeWorkspace(this.taskId, update);
    } catch (err) {
      this.core.warn(`could not record the workspace of ${this.taskId}: ${(err as Error).message}`);
    }
  }

  /** The latest turn. */
  get latest(): Turn {
    return this.turns[this.turns.length - 1]!;
  }

  get state(): ChildRunState {
    return this.latest.state;
  }

  /** The enqueue time of the latest turn: when it opened, before any release. */
  get enqueuedAt(): string {
    return this.latest.enqueuedAt;
  }

  get startedAt(): string | null {
    return this.latest.startedAt;
  }

  /** The result of the latest turn once its child run has ended, or undefined while it runs. */
  get settledResult(): Result | undefined {
    return this.latest.settledResult;
  }

  /** The result of the latest turn. */
  get result(): Promise<Result> {
    return this.latest.result;
  }

  /** Listeners attach to the latest turn only; a later turn has its own. */
  onEvent(listener: Listener<DomainEvent>): () => void {
    return this.latest.onEvent(listener);
  }

  onStateChange(listener: Listener<ChildRunState>): () => void {
    return this.latest.onStateChange(listener);
  }

  release(): void {
    this.latest.release();
  }

  cancel(reason?: StopReason): Promise<Result> {
    return this.latest.cancel(reason);
  }

  forceCancel(): void {
    this.latest.forceCancel();
  }

  /** What each start hands the port. The brief is part of it, but a resume prompts with its message. */
  requestFor(workingDirectory?: string): ChildRunRequest {
    const childHostOptions = this.childHostOptionsSource?.() ?? {};
    return {
      taskId: this.taskId,
      agent: this.agent,
      brief: this.brief,
      projectRoot: this.core.projectRoot,
      ...(workingDirectory !== undefined ? { workingDirectory } : {}),
      sessionsFolder: this.core.store.sessionsFolder,
      driverFilesFolder: this.core.store.driverFilesFolder(this.taskId),
      ...(Object.keys(childHostOptions).length > 0 ? { childHostOptions } : {}),
    };
  }

  /**
   * Route a follow-up message by the state of the latest turn: hold it for a run that has not sent
   * its prompt, steer it into a live run, or open a new turn for a turn that ended. `beforeNewTurn`
   * runs each time a new turn is about to be claimed, also for a run that settled while the message
   * was being steered; a reason it returns refuses the turn.
   */
  async followUp(message: string, beforeNewTurn?: () => string | undefined): Promise<FollowUpReply> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const turn = this.latest;
      switch (turn.state) {
        case 'Pending':
        case 'Starting':
          if (this.port.steers !== true) return this.answer(message, 'not_delivered', turn.number);
          turn.hold(message);
          return this.answer(message, 'queued', turn.number);
        case 'Live': {
          const answer = await turn.steer(message);
          if (answer === 'delivered') return this.answer(message, 'steered', turn.number);
          if (answer !== 'settled') return this.answer(message, 'not_delivered', turn.number);
          // It had already settled: wait for its result to be written, then go on as for a settled turn.
          await turn.result;
          continue;
        }
        default: {
          const refused = beforeNewTurn?.();
          if (refused !== undefined) return { ...this.answer(message, 'not_delivered', turn.number), refused };
          return this.openAfter(turn, message);
        }
      }
    }
    return this.answer(message, 'not_delivered', this.latest.number);
  }

  /** Log a follow-up message whole with what became of it. */
  private answer(message: string, outcome: DeliveryOutcome, turn: number, extra: Omit<FollowUpReply, 'outcome'> = {}): FollowUpReply {
    try {
      this.core.store.appendEvent(this.taskId, { kind: 'follow_up_message', text: message, outcome, turn });
    } catch (err) {
      this.core.warn(`could not record a message for ${this.taskId}: ${(err as Error).message}`);
    }
    return { outcome, ...extra };
  }

  /** The messages that an abandoned turn never delivered, in order, when its child never got its prompt. */
  private replayFor(ended: Turn): string[] {
    if (!ended.abandoned) return [];
    const events = this.core.store.readEvents(this.taskId);
    // With no turn file, only the queued follow-ups of the log are left.
    const file = this.core.store.readTurn(this.taskId, ended.number) ?? { turn: ended.number, owner: null, enqueuedAt: ended.enqueuedAt };
    return this.core.store.undeliveredMessages(file, events);
  }

  /** Open the next turn for a message, after a turn that ended. */
  private openAfter(ended: Turn, message: string): FollowUpReply {
    const replayed = this.replayFor(ended);
    const messages = [...replayed, message];
    const resumable = this.promptEver && this.port.resume !== undefined;
    // A task with a child session resumes it; one that never sent its prompt starts again with its brief.
    if (this.promptEver ? !resumable : this.port.steers !== true) return this.answer(message, 'not_delivered', ended.number);
    if (messages.length > 1 && this.port.steers !== true) return this.answer(message, 'not_delivered', ended.number);
    const number = ended.number + 1;
    const enqueuedAt = new Date().toISOString();
    let claimed: boolean;
    try {
      claimed = this.core.store.claimTurn(this.taskId, number, { message, replayed, enqueuedAt, ...(this.promptEver ? {} : { briefPrompt: true as const }) });
    } catch (err) {
      this.core.warn(`could not open turn ${number} of ${this.taskId}: ${(err as Error).message}`);
      return this.answer(message, 'not_delivered', ended.number);
    }
    if (!claimed) return this.answer(message, 'not_delivered', ended.number, { taken: true });
    const turn = this.promptEver
      ? new Turn(this, number, enqueuedAt, { kind: 'resume', message: messages[0]! }, messages.slice(1))
      : new Turn(this, number, enqueuedAt, { kind: 'brief' }, messages);
    this.turns.push(turn);
    return this.answer(message, 'new_turn', number, { turn, ...(replayed.length > 0 ? { replayed: replayed.length } : {}) });
  }

  /** Open the turn for messages a settled run left unread or held; its first message is its prompt. False when no turn opened. */
  openFollowOn(messages: string[]): boolean {
    if (!this.promptEver || this.port.resume === undefined) {
      this.core.warn(`${messages.length} message(s) for ${this.taskId} did not reach the child and cannot be resumed`);
      return false;
    }
    const number = this.latest.number + 1;
    const enqueuedAt = new Date().toISOString();
    let claimed = false;
    try {
      claimed = this.core.store.claimTurn(this.taskId, number, { viaHeld: true, message: messages[0]!, heldMessages: messages.slice(1), enqueuedAt });
    } catch (err) {
      this.core.warn(`could not open turn ${number} of ${this.taskId}: ${(err as Error).message}`);
    }
    if (!claimed) {
      this.core.warn(`another process opened turn ${number} of ${this.taskId} first, so ${messages.length} message(s) were not delivered`);
      return false;
    }
    const turn = new Turn(this, number, enqueuedAt, { kind: 'resume', message: messages[0]! }, messages.slice(1), undefined, true);
    this.turns.push(turn);
    if (this.core.onTurnOpened !== undefined) this.core.onTurnOpened(this, turn);
    else turn.release();
    return true;
  }
}

export class TaskCore {
  readonly projectRoot: string;
  readonly store: TaskRecordWriter;
  readonly workspace: WorkspacePort | undefined;
  readonly warn: (message: string) => void;
  readonly onTurnOpened: TaskCoreOptions['onTurnOpened'];

  constructor(options: TaskCoreOptions) {
    this.projectRoot = options.projectRoot;
    this.store = options.store;
    this.workspace = options.workspace;
    this.warn = options.warn ?? ((m) => process.stderr.write(`subzero: ${m}\n`));
    this.onTurnOpened = options.onTurnOpened;
  }

  /** Record that the stop of a turn was reported to the parent model, so that no front end reports it twice. */
  recordStopReported(taskId: string, turn: number): void {
    this.store.markReported(taskId, turn);
  }

  /**
   * Create a task and write its task record as running. The child run stays Pending
   * until the caller releases it, so the caller can limit how many run at once.
   */
  start(request: TaskRequest): Task {
    if (typeof request.brief !== 'string' || request.brief.trim() === '') {
      throw new Error('a task needs exactly one non-empty brief');
    }
    let taskId = newTaskId();
    while (this.store.exists(taskId)) taskId = newTaskId();

    const agent = structuredClone(request.agent);
    const createdAt = new Date().toISOString();
    const workspaceRecord: WorkspaceRecord = { kind: 'worktree', ...(request.base !== undefined ? { base: { ...request.base } } : {}) };
    this.store.createTaskRecord({
      taskId,
      agent,
      brief: request.brief,
      ...(request.parentSessionId !== undefined ? { parentSessionId: request.parentSessionId } : {}),
      model: agent.model,
      ...(request.tier !== undefined ? { tier: request.tier } : {}),
      ...(request.workspace === 'worktree' ? { workspace: workspaceRecord } : {}),
      ...(request.meta !== undefined ? { meta: request.meta } : {}),
      createdAt,
    });
    try {
      this.store.appendEvent(taskId, { kind: 'brief', text: request.brief }, 1);
    } catch (err) {
      this.warn(`could not record the brief of ${taskId}: ${(err as Error).message}`);
    }
    const task = new Task(
      this,
      taskId,
      agent,
      request.brief,
      request.port,
      createdAt,
      request.childHostOptionsSource,
      request.workspace === 'worktree' ? workspaceRecord : { kind: 'shared' },
      request.meta,
    );
    task.turns.push(new Turn(task, 1, createdAt, { kind: 'brief' }));
    return task;
  }

  /**
   * Load a task that is not live in this process from its task record, with its frozen agent
   * definition and its latest turn. A latest turn with no result counts as ended, because the
   * process that ran it is gone. Null when the record is missing or has no task file.
   */
  load(taskId: string, port: ChildPort, childHostOptionsSource?: ChildHostOptionsSource): Task | null {
    const record = this.store.readTask(taskId);
    if (record === null || record.task === null) return null;
    const task = new Task(this, taskId, record.task.agent, record.task.brief, port, record.createdAt, childHostOptionsSource, record.task.workspace ?? { kind: 'shared' }, record.task.meta);
    task.promptEver = this.store.promptWasSent(taskId);
    const latest: TurnFile | undefined = record.turns.at(-1);
    task.turns.push(
      new Turn(
        task,
        latest?.turn ?? 1,
        latest?.enqueuedAt ?? record.createdAt,
        { kind: 'brief' },
        [],
        { ...(latest?.startedAt !== undefined ? { startedAt: latest.startedAt } : {}), ...(latest?.result !== undefined ? { result: latest.result } : {}) },
      ),
    );
    return task;
  }
}
