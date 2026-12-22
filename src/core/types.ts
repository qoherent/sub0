// @sigil implements design/task-core.sigil TaskCore (shapes)
//
// The host-neutral shapes of a task. Nothing here names pi: a child driver fills
// them in through the child port.
import type { AgentDefinition, ThinkingLevel, Workspace } from '../config/agent-config.js';

export type ChildRunState = 'Pending' | 'Starting' | 'Live' | 'Settled' | 'Failed' | 'Cancelled';
export const ENDED_STATES: ReadonlySet<ChildRunState> = new Set(['Settled', 'Failed', 'Cancelled']);

/** The failure kinds that a limit of the agent definition set, as opposed to a fault of the run. */
export type LimitFailureKind = 'idle_timeout' | 'max_turns' | 'max_tokens';
export type FailureKind = 'timeout' | 'crashed' | 'error' | 'skill_mismatch' | LimitFailureKind;
export type ResultStatus = 'completed' | 'truncated' | 'failed' | 'cancelled';

/** A measure the driver could not report. It is never written as zero. */
export interface Unavailable {
  unavailable: string;
}
export type Measure = number | Unavailable;

export function isUnavailable(value: unknown): value is Unavailable {
  return typeof value === 'object' && value !== null && 'unavailable' in value;
}

export interface SessionUsage {
  inputTokens: Measure;
  outputTokens: Measure;
  cacheReadTokens: Measure;
  cacheWriteTokens: Measure;
  totalTokens: Measure;
  cost: Measure;
  /** Context use at settle, not its peak. */
  contextTokens: Measure;
  contextWindow: Measure;
  contextPercent: Measure;
}

export function unavailableUsage(reason: string): SessionUsage {
  const u: Unavailable = { unavailable: reason };
  return {
    inputTokens: u,
    outputTokens: u,
    cacheReadTokens: u,
    cacheWriteTokens: u,
    totalTokens: u,
    cost: u,
    contextTokens: u,
    contextWindow: u,
    contextPercent: u,
  };
}

/** How a driver started a child run, without its prompt and never with env values. */
export interface LaunchSpec {
  /** The command as one opaque list. TaskCore never reads into it. */
  command: string[];
  cwd: string;
  envNames: string[];
  version: string | Unavailable;
  skillFolders: string[];
  thinkingLevel: string | Unavailable;
}

/**
 * What became of one follow-up message: held for a run that is not Live yet, delivered into the
 * running turn, opened a new turn, or reached no child.
 */
export type DeliveryOutcome = 'queued' | 'steered' | 'new_turn' | 'not_delivered';

/** What a child driver reports of a running turn. A figure the driver cannot report is unavailable. */
export interface LiveStatus {
  /** pi turns (model rounds) started in this subzero turn. */
  piTurns: number;
  /** The earliest-started tool still open, with its start time as an ISO time. */
  activeTool?: { tool: string; startedAt: string };
  /** When the driver last heard any event from the child, as an ISO time. At most one report interval old. */
  lastEventAt: string;
  tokens: Measure;
  contextPercent: Measure;
  updatedAt: string;
}

/** One process a child run left behind. The command is already cut and cleaned. */
export interface LeftoverProcess {
  pid: number;
  command: string;
  memoryKb: number;
  /** Matched by its working directory, since its environment could not be read. */
  byWorkingDirectory?: true;
}

/** What a child run left behind when it ended: killed on a stop, still running after a settle. Entries are capped. */
export interface LeftoverReport {
  killed: LeftoverProcess[];
  /** How many killed processes the capped list leaves out. */
  killedMore?: number;
  running: LeftoverProcess[];
  /** How many running processes the capped list leaves out. */
  runningMore?: number;
}

