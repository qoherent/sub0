// @sigil implements design/delegation-service.sigil DelegationService

import { existsSync } from 'node:fs';
import {
  FALLBACK_AGENT,
  DEFAULT_TIER,
  GENERAL_AGENT,
  loadAgentFile,
  loadGlobalChildHostOptions,
  resolveAgent,
  resolveProjectRoot,
  AgentRequiredError,
  UnknownAgentError,
  UnresolvedRootError,
  type AgentCatalog,
  type AgentDefinition,
  type RootSources,
  type Workspace,
} from '../config/agent-config.js';
import { isTaskId } from '../core/ids.js';
import { Task, TaskCore, type Turn } from '../core/task-core.js';
import { ENDED_STATES, type AttachInvocation, type ChildHostOptionsSource, type ChildRunState, type DomainEvent, type LiveStatus, type Result, type TaskMeta, type WorkspaceBase, type WorkspaceRecord } from '../core/types.js';
import { Worktrees } from '../workspace/worktree.js';
import type { Kernel } from '../kernel/kernel.js';
import { TaskStore, type LoggedEvent, type StopReason, type TaskRecord, type TaskJson, type TaskStoreOptions, type TaskView, type TurnFile } from '../store/task-store.js';
import { cancellationDetails, completionNotice, describeWorkspace, formatResult, formatStatusLine, statusFacts, stopNotice } from './status-text.js';
import { DEFAULT_PRIORITY, priorityRank, type Priority } from './priority.js';
import { settleEvent } from './settle-event.js';

/** The request of a front end. */
export interface Delegation {
  /** The agent entry to run; none runs `general`. */
  agent?: string;
  /** The model tier to run it on, `medium` or `tier:medium`; none runs the agent's own tier or `medium`. */
  tier?: string;
  briefText: string;
  files?: string[];
  expectedOutput?: string;
  /**
   * The size, in characters, the child's final reply should stay under, which the
   * front end knows from how it returns a result; none tells the child no size.
   */
  replyBudgetChars?: number;
  /** Where the child works, which overrides the agent's own setting in either direction; none leaves it to the agent. */
  workspace?: Workspace;
  /**
   * Where a worktree task starts instead of the HEAD of the project root: the id of an earlier task, or any git ref or
   * commit in the project root. It implies a worktree, and the call is refused before any task exists when it cannot be used.
   */
  base?: string;
  /** Orders this task among the waiting tasks of its model; none is `normal`. */
  priority?: Priority;
  /** Caller metadata, already checked by the front end; echoed in every settle report of the task, never given to the child. */
  meta?: TaskMeta;
  /**
   * Names the task for duplicate suppression, already checked by the front end: while a task of the same session started
   * with this key is queued or running, a call with it starts nothing and returns that task. Kept in memory only.
   */
  key?: string;
  parentSessionId?: string;
}

/** The request of a front end to remove the worktree and branch of a task. */
export interface Discard {
  taskId: string;
  /** Without force, unmerged commits and uncommitted changes are refused. */
  force?: boolean;
  /** The conversation of a parent that asks; it reaches only its own tasks. None, as on the command line, reaches any task. */
  parentSessionId?: string;
}

export type DiscardReply = { kind: 'discarded'; taskId: string; steps: string[] } | { kind: 'refused'; taskId: string; reason: string };

export class EmptyBriefError extends Error {
  readonly code = 'empty_brief';
  constructor() {
    super('the brief is empty; write a self-contained brief for the child');
    this.name = 'EmptyBriefError';
  }
}

/** A base that cannot be used: the delegation makes no task. Its message names the field and a well-formed task id, never another caller string. */
export class BaseRefusedError extends Error {
  readonly code = 'base_refused';
  constructor(message: string) {
    super(message);
    this.name = 'BaseRefusedError';
  }
}

export interface DelegateOptions {
  wait: boolean;
  onTask?: (taskId: string) => void;
  onEvent?: (event: DomainEvent) => void;
  onState?: (state: ChildRunState) => void;
  /** Aborting it cancels the task. */
  signal?: AbortSignal;
  /**
   * Aborting it ends the wait and returns the current state, and cancels nothing. The task and
   * its children keep running.
   */
  until?: AbortSignal;
  /** Also wait for turns that messages held for the task open, and return every result. */
  followOn?: boolean;
}

/**
 * Queued is a view derived on each reply from the live task and the task record,
 * never a stored task status: a Pending child run of this process, with its place
 * in this process's queue of its model, or a task of another process that has
 * no start time, with no place.
 */
export interface QueuedStatus {
  taskId: string;
  /** The full model id whose limit holds the task back. */
  model: string;
  /** Counted from 1 among the Pending child runs of the model in this process. */
  place: number;
  /** The time the task was created. */
  enqueuedAt: string;
}

/** One turn's result as a reply gives it, with the turn its held messages opened, when they opened one. */
export interface TurnResult {
  result: Result;
  /** The number of the turn that messages held for this turn opened by themselves. */
  openedTurn?: number;
}

export type DelegateReply = (
  | { kind: 'result'; result: Result; openedTurn?: number; results?: Result[] }
  | { kind: 'started'; taskId: string; startedAt: string }
  | ({ kind: 'queued' } & QueuedStatus)
) & {
  /** Set when the named agent is not configured and the fallback agent ran instead. */
  notice?: string;
  /** False when the task has no parent session id, so it cannot be continued. */
  continuable?: false;
};

/** What `continue` answers: the delivery outcome, and for a new turn its state or result. */
export type ContinueReply =
  | { kind: 'steered' | 'queued'; taskId: string; turn: number }
  | { kind: 'new_turn'; taskId: string; turn: number; replayed?: number; status: DelegateReply }
  /** `status` is the status line of the task, or the first line of its result text; none when the conversation is unknown. */
  | { kind: 'not_delivered'; taskId: string; reason: string; status?: string };

/**
 * A turn that no call opened: held messages or unread steers opened it. The sink hears when it
 * opens, so a front end can keep a wait pending, and again with its result when it settles.
 */
export type TurnNotice = {
  taskId: string;
  turn: number;
  parentSessionId?: string;
} & ({ phase: 'opened' } | { phase: 'settled'; result: Result });

export type NoticeSink = (notice: TurnNotice) => void;

/**
 * What a settle listener hears for every turn of a task that has a parent session id, whatever opened the turn.
 * It comes after the result is written to the task record and the turn is in an end state.
 */
export interface SettleReport {
  taskId: string;
  turn: number;
  agent: string;
  host: string;
  parentSessionId?: string;
  /** ISO 8601 timestamp stamped once when the turn settled. */
  settledAt: string;
  /** The caller metadata of the task, as given; none for a task without any. */
  meta?: TaskMeta;
  result: Result;
}

export type SettleListener = (report: SettleReport) => void;

export type CollectReply =
  | { kind: 'result'; result: Result; openedTurn?: number }
  /** Every uncollected turn, oldest first, then the status of the latest turn when it has not settled. */
  | { kind: 'results'; taskId: string; results: TurnResult[]; then?: CollectReply }
  /** The latest turn's result already reached the parent, so a collect for new results has none. */
  | { kind: 'delivered'; taskId: string; turn: number; status: Result['status'] }
  | { kind: 'running'; taskId: string; startedAt: string; live?: LiveStatus | null }
  | ({ kind: 'queued' } & QueuedStatus)
  | { kind: 'abandoned'; taskId: string; workspace?: string }
  | { kind: 'other_process'; taskId: string; model?: string; enqueuedAt: string; startedAt?: string; live?: LiveStatus | null }
  | { kind: 'not_found'; taskId: string };

