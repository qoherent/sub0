// @sigil implements design/delegation-service.sigil DelegationService (status text)
//
// The one owner of the wording of a task's state: every reply that tells a parent
// or a person whether a child has started, and every result text, comes through
// here, so that no front end imports another front end for it.
import { STARTER_LIMITS, type StarterResult } from '../config/agent-config.js';
import { isTaskId } from '../core/ids.js';
import { isUnavailable, type AttachInvocation, type DomainEvent, type FailureKind, type LeftoverProcess, type LeftoverReport, type LiveStatus, type Measure, type Result, type SessionUsage, type WorkspaceFacts, type WorkspaceRecord } from '../core/types.js';
import type { CollectReply, ContinueReply, DelegateReply, DiscardReply, TaskListing } from './delegation-service.js';

/** The running or queued status a collect reply ends in, or undefined when none of its turns is unsettled. */
export function pendingOf(reply: CollectReply): Extract<CollectReply, { kind: 'running' | 'queued' }> | undefined {
  const last = reply.kind === 'results' ? reply.then : reply;
  return last !== undefined && (last.kind === 'running' || last.kind === 'queued') ? last : undefined;
}

/** A list of ids with each repeated id dropped, in first-seen order. */
export function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

/** The position (`name[i]`) of the first value that is not a task id, or undefined when every value is one; the value itself is never returned. */
export function badTaskIdAt(name: string, values: readonly unknown[]): string | undefined {
  const index = values.findIndex((value) => typeof value !== 'string' || !isTaskId(value));
  return index === -1 ? undefined : `${name}[${index}]`;
}

const SESSION_LIST_LIMIT = 20;

/** The ids of this session that a model can recover with, newest first as the caller gave them. */
export function sessionTasksText(sessionIds: readonly string[]): string {
  if (sessionIds.length === 0) return 'this session has no tasks';
  const shown = sessionIds.slice(0, SESSION_LIST_LIMIT).join(', ');
  const more = sessionIds.length - SESSION_LIST_LIMIT;
  return `this session's tasks, newest first: ${shown}${more > 0 ? `, and ${more} more` : ''}`;
}

function withSessionTasks(first: string, sessionIds: readonly string[] | undefined): string {
  return sessionIds === undefined ? first : `${first}\n${sessionTasksText(sessionIds)}`;
}

/** The error for a value that is not a task id. It names where the value was and never repeats it. */
export function invalidTaskIdText(position: string, sessionIds?: readonly string[]): string {
  return withSessionTasks(`invalid task id at ${position}; a task id is "sz-" followed by six letters or digits, such as sz-abc234`, sessionIds);
}

/** The error for a well-formed task id that no task has. It names where the value was and never repeats it. */
export function unknownTaskIdText(position: string, sessionIds?: readonly string[]): string {
  return withSessionTasks(`unknown task id at ${position}; no task has that id`, sessionIds);
}

export function formatProgress(agent: string, latest: string, elapsedMs: number): string {
  return `${agent} · ${latest} · ${formatElapsed(elapsedMs)}`;
}

/** The names of the tools a reply points the parent at; `read` is the tool that reads a task without waiting, which falls back to `collect`. */
export interface ToolNames {
  collect: string;
  cancel: string;
  read?: string;
}

const UNIDENTIFIED_LINE = 'note: this conversation could not be identified, so the task cannot be continued';

export function describeTaskReply(reply: DelegateReply | CollectReply, view: { agent: string; createdAt: string } | undefined, tools: ToolNames, now = Date.now()): string {
  const text = describeReply(reply, view, tools, now);
  return 'continuable' in reply && reply.continuable === false ? `${text}\n${UNIDENTIFIED_LINE}` : text;
}