export type DomainEvent =
  | { kind: 'brief'; text: string }
  | { kind: 'run_started'; launchSpec: LaunchSpec }
  | { kind: 'skills_verified'; skills: string[] }
  /** The child has been sent its prompt: the run is Live from here on. */
  | { kind: 'prompt_sent' }
  /** A follow-up message of the caller, whole, with its delivery outcome and the turn it joined or opened. */
  | { kind: 'follow_up_message'; text: string; outcome: DeliveryOutcome; turn?: number }
  /**
   * A held message of a turn whose steering answered: delivered into the run, or settled, which means it
   * reached the next turn. Without this record a held message of a turn that sent its prompt counts as
   * not delivered, because its answer would live only in memory.
   */
  | { kind: 'held_message_handled'; text: string; answer: 'delivered' | 'settled'; turn?: number }
  | { kind: 'tool_activity'; phase: 'start' | 'end'; tool: string; path?: string; isError?: boolean }
  | { kind: 'agent_message'; text: string }
  | { kind: 'turn_settled' }
  /** A throttled report of the running turn. It goes to the turn file and never to the event log. */
  | { kind: 'live_status'; status: LiveStatus }
  | { kind: 'retrying'; attempt?: number }
  | { kind: 'warning'; message: string }
  | { kind: 'stderr_tail'; text: string }
  | { kind: 'run_exited'; code: number | null; signal: string | null };

export type DomainEventKind = DomainEvent['kind'];

/** What a worktree task reports in its result: where its work is, and what the workspace did with it. */
export interface WorkspaceFacts {
  kind: 'worktree';
  path: string;
  branch: string;
  /** The commit the branch was cut from. */
  startCommit: string;
  /** The base the branch was cut from, as a ref (the task branch, or the short name git reports), when the task has one. */
  base?: string;
  /** The tip of the task branch, when something changed and the worktree was still on that branch. */
  commit?: string;
  /** The branch tip is not the start commit, or the tree held uncommitted changes. */
  changed?: boolean;
  /** The project root held uncommitted changes when the child started, which the child did not see. */
  dirtyRoot?: boolean;
  /** The worktree and its branch were removed because nothing changed. */
  removed?: boolean;
  /** Why nothing was committed, or why the commit failed. */
  note?: string;
}

/** Where a worktree task starts: the ref to show, and the commit it resolved to when the task was made. */
export interface WorkspaceBase {
  ref: string;
  commit: string;
}

/** Short text values a caller attached to a task; kept in its task record and never given to a child. */
export type TaskMeta = Readonly<Record<string, string>>;

/** The workspace of a task as its task record keeps it: its kind, and for a worktree where it is. */
export interface WorkspaceRecord {
  kind: Workspace;
  path?: string;
  branch?: string;
  startCommit?: string;
  /** Where the task was told to start: a ref to show and the commit it resolved to when the task was made. Kept through every turn. */
  base?: WorkspaceBase;
  /** The worktree and branch were removed because nothing changed; the next turn cuts a fresh one. */
  removed?: true;
  /** The worktree and branch were discarded on request; the task takes no more turns. */
  discarded?: true;
}

/** The one answer a task returns. The task id always comes first. */
export interface Result {
  taskId: string;
  /** The turn number, set from turn 2 on. */
  turn?: number;
  agent: string;
  status: ResultStatus;
  summary?: string;
  usage?: SessionUsage;
  failureKind?: FailureKind;
  message?: string;
  durationMs?: number;
  /** How many held follow-up messages never reached the child, because its run ended before its prompt. */
  heldNotDelivered?: number;
  /** Where the work of a worktree task is, and what became of it. */
  workspace?: WorkspaceFacts;
  /** The processes the child run left behind, when it left any or the driver reported a scan. */
  leftovers?: LeftoverReport;
}

/** What a child driver reports when a child run ends. */
export interface ChildOutcome {
  lastAssistantText: string | null;
  status: ResultStatus;
  failureKind?: FailureKind;
  message?: string;
  usage: SessionUsage;
  /** Where the driver keeps the child session, when it knows. */
  sessionFile?: string;
  /** Steering messages the child accepted but had not read when its run settled, in order. */
  unreadSteers?: string[];
  /** The processes the run left behind: killed when a stop ended it, still running when it settled. */
  leftovers?: LeftoverReport;
}

