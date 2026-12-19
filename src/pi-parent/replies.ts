// @sigil implements design/pi-extension.sigil PiExtension (coordinator replies)
import type { DiscardReply, TaskListing } from '../service/delegation-service.js';
import { describeDiscardReply, listingStatus } from '../service/status-text.js';

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** The one sentence that tells a coordinator what to do about tasks that are still running; no reply says not to await them. */
export function stillRunningClause(count: number): string {
  return `${count} still running: call subzero_await again if you need their results before finishing this turn, or end your turn to receive their completion notices in an interactive session`;
}

/** An interval in seconds, named in the largest whole unit that holds it. */
export function formatInterval(seconds: number): string {
  const unit = (size: number, one: string, many: string) => {
    const count = seconds / size;
    return `${count} ${count === 1 ? one : many}`;
  };
  if (seconds >= 3600 && seconds % 3600 === 0) return unit(3600, 'hour', 'hours');
  if (seconds >= 60 && seconds % 60 === 0) return unit(60, 'minute', 'minutes');
  return unit(1, 'second', 'seconds');
}

/** The first line of a heartbeat return: routine, nothing stopped, what came back, and what the coordinator can do next. */
export function heartbeatHeadline(counts: { seconds: number; results: number; running: number }): string {
  const { seconds, results, running } = counts;
  const given = results === 0
    ? 'no result is given below'
    : `${results} ${plural(results, 'result is', 'results are')} given below`;
  return `heartbeat: this call waited ${formatInterval(seconds)} and returns a status snapshot; the pause is routine and no task was stopped. `
    + `${given}; ${running} ${plural(running, 'task is', 'tasks are')} still running. `
    + 'Long compute, compile or training steps can run without output, so check a status line before you cancel a task. '
    + 'Call subzero_await again to keep waiting, subzero_continue to steer a task, or subzero_cancel to stop one.';
}

/** What a discard of a list of ids answers: how many were discarded, then one line for each id in the order given. */
export function formatDiscardBatch(replies: readonly DiscardReply[]): string {
  const discarded = replies.filter((reply) => reply.kind === 'discarded').length;
  return [`discard: ${discarded} discarded, ${replies.length - discarded} not discarded`, ...replies.map(describeDiscardReply)].join('\n');
}

/** The values a caller may give `subzero_tasks` as its status. */
export const STATUS_VALUES = ['running', 'settled', 'all'] as const;
export type StatusFilter = 'default' | (typeof STATUS_VALUES)[number];

/** The status argument of `subzero_tasks`: none, one of the three values, or an error that names them. */
export function parseStatusFilter(value: unknown): { filter: StatusFilter } | { error: string } {
  if (value === undefined) return { filter: 'default' };
  const known = STATUS_VALUES.find((status) => status === value);
  if (known !== undefined) return { filter: known };
  return { error: 'status must be "running", "settled" or "all"' };
}

const SETTLED_ORDER = ['completed', 'truncated', 'failed', 'cancelled', 'abandoned'] as const;
const newestFirst = (a: TaskListing, b: TaskListing) => b.createdAt.localeCompare(a.createdAt) || b.taskId.localeCompare(a.taskId);

/**
 * A listing of the session's tasks in one of four views: what runs or waits now (running tasks by start time, oldest first,
 * then queued tasks in arrival order), the settled ones, or every task newest first. With no status the first view is
 * followed by one line that counts the settled tasks and says how to list them.
 */
export function formatTaskListing(tasks: readonly TaskListing[], filter: StatusFilter, now = Date.now()): string {
  const row = (task: TaskListing) => `${task.taskId} · ${task.agent} · ${listingStatus(task, now)}`;
  const settled = tasks.filter((task) => task.status !== 'running');
  if (filter === 'all') return tasks.length === 0 ? 'no tasks' : [...tasks].sort(newestFirst).map(row).join('\n');
  if (filter === 'settled') return settled.length === 0 ? 'no settled tasks' : [...settled].sort(newestFirst).map(row).join('\n');
  const active = tasks.filter((task) => task.status === 'running');
  const started = active.filter((task) => task.startedAt !== undefined).sort((a, b) => a.startedAt!.localeCompare(b.startedAt!) || a.taskId.localeCompare(b.taskId));
  const waiting = active.filter((task) => task.startedAt === undefined).sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt) || a.taskId.localeCompare(b.taskId));
  const lines = [...started, ...waiting].map(row);
  if (filter === 'running') return lines.length === 0 ? 'no running or queued tasks' : lines.join('\n');
  if (tasks.length === 0) return 'no tasks';
  if (lines.length === 0) lines.push('no running or queued tasks');
  if (settled.length > 0) {
    const counts = SETTLED_ORDER.flatMap((status) => {
      const count = settled.filter((task) => task.status === status).length;
      return count > 0 ? [`${count} ${status}`] : [];
    });
    lines.push(`${settled.length} settled ${plural(settled.length, 'task', 'tasks')} not listed (${counts.join(', ')}); list them with subzero_tasks status "settled" or "all", or read one with subzero_tasks task <id>`);
  }
  return lines.join('\n');
}