function describeReply(reply: DelegateReply | CollectReply, view: { agent: string; createdAt: string } | undefined, tools: ToolNames, now: number): string {
  if (reply.kind === 'result') {
    const results = 'results' in reply && reply.results !== undefined ? reply.results : [reply.result];
    const sections = results.map((r, i) => (i === results.length - 1 && reply.openedTurn !== undefined ? `${formatResult(r)}\n${openedLine(reply.openedTurn)}` : formatResult(r)));
    return sections.join('\n\n');
  }
  if (reply.kind === 'results') {
    const sections = reply.results.map((r) => (r.openedTurn !== undefined ? `${formatResult(r.result)}\n${openedLine(r.openedTurn)}` : formatResult(r.result)));
    if (reply.then !== undefined) sections.push(describeReply(reply.then, view, tools, now));
    return sections.join('\n\n');
  }
  if (reply.kind === 'delivered') return `task: ${reply.taskId} · turn ${reply.turn} already reached you (${reply.status}); read it again with ${tools.read ?? tools.collect}`;
  const id = `task: ${reply.taskId}`;
  const lead = view !== undefined ? `${id} · ${view.agent}` : id;
  if (reply.kind === 'abandoned') {
    return `${lead} · abandoned: its owner process died, so it has no result${reply.workspace !== undefined ? `; ${reply.workspace}` : ''}`;
  }
  if (reply.kind === 'not_found') return `${id} · no such task`;
  const line = reply.kind === 'started' || reply.kind === 'running'
    ? formatStatusLine({ state: 'running', startedAt: reply.startedAt, ...(reply.kind === 'running' && reply.live !== undefined ? { live: reply.live } : {}) }, now)
    : reply.kind === 'queued'
      ? formatStatusLine({ state: 'queued', model: reply.model, ...(reply.place !== undefined ? { place: reply.place } : {}) }, now)
      : formatStatusLine(statusFacts({ ...(reply.startedAt !== undefined ? { startedAt: reply.startedAt } : {}), ...(reply.model !== undefined ? { model: reply.model } : {}), ...(reply.live !== undefined ? { live: reply.live } : {}) }), now);
  if (reply.kind === 'started' || reply.kind === 'queued') return `${lead} · ${line}; collect it with ${tools.collect} or cancel it with ${tools.cancel}`;
  if (reply.kind === 'other_process') return `${lead} · ${line}; it belongs to another process, so it cannot be collected or cancelled here`;
  return `${lead} · ${line}`;
}

/** The one line a result carries when messages held for its turn opened another turn. */
function openedLine(turn: number): string {
  return `note: a message queued for this turn opened turn ${turn}; its result follows when it settles`;
}

