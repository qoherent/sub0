import { describe, expect, it } from 'vitest';
import { formatInterval, heartbeatHeadline, stillRunningClause } from '../../src/pi-parent/replies.js';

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
});
