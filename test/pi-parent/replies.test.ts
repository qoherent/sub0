import { describe, expect, it } from 'vitest';
import type { TaskListing } from '../../src/service/delegation-service.js';
import { formatDiscardBatch, formatInterval, formatTaskListing, heartbeatHeadline, parseStatusFilter, stillRunningClause } from '../../src/pi-parent/replies.js';

describe('pi coordinator replies', () => {
  it('words the still-running clause neutrally, with its count', () => {
    expect(stillRunningClause(2)).toBe(
      '2 still running: call subzero_await again if you need their results before finishing this turn, or end your turn to receive their completion notices in an interactive session',
    );
    expect(stillRunningClause(1)).toMatch(/^1 still running: call subzero_await again/);
    expect(stillRunningClause(3)).not.toMatch(/do not await/);
  });

  it('names an interval in the largest whole unit that fits', () => {
    expect(formatInterval(600)).toBe('10 minutes');
    expect(formatInterval(60)).toBe('1 minute');
    expect(formatInterval(20)).toBe('20 seconds');
    expect(formatInterval(1)).toBe('1 second');
    expect(formatInterval(0.3)).toBe('0.3 seconds');
    expect(formatInterval(90)).toBe('90 seconds');
    expect(formatInterval(3600)).toBe('1 hour');
    expect(formatInterval(7200)).toBe('2 hours');
  });

  it('heartbeat headline counts the results and the running tasks, and says no task was stopped', () => {
    const text = heartbeatHeadline({ seconds: 600, results: 1, running: 2 });
    expect(text).toMatch(/^heartbeat: /);
    expect(text).toContain('10 minutes');
    expect(text).toMatch(/routine/);
    expect(text).toMatch(/no task was stopped/);
    expect(text).toContain('1 result is given below');
    expect(text).toContain('2 tasks are still running');
    expect(text).toMatch(/compute, compile or training steps can run without output/);
    for (const tool of ['subzero_await', 'subzero_continue', 'subzero_cancel']) expect(text).toContain(tool);
  });

  it('heartbeat headline reads singular and none counts', () => {
    expect(heartbeatHeadline({ seconds: 20, results: 0, running: 1 })).toMatch(/no result is given below; 1 task is still running/);
    expect(heartbeatHeadline({ seconds: 20, results: 2, running: 1 })).toContain('2 results are given below');
  });

  it('formats a discard list as a count line and one line for each id, in the order given', () => {
    const text = formatDiscardBatch([
      { kind: 'discarded', taskId: 'sz-aaaaaa', steps: ['removed worktree', 'deleted branch'] },
      { kind: 'refused', taskId: 'sz-bbbbbb', reason: 'task sz-bbbbbb is still running' },
      { kind: 'discarded', taskId: 'sz-cccccc', steps: ['removed worktree'] },
    ]);
    expect(text.split('\n')).toEqual([
      'discard: 2 discarded, 1 not discarded',
      'task: sz-aaaaaa · discarded: removed worktree; deleted branch',
      'task: sz-bbbbbb · not discarded: task sz-bbbbbb is still running',
      'task: sz-cccccc · discarded: removed worktree',
    ]);
  });
});

