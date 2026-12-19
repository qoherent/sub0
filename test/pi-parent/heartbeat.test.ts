import { describe, expect, it } from 'vitest';
import type { CollectReply } from '../../src/service/delegation-service.js';
import { ACTIVITY_WINDOW_MS, decideHeartbeat, secondsToMs, taskStateOf, type AwaitedTaskState } from '../../src/pi-parent/heartbeat.js';

const NOW = Date.parse('2026-12-19T12:00:00.000Z');
const S = 1000;
/** A running task whose last event is `ageSeconds` old at NOW. */
const running = (ageSeconds: number): AwaitedTaskState => ({ kind: 'running', live: { lastEventAt: new Date(NOW - ageSeconds * S).toISOString() } });
const QUIET_START: AwaitedTaskState = { kind: 'running', live: null };
const QUEUED: AwaitedTaskState = { kind: 'queued' };
const SETTLED: AwaitedTaskState = { kind: 'settled' };
const RETURN = { kind: 'return' } as const;
const defer = (seconds: number) => ({ kind: 'defer', delayMs: seconds * S }) as const;

/** The decision at `waited` seconds, with the figures of the acceptance examples (seconds in, milliseconds to the function). */
function decide(waited: number, tasks: AwaitedTaskState[], heartbeat = 600, ceiling = 1800) {
  return decideHeartbeat({ waitedMs: waited * S, heartbeatMs: heartbeat * S, ceilingMs: ceiling * S, nowMs: NOW, tasks });
}

describe('the heartbeat decision', () => {
  it('defers while one running task streams, and returns at the ceiling (AE1)', () => {
    expect(decide(600, [running(5)])).toEqual(defer(600));
    expect(decide(1200, [running(5)])).toEqual(defer(600));
    expect(decide(1800, [running(5)])).toEqual(RETURN);
  });

  it('returns when any running task is quiet (AE2)', () => {
    expect(decide(600, [running(5), running(240)])).toEqual(RETURN);
  });

  it('leaves queued tasks out of the check, and returns when only queued tasks are awaited (AE3)', () => {
    expect(decide(600, [running(5), QUEUED])).toEqual(defer(600));
    expect(decide(600, [QUEUED])).toEqual(RETURN);
    expect(decide(600, [QUEUED, QUEUED])).toEqual(RETURN);
  });

  it('counts a running task with no live status as quiet (AE4)', () => {
    expect(decide(600, [QUIET_START])).toEqual(RETURN);
    expect(decide(600, [running(5), QUIET_START])).toEqual(RETURN);
  });

  it('checks only at the interval: a task quiet since 650 s defers at 600 and returns at 1200 (AE5)', () => {
    expect(decide(600, [running(5)])).toEqual(defer(600));
    expect(decide(1200, [running(550)])).toEqual(RETURN);
  });

  it('shortens the last delay so the call returns at the ceiling (AE6)', () => {
    expect(decide(600, [running(5)], 600, 1000)).toEqual(defer(400));
    expect(decide(1000, [running(5)], 600, 1000)).toEqual(RETURN);
  });

  it('returns at the first check when the ceiling equals the heartbeat (AE7)', () => {
    expect(decide(600, [running(5)], 600, 600)).toEqual(RETURN);
  });

  it('adds whole milliseconds with no floating-point remainder (KTD6)', () => {
    const heartbeatMs = secondsToMs(0.3);
    const ceilingMs = secondsToMs(0.3 * 3);
    expect(heartbeatMs).toBe(300);
    expect(ceilingMs).toBe(900);
    let waitedMs = heartbeatMs;
    const delays: number[] = [heartbeatMs];
    for (;;) {
      const decision = decideHeartbeat({ waitedMs, heartbeatMs, ceilingMs, nowMs: NOW, tasks: [running(0)] });
      if (decision.kind === 'return') break;
      delays.push(decision.delayMs);
      waitedMs += decision.delayMs;
    }
    expect(delays).toEqual([300, 300, 300]);
    expect(waitedMs).toBe(900);
  });

  it('rounds seconds to whole milliseconds', () => {
    expect(secondsToMs(0.1 + 0.2)).toBe(300);
    expect(secondsToMs(600)).toBe(600_000);
    expect(secondsToMs(2147483)).toBe(2147483000);
    // A value below half a millisecond still advances the waited total, so a check can never re-arm with no delay.
    expect(secondsToMs(0.0001)).toBe(1);
    const heartbeatMs = secondsToMs(0.0001);
    const decision = decideHeartbeat({ waitedMs: heartbeatMs, heartbeatMs, ceilingMs: secondsToMs(0.0003), nowMs: NOW, tasks: [running(0)] });
    expect(decision).toEqual({ kind: 'defer', delayMs: 1 });
  });

  it('counts exactly 60 s as active and 60.001 s as quiet', () => {
    expect(ACTIVITY_WINDOW_MS).toBe(60_000);
    expect(decide(600, [running(60)])).toEqual(defer(600));
    const justOver: AwaitedTaskState = { kind: 'running', live: { lastEventAt: new Date(NOW - 60_001).toISOString() } };
    expect(decide(600, [justOver])).toEqual(RETURN);
  });

  it('counts a last event in the future as active', () => {
    expect(decide(600, [running(-3)])).toEqual(defer(600));
  });

  it('counts a last event that does not parse as quiet', () => {
    expect(decide(600, [{ kind: 'running', live: { lastEventAt: 'not-a-time' } }])).toEqual(RETURN);
  });

  it('ignores tasks that are not pending, and returns when they are all there is', () => {
    expect(decide(600, [SETTLED])).toEqual(RETURN);
    expect(decide(600, [SETTLED, SETTLED])).toEqual(RETURN);
    expect(decide(600, [running(5), SETTLED])).toEqual(defer(600));
  });

  it('returns with no tasks at all', () => {
    expect(decide(600, [])).toEqual(RETURN);
  });
});

describe('the state of an awaited task, from a non-marking peek', () => {
  const live = { piTurns: 1, lastEventAt: '2026-12-19T11:59:55.000Z', tokens: 1, contextPercent: 1, updatedAt: '2026-12-19T11:59:55.000Z' };
  it('reads a running reply with its live status, or null when it has none', () => {
    const withLive = { kind: 'running', taskId: 'sz-a', startedAt: 'x', live } as unknown as CollectReply;
    expect(taskStateOf(withLive)).toEqual({ kind: 'running', live: { lastEventAt: live.lastEventAt } });
    expect(taskStateOf({ kind: 'running', taskId: 'sz-a', startedAt: 'x', live: null })).toEqual({ kind: 'running', live: null });
    expect(taskStateOf({ kind: 'running', taskId: 'sz-a', startedAt: 'x' })).toEqual({ kind: 'running', live: null });
  });

  it('reads a queued reply as queued and every other reply as not pending', () => {
    expect(taskStateOf({ kind: 'queued' } as unknown as CollectReply)).toEqual({ kind: 'queued' });
    expect(taskStateOf({ kind: 'delivered', taskId: 'sz-a', turn: 1, status: 'success' } as unknown as CollectReply)).toEqual({ kind: 'settled' });
    expect(taskStateOf({ kind: 'other_process', taskId: 'sz-a', enqueuedAt: 'x', live } as unknown as CollectReply)).toEqual({ kind: 'settled' });
    expect(taskStateOf({ kind: 'not_found', taskId: 'sz-a' })).toEqual({ kind: 'settled' });
  });
});