/** A task as a listing shows it: its record, and its queue place while it is Pending in this process. */
export interface TaskListing extends TaskView {
  /** The live status of a running task that has started: null when it has reported none, absent for every other row. */
  live?: LiveStatus | null;
  queuePlace?: number;
  model?: string;
  tier?: string;
  /** Where its worktree is, or what became of it; none for a shared task. */
  workspace?: string;
}

export interface DelegationServiceOptions extends RootSources {
  /** The registry the entry point of this process filled with its child drivers. */
  kernel: Kernel;
  store?: TaskStoreOptions;
  warn?: (message: string) => void;
}

interface Connected {
  projectRoot: string;
  store: TaskStore;
  core: TaskCore;
  worktrees: Worktrees;
}

/** Said before the workspace notice when an agent whose own workspace is shared runs in a worktree because of its base. */
const BASE_NEEDS_WORKTREE_NOTICE = 'base needs a worktree, so this task runs in one';

/** What a delegate reply says about a worktree task, which cannot yet know whether the root has uncommitted changes. */
const WORKTREE_NOTICE = 'workspace: worktree; the child starts from the HEAD of the project root without its uncommitted changes';

/**
 * Why a task cannot be attached because its working directory is gone, or undefined when it can. A worktree
 * directory that was removed, deleted or discarded is named, since the command would fail at spawn without a reason.
 */
export function attachDirectoryProblem(taskId: string, workspace: WorkspaceRecord | undefined, cwd: string): string | undefined {
  if (existsSync(cwd)) return undefined;
  if (workspace?.kind === 'worktree') {
    const why = workspace.discarded === true ? 'was discarded' : 'is missing';
    return `the worktree directory of task ${taskId} ${why} (${cwd}); continue the task to create it again`;
  }
  return `the working directory of task ${taskId} is missing (${cwd})`;
}

/** What a reply says about a worktree task that starts from a base: its ref and short commit, or only the commit when the base was a commit. */
function startsFrom(base: WorkspaceBase): string {
  const short = base.commit.slice(0, 7);
  return base.ref === short ? `commit ${short}` : `${base.ref} at commit ${short}`;
}

/** Render the files, the expected output, the reply size and the start of the workspace after the brief text, into one brief. */
export function renderBrief(delegation: Pick<Delegation, 'briefText' | 'files' | 'expectedOutput' | 'replyBudgetChars'>, base?: WorkspaceBase): string {
  let brief = delegation.briefText;
  const files = (delegation.files ?? []).filter((f) => f !== '');
  if (files.length > 0) brief += `\n\n## Files\n\n${files.map((f) => `- ${f}`).join('\n')}`;
  if (delegation.expectedOutput !== undefined && delegation.expectedOutput.trim() !== '') {
    brief += `\n\n## Expected output\n\n${delegation.expectedOutput}`;
  }
  if (delegation.replyBudgetChars !== undefined) {
    const size = delegation.replyBudgetChars.toLocaleString('en-US');
    brief += `\n\n## Reply size\n\nKeep your final reply under ${size} characters. It is returned to the parent whole, never cut.`;
  }
  if (base !== undefined) brief += `\n\n## Workspace\n\nWorkspace starts from ${startsFrom(base)}`;
  return brief;
}

/** What two delegations share when they ask for the same work: the agent, its model, the workspace kind, the base commit and the rendered brief. */
function delegationIdentity(agent: Pick<AgentDefinition, 'name' | 'model'>, workspace: string, baseCommit: string | undefined, brief: string): string {
  return JSON.stringify([agent.name, agent.model, workspace, baseCommit ?? null, brief]);
}

/** What a call that matched an active task is told: nothing started, which task answers, and how to replace it. */
function duplicateNotice(task: Task, key: string | undefined): string {
  const state = task.startedAt === null ? 'queued' : 'running';
  const how = key !== undefined ? `matched on key "${key}"` : 'matched as an identical call';
  return `no new task started: ${task.taskId} is already ${state} (${how}); this call's brief, files, priority and meta were not used; cancel ${task.taskId} first to replace it`;
}

/**
 * Keeps a child run Pending while its model has reached its parallel limit, and releases the waiting runs
 * of a model highest priority first, and in the order they queued among equal priorities. The unit is a
 * turn, so a continued task queues like a new one. A running child is never stopped for a waiting one.
 * Counts only the Starting and Live runs of this process; nothing is locked or signalled across processes.
 */
export class ModelLimiter {
  private readonly active = new Map<string, number>();
  private readonly queues = new Map<string, Turn[]>();
  private readonly limits = new Map<string, number | null>();
  private readonly models = new Map<Turn, string>();
  private readonly ranks = new Map<Turn, number>();

  admit(turn: Turn, model: string, limit: number | null, priority: Priority = DEFAULT_PRIORITY): void {
    this.limits.set(model, limit);
    const queue = this.queues.get(model) ?? [];
    this.queues.set(model, queue);
    // Behind every waiting turn of the same or a higher rank, ahead of the first of a lower one.
    const rank = priorityRank(priority);
    this.ranks.set(turn, rank);
    const ahead = queue.findIndex((waiting) => (this.ranks.get(waiting) ?? 0) < rank);
    if (ahead < 0) queue.push(turn);
    else queue.splice(ahead, 0, turn);
    this.models.set(turn, model);
    // A cancelled Pending run leaves the queue and never starts; the watcher goes once the run leaves Pending.
    const stop = turn.onStateChange((state) => {
      if (state === 'Pending') return;
      stop();
      if (state === 'Cancelled' && queue.includes(turn)) {
        queue.splice(queue.indexOf(turn), 1);
        this.models.delete(turn);
        this.ranks.delete(turn);
      }
    });
    this.drain(model);
  }

  /** The queue place of a Pending turn among the Pending runs of its model, from 1; null when it is not queued here. */
  place(turn: Turn): number | null {
    if (turn.state !== 'Pending') return null;
    const pending = (this.queues.get(this.models.get(turn) ?? '') ?? []).filter((t) => t.state === 'Pending');
    const index = pending.indexOf(turn);
    return index < 0 ? null : index + 1;
  }

  activeCount(model: string): number {
    return this.active.get(model) ?? 0;
  }

  private drain(model: string): void {
    const queue = this.queues.get(model)!;
    const limit = this.limits.get(model) ?? null;
    while (queue.length > 0 && (limit === null || this.activeCount(model) < limit)) {
      const turn = queue.shift()!;
      this.ranks.delete(turn);
      if (turn.state !== 'Pending') continue;
      this.active.set(model, this.activeCount(model) + 1);
      let counted = true;
      // Whatever way the run ends, it stops being counted at once.
      const stop = turn.onStateChange((state) => {
        if (counted && ENDED_STATES.has(state)) {
          counted = false;
          stop();
          this.models.delete(turn);
          this.active.set(model, this.activeCount(model) - 1);
          this.drain(model);
        }
      });
      turn.release();
    }
  }
}

/** A request to continue a task: the message goes to the task of the conversation that made it. */
export interface Continuation {
  taskId: string;
  message: string;
  /** Orders the new turn this continuation opens among the waiting turns of its model; none is `normal`. */
  priority?: Priority;
  parentSessionId?: string;
}

export interface ContinueOptions {
  /** Wait for the result of a new turn this call opens; steered and queued replies never wait. */
  wait: boolean;
  signal?: AbortSignal;
  until?: AbortSignal;
  followOn?: boolean;
  onEvent?: (event: DomainEvent) => void;
  onState?: (state: ChildRunState) => void;
}

/** What the serialized step of a continuation decided: its reply, and the new turn to wait on once the chain is released. */
interface ContinueStep {
  reply: ContinueReply;
  waitOn?: { task: Task; turn: Turn };
}