describe('pi task listing views', () => {
  const NOW = Date.parse('2026-01-02T00:00:00.000Z');
  const at = (minutes: number) => new Date(Date.parse('2026-01-01T00:00:00.000Z') + minutes * 60_000).toISOString();
  const row = (taskId: string, minutes: number, extra: Partial<TaskListing> = {}): TaskListing => ({
    taskId, agent: 'helper', status: 'completed', createdAt: at(minutes), updatedAt: at(minutes), enqueuedAt: at(minutes), ...extra,
  });
  const running = (taskId: string, created: number, started: number): TaskListing =>
    row(taskId, created, { status: 'running', startedAt: at(started), live: null });
  const queued = (taskId: string, created: number): TaskListing => row(taskId, created, { status: 'running', model: 'local/qwen', queuePlace: created });
  const ids = (text: string) => text.split('\n').map((line) => line.slice(0, 9));

  it('parses a status filter: none, the three values, and an error that names them for anything else', () => {
    expect(parseStatusFilter(undefined)).toEqual({ filter: 'default' });
    for (const value of ['running', 'settled', 'all'] as const) expect(parseStatusFilter(value)).toEqual({ filter: value });
    for (const bad of ['Running', 'done', '', 'queued']) {
      expect(parseStatusFilter(bad)).toEqual({ error: 'status must be "running", "settled" or "all"' });
    }
  });

  it('covers AE3: the default view lists running tasks with their live line and counts the settled ones', () => {
    const tasks = [
      ...Array.from({ length: 37 }, (_, i) => row(`sz-aaa${String(i).padStart(3, '0').replace(/\d/g, (d) => 'abcdefghij'[Number(d)]!)}`, i)),
      row('sz-failaa', 40, { status: 'failed' }), row('sz-failbb', 41, { status: 'failed' }), row('sz-cancaa', 42, { status: 'cancelled' }),
      running('sz-runaaa', 50, 52), running('sz-runbbb', 51, 51), running('sz-runccc', 53, 60),
    ];
    const lines = formatTaskListing(tasks, 'default', NOW).split('\n');
    expect(lines).toHaveLength(4);
    expect(lines.slice(0, 3).map((l) => l.slice(0, 9))).toEqual(['sz-runbbb', 'sz-runaaa', 'sz-runccc']);
    expect(lines[0]).toMatch(/running, started .*; no live status reported yet/);
    expect(lines[3]).toBe('40 settled tasks not listed (37 completed, 2 failed, 1 cancelled); list them with subzero_tasks status "settled" or "all", or read one with subzero_tasks task <id>');
  });

  it('orders running tasks by start time and then queued tasks in arrival order, and keeps a queued row\'s place text', () => {
    const text = formatTaskListing([queued('sz-queue2', 6), running('sz-runnew', 1, 9), queued('sz-queue1', 5), running('sz-runold', 2, 3)], 'running', NOW);
    expect(text.split('\n').map((l) => l.slice(0, 9))).toEqual(['sz-runold', 'sz-runnew', 'sz-queue1', 'sz-queue2']);
    expect(text).toMatch(/sz-queue1 · helper · queued, not launched yet: no child is running; it starts when model local\/qwen has room \(place 5/);
    expect(text).not.toMatch(/settled/);
  });

  it('lists settled and all views newest first by creation time and then task id', () => {
    const tasks = [row('sz-oldest', 1), running('sz-runnin', 5, 5), row('sz-sameaa', 3), row('sz-samebb', 3)];
    expect(ids(formatTaskListing(tasks, 'settled', NOW))).toEqual(['sz-samebb', 'sz-sameaa', 'sz-oldest']);
    expect(ids(formatTaskListing(tasks, 'all', NOW))).toEqual(['sz-runnin', 'sz-samebb', 'sz-sameaa', 'sz-oldest']);
    expect(formatTaskListing(tasks, 'all', NOW)).not.toMatch(/not listed/);
  });

  it('breaks the settled count down in a fixed order, omits zeros and reads singular for one', () => {
    const tasks = [row('sz-abando', 1, { status: 'abandoned' }), row('sz-trunca', 2, { status: 'truncated' }), row('sz-compl1', 3), row('sz-compl2', 4)];
    expect(formatTaskListing(tasks, 'default', NOW)).toContain('4 settled tasks not listed (2 completed, 1 truncated, 1 abandoned);');
    expect(formatTaskListing([row('sz-onlyon', 1)], 'default', NOW)).toContain('1 settled task not listed (1 completed);');
  });

  it('says so when a view is empty', () => {
    expect(formatTaskListing([], 'default', NOW)).toBe('no tasks');
    expect(formatTaskListing([], 'all', NOW)).toBe('no tasks');
    expect(formatTaskListing([], 'running', NOW)).toBe('no running or queued tasks');
    expect(formatTaskListing([], 'settled', NOW)).toBe('no settled tasks');
    expect(formatTaskListing([row('sz-onlyon', 1)], 'running', NOW)).toBe('no running or queued tasks');
    expect(formatTaskListing([row('sz-onlyon', 1)], 'default', NOW).split('\n')[0]).toBe('no running or queued tasks');
    expect(formatTaskListing([running('sz-runnin', 1, 1)], 'settled', NOW)).toBe('no settled tasks');
  });
});