/** What `continue` answers: the delivery outcome first, with the task id leading the line. */
export function describeContinueReply(
  reply: ContinueReply,
  tools: ToolNames,
  view?: { agent: string; createdAt: string },
  now = Date.now(),
): string {
  const lead = view !== undefined ? `task: ${reply.taskId} · ${view.agent}` : `task: ${reply.taskId}`;
  switch (reply.kind) {
    case 'not_delivered':
      return `${lead} · not delivered: ${reply.reason}${reply.status !== undefined ? `; ${reply.status}` : ''}`;
    case 'steered':
      return `${lead} · steered: your message joined turn ${reply.turn}, which is still running; its single result will include it (collect it with ${tools.collect})`;
    case 'queued':
      return `${lead} · queued: the child has not started turn ${reply.turn}, so your message is held and delivered right after its prompt (collect with ${tools.collect})`;
    case 'new_turn': {
      const replay = reply.replayed !== undefined ? `, after ${reply.replayed} earlier message${reply.replayed === 1 ? '' : 's'} that never reached the child` : '';
      const head = `${lead} · new turn: turn ${reply.turn} started from your message${replay}`;
      if (reply.status.kind === 'result') return `${head}\n${describeTaskReply(reply.status, view, tools, now)}`;
      return `${head}; ${describeTaskReply(reply.status, undefined, tools, now).replace(/^task: \S+ · /, '')}`;
    }
  }
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes}m${String(seconds).padStart(2, '0')}s` : `${seconds}s`;
}

export function describeEvent(event: DomainEvent): string {
  if (event.kind === 'tool_activity') return [event.kind, event.tool, event.path].filter(Boolean).join(' ');
  return event.kind;
}

function show(value: Measure, digits = 0): string {
  if (isUnavailable(value)) return 'unavailable';
  return digits > 0 ? value.toFixed(digits) : String(value);
}

export function formatUsage(usage: SessionUsage): string {
  return [
    `tokens ${show(usage.totalTokens)} (in ${show(usage.inputTokens)}, out ${show(usage.outputTokens)})`,
    `cost ${show(usage.cost, 4)}`,
    `context at settle ${show(usage.contextTokens)}/${show(usage.contextWindow)}`,
  ].join(' · ');
}

/** A word as a shell reads it: left alone when it holds only safe characters, else in single quotes. */
function shellWord(word: string): string {
  return /^[A-Za-z0-9_./:=+@%-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

/** An attach invocation as one line: the environment assignments, then the command. A value is quoted, because an agent name is free text. */
export function formatAttachInvocation(invocation: AttachInvocation): string {
  const assignments = Object.entries(invocation.env).map(([name, value]) => `${name}=${shellWord(value)}`);
  return [...assignments, ...invocation.command.map(shellWord)].join(' ');
}

/**
 * Where the worktree of a task is, for a listing or a status: its path and branch while the directory exists, and
 * what became of it otherwise. Nothing for a shared task or a worktree that was never prepared.
 */
export function describeWorkspace(workspace: WorkspaceRecord | undefined, directoryExists: boolean): string | undefined {
  if (workspace === undefined || workspace.kind !== 'worktree') return undefined;
  if (workspace.discarded === true) return 'worktree discarded';
  if (workspace.removed === true) return 'worktree removed (nothing changed)';
  if (workspace.path === undefined || workspace.branch === undefined) return undefined;
  return directoryExists
    ? `worktree ${workspace.path} (task branch ${workspace.branch}${workspace.base !== undefined ? `, base ${workspace.base.ref}` : ''})`
    : `worktree directory is missing (${workspace.path}); check branch ${workspace.branch} for committed work`;
}

/** What `discard` answers: the steps it took, or why it took none. */
export function describeDiscardReply(reply: DiscardReply): string {
  return reply.kind === 'discarded'
    ? `task: ${reply.taskId} · discarded: ${reply.steps.join('; ')}`
    : `task: ${reply.taskId} · not discarded: ${reply.reason}`;
}

/** What a worktree task tells its parent: where its work is, and what the workspace did with it. */
function workspaceLines(workspace: WorkspaceFacts): string[] {
  if (workspace.removed === true) return ['workspace: nothing changed, so the worktree and its branch were removed'];
  const parts = [
    `workspace: worktree ${workspace.path}`,
    `branch ${workspace.branch}`,
    ...(workspace.commit !== undefined ? [`commit ${workspace.commit}`] : []),
    `start ${workspace.startCommit}${workspace.base !== undefined ? ` (base ${workspace.base})` : ''}`,
    ...(workspace.changed !== undefined ? [workspace.changed ? 'changed' : 'unchanged'] : []),
  ];
  const lines = [parts.join(' · ')];
  if (workspace.note !== undefined) lines.push(`note: ${workspace.note}`);
  if (workspace.dirtyRoot === true) lines.push('note: the project root had uncommitted changes that the child did not see');
  return lines;
}

const LIMIT_ADVICE = 'the run was stopped by a limit of its agent; its session and worktree are kept, so continue the task or start a new one from its branch';

/** The advice line of a failure kind, when it has one. A kind missing from the map is a type error. */
const FAILURE_ADVICE: Record<FailureKind, string | undefined> = {
  timeout: undefined,
  crashed: undefined,
  error: undefined,
  skill_mismatch: undefined,
  idle_timeout: LIMIT_ADVICE,
  max_turns: LIMIT_ADVICE,
  max_tokens: LIMIT_ADVICE,
};

/** Resident memory as a person reads it: `3.5 GB` or `210 MB`. */
function formatMemory(kb: number): string {
  const mb = kb / 1024;
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.max(1, Math.round(mb))} MB`;
}

