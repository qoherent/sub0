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
  it('AE1: maps base to the delegation and leaves it out when absent', () => {
    expect(mapPiRequest({ task: 'x', base: 'sz-aaaaaa' }, ['medium'], 'session')).toEqual({ delegation: { briefText: 'x', parentSessionId: 'session', base: 'sz-aaaaaa' } });
    expect(mapPiRequest({ task: 'x', base: 'main', worktree: true }, ['medium'], 'session')).toEqual({ delegation: { briefText: 'x', parentSessionId: 'session', workspace: 'worktree', base: 'main' } });
    // An empty base is passed on; the service refuses it as naming no commit.
    expect(mapPiRequest({ task: 'x', base: '' }, ['medium'], 'session')).toEqual({ delegation: { briefText: 'x', parentSessionId: 'session', base: '' } });
    expect(mapPiRequest({ task: 'x' }, ['medium'], 'session')).not.toHaveProperty('delegation.base');
  });
  it('AE2: refuses base with worktree false, and a base that is not text', () => {
    expect(mapPiRequest({ task: 'x', base: 'main', worktree: false }, ['medium'], 'session')).toEqual({ error: 'base needs a worktree, but worktree is false; omit base or omit worktree' });
    for (const base of [7, true, null, ['main'], {}]) {
      expect(mapPiRequest({ task: 'x', base: base as never }, ['medium'], 'session')).toEqual({ error: 'base must be text' });
    }
  });
  it('refuses isolation and management requests before delegating', () => {
    for (const extra of [{ isolation: 'worktree' }, { context: 'fork' }, { worktree: true, isolation: 'worktree' }]) {
      expect(mapPiRequest({ task: 'x', ...extra }, ['medium'], 'session')).toMatchObject({ error: expect.stringMatching(/isolation.*not supported/i) });
    }
    expect(mapPiRequest({ task: 'x', action: 'status' }, ['medium'], 'session')).toMatchObject({ error: expect.stringMatching(/subzero_tasks/) });
  });
  it('covers R11: the management-field error names every tool, whatever the action', () => {
    const text = 'To manage tasks use subzero_tasks (list or inspect), subzero_await (collect results), subzero_continue (send a follow-up message to a task), subzero_cancel or subzero_discard; subagent only starts a task';
    for (const extra of [{ action: 'continue' }, { action: 'status' }, { action: 'list' }, { workflow: 'x' }, { workflow_name: 'x' }]) {
      expect(mapPiRequest({ task: 'x', ...extra }, ['medium'], 'session')).toEqual({ error: text });
    }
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
  it('maps a valid key to the delegation, leaves it out when absent, and refuses a bad one without echoing it', () => {
    expect(mapPiRequest({ task: 'x', key: 'a4' }, ['medium'], 'session')).toEqual({ delegation: { briefText: 'x', parentSessionId: 'session', key: 'a4' } });
    expect(mapPiRequest({ task: 'x' }, ['medium'], 'session')).not.toHaveProperty('delegation.key');
    for (const key of ['', 'k'.repeat(65), 'has space', 'new\nline', 7]) {
      expect(mapPiRequest({ task: 'x', key }, ['medium'], 'session')).toEqual({ error: expect.stringMatching(/1 to 64 characters/) });
    }
    expect(JSON.stringify(mapPiRequest({ task: 'x', key: 'secret value' }, ['medium'], 'session'))).not.toContain('secret value');
  });
  it('refuses metadata over a bound, naming the limit', () => {
    const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, 'v']));
    expect(mapPiRequest({ task: 'x', meta: nine }, ['medium'], 'session')).toEqual({ error: expect.stringMatching(/at most 8 keys/) });
    expect(mapPiRequest({ task: 'x', meta: { k: 'v'.repeat(201) } }, ['medium'], 'session')).toEqual({ error: expect.stringMatching(/200 characters/) });
    expect(mapPiRequest({ task: 'x', meta: { k: 7 } }, ['medium'], 'session')).toEqual({ error: expect.stringMatching(/must be text/) });
  });
});