/**
 * The options the global file holds for one child host, read only by the driver of that host.
 * The core carries them without looking inside, so it names no child host.
 */
export type ChildHostOptions = Readonly<Record<string, unknown>>;

/**
 * Where a task gets the child host options of each child run it starts. It is asked at each run start, for a first,
 * a queued, a continued and an opened turn alike, so a change of the global file reaches the next run. It throws
 * the load error when the global file does not load, and that fails the run.
 */
export type ChildHostOptionsSource = () => ChildHostOptions;

/**
 * What a child driver receives on each start. It resolves none of these itself
 * and reads no task record.
 */
export interface ChildRunRequest {
  taskId: string;
  agent: AgentDefinition;
  brief: string;
  projectRoot: string;
  /** Where the child works when that is not the project root: the working directory of its worktree. */
  workingDirectory?: string;
  /** Where TaskStore keeps child sessions. */
  sessionsFolder: string;
  /** Where the driver keeps its own files of the task, beside the task record. */
  driverFilesFolder: string;
  /** The global file's options for this child host, as its driver reads them. Absent means none. */
  childHostOptions?: ChildHostOptions;
}

/** What the workspace port made ready for one child run of a worktree task. */
export interface PreparedWorkspace {
  workingDirectory: string;
  path: string;
  branch: string;
  startCommit: string;
  dirtyRoot: boolean;
}

/** What the workspace port found and did when a child run of a worktree task ended. */
export interface CapturedWorkspace {
  commit?: string;
  changed: boolean;
  removed: boolean;
  note?: string;
}

/**
 * The workspace port: how a worktree task gets its working directory and its result recorded. TaskCore holds it
 * like the child port and reads into neither.
 */
export interface WorkspacePort {
  /** Make the workspace ready before a child run; aborting the signal stops it and removes what it made. */
  prepare(taskId: string, options: { startCommit?: string; base?: string; signal?: AbortSignal }): Promise<PreparedWorkspace>;
  /** Record the work of the child run that ended. */
  capture(taskId: string, startCommit: string): Promise<CapturedWorkspace>;
}

/** What a live run answers a steering message: it took it, had settled already, or is being stopped. */
export type SteerAnswer = 'delivered' | 'settled' | 'stopping';

export interface ChildRun {
  outcome: Promise<ChildOutcome>;
  cancel(): void;
  /**
   * Turn steering: deliver a steering message into the running turn. A driver that offers it also
   * restarts the timeout of the run for each delivered message.
   */
  steer?(message: string): Promise<SteerAnswer>;
}

/**
 * What `resume` throws, before it starts anything, when the child session of the task is gone.
 * TaskCore then opens the turn by releasing the task with its brief, and holds the message.
 */
export class SessionMissingError extends Error {
  readonly code = 'session_missing';
  constructor(taskId: string) {
    super(`the child session of ${taskId} is gone`);
    this.name = 'SessionMissingError';
  }
}

/** The child port: the only way TaskCore reaches a child. */
export interface ChildPort {
  start(request: ChildRunRequest, onEvent: (event: DomainEvent) => void): ChildRun;
  /**
   * Session resume: start a run on the existing child session of the task with the follow-up
   * message as its prompt. Absent when the driver cannot resume a session.
   */
  resume?(request: ChildRunRequest, message: string, onEvent: (event: DomainEvent) => void): ChildRun;
  /**
   * True when the runs of this port accept steering messages. It is static, because TaskCore
   * decides to hold a message for a run that has not started before any run exists.
   */
  steers?: boolean;
}

/** What reopens a child session in a terminal: the command, and the environment assignments the child program needs there. */
export interface AttachInvocation {
  command: string[];
  env: Record<string, string>;
}