/** The leftover lines of a result: each killed process, each still running, and a line for what a capped list left out. */
function leftoverLines(report: LeftoverReport): string[] {
  const entry = (label: string, p: LeftoverProcess) =>
    `${label}: pid ${p.pid} · ${p.command} · ${formatMemory(p.memoryKb)}${p.byWorkingDirectory === true ? ' (matched by working directory)' : ''}`;
  return [
    ...report.killed.map((p) => entry('killed leftover', p)),
    ...(report.killedMore ? [`and ${report.killedMore} more`] : []),
    ...report.running.map((p) => entry('still running (not killed)', p)),
    ...(report.runningMore ? [`and ${report.runningMore} more`] : []),
  ];
}

/** The task id comes first so it survives compaction of the parent's history. */
export function formatResult(result: Result): string {
  const head = [`task: ${result.taskId}`, ...(result.turn !== undefined ? [`turn ${result.turn}`] : []), result.agent, `status: ${result.status}`];
  if (result.failureKind !== undefined) head.push(`failure: ${result.failureKind}`);
  const lines = [head.join(' · ')];
  if (result.message !== undefined) lines.push(`message: ${result.message}`);
  const advice = result.failureKind !== undefined ? FAILURE_ADVICE[result.failureKind] : undefined;
  if (advice !== undefined) lines.push(`note: ${advice}`);
  if (result.workspace !== undefined) lines.push(...workspaceLines(result.workspace));
  if (result.leftovers !== undefined) lines.push(...leftoverLines(result.leftovers));
  if (result.heldNotDelivered !== undefined) {
    lines.push(`note: ${result.heldNotDelivered} follow-up message${result.heldNotDelivered === 1 ? '' : 's'} held for this turn did not reach the child`);
  }
  if (result.summary !== undefined) lines.push('summary:', result.summary === '' ? '(empty)' : result.summary);
  if (result.usage !== undefined) {
    const duration = result.durationMs !== undefined ? ` · duration ${Math.round(result.durationMs / 1000)}s` : '';
    lines.push(`usage: ${formatUsage(result.usage)}${duration}`);
  }
  return lines.join('\n');
}

/** What a reader knows of a task that has no result yet. */
export type StatusFacts =
  | { state: 'queued'; model?: string; place?: number }
  /** `live`: undefined when the reader did not look, null when it looked and found none. */
  | { state: 'running'; startedAt: string; live?: LiveStatus | null };

/** A task with a start time is running; a task without one has not launched, whatever its stored status says. */
export function statusFacts(task: { startedAt?: string; model?: string; queuePlace?: number; live?: LiveStatus | null }): StatusFacts {
  if (task.startedAt !== undefined) return { state: 'running', startedAt: task.startedAt, ...(task.live !== undefined ? { live: task.live } : {}) };
  return {
    state: 'queued',
    ...(task.model !== undefined ? { model: task.model } : {}),
    ...(task.queuePlace !== undefined ? { place: task.queuePlace } : {}),
  };
}

/** A last event this old or older gets a neutral note: a silent open tool is not a stuck child. */
const QUIET_EVENT_MS = 300_000;

/** An age in ms from an ISO time, or undefined when the time does not parse. */
function ageOf(iso: string, now: number): string | undefined {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? undefined : formatElapsed(now - time);
}

/** The live part of a running task's status line: its tool, turn count, last event, tokens and context, the one place its grammar lives. */
export function formatLiveStatus(live: LiveStatus, now = Date.now()): string {
  const tool = live.activeTool === undefined ? 'no tool running' : `${live.activeTool.tool} for ${ageOf(live.activeTool.startedAt, now) ?? 'unavailable'}`;
  const lastEvent = Date.parse(live.lastEventAt);
  const quiet = !Number.isNaN(lastEvent) && now - lastEvent >= QUIET_EVENT_MS;
  const silence = live.activeTool === undefined ? ' (no recent events)' : ' (tool still running, no output)';
  const note = quiet ? silence : '';
  const age = ageOf(live.lastEventAt, now);
  const context = isUnavailable(live.contextPercent) ? 'unavailable' : `${Math.round(live.contextPercent)}%`;
  return `${tool}, pi turn ${live.piTurns}, last event ${age === undefined ? 'unavailable' : `${age} ago${note}`}, tokens ${show(live.tokens)}, context ${context}`;
}