/** Marks an in-flight continuation so a session cancel can stop it before its turn starts. */
interface Opening {
  cancelled: boolean;
}

const UNTIL = Symbol('until');

/** Resolves to UNTIL when the signal aborts, and never otherwise. */
function untilPromise(until: AbortSignal | undefined): Promise<typeof UNTIL> {
  if (until === undefined) return new Promise(() => {});
  if (until.aborted) return Promise.resolve(UNTIL);
  return new Promise((resolve) => until.addEventListener('abort', () => resolve(UNTIL), { once: true }));
}

export class DelegationService {
  private connected: Connected | null = null;
  private starting: Promise<Connected> | null = null;
  private readonly registry = new Map<string, Task>();
  private readonly taskSessions = new Map<string, string>();
  private readonly sessions = new Map<string, Set<string>>();
  /** What each task this process started was matched on, in start order; it leaves with the task. */
  private readonly matchData = new WeakMap<Task, { key?: string; identity: string; order: number }>();
  private startedCount = 0;
  private readonly opening = new Map<string, Set<Opening>>();
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly sinks = new Set<NoticeSink>();
  private readonly settleListeners = new Set<SettleListener>();
  private readonly limiter = new ModelLimiter();
  /** The priority each task last queued a turn at, so a turn that held messages open queues at it too. */
  private readonly taskPriorities = new Map<string, Priority>();
  private readonly warn: (message: string) => void;

  constructor(private readonly options: DelegationServiceOptions) {
    this.warn = options.warn ?? ((m) => process.stderr.write(`subzero: ${m}\n`));
  }

  get projectRoot(): string | undefined {
    return this.connected?.projectRoot;
  }

  /** The hosts the Kernel registry runs a child on, for front ends that hand them to AgentConfig. */
  supportedHosts(): string[] {
    return this.options.kernel.supportedHosts();
  }

  hasLiveSessionTasks(): boolean {
    return [...this.sessions.values()].some((tasks) => tasks.size > 0);
  }

  /** The task store, for front ends that read task records. Requires start(). */
  get store(): TaskStore {
    if (this.connected === null) throw new Error('the delegation service has not started');
    return this.connected.store;
  }

  /**
   * Register the one sink that hears of turns no call opened: a turn that held messages or unread
   * steering messages opened settles there. Returns a function that removes it.
   */
  onNotice(sink: NoticeSink): () => void {
    this.sinks.add(sink);
    return () => this.sinks.delete(sink);
  }

  /**
   * Register a listener that hears the settle report of every turn of a task with a parent session id,
   * for every status, whether or not a call waited for it. Returns a function that removes it.
   */
  onSettle(listener: SettleListener): () => void {
    this.settleListeners.add(listener);
    return () => this.settleListeners.delete(listener);
  }

  /**
   * Resolve the project root and connect. Until a root resolves, every call tries
   * again and throws the unresolved root error; once it resolves it never changes.
   */
  async start(): Promise<void> {
    await this.connect();
  }

  private async connect(): Promise<Connected> {
    if (this.connected !== null) return this.connected;
    if (this.starting === null) {
      this.starting = (async () => {
        const root = await resolveProjectRoot(this.options);
        if (root instanceof UnresolvedRootError) throw root;
        const store = new TaskStore(root, { warn: this.warn, ...this.options.store });
        store.sweep();
        const worktrees = new Worktrees({ projectRoot: root, storeFolder: store.storeFolder });
        const core = new TaskCore({ projectRoot: root, store, workspace: worktrees, warn: this.warn, onTurnOpened: (task, turn) => this.adoptAutoTurn(task, turn) });
        this.connected = { projectRoot: root, store, core, worktrees };
        return this.connected;
      })();
      this.starting.catch(() => (this.starting = null));
    }
    return this.starting;
  }

  /** Remember the task of a conversation, persist its settle record, and notify listeners when a session id is present. */
  private track(task: Task, turn: Turn, parentSessionId: string | undefined): void {
    this.registry.set(task.taskId, task);
    void turn.result.then((result) => {
      const report: SettleReport = {
        taskId: task.taskId,
        turn: turn.number,
        agent: task.agent.name,
        host: task.agent.host,
        ...(parentSessionId !== undefined ? { parentSessionId } : {}),
        settledAt: new Date().toISOString(),
        ...(task.meta !== undefined ? { meta: task.meta } : {}),
        result,
      };
      try {
        this.connected?.store.appendSettle(settleEvent(report));
      } catch (err) {
        this.warn(`could not write settle log: ${(err as Error).message}`);
      }
      if (parentSessionId === undefined) return;
      for (const listener of this.settleListeners) {
        try {
          listener(report);
        } catch (err) {
          this.warn(`a settle listener failed: ${(err as Error).message}`);
        }
      }
    });
    if (parentSessionId === undefined) return;
    this.taskSessions.set(task.taskId, parentSessionId);
    const session = this.sessions.get(parentSessionId) ?? new Set<string>();
    this.sessions.set(parentSessionId, session);
    session.add(task.taskId);
    void turn.result.finally(() => {
      // A newer turn keeps the task live in its session.
      if (task.latest.settledResult === undefined) return;
      session.delete(task.taskId);
      if (session.size === 0 && this.sessions.get(parentSessionId) === session) this.sessions.delete(parentSessionId);
    });
  }

  /** A turn that held messages or unread steers opened: admit it, and report it through the sink once it settles. */
  private adoptAutoTurn(task: Task, turn: Turn): void {
    const parentSessionId = this.taskSessions.get(task.taskId);
    this.track(task, turn, parentSessionId);
    this.limiter.admit(turn, task.agent.model, this.limitFor(task), this.taskPriorities.get(task.taskId) ?? DEFAULT_PRIORITY);
    const base = { taskId: task.taskId, turn: turn.number, ...(parentSessionId !== undefined ? { parentSessionId } : {}) };
    this.tell({ ...base, phase: 'opened' });
    void turn.result.then((result) => this.tell({ ...base, phase: 'settled', result }));
  }

  private tell(notice: TurnNotice): void {
    for (const sink of this.sinks) {
      try {
        sink(notice);
      } catch (err) {
        this.warn(`a notice sink failed: ${(err as Error).message}`);
      }
    }
  }

  /** What each child run of a task starts from: the global file as it is at that moment, never a project file. */
  private childHostOptionsSource(host: string): ChildHostOptionsSource {
    return () => loadGlobalChildHostOptions(host);
  }

  /** The agent file of the project, with the starter agents of the registry's hosts. */
  private loadCatalog(projectRoot: string): AgentCatalog {
    return loadAgentFile(projectRoot, { starterAgents: (host) => this.options.kernel.starterTools(host) });
  }

  /** The limit of the model of a task at its next admission: the agent file's now, else the one it was delegated with. */
  private limitFor(task: Task, loaded?: AgentCatalog): number | null {
    try {
      return (loaded ?? this.loadCatalog(this.connected!.projectRoot)).limits.get(task.agent.model) ?? null;
    } catch {
      return task.agent.parallel;
    }
  }