/** The task an attach acts as: its id, its frozen agent definition and the project root it belongs to. */
export interface AttachTask {
  taskId: string;
  agent: AgentDefinition;
  /** The shared project root, which is not the working directory of a worktree task. */
  projectRoot: string;
}

/** Builds the command that reopens a child session in its program's terminal interface. */
export type AttachCommand = (spec: LaunchSpec, task: AttachTask) => AttachInvocation;

/** Writes a child session as a document a person can read; rejects with the reason. */
export type SessionExport = (sessionFile: string, outputFile: string) => Promise<void>;

/** The tool lists that suit a general agent and a read-only fallback agent on one host. */
export interface StarterTools {
  general: string[];
  fallback: string[];
}

/**
 * A check that the host of a child driver can run: undefined when it passes, and
 * otherwise a message that says what is missing and what to do.
 */
export type PrerequisitesCheck = () => string | undefined;

/** Prices of a model in US dollars per million tokens, as its host reports them. */
export interface ModelCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** One model a child host offers, as a choice for a tier. */
export interface HostModel {
  /** The model as a tier names it: `provider/id`. */
  name: string;
  /** The text of the name before its first slash. */
  endpoint: string;
  reasoning: boolean;
  /** The thinking levels the model accepts; `['off']` for a model without reasoning. */
  thinkingLevels: ThinkingLevel[];
  contextWindow?: number;
  maxTokens?: number;
  /** The input kinds the model takes, such as text and image. */
  input: string[];
  cost?: ModelCost;
}

/**
 * The models a child of the host can use. Rejects with a one-line reason, and
 * never resolves to an empty list.
 */
export type ListModels = (options?: { projectRoot?: string; childHostOptions?: ChildHostOptions }) => Promise<HostModel[]>;

export interface ModelCheckRequest {
  /** The model as a tier names it: `provider/id`. */
  model: string;
  thinking: ThinkingLevel;
  /** Where the check runs, as a child would; defaults to the current folder. */
  projectRoot?: string;
  /** The global file's options for this child host; a check loads them as a child does. */
  childHostOptions?: ChildHostOptions;
  /** Aborting ends the check and stops its process. */
  signal?: AbortSignal;
}

export type ModelCheckFailure = 'unknown_model' | 'timeout' | 'failed' | 'cancelled';
export type ModelCheckResult = { ok: true } | { ok: false; kind: ModelCheckFailure; message: string };

/** Sends one fixed prompt to a model as a child would, and reports whether it answered. */
export type CheckModel = (request: ModelCheckRequest) => Promise<ModelCheckResult>;

/**
 * A child driver: its child port, and whatever else it offers. A caller asks for
 * the attach command, session export, starter tools, prerequisites check, model
 * listing and model check through the driver of the host, and never assumes a
 * driver offers them.
 */
export interface ChildDriver {
  port: ChildPort;
  attachCommand?: AttachCommand;
  sessionExport?: SessionExport;
  starterTools?: () => StarterTools;
  prerequisites?: PrerequisitesCheck;
  listModels?: ListModels;
  checkModel?: CheckModel;
}

/**
 * The generic, host-agnostic record emitted when a task turn reaches an end state.
 * Small on purpose: the child's own summary text is not carried here.
 */
export interface SettleEvent {
  version: 1;
  /** The parent session that started the task, when one was recorded. */
  sessionId?: string;
  taskId: string;
  turn: number;
  agent: string;
  host: string;
  status: Result['status'];
  failureKind?: NonNullable<Result['failureKind']>;
  message?: string;
  durationMs?: number;
  /** Always present: a measure that could not be reported is unavailable, never absent or zero. */
  usage: SessionUsage;
  workspace?: WorkspaceFacts;
  /** ISO 8601 timestamp stamped once when the turn settled. */
  settledAt: string;
  /** The caller metadata of the task; empty when it has none. */
  meta: TaskMeta;
}
