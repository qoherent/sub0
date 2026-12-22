import { describe, expect, it } from 'vitest';
import { unavailableUsage } from '../../src/core/types.js';
import { anyHeadline, formatDiscardBatch, formatTaskListing, heartbeatHeadline, stillRunningClause } from '../../src/parent/replies.js';
import { MCP_PARENT_TOOL_NAMES, PI_TOOL_NAMES } from '../../src/parent/tool-names.js';
import type { CollectReply, TaskListing } from '../../src/service/delegation-service.js';

describe('shared parent replies', () => {
  it('renders tool names for pi by default and MCP when configured', () => {
    expect(stillRunningClause(2)).toContain('subzero_await');
    expect(stillRunningClause(2, MCP_PARENT_TOOL_NAMES)).toContain('call await again');
    expect(heartbeatHeadline({ seconds: 60, results: 1, running: 2 }, PI_TOOL_NAMES)).toContain('subzero_continue');
    expect(heartbeatHeadline({ seconds: 60, results: 1, running: 2 }, MCP_PARENT_TOOL_NAMES)).toContain('Call await again to keep waiting, continue to steer a task, or cancel to stop one.');
  });

  it('renders anyHeadline using the active host tool names', () => {
    const replies: CollectReply[] = [
      { kind: 'result', result: { taskId: 'sz-aaaaaa', agent: 'builder', status: 'completed', summary: 'ok', usage: unavailableUsage('n/a') } },
      { kind: 'running', taskId: 'sz-bbbbbb', startedAt: '2026-12-22T10:00:00Z' },
    ];
    expect(anyHeadline(replies, PI_TOOL_NAMES)).toContain('subzero_await');
    expect(anyHeadline(replies, MCP_PARENT_TOOL_NAMES)).toContain('call await again');
  });

  it('uses the active tasks tool name in default settled count footer', () => {
    const tasks: TaskListing[] = [
      {
        taskId: 'sz-aaaaaa',
        agent: 'builder',
        status: 'completed',
        createdAt: '2026-12-22T10:00:00Z',
        updatedAt: '2026-12-22T10:00:00Z',
        enqueuedAt: '2026-12-22T10:00:00Z',
      },
    ];
    expect(formatTaskListing(tasks, 'default', Date.now(), MCP_PARENT_TOOL_NAMES)).toContain('tasks status "settled"');
  });

  it('summarizes discard batch counts in input order', () => {
    const text = formatDiscardBatch([
      { kind: 'discarded', taskId: 'sz-aaaaaa', steps: ['removed worktree'] },
      { kind: 'refused', taskId: 'sz-bbbbbb', reason: 'no such task' },
    ]);
    expect(text).toContain('discard: 1 discarded, 1 not discarded');
    expect(text.indexOf('sz-aaaaaa')).toBeLessThan(text.indexOf('sz-bbbbbb'));
  });
});