  /**
   * Turn an agent and a brief into a task. Throws the unresolved root error,
   * EmptyBriefError, the load error, the agent required error, the unknown agent error or the tier error with no task made.
   */
  async delegate(delegation: Delegation, options: DelegateOptions): Promise<DelegateReply> {
    const { projectRoot, core } = await this.connect();
    if (delegation.briefText.trim() === '') throw new EmptyBriefError();
    // The host of the definition comes from its tier; the registry's hosts are the only ones that run.
    const { agent, notice, tier } = this.chooseAgent(projectRoot, delegation);
    const port = this.options.kernel.childPort(agent.host);

    if (delegation.base !== undefined && delegation.workspace === 'shared') {
      throw new BaseRefusedError('base needs a worktree, but the workspace is shared; omit base or use a worktree');
    }
    const base = delegation.base !== undefined ? await this.resolveBase(delegation.base) : undefined;
    const ownWorkspace = delegation.workspace ?? agent.workspace ?? 'shared';
    const workspace = base !== undefined ? 'worktree' : ownWorkspace;
    const brief = renderBrief(delegation, base);
    // From the lookup to the record below nothing is awaited, so two calls made together cannot both miss.
    const identity = delegationIdentity(agent, workspace, base?.commit, brief);
    const existing = this.activeMatch(delegation, identity);
    if (existing !== undefined) {
      // A suppressed call owns nothing: no abort listener, no event or state hook, no queue admission, no onTask.
      const reply = options.wait ? await this.waitTurn(existing, existing.latest, options) : this.liveReply(existing);
      return { ...reply, notice: duplicateNotice(existing, delegation.key) };
    }
    const task = core.start({
      agent,
      port,
      workspace,
      childHostOptionsSource: this.childHostOptionsSource(agent.host),
      tier,
      brief,
      ...(base !== undefined ? { base } : {}),
      ...(delegation.parentSessionId !== undefined ? { parentSessionId: delegation.parentSessionId } : {}),
      ...(delegation.meta !== undefined ? { meta: delegation.meta } : {}),
    });
    const turn = task.latest;
    this.attachTurn(task, turn, options, agent.parallel, delegation.parentSessionId, delegation.priority ?? DEFAULT_PRIORITY);
    this.matchData.set(task, { ...(delegation.key !== undefined ? { key: delegation.key } : {}), identity, order: this.startedCount++ });

    let workspaceNotice: string | undefined;
    if (base !== undefined) workspaceNotice = `workspace: worktree; the child starts from ${startsFrom(base)}, not from the HEAD of the project root`;
    else if (workspace === 'worktree') workspaceNotice = WORKTREE_NOTICE;
    const needsWorktree = base !== undefined && ownWorkspace === 'shared' ? BASE_NEEDS_WORKTREE_NOTICE : undefined;
    const notices = [notice, needsWorktree, workspaceNotice].filter((text): text is string => text !== undefined);
    const flags = {
      ...(notices.length > 0 ? { notice: notices.join('; ') } : {}),
      ...(delegation.parentSessionId === undefined ? { continuable: false as const } : {}),
    };
    const withFlags = <T extends DelegateReply>(reply: T): T => ({ ...reply, ...flags });
    if (!options.wait) return withFlags(this.liveReply(task));
    return withFlags(await this.waitTurn(task, turn, options));
  }

  /**
   * Resolve the base of a delegation to the ref to show and the commit, once and before any task exists, and refuse
   * it with a reason of its own when it cannot be used. A task id, `subzero/<id>` or `refs/heads/subzero/<id>` of a task
   * in this store is checked as that task; any other value is a git ref or commit of the project root, which is not
   * checked against a running task unless git names it as a task branch.
   */
  private async resolveBase(value: string): Promise<WorkspaceBase> {
    const { store, worktrees } = await this.connect();
    store.sweep();
    // A bare task id always counts as a task, so an unknown one is refused by name; a branch name counts only for a task of this store.
    const named = /^(?:refs\/heads\/)?subzero\/(.+)$/.exec(value)?.[1] ?? value;
    let id: string | undefined = isTaskId(named) ? named : undefined;
    let record = id !== undefined ? store.readTask(id) : null;
    if (id === undefined || (record === null && named !== value)) {
      const resolved = await worktrees.resolveBase(value);
      if (resolved === undefined) throw new BaseRefusedError('base names no commit in this project');
      record = resolved.taskId !== undefined ? store.readTask(resolved.taskId) : null;
      if (resolved.taskId === undefined || record === null) return { ref: resolved.ref, commit: resolved.commit };
      id = resolved.taskId;
    }
    if (record === null) throw new BaseRefusedError(`base names task ${id}, which does not exist`);
    const workspace = record.task?.workspace;
    if (workspace?.kind !== 'worktree') throw new BaseRefusedError(`base names task ${id}, which has no worktree and so no branch`);
    if (workspace.discarded === true) throw new BaseRefusedError(`base names task ${id}, whose worktree was discarded`);
    if (record.status === 'running') {
      throw new BaseRefusedError(`base names task ${id}, which has not finished (it is queued or running); wait for it to end, then try again`);
    }
    if (workspace.removed === true || workspace.path === undefined) {
      throw new BaseRefusedError(`base names task ${id}, which made no changes, so it has no branch; omit base`);
    }
    if (record.status === 'abandoned' || record.result?.workspace === undefined || record.result.workspace.note !== undefined) {
      throw new BaseRefusedError(`base names task ${id}, whose work was not fully recorded; continue that task to finish it, or discard it`);
    }
    const branchName = worktrees.branchOf(id);
    const branch = await worktrees.resolveBase(`refs/heads/${branchName}`);
    if (branch === undefined) throw new BaseRefusedError(`base names task ${id}, whose branch is gone`);
    return { ref: branchName, commit: branch.commit };
  }

  /**
   * Put a turn a call opened under the service: track it, hook the call's listeners and abort signal,
   * admit it to the limiter, tell the caller its task id, and report it Pending only when the limiter kept it back.
   */
  private attachTurn(
    task: Task,
    turn: Turn,
    options: Pick<DelegateOptions, 'onEvent' | 'onState' | 'signal' | 'onTask'>,
    limit: number | null,
    parentSessionId: string | undefined,
    priority: Priority,
  ): void {
    this.track(task, turn, parentSessionId);
    this.taskPriorities.set(task.taskId, priority);
    if (options.onEvent) turn.onEvent(options.onEvent);
    if (options.onState) turn.onStateChange(options.onState);
    if (options.signal) this.cancelOnAbort(turn, options.signal);
    this.limiter.admit(turn, task.agent.model, limit, priority);
    options.onTask?.(task.taskId);
    if (turn.state === 'Pending') options.onState?.('Pending');
  }

  /** Aborting the signal cancels the turn, and the listener goes once the turn has a result. */
  private cancelOnAbort(turn: Turn, signal: AbortSignal): void {
    const onAbort = () => void turn.cancel();
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    void turn.result.finally(() => signal.removeEventListener('abort', onAbort));
  }

  /**
   * Wait for the result of a turn, and, when asked, for the turns that messages held for it open.
   * An `until` signal ends the wait with the current state and cancels nothing.
   */
  private async waitTurn(task: Task, first: Turn, options: { until?: AbortSignal; followOn?: boolean }): Promise<DelegateReply> {
    const results: Result[] = [];
    let turn = first;
    for (;;) {
      const outcome = await Promise.race([turn.result, untilPromise(options.until)]);
      if (outcome === UNTIL) {
        // Earlier turns' results are already marked collected, so they go out with this reply; the follow-on turn still running is reported through the front end's wake and notice machinery.
        if (results.length === 0) return this.liveReply(task);
        return { kind: 'result', result: results[results.length - 1]!, ...(results.length > 1 ? { results } : {}) };
      }
      results.push(outcome);
      this.markDelivered(task.taskId, outcome.turn ?? 1);
      const next = task.latest !== turn && options.followOn === true ? task.latest : undefined;
      if (next === undefined) break;
      turn = next;
    }
    const last = results[results.length - 1]!;
    const opened = task.latest !== turn && task.latest.viaHeld ? task.latest.number : undefined;
    return {
      kind: 'result',
      result: last,
      ...(opened !== undefined ? { openedTurn: opened } : {}),
      ...(results.length > 1 ? { results } : {}),
    };
  }

