import { describe, expect, it } from 'vitest';
import { RunActivity } from '../../src/pi/activity.js';

function clocked() {
  let t = 1_000;
  const activity = new RunActivity(() => t);
  return { activity, advance: (ms: number) => (t += ms), at: () => t };
}

const start = (id: string, tool = 'bash') => ({ type: 'tool_execution_start', toolCallId: id, toolName: tool });
const end = (id: string, tool = 'bash') => ({ type: 'tool_execution_end', toolCallId: id, toolName: tool });

describe('RunActivity', () => {
  it('moves the clock on any event, including one of an unrecognized type, and on no response', () => {
    const { activity, advance, at } = clocked();
    advance(500);
    activity.onEvent({ type: 'message_update' });
    expect(activity.lastEventAt).toBe(at());
    advance(500);
    activity.onEvent({ type: 'something_new_in_pi_9' });
    expect(activity.lastEventAt).toBe(at());
    const stamped = activity.lastEventAt;
    advance(500);
    activity.onEvent({ type: 'response' });
    expect(activity.lastEventAt).toBe(stamped);
  });

  it('counts a model round at each turn_start', () => {
    const { activity } = clocked();
    expect(activity.onEvent({ type: 'turn_start' })).toBe(1);
    activity.onEvent({ type: 'message_end' });
    expect(activity.onEvent({ type: 'turn_start' })).toBe(2);
    expect(activity.piTurns).toBe(2);
  });

  it('ignores an end for a tool call it never saw start', () => {
    const { activity } = clocked();
    activity.onEvent(end('ghost', 'edit'));
    expect(activity.activeTool()).toBeUndefined();
    expect(activity.lastActiveTool()).toBeUndefined();
    expect(activity.describeLastTool()).toBe('none');
  });

  it('reports the earlier-started of two open tools as active, and the last finished one after the rest end', () => {
    const { activity, advance } = clocked();
    activity.onEvent(start('a', 'read'));
    advance(100);
    activity.onEvent(start('b', 'bash'));
    expect(activity.activeTool()).toMatchObject({ tool: 'read' });
    expect(activity.describeLastTool()).toBe('read (still running)');
    advance(100);
    activity.onEvent(end('a', 'read'));
    expect(activity.activeTool()).toMatchObject({ tool: 'bash' });
    activity.onEvent(end('b', 'bash'));
    expect(activity.activeTool()).toBeUndefined();
    expect(activity.lastActiveTool()).toBe('bash');
    expect(activity.describeLastTool()).toBe('bash');
  });

  it('fills a status with the active tool and its start, the event time, and unavailable usage until it is set', () => {
    const { activity, advance } = clocked();
    activity.onEvent({ type: 'turn_start' });
    advance(250);
    activity.onEvent(start('a', 'bash'));
    advance(250);
    const status = activity.status();
    expect(status).toMatchObject({ piTurns: 1, activeTool: { tool: 'bash', startedAt: new Date(1_250).toISOString() }, lastEventAt: new Date(1_250).toISOString(), updatedAt: new Date(1_500).toISOString() });
    expect(status.tokens).toMatchObject({ unavailable: expect.any(String) });
    expect(status.contextPercent).toMatchObject({ unavailable: expect.any(String) });
    activity.setTokens(9000);
    activity.setContextPercent(12.5);
    expect(activity.status()).toMatchObject({ tokens: 9000, contextPercent: 12.5 });
  });

  it('leaves activeTool out of a status when no tool is open', () => {
    const { activity } = clocked();
    expect(activity.status()).not.toHaveProperty('activeTool');
  });
});
