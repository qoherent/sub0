// @sigil implements design/pi-extension.sigil PiExtension (coordinator replies)
import type { DiscardReply } from '../service/delegation-service.js';
import { describeDiscardReply } from '../service/status-text.js';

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