  /**
   * Every path that delivers a result to the parent marks its turn collected. A front end that
   * decides afterwards which results it shows, such as an await reply with a size limit, collects
   * with `mark: false` and marks the turns it showed here.
   */
  markDelivered(taskId: string, turn: number): void {
    try {
      this.connected?.store.markCollected(taskId, turn);
    } catch (err) {
      this.warn(`could not mark turn ${turn} of ${taskId} collected: ${(err as Error).message}`);
    }
  }

  /** The path of a turn's collected marker, for a wake marker that another process creates after delivery. */
  collectedMarkerPath(taskId: string, turn: number): string | undefined {
    return this.connected?.store.collectedMarkerPath(taskId, turn);
  }

  /** The number of the latest turn of a task of this process while it has not settled; undefined otherwise. */
  runningTurn(taskId: string): number | undefined {
    const task = this.registry.get(taskId);
    return task !== undefined && task.settledResult === undefined ? task.latest.number : undefined;
  }

  /** The result of one turn of a task of this process, once it settles; undefined for a turn this process does not hold. */
  resultOfTurn(taskId: string, turn: number): Promise<Result> | undefined {
    return this.registry.get(taskId)?.turns.find((t) => t.number === turn)?.result;
  }

  /**
   * The agent entry a delegation runs, resolved at its tier: the one named, `general`
   * for none or for `general`, or `fallback` for a name the agents map does not hold
   * (with a notice that says so). `general` never falls back. In a project that sets
   * `require_agent` an omitted name, a name the project file does not define and a built-in
   * `general` or `fallback` throw the agent required error instead.
   */
  private chooseAgent(
    projectRoot: string,
    delegation: Delegation,
  ): { agent: AgentDefinition; tier: string; notice?: string } {
    const catalog = this.loadCatalog(projectRoot);
    const supportedHosts = this.options.kernel.supportedHosts();
    const tier = delegation.tier?.trim().replace(/^tier:/, '').trim();
    const options = { supportedHosts, ...(tier !== undefined && tier !== '' ? { tier } : {}) };
    const named = delegation.agent;
    if (catalog.requireAgent) {
      // A name the project file does not define is refused, and so is `general` or `fallback` that only the loader filled in.
      const asked = named === '' ? undefined : named;
      const entry = asked === undefined ? undefined : catalog.entries.get(asked);
      if (entry === undefined || entry.starter === true) {
        throw new AgentRequiredError(asked, [...catalog.entries.values()].filter((e) => e.starter !== true).map((e) => e.name));
      }
    }
    if (named === undefined || named === GENERAL_AGENT || catalog.entries.has(named)) {
      const agent = resolveAgent(catalog, named, options);
      return {
        agent,
        tier: options.tier ?? catalog.entries.get(named ?? GENERAL_AGENT)?.tier ?? DEFAULT_TIER,
      };
    }
    if (!catalog.entries.has(FALLBACK_AGENT)) throw new UnknownAgentError(named, [...catalog.entries.keys()]);
    const agent = resolveAgent(catalog, FALLBACK_AGENT, options);
    return {
      agent,
      tier: options.tier ?? catalog.entries.get(FALLBACK_AGENT)?.tier ?? DEFAULT_TIER,
      notice: `the agent "${named}" is not configured, so the ${FALLBACK_AGENT} agent ran instead; configured agents: ${[...catalog.entries.keys()].join(', ')}`,
    };
  }

  /**
   * The task of the same session that a delegation matches: a task whose latest turn is queued or running, matched on
   * the key alone when the delegation has one, else on the agent, model, workspace, base commit and brief. The
   * earliest started wins. A delegation with no session, or an empty one, matches nothing.
   */
  private activeMatch(delegation: Delegation, identity: string): Task | undefined {
    const session = delegation.parentSessionId;
    if (session === undefined || session === '') return undefined;
    let best: { task: Task; order: number } | undefined;
    for (const id of this.sessions.get(session) ?? []) {
      const task = this.registry.get(id);
      const data = task === undefined ? undefined : this.matchData.get(task);
      if (task === undefined || data === undefined || task.settledResult !== undefined) continue;
      if (delegation.key !== undefined ? data.key !== delegation.key : data.identity !== identity) continue;
      if (best === undefined || data.order < best.order) best = { task, order: data.order };
    }
    return best?.task;
  }

  /**
   * Give a task adopted from its record the unkeyed identity its delegation had, so an identical delegation matches it
   * while it runs. The key of the old delegation is not recorded and stays unavailable.
   */
  private rememberIdentity(task: Task, spec: TaskJson): void {
    if (this.matchData.has(task)) return;
    const identity = delegationIdentity(spec.agent, spec.workspace?.kind ?? 'shared', spec.workspace?.base?.commit, spec.brief);
    this.matchData.set(task, { identity, order: this.startedCount++ });
  }

  /** The reply of a live task that has no result: its start time, or its place in line while Pending. */
  private liveReply(task: Task): { kind: 'started'; taskId: string; startedAt: string } | ({ kind: 'queued' } & QueuedStatus) {
    // A turn with no start time has not been released, so it is still in line.
    if (task.startedAt === null) {
      const place = this.limiter.place(task.latest) ?? 1;
      return { kind: 'queued', taskId: task.taskId, model: task.agent.model, place, enqueuedAt: task.enqueuedAt };
    }
    return { kind: 'started', taskId: task.taskId, startedAt: task.startedAt };
  }

  // ---- continue ------------------------------------------------------------

  /**
   * Give a task a follow-up message: held while its run has not started, steered into a live
   * run, or the prompt of a new turn when the latest turn ended. Only the task's own conversation
   * may continue it, and another process takes a task over unless its latest turn is running there.
   */
  async continue(request: Continuation, options: ContinueOptions): Promise<ContinueReply> {
    // Registered before the first await, so a session cancel that arrives while the call sweeps or
    // loads the configuration stops the turn before it starts.
    const opening: Opening = { cancelled: false };
    if (request.parentSessionId !== undefined) {
      const set = this.opening.get(request.parentSessionId) ?? new Set<Opening>();
      this.opening.set(request.parentSessionId, set);
      set.add(opening);
    }
    try {
      // The serialized step opens, steers or holds and releases the chain; a waited new turn is waited on after it, so a second continue for the task can steer into that turn.
      const step = await this.serial(request.taskId, () => this.continueNow(request, options, opening, false));
      if (step.waitOn === undefined || step.reply.kind !== 'new_turn') return step.reply;
      const status = await this.waitTurn(step.waitOn.task, step.waitOn.turn, options);
      return { ...step.reply, status };
    } finally {
      if (request.parentSessionId !== undefined) {
        const set = this.opening.get(request.parentSessionId);
        set?.delete(opening);
        if (set?.size === 0) this.opening.delete(request.parentSessionId);
      }
    }
  }

  /** Run steps for one task one at a time, so two continuations in one tick open one turn. */
  private serial<T>(taskId: string, step: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(taskId) ?? Promise.resolve();
    const next = previous.then(step, step);
    const tail = next.catch(() => undefined);
    this.chains.set(taskId, tail);
    void tail.then(() => {
      if (this.chains.get(taskId) === tail) this.chains.delete(taskId);
    });
    return next;
  }