/** The status line of a task with no result: queued with its place and no clock, or running with its start time. */
export function formatStatusLine(facts: StatusFacts, now = Date.now()): string {
  if (facts.state === 'running') {
    const line = `running, started ${facts.startedAt} (${formatElapsed(now - Date.parse(facts.startedAt))} ago)`;
    if (facts.live === undefined) return line;
    return `${line}; ${facts.live === null ? 'no live status reported yet' : formatLiveStatus(facts.live, now)}`;
  }
  const model = facts.model ?? 'unknown';
  // No time waited: a number that grows while the task only waits for a slot reads as a stall.
  const where = facts.place !== undefined ? `place ${facts.place} in this session's queue` : `in another session's queue`;
  return `queued, not launched yet: no child is running; it starts when model ${model} has room (${where})`;
}

/** Put a notice on the line after the first one, so the task id still comes first. */
export function withNotice(text: string, notice: string | undefined): string {
  if (notice === undefined) return text;
  const newline = text.indexOf('\n');
  const line = `notice: ${notice}`;
  return newline < 0 ? `${text}\n${line}` : `${text.slice(0, newline)}\n${line}${text.slice(newline)}`;
}

/** The row of a listing: queued or running by its status line, anything else by its stored status. */
export function listingStatus(t: TaskListing, now = Date.now()): string {
  const status = t.status === 'running' ? formatStatusLine(statusFacts(t), now) : t.status;
  return t.workspace !== undefined ? `${status} · ${t.workspace}` : status;
}

export function completionNotice(
  taskId: string,
  status: string,
  live: TaskListing[],
  collectTool: string,
  turn?: number,
  now = Date.now(),
  workspace?: WorkspaceFacts,
): string {
  const named = turn !== undefined && turn >= 2 ? `task ${taskId} turn ${turn}` : `task ${taskId}`;
  const lines = [`${named} ${status}; collect its result with ${collectTool}.`];
  if (workspace !== undefined && workspace.removed !== true) {
    if (workspace.note !== undefined) lines.push(`Workspace: ${workspace.note}. Check ${workspace.path} and branch ${workspace.branch}.`);
    else if (workspace.commit !== undefined) lines.push(`Its work is on branch ${workspace.branch} at commit ${workspace.commit}, in ${workspace.path}.`);
    else lines.push(`Check workspace ${workspace.path} and branch ${workspace.branch} for its work.`);
  }
  if (live.length > 0) {
    lines.push('Still running:');
    for (const task of live) lines.push(`- ${task.taskId} · ${task.agent} · ${listingStatus(task, now)}`);
    lines.push('Wait for these tasks before using their results together.');
  }
  return lines.join('\n');
}

export function stopNotice(taskId: string): string {
  return `task ${taskId} was stopped; no action is needed.`;
}

/** Details from a cancelled result that need the caller's attention. */
export function cancellationDetails(result: Result): string[] {
  return [result.message, result.workspace?.note].filter((value): value is string => value !== undefined && value !== '');
}

/** Cancellation warnings are retained with the task ID so partial cleanup is visible. */
export function cancelWarnings(warnings: readonly { taskId: string; message: string }[] | undefined): string {
  return warnings?.map(({ taskId, message }) => `\ntask ${taskId}: ${message}`).join('') ?? '';
}

/** What `init <model>` reports about the starter entries: one line each. */
export function formatStarterResult(result: StarterResult): string[] {
  if (result.added.length === 0) {
    return ['all three entries (the medium tier, the general agent and the fallback agent) are already there; nothing changed'];
  }
  const name = (entry: string) => (entry === 'medium' ? 'the medium tier' : `the ${entry} agent`);
  const lines = [`added ${result.added.map(name).join(', ')}`];
  if (result.present.length > 0) lines.push(`already there: ${result.present.map(name).join(', ')}`);
  const limits = (['general', 'fallback'] as const)
    .filter((entry) => result.added.includes(entry))
    .map((entry) => `${name(entry)} max_turns ${STARTER_LIMITS[entry].max_turns} and max_tokens ${STARTER_LIMITS[entry].max_tokens}`);
  if (limits.length > 0) lines.push(`limits written to .agents/subzero.yaml (edit or remove them there): ${limits.join('; ')}`);
  return lines;
}
