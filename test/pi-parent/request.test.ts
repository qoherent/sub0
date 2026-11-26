import { describe, expect, it } from 'vitest';
import { mapPiRequest } from '../../src/pi-parent/request.js';

describe('pi subagent request', () => {
  it('maps tier words and aliases and reports ignored model values', () => {
    expect(mapPiRequest({ task: 'review', agent: 'delegate', model: 'cheapest capable' }, ['medium', 'small'], 'session')).toEqual({ delegation: { briefText: 'review', tier: 'small', parentSessionId: 'session' } });
    expect(mapPiRequest({ task: 'review', agent: 'reviewer', model: 'other/model' }, ['medium'], 'session')).toEqual({ delegation: { agent: 'reviewer', briefText: 'review', parentSessionId: 'session' }, notice: 'model "other/model" was not used' });
    expect(mapPiRequest({ task: 'review', model: 'session model' }, ['medium'], 'session')).toEqual({ delegation: { briefText: 'review', tier: 'large', parentSessionId: 'session' } });
  });
  it('AE1: maps the worktree field to the workspace of the delegation, and leaves it to the agent when it is absent', () => {
    expect(mapPiRequest({ task: 'x', worktree: true }, ['medium'], 'session')).toEqual({ delegation: { briefText: 'x', parentSessionId: 'session', workspace: 'worktree' } });
    expect(mapPiRequest({ task: 'x', worktree: false }, ['medium'], 'session')).toEqual({ delegation: { briefText: 'x', parentSessionId: 'session', workspace: 'shared' } });
    expect(mapPiRequest({ task: 'x' }, ['medium'], 'session')).toEqual({ delegation: { briefText: 'x', parentSessionId: 'session' } });
  });
  it('refuses isolation and management requests before delegating', () => {
    for (const extra of [{ isolation: 'worktree' }, { context: 'fork' }, { worktree: true, isolation: 'worktree' }]) {
      expect(mapPiRequest({ task: 'x', ...extra }, ['medium'], 'session')).toMatchObject({ error: expect.stringMatching(/isolation.*not supported/i) });
    }
    expect(mapPiRequest({ task: 'x', action: 'status' }, ['medium'], 'session')).toMatchObject({ error: expect.stringMatching(/subzero_tasks/) });
  });
  it('AE7: refuses a priority that is none of the three levels, naming them', () => {
    expect(mapPiRequest({ task: 'x', priority: 'urgent' }, ['medium'], 'session')).toEqual({ error: expect.stringMatching(/low, normal, high/) });
  });
  it('maps a priority and the metadata to the delegation, and leaves both out when absent', () => {
    expect(mapPiRequest({ task: 'x', priority: 'high', meta: { goal_id: 'g7' } }, ['medium'], 'session')).toEqual({
      delegation: { briefText: 'x', parentSessionId: 'session', priority: 'high', meta: { goal_id: 'g7' } },
    });
    expect(mapPiRequest({ task: 'x' }, ['medium'], 'session')).toEqual({ delegation: { briefText: 'x', parentSessionId: 'session' } });
  });
  it('refuses metadata over a bound, naming the limit', () => {
    const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, 'v']));
    expect(mapPiRequest({ task: 'x', meta: nine }, ['medium'], 'session')).toEqual({ error: expect.stringMatching(/at most 8 keys/) });
    expect(mapPiRequest({ task: 'x', meta: { k: 'v'.repeat(201) } }, ['medium'], 'session')).toEqual({ error: expect.stringMatching(/200 characters/) });
    expect(mapPiRequest({ task: 'x', meta: { k: 7 } }, ['medium'], 'session')).toEqual({ error: expect.stringMatching(/must be text/) });
  });
});