  private async continueNow(request: Continuation, options: ContinueOptions, opening: Opening, retried: boolean): Promise<ContinueStep> {
    const { taskId, parentSessionId } = request;
    const refuse = (reason: string, status?: string): ContinueStep => ({ reply: { kind: 'not_delivered', taskId, reason, ...(status !== undefined ? { status } : {}) } });
    const { store, core } = await this.connect();
    if (opening.cancelled) return refuse('the conversation was cancelled while the message was being delivered');
    store.sweep();
    this.dropTakenOver(store);
    if (parentSessionId === undefined || parentSessionId === '') return refuse('this conversation could not be identified');
    const record = store.readTask(taskId);
    if (record === null) throw new Error(`no task ${taskId}`);
    if (record.parentSessionId === undefined) return refuse('this conversation could not be identified: the task has no conversation recorded');
    if (record.parentSessionId !== parentSessionId) return refuse('this task belongs to another conversation', this.undeliveredStatus(record));
    if (record.task?.workspace?.discarded === true) return refuse('its worktree was discarded, so the task takes no more turns', this.undeliveredStatus(record));

    let task = this.registry.get(taskId);
    if (task === undefined) {
      const latest = record.turns[record.turns.length - 1];
      // Only the owner of a running turn holds its child, so a turn running in a process that is not known to be dead is not ours to take (the sweep keeps such a turn too).
      if (latest !== undefined && latest.result === undefined && record.status === 'running' && latest.owner !== null && !store.isOwner(latest.owner) && store.ownerAlive(latest.owner) !== false) {
        return refuse(`its latest turn is running in another process (pid ${latest.owner.pid}); wait for its result`, this.undeliveredStatus(record));
      }
      if (record.task === null) return refuse('its task record is missing');
      let port;
      try {
        port = this.options.kernel.childPort(record.task.agent.host);
      } catch (err) {
        return refuse((err as Error).message);
      }
      task = core.load(taskId, port, this.childHostOptionsSource(record.task.agent.host)) ?? undefined;
      if (task === undefined) return refuse('its task record could not be loaded');
      // A task loaded from its record has no match data, so an identical unkeyed delegation would start a second child while it runs.
      this.rememberIdentity(task, record.task);
    }

    // Steering and holding use the frozen record; only a turn that opens needs the configuration, and the
    // task asks for it each time it is about to claim one, also when a steer finds the run already settled.
    let catalog: AgentCatalog | undefined;
    const beforeNewTurn = (): string | undefined => {
      try {
        catalog = this.loadCatalog(this.connected!.projectRoot);
        return undefined;
      } catch (err) {
        return `the configuration does not load, so no new turn was opened: ${(err as Error).message}`;
      }
    };
    if (opening.cancelled) return refuse('the conversation was cancelled while the message was being delivered');

    const reply = await task.followUp(request.message, beforeNewTurn);
    // A session cancel that landed while the turn was being claimed stops it before it is attached.
    if (opening.cancelled && reply.outcome === 'new_turn') {
      // The turn is claimed in the record, so it reports its settle like any other turn.
      this.track(task, reply.turn!, parentSessionId);
      await reply.turn!.cancel();
      return refuse('the conversation was cancelled while the message was being delivered');
    }
    // The turn is claimed in the record, so a discard in another process either sees it and backs off, or its marker or its
    // discarded record is seen here (read in that order): the new child must not start in a worktree that is going away.
    if (reply.outcome === 'new_turn' && (store.isDiscarding(taskId) || store.readTaskJson(taskId)?.workspace?.discarded === true)) {
      this.track(task, reply.turn!, parentSessionId);
      await reply.turn!.cancel();
      return refuse('its worktree is being discarded in another process, so the task takes no more turns', this.undeliveredStatus(store.readTask(taskId) ?? record));
    }
    if (reply.taken === true && !retried) {
      // Another process claimed the turn first: read the record again and decide afresh.
      this.registry.delete(taskId);
      return this.continueNow(request, options, opening, true);
    }
    switch (reply.outcome) {
      case 'not_delivered':
        if (reply.refused !== undefined) return refuse(reply.refused);
        return refuse(reply.taken === true ? 'another process opened the next turn first' : this.undeliveredReason(task));
      case 'steered':
      case 'queued':
        return { reply: { kind: reply.outcome, taskId, turn: task.latest.number } };
      case 'new_turn': {
        const turn = reply.turn!;
        this.attachTurn(task, turn, options, this.limitFor(task, catalog), parentSessionId, request.priority ?? DEFAULT_PRIORITY);
        return {
          reply: { kind: 'new_turn', taskId, turn: turn.number, ...(reply.replayed !== undefined ? { replayed: reply.replayed } : {}), status: this.liveReply(task) },
          ...(options.wait ? { waitOn: { task, turn } } : {}),
        };
      }
    }
  }

  /** The status line of a task whose latest turn has no result, or the first line of the result text of one that settled. */
  private undeliveredStatus(record: TaskRecord): string {
    if (record.result !== null) return formatResult(record.result).split('\n')[0]!;
    if (record.status === 'abandoned') return 'abandoned: its owner process died, so it has no result';
    const live = this.registry.get(record.taskId);
    const queuePlace = live !== undefined ? this.limiter.place(live.latest) : null;
    return formatStatusLine(statusFacts({ ...record, ...(queuePlace !== null ? { queuePlace } : {}) }));
  }

  /** A task of this process whose latest turn another process now owns is read from the task record, not held here. */
  private dropTakenOver(store: TaskStore): void {
    for (const [taskId, task] of [...this.registry]) {
      // A turn of this process that has not settled is ours; only a settled one can have been taken over.
      if (task.settledResult === undefined) continue;
      const owner = store.latestTurnOwner(taskId);
      if (owner !== null && owner !== undefined && !store.isOwner(owner)) this.registry.delete(taskId);
    }
  }

  /** Why a message reached no child, from the state of the task. */
  private undeliveredReason(task: Task): string {
    const { state } = task;
    if (state === 'Pending' || state === 'Starting') return 'its child run has not started and the child driver cannot steer a turn, so the message cannot be held';
    if (state === 'Live') return 'its child run is stopping';
    return 'the child driver of its host cannot resume a session, or the task never started and the driver cannot steer a turn';
  }

  // ---- collect, wait, cancel ----------------------------------------------

  /**
   * Collect by task id: every turn whose result no path has delivered yet, oldest first, then the
   * status of the latest turn when it has not settled. `onlyNew` answers "delivered" for a
   * settled task whose result already reached the parent.
   */
  async collect(taskId: string, options: { onlyNew?: boolean; mark?: boolean } = {}): Promise<CollectReply> {
    const { store } = await this.connect();
    store.sweep();
    this.dropTakenOver(store);
    const live = this.registry.get(taskId);
    const record = store.readTask(taskId);
    if (record === null) return { kind: 'not_found', taskId };
    const latestTurn = record.turns[record.turns.length - 1];
    const waiting = this.latestStatus(taskId, live, record, store);
    const fresh = record.turns.filter((t) => t.result !== undefined && !store.isCollected(taskId, t.turn));
    if (fresh.length > 0) {
      const results = fresh.map((turn) => this.turnResult(record.turns, turn));
      if (options.mark !== false) for (const { result } of results) this.markDelivered(taskId, result.turn ?? 1);
      if (results.length === 1 && waiting === null && results[0]!.openedTurn === undefined) return { kind: 'result', result: results[0]!.result };
      return { kind: 'results', taskId, results, ...(waiting !== null ? { then: waiting } : {}) };
    }
    if (waiting !== null) return waiting;
    if (options.onlyNew === true && latestTurn !== undefined) {
      return { kind: 'delivered', taskId, turn: latestTurn.turn, status: record.result!.status };
    }
    return { kind: 'result', result: record.result! };
  }

