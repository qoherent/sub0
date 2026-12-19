// @sigil implements design/pi-extension.sigil PiExtension (activity-aware heartbeat)
import type { CollectReply } from '../service/delegation-service.js';
import { pendingOf } from '../service/status-text.js';

/** A running task is active when its last event is no older than this. It sits well above the child's 5 s live-status update. */
export const ACTIVITY_WINDOW_MS = 60_000;

/** What the heartbeat check needs to know of one awaited task. Settled covers every task that is not pending in this process. */
export type AwaitedTaskState =
  | { kind: 'running'; live: { lastEventAt: string } | null }
  | { kind: 'queued' }
  | { kind: 'settled' };

export type HeartbeatDecision = { kind: 'return' } | { kind: 'defer'; delayMs: number };

/**
 * Seconds as whole milliseconds, so that delays and the waited total add without a floating-point remainder. At least 1 ms:
 * a zero delay would never advance the waited total, and an active task would be peeked in a tight loop.
 */
export function secondsToMs(seconds: number): number {
  return Math.max(1, Math.round(seconds * 1000));
}

/** The state of one awaited task from a non-marking peek. A reply with a result, a delivered marker or another process is not pending. */
export function taskStateOf(reply: CollectReply): AwaitedTaskState {
  const pending = pendingOf(reply);
  if (pending === undefined) return { kind: 'settled' };
  if (pending.kind === 'queued') return { kind: 'queued' };
  return { kind: 'running', live: pending.live ? { lastEventAt: pending.live.lastEventAt } : null };
}

function isActive(state: Extract<AwaitedTaskState, { kind: 'running' }>, nowMs: number): boolean {
  if (state.live === null) return false;
  const lastEventMs = Date.parse(state.live.lastEventAt);
  // A time that does not parse is quiet. A time in the future (clock skew) gives a negative age, which is active.
  return Number.isFinite(lastEventMs) && nowMs - lastEventMs <= ACTIVITY_WINDOW_MS;
}

/**
 * What a subzero_await does when an interval ends: return the snapshot, or wait on for `delayMs`. It returns at the
 * ceiling, when no awaited task is running, and when any running task is quiet; otherwise it defers one interval,
 * or what is left of the ceiling when that is shorter. All times are whole milliseconds.
 */
export function decideHeartbeat(input: {
  waitedMs: number;
  heartbeatMs: number;
  ceilingMs: number;
  nowMs: number;
  tasks: readonly AwaitedTaskState[];
}): HeartbeatDecision {
  const { waitedMs, heartbeatMs, ceilingMs, nowMs, tasks } = input;
  if (waitedMs >= ceilingMs) return { kind: 'return' };
  const runningTasks = tasks.filter((task): task is Extract<AwaitedTaskState, { kind: 'running' }> => task.kind === 'running');
  if (runningTasks.length === 0) return { kind: 'return' };
  if (!runningTasks.every((task) => isActive(task, nowMs))) return { kind: 'return' };
  return { kind: 'defer', delayMs: Math.min(heartbeatMs, ceilingMs - waitedMs) };
}
