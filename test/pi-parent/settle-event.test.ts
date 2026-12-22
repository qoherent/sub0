import { describe, expect, it } from 'vitest';
import { unavailableUsage, type Result } from '../../src/core/types.js';
import { SETTLE_CHANNEL, settleEvent } from '../../src/pi-parent/settle-event.js';
import type { SettleReport } from '../../src/service/delegation-service.js';

const report = (result: Partial<Result> = {}, extra: Partial<SettleReport> = {}): SettleReport => ({
  taskId: 'sz-aaaaaa',
  turn: 1,
  agent: 'builder',
  host: 'pi',
  parentSessionId: 'pi-session',
  settledAt: '2026-12-22T10:00:00.000Z',
  result: { taskId: 'sz-aaaaaa', agent: 'builder', status: 'completed', summary: 'the child said this', usage: unavailableUsage('n/a'), ...result },
  ...extra,
});

describe('settle event', () => {
  it('names its channel', () => {
    expect(SETTLE_CHANNEL).toBe('subzero:turn-settled');
  });

  it('builds the version 1 payload of a failed turn, with its metadata', () => {
    const usage = { ...unavailableUsage('n/a'), totalTokens: 1200, cost: 0.4 };
    const event = settleEvent(
      report({ status: 'failed', failureKind: 'timeout', message: 'timed out after 30s', durationMs: 31000, usage }, { meta: { goal_id: 'g7' } }),
    );
    expect(event).toEqual({
      version: 1,
      sessionId: 'pi-session',
      taskId: 'sz-aaaaaa',
      turn: 1,
      agent: 'builder',
      host: 'pi',
      status: 'failed',
      failureKind: 'timeout',
      message: 'timed out after 30s',
      durationMs: 31000,
      usage,
      settledAt: '2026-12-22T10:00:00.000Z',
      meta: { goal_id: 'g7' },
    });
  });

  it('omits sessionId when no parent session id is recorded', () => {
    const event = settleEvent(report({}, { parentSessionId: undefined }));
    expect(event).not.toHaveProperty('sessionId');
    expect(event.host).toBe('pi');
    expect(event.settledAt).toBe('2026-12-22T10:00:00.000Z');
  });

  it('leaves the child summary out', () => {
    expect(JSON.stringify(settleEvent(report()))).not.toContain('the child said this');
  });

  it('keeps an unavailable measure unavailable, never zero', () => {
    const event = settleEvent(report());
    expect(event.usage.totalTokens).toEqual({ unavailable: 'n/a' });
    expect(event.usage.cost).toEqual({ unavailable: 'n/a' });
  });

  it('fills usage with all-unavailable measures when the result has none, and carries no duration then', () => {
    const { usage: _usage, ...bare } = report({ status: 'cancelled' }).result;
    const event = settleEvent({ ...report(), result: bare as Result });
    expect(Object.values(event.usage).every((measure) => typeof measure === 'object' && 'unavailable' in (measure as object))).toBe(true);
    expect(event).not.toHaveProperty('durationMs');
  });

  it('passes the worktree facts through and gives an empty map when the task has no metadata', () => {
    const workspace = { kind: 'worktree' as const, path: '/w', branch: 'subzero/sz-aaaaaa', startCommit: 'abc', commit: 'def', changed: true };
    const event = settleEvent(report({ workspace, turn: 2 }, { turn: 2 }));
    expect(event.workspace).toEqual(workspace);
    expect(event.meta).toEqual({});
    expect(event.turn).toBe(2);
  });

  it('carries the base ref in the worktree facts of a stacked task, and the facts of a task with no base are unchanged', () => {
    const facts = { kind: 'worktree' as const, path: '/w', branch: 'subzero/sz-bbbbbb', startCommit: 'abc', commit: 'def', changed: true };
    expect(settleEvent(report({ workspace: { ...facts, base: 'subzero/sz-aaaaaa' } })).workspace).toEqual({ ...facts, base: 'subzero/sz-aaaaaa' });
    expect(settleEvent(report({ workspace: facts })).workspace).toEqual(facts);
    expect(settleEvent(report({ workspace: facts })).workspace).not.toHaveProperty('base');
  });

  it('carries no failure fields for a completed turn', () => {
    const event = settleEvent(report());
    expect(event).not.toHaveProperty('failureKind');
    expect(event).not.toHaveProperty('message');
    expect(event).not.toHaveProperty('workspace');
  });

  it('carries the failure kind of a limit trip and no leftovers', () => {
    const leftovers = { killed: [{ pid: 9, command: 'pytest', memoryKb: 1 }], running: [] };
    const event = settleEvent(report({ status: 'failed', failureKind: 'idle_timeout', message: 'idle_timeout 5s: no pi event for 6s', leftovers }));
    expect(event).toMatchObject({ version: 1, status: 'failed', failureKind: 'idle_timeout', message: 'idle_timeout 5s: no pi event for 6s' });
    expect(JSON.stringify(event)).not.toContain('leftover');
    expect(JSON.stringify(event)).not.toContain('pytest');
  });
});