  private turnResult(turns: TurnFile[], turn: TurnFile): TurnResult {
    const next = turns.find((t) => t.turn === turn.turn + 1);
    return { result: turn.result!, ...(next?.viaHeld === true ? { openedTurn: next.turn } : {}) };
  }

  /** The state of the latest turn when it has no result: running, queued, abandoned or in another process. */
  private latestStatus(taskId: string, live: Task | undefined, record: TaskRecord, store: TaskStore): CollectReply | null {
    if (record.result !== null) return null;
    if (live !== undefined && live.settledResult === undefined) {
      const reply = this.liveReply(live);
      return reply.kind === 'started' ? { kind: 'running', taskId, startedAt: reply.startedAt, live: store.readLive(taskId) } : reply;
    }
    if (record.status === 'abandoned') {
      const workspace = this.workspaceText(record.task?.workspace);
      return { kind: 'abandoned', taskId, ...(workspace !== undefined ? { workspace } : {}) };
    }
    return {
      kind: 'other_process',
      taskId,
      ...(record.model !== undefined ? { model: record.model } : {}),
      enqueuedAt: record.enqueuedAt,
      ...(record.startedAt !== undefined ? { startedAt: record.startedAt, live: store.readLive(taskId) } : {}),
    };
  }

  /**
   * Wait for a live task; otherwise answer as collect does. With a bound the wait also ends after timeoutMs; without one
   * it ends only when the task settles or the until signal fires. No bound means no timer: a delay of Infinity is not
   * used, because a timer delay above 2147483647 ms fires after 1 ms.
   */
  async waitFor(taskId: string, timeoutMs: number | undefined, options: { until?: AbortSignal; mark?: boolean } = {}): Promise<CollectReply> {
    const collecting = { onlyNew: true, ...(options.mark !== undefined ? { mark: options.mark } : {}) };
    const first = await this.collect(taskId, collecting);
    const live = this.registry.get(taskId);
    if ((first.kind !== 'running' && first.kind !== 'queued') || live === undefined) return first;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      live.result,
      untilPromise(options.until),
      ...(timeoutMs !== undefined ? [new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), Math.max(0, timeoutMs))))] : []),
    ]);
    clearTimeout(timer);
    // Read the task again: it may have been released while this call waited.
    return this.collect(taskId, collecting);
  }

  /**
   * Wait for the first of several tasks to have a result that no path collected before. Every task is read without
   * marking; when none has a result and none is live (each was collected, belongs to another process, was abandoned or is
   * unknown) the call returns at once with `idle` set. Otherwise it waits for a live task to settle or the until signal,
   * with no bound, and reads every task again, which marks exactly the turns it returns. A task that did not settle
   * keeps its result for its completion notice or a later collect.
   */
  async waitAny(taskIds: readonly string[], options: { until?: AbortSignal; mark?: boolean } = {}): Promise<{ replies: CollectReply[]; idle: boolean }> {
    const ids = [...new Set(taskIds)];
    const peeks = await Promise.all(ids.map((id) => this.collect(id, { onlyNew: true, mark: false })));
    const fresh = peeks.some((reply) => reply.kind === 'result' || reply.kind === 'results');
    // A task the peek read as live stays in the wait set even if it has settled since: its result promise is already
    // resolved, so the wait returns at once and the read below finds the result, never an idle reply.
    const live = ids.flatMap((id, i) => {
      const kind = peeks[i]!.kind;
      const task = this.registry.get(id);
      return (kind === 'running' || kind === 'queued') && task !== undefined ? [task] : [];
    });
    if (!fresh && live.length === 0) return { replies: peeks, idle: true };
    if (!fresh) await Promise.race([...live.map((task) => task.result), untilPromise(options.until)]);
    const mark = options.mark ?? true;
    return { replies: await Promise.all(ids.map((id) => this.collect(id, { onlyNew: true, mark }))), idle: false };
  }

  async cancel(taskId: string): Promise<CollectReply> {
    const { store } = await this.connect();
    store.sweep();
    this.dropTakenOver(store);
    const live = this.registry.get(taskId);
    if (live !== undefined && live.settledResult === undefined) {
      const result = await live.cancel();
      // A cancelled result is not needed again.
      this.markDelivered(taskId, result.turn ?? 1);
      return { kind: 'result', result };
    }
    // A settled task returns its stored result unchanged; nothing is signalled.
    return this.collect(taskId);
  }

  async cancelSession(parentSessionId: string | undefined, reason?: StopReason): Promise<{ kind: 'unknown_session' | 'cancelled'; taskIds: string[]; count: number; warnings?: { taskId: string; message: string }[] }> {
    if (parentSessionId === undefined || parentSessionId === '') return { kind: 'unknown_session', taskIds: [], count: 0 };
    // A continuation still sweeping or loading the configuration must not start its turn.
    for (const opening of this.opening.get(parentSessionId) ?? []) opening.cancelled = true;
    const taskIds = [...(this.sessions.get(parentSessionId) ?? [])];
    const tasks = taskIds.map((id) => this.registry.get(id)).filter((task): task is Task => task !== undefined && task.settledResult === undefined);
    const pending = tasks.filter((task) => task.state === 'Pending');
    const live = tasks.filter((task) => task.state !== 'Pending');
    const results = [...await Promise.all(pending.map((task) => task.cancel(reason))), ...await Promise.all(live.map((task) => task.cancel(reason)))];
    const warnings = results.flatMap((result) => cancellationDetails(result).map((message) => ({ taskId: result.taskId, message })));
    for (const warning of warnings) this.warn(`task ${warning.taskId}: ${warning.message}`);
    return { kind: 'cancelled', taskIds: tasks.map((task) => task.taskId), count: tasks.length, ...(warnings.length ? { warnings } : {}) };
  }

  /**
   * After a pi reload or resume: one text that lists the turns of this conversation that a session
   * end stopped, or whose process died, and the messages that never reached them, for each turn
   * not reported before. Marks each listed turn reported, so a later reload does not repeat it.
   * A turn the user cancelled has no stop reason and is never listed. Undefined when nothing is new.
   */
  async reloadReport(parentSessionId: string): Promise<string | undefined> {
    const { store, core } = await this.connect();
    store.sweep();
    const lines: string[] = [];
    for (const view of store.list(parentSessionId)) {
      const record = store.readTask(view.taskId);
      if (record === null) continue;
      let events: LoggedEvent[] | undefined;
      const latest = record.turns[record.turns.length - 1];
      for (const turn of record.turns) {
        const abandoned = turn === latest && turn.result === undefined && record.status === 'abandoned';
        if (turn.stopReason !== 'session_end' && !abandoned) continue;
        if (store.isReported(view.taskId, turn.turn)) continue;
        events ??= store.readEvents(view.taskId);
        const lost = store.undeliveredMessages(turn, events);
        const named = turn.turn >= 2 ? `${view.taskId} (turn ${turn.turn})` : view.taskId;
        lines.push(`- ${named} · ${view.agent} · stopped${lost.length > 0 ? `; it never received ${lost.map((m) => JSON.stringify(m)).join(', ')}` : ''}`);
        try {
          core.recordStopReported(view.taskId, turn.turn);
        } catch (err) {
          this.warn(`could not mark a turn of ${view.taskId} reported: ${(err as Error).message}`);
        }
      }
    }
    if (lines.length === 0) return undefined;
    return ['The session ended while these subzero tasks were running, so they were stopped:', ...lines, 'Send a message again with subzero_continue if a task still needs it.'].join('\n');
  }

  /** The index rows of one parent session id, or of every one, after the start-up sweep ran again. */
  private async views(parentSessionId?: string): Promise<{ store: TaskStore; views: TaskView[] }> {
    const { store } = await this.connect();
    store.sweep();
    this.dropTakenOver(store);
    return { store, views: store.list(parentSessionId) };
  }

  /** A row as a listing shows it: its queue place while it is Pending in this process, and where its worktree is. */
  private row(view: TaskView, json: TaskJson | null, store?: TaskStore): TaskListing {
    const live = this.registry.get(view.taskId);
    const place = live !== undefined ? this.limiter.place(live.latest) : null;
    const workspace = this.workspaceText(json?.workspace);
    // Only a running task that has started has a live status, and a reader that passes no store wants none.
    const status = store !== undefined && view.status === 'running' && view.startedAt !== undefined ? { live: store.readLive(view.taskId) } : {};
    return { ...view, ...status, ...(place !== null ? { queuePlace: place } : {}), ...(workspace !== undefined ? { workspace } : {}) };
  }

  async list(parentSessionId?: string): Promise<TaskListing[]> {
    const { store, views } = await this.views(parentSessionId);
    return views.map((view) => this.row(view, store.readTaskJson(view.taskId), store));
  }

  /** The ids of `ids` that no task in the store has, in order. It reads the index only and marks nothing. */
  async missing(ids: readonly string[]): Promise<string[]> {
    const { store } = await this.connect();
    const known = store.readLatest();
    return ids.filter((id) => !known.has(id));
  }

  /** The ids of the tasks of one parent session, newest first. */
  async sessionTaskIds(parentSessionId: string): Promise<string[]> {
    const { store } = await this.connect();
    return store
      .list(parentSessionId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.taskId.localeCompare(a.taskId))
      .map((view) => view.taskId);
  }

  async listLiveSession(parentSessionId: string): Promise<TaskListing[]> {
    const ids = this.sessions.get(parentSessionId) ?? new Set<string>();
    const { store, views } = await this.views(parentSessionId);
    return views
      .filter((view) => ids.has(view.taskId) && view.status === 'running')
      .map((view) => {
        const json = store.readTaskJson(view.taskId);
        const tier = json?.tier;
        return { ...this.row(view, json), model: this.registry.get(view.taskId)?.agent.model, ...(tier !== undefined ? { tier } : {}) };
      });
  }

  async attachCommand(taskId: string): Promise<({ kind: 'command' } & AttachInvocation) | { kind: 'error'; message: string }> {
    const { store } = await this.connect();
    store.sweep();
    const record = store.readTask(taskId);
    if (!record) return { kind: 'error', message: `no such task ${taskId}` };
    if (record.status === 'running') return { kind: 'error', message: `task ${taskId} is still running; wait until it ends before attaching` };
    const spec = record.task?.launchSpec;
    if (!spec) return { kind: 'error', message: `no launch spec was recorded for task ${taskId}` };
    const missing = attachDirectoryProblem(taskId, record.task?.workspace, spec.cwd);
    if (missing !== undefined) return { kind: 'error', message: missing };
    const host = record.task?.agent.host ?? '(not recorded)';
    try {
      const attach = this.options.kernel.attachCommand(host);
      if (!attach) return { kind: 'error', message: `the child driver of host ${host} offers no attach command` };
      const { command, env } = attach(spec, { taskId, agent: record.task!.agent, projectRoot: this.connected!.projectRoot });
      return { kind: 'command', command, env };
    } catch (err) {
      return { kind: 'error', message: (err as Error).message };
    }
  }

  /** The path and branch of a task's worktree, or what became of it, as a listing shows them. */
  private workspaceText(workspace: WorkspaceRecord | undefined): string | undefined {
    return describeWorkspace(workspace, workspace?.path !== undefined && existsSync(workspace.path));
  }

  /**
   * Remove the worktree and branch of a settled worktree task. A running task, a task of another conversation
   * and, without force, unmerged commits or uncommitted changes are refused. It runs on the queue of its task,
   * so it never overlaps a continuation of this process; a continuation of another process is kept out by a marker
   * in the store, and a discard that sees such a continuation removes nothing.
   */
  async discard(request: Discard): Promise<DiscardReply> {
    const { taskId, parentSessionId } = request;
    const { store, worktrees } = await this.connect();
    return this.serial(taskId, async () => {
      const refuse = (reason: string): DiscardReply => ({ kind: 'refused', taskId, reason });
      store.sweep();
      const record = store.readTask(taskId);
      if (record === null) return refuse(`no such task ${taskId}`);
      if (parentSessionId !== undefined && record.parentSessionId !== parentSessionId) return refuse('this task belongs to another conversation');
      if (record.task?.workspace?.kind !== 'worktree') return refuse(`task ${taskId} has no worktree`);
      if (record.status === 'running') {
        return refuse(`task ${taskId} is still running (queued, or running in this or another process); wait for it to end, or cancel it, first`);
      }
      const { base, startCommit } = record.task.workspace;
      // The queue is local to this process, so another process can claim a turn while the Git calls run. This side writes the
      // marker and then reads the turns; a continuation claims its turn and then reads the marker, so one of the two sees the other.
      // Only one discard holds the marker, so a discard that ends never clears the protection of one still running.
      if (!store.markDiscarding(taskId)) return refuse(`task ${taskId} is already being discarded by another process`);
      try {
        const after = store.readTask(taskId);
        if (after === null || after.status === 'running' || after.turns.length !== record.turns.length) {
          return refuse(`task ${taskId} was continued in another process while it was being discarded; nothing was removed, so try again when it has ended`);
        }
        const report = await worktrees.discard(taskId, {
          ...(request.force === true ? { force: true } : {}),
          // Only a task with a base gets the split counts, so a task cut from HEAD keeps its text when the root moves.
          ...(base !== undefined && startCommit !== undefined ? { startCommit } : {}),
        });
        if (!report.ok) return refuse(report.refused ?? report.steps.join('; '));
        const discarded: WorkspaceRecord = { kind: 'worktree', discarded: true };
        const live = this.registry.get(taskId);
        if (live !== undefined) live.recordWorkspace(discarded);
        else store.writeWorkspace(taskId, discarded);
        return { kind: 'discarded', taskId, steps: report.steps };
      } finally {
        // The discarded record is written first, so a continuation that reads the marker and then the record always sees one of them.
        store.clearDiscarding(taskId);
      }
    });
  }

  async notice(taskId: string, status: Result['status'], parentSessionId: string, collectTool: string, turn?: number): Promise<string> {
    const { store } = await this.connect();
    if (status === 'cancelled') {
      const result = store.readResult(taskId);
      const details = result === null ? [] : cancellationDetails(result);
      return details.length ? `task ${taskId} was stopped; attention needed: ${details.join('; ')}` : stopNotice(taskId);
    }
    const workspace = store.readResult(taskId)?.workspace;
    return completionNotice(taskId, status, (await this.listLiveSession(parentSessionId)).filter((task) => task.taskId !== taskId), collectTool, turn, undefined, workspace);
  }

  /**
   * Cancel every live child run of this process and wait for each to end. Returns
   * false when some were still live at the deadline: the entry point, which holds
   * the child drivers, then kills what is left, so no child run outlives the process.
   */
  async shutdown(deadlineMs = 8000): Promise<boolean> {
    const live = [...this.registry.values()].filter((task) => task.settledResult === undefined);
    let timer: NodeJS.Timeout | undefined;
    const ended = await Promise.race([
      Promise.all(live.map((task) => task.cancel('session_end'))).then(() => true),
      new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), deadlineMs))),
    ]);
    clearTimeout(timer);
    if (!ended) {
      for (const task of live) task.forceCancel();
      await Promise.resolve();
    }
    return ended;
  }
}
