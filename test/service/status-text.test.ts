import { describe, expect, it } from 'vitest';
import type { FailureKind, LiveStatus } from '../../src/core/types.js';
import { badTaskIdAt, completionNotice, describeContinueReply, describeDiscardReply, describeTaskReply, describeWorkspace, formatAttachInvocation, formatElapsed, formatLiveStatus, formatResult, formatStatusLine, invalidTaskIdText, listingStatus, sessionTasksText, formatStarterResult, statusFacts, stopNotice, uniqueIds, unknownTaskIdText } from '../../src/service/status-text.js';

describe('status text', () => {
  it('prints an attach invocation as environment assignments before the command, quoted for a shell', () => {
    expect(formatAttachInvocation({ command: ['pi', '--session-id', 'sz-abcdef'], env: { PI_OFFLINE: '1', SUBZERO_AGENT_NAME: 'critic' } }))
      .toBe('PI_OFFLINE=1 SUBZERO_AGENT_NAME=critic pi --session-id sz-abcdef');
    // An agent name is free text from the project file: it must not break out of the printed command.
    expect(formatAttachInvocation({ command: ['pi'], env: { SUBZERO_AGENT_NAME: "it's; rm -rf ~" } }))
      .toBe("SUBZERO_AGENT_NAME='it'\\''s; rm -rf ~' pi");
    expect(formatAttachInvocation({ command: ['pi', 'a b'], env: {} })).toBe("pi 'a b'");
  });

  it('AE3: a result of a worktree task names its branch, commit, start commit and path, and says when the root had changes the child did not see', () => {
    const base = { taskId: 'sz-aaaaaa', agent: 'builder', status: 'completed' as const, summary: 'done' };
    const facts = { kind: 'worktree' as const, path: '/p/.agents/subzero/worktrees/sz-aaaaaa', branch: 'subzero/sz-aaaaaa', startCommit: 'a1b2c3d' };
    const text = formatResult({ ...base, workspace: { ...facts, commit: 'e4f5a6b', changed: true, dirtyRoot: true } });
    expect(text).toContain('workspace: worktree /p/.agents/subzero/worktrees/sz-aaaaaa · branch subzero/sz-aaaaaa · commit e4f5a6b · start a1b2c3d · changed');
    expect(text).toContain('note: the project root had uncommitted changes that the child did not see');
    expect(text.indexOf('workspace:')).toBeLessThan(text.indexOf('summary:'));
    // A failed or cancelled run still names the branch, so partial work is not read as nothing.
    expect(formatResult({ ...base, status: 'failed', workspace: { ...facts, commit: 'e4f5a6b', changed: true } })).toContain('commit e4f5a6b');
  });

  it('AE6: a result that removed the worktree says nothing changed, and a note about a failed commit is printed', () => {
    const base = { taskId: 'sz-aaaaaa', agent: 'builder', status: 'completed' as const, summary: 'done' };
    const facts = { kind: 'worktree' as const, path: '/wt', branch: 'subzero/sz-aaaaaa', startCommit: 'a1b2c3d' };
    expect(formatResult({ ...base, workspace: { ...facts, changed: false, removed: true } })).toContain('workspace: nothing changed, so the worktree and its branch were removed');
    const noted = formatResult({ ...base, workspace: { ...facts, changed: true, note: 'could not commit the changes of the worktree: locked' } });
    expect(noted).toContain('note: could not commit the changes of the worktree: locked');
    expect(noted).not.toMatch(/ · commit /);
  });

  it('R12: describes where a worktree is while its directory exists, and what became of it after', () => {
    const worktree = { kind: 'worktree' as const, path: '/wt', branch: 'subzero/sz-aaaaaa', startCommit: 'a1' };
    expect(describeWorkspace(worktree, true)).toBe('worktree /wt (task branch subzero/sz-aaaaaa)');
    expect(describeWorkspace(worktree, false)).toMatch(/directory is missing \(\/wt\); check branch subzero\/sz-aaaaaa for committed work/);
    expect(describeWorkspace({ kind: 'worktree', removed: true }, false)).toMatch(/removed/);
    expect(describeWorkspace({ kind: 'worktree', discarded: true }, false)).toBe('worktree discarded');
    expect(describeWorkspace({ kind: 'worktree' }, false)).toBeUndefined();
    expect(describeWorkspace({ kind: 'shared' }, true)).toBeUndefined();
    expect(describeWorkspace(undefined, false)).toBeUndefined();
  });

  it('R10: a result and a listing name the base ref next to the start commit, and nothing changes without a base', () => {
    const base = { taskId: 'sz-bbbbbb', agent: 'builder', status: 'completed' as const, summary: 'done' };
    const facts = { kind: 'worktree' as const, path: '/wt', branch: 'subzero/sz-bbbbbb', startCommit: 'a1b2c3d', commit: 'e4f5a6b', changed: true };
    expect(formatResult({ ...base, workspace: { ...facts, base: 'subzero/sz-aaaaaa' } })).toContain(
      'workspace: worktree /wt · branch subzero/sz-bbbbbb · commit e4f5a6b · start a1b2c3d (base subzero/sz-aaaaaa) · changed',
    );
    expect(formatResult({ ...base, workspace: facts })).toContain('· start a1b2c3d · changed');
    const record = { kind: 'worktree' as const, path: '/wt', branch: 'subzero/sz-bbbbbb', startCommit: 'a1', base: { ref: 'feature/x', commit: 'abc' } };
    expect(describeWorkspace(record, true)).toBe('worktree /wt (task branch subzero/sz-bbbbbb, base feature/x)');
    expect(describeWorkspace(record, false)).toBe('worktree directory is missing (/wt); check branch subzero/sz-bbbbbb for committed work');
    expect(describeWorkspace({ ...record, removed: true }, false)).toBe('worktree removed (nothing changed)');
  });

  it('R12 and R17: a listing row and an abandoned task show the worktree, and a discard reply lists its steps or its refusal', () => {
    const row = { taskId: 'sz-aaaaaa', agent: 'builder', status: 'abandoned' as const, createdAt: 'x', enqueuedAt: 'x', updatedAt: 'x', workspace: 'worktree /wt on subzero/sz-aaaaaa' };
    expect(listingStatus(row)).toBe('abandoned · worktree /wt on subzero/sz-aaaaaa');
    expect(listingStatus({ ...row, workspace: undefined })).toBe('abandoned');
    expect(describeTaskReply({ kind: 'abandoned', taskId: 'sz-aaaaaa', workspace: 'worktree /wt on subzero/sz-aaaaaa' }, undefined, { collect: 'c', cancel: 'x' })).toMatch(
      /abandoned: its owner process died, so it has no result; worktree \/wt on subzero\/sz-aaaaaa/,
    );
    expect(describeDiscardReply({ kind: 'discarded', taskId: 'sz-aaaaaa', steps: ['removed the worktree', 'deleted the branch subzero/sz-aaaaaa'] })).toBe(
      'task: sz-aaaaaa · discarded: removed the worktree; deleted the branch subzero/sz-aaaaaa',
    );
    expect(describeDiscardReply({ kind: 'refused', taskId: 'sz-aaaaaa', reason: 'pass force' })).toBe('task: sz-aaaaaa · not discarded: pass force');
  });

  it('R16: the completion notice of a worktree task names its branch, commit and path, and says nothing of a removed one', () => {
    const facts = { kind: 'worktree' as const, path: '/wt', branch: 'subzero/sz-aaaaaa', startCommit: 'a1', commit: 'e4f5' };
    expect(completionNotice('sz-aaaaaa', 'completed', [], 'subzero_await', undefined, undefined, facts)).toContain('Its work is on branch subzero/sz-aaaaaa at commit e4f5, in /wt.');
    expect(completionNotice('sz-aaaaaa', 'completed', [], 'subzero_await', undefined, undefined, { ...facts, removed: true })).not.toContain('Its work is on');
    expect(completionNotice('sz-aaaaaa', 'completed', [], 'subzero_await')).not.toContain('Its work is on');
    for (const note of ['the worktree is on a detached HEAD, not subzero/sz-aaaaaa, so nothing was committed', 'the worktree directory is missing (/wt), so nothing was committed', 'could not commit the changes of the worktree']) {
      const notice = completionNotice('sz-aaaaaa', 'completed', [], 'subzero_await', undefined, undefined, { ...facts, commit: undefined, note });
      expect(notice).toContain(note);
      expect(notice).not.toContain('Its work is on branch');
    }
  });

  it('prints no workspace line for a shared task', () => {
    expect(formatResult({ taskId: 'sz-aaaaaa', agent: 'helper', status: 'completed', summary: 'done' })).not.toContain('workspace:');
  });

  it('formats elapsed time', () => {
    expect(formatElapsed(65_000)).toBe('1m05s');
  });

  it('uses the parent adapter tool names in a started reply', () => {
    const reply = { kind: 'started' as const, taskId: 'task-1', startedAt: '2026-01-01T00:00:00Z' };
    expect(describeTaskReply(reply, undefined, { collect: 'subzero_await', cancel: 'subzero_cancel' }, Date.parse(reply.startedAt)))
      .toContain('collect it with subzero_await or cancel it with subzero_cancel');
  });

  it('reports the completed task and other live tasks without including results', () => {
    const now = Date.parse('2026-01-01T00:00:10Z');
    const live = [{ taskId: 'two', agent: 'reviewer', status: 'running' as const, createdAt: '2026-01-01T00:00:00Z', enqueuedAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', startedAt: '2026-01-01T00:00:00Z' }];
    const notice = completionNotice('one', 'completed', live, 'subzero_await', undefined, now);
    expect(notice).toMatch(/one.*completed/);
    expect(notice).toContain('subzero_await');
    expect(notice).toMatch(/two.*running, started/);
    expect(notice).toMatch(/wait/i);
    expect(completionNotice('one', 'failed', [], 'subzero_await', undefined, now)).not.toMatch(/wait for/i);
    expect(stopNotice('one')).toMatch(/stopped.*no action/i);
  });

  it('names the turn from turn 2 on, with the task id first, and says when held messages did not reach the child', () => {
    const base = { taskId: 'sz-aaaaaa', agent: 'helper', status: 'completed' as const, summary: 'ok' };
    expect(formatResult(base).split('\n')[0]).toBe('task: sz-aaaaaa · helper · status: completed');
    expect(formatResult({ ...base, turn: 2 }).split('\n')[0]).toBe('task: sz-aaaaaa · turn 2 · helper · status: completed');
    expect(formatResult({ ...base, status: 'failed', heldNotDelivered: 2 })).toMatch(/note: 2 follow-up messages held for this turn did not reach the child/);
  });

  it('words a result reply that carries several results: each result in order, the opened-turn line after the last', () => {
    const base = { taskId: 'sz-aaaaaa', agent: 'helper', status: 'completed' as const };
    const one = { ...base, summary: 'turn one answer' };
    const two = { ...base, turn: 2, summary: 'turn two answer' };
    const text = describeTaskReply({ kind: 'result', result: two, results: [one, two], openedTurn: 3 }, undefined, { collect: 'await', cancel: 'cancel' });
    expect(text.indexOf('turn one answer')).toBeLessThan(text.indexOf('turn two answer'));
    expect(text.indexOf('turn two answer')).toBeLessThan(text.indexOf('opened turn 3'));
    expect(text.match(/opened turn/g)).toHaveLength(1);
  });

  it('words each delivery outcome with the task id first', () => {
    const tools = { collect: 'await', cancel: 'cancel' };
    expect(describeContinueReply({ kind: 'steered', taskId: 'sz-aaaaaa', turn: 1 }, tools)).toMatch(/^task: sz-aaaaaa · steered: .*turn 1.*single result/);
    expect(describeContinueReply({ kind: 'queued', taskId: 'sz-aaaaaa', turn: 1 }, tools)).toMatch(/^task: sz-aaaaaa · queued: .*held/);
    expect(describeContinueReply({ kind: 'not_delivered', taskId: 'sz-aaaaaa', reason: 'no such task' }, tools)).toBe('task: sz-aaaaaa · not delivered: no such task');
    const started = describeContinueReply({ kind: 'new_turn', taskId: 'sz-aaaaaa', turn: 3, replayed: 2, status: { kind: 'started', taskId: 'sz-aaaaaa', startedAt: new Date().toISOString() } }, tools);
    expect(started).toMatch(/^task: sz-aaaaaa · new turn: turn 3 started from your message, after 2 earlier messages that never reached the child; running/);
  });

  it('says a task started with no conversation cannot be continued', () => {
    const line = describeTaskReply({ kind: 'started', taskId: 'sz-aaaaaa', startedAt: new Date().toISOString(), continuable: false }, undefined, { collect: 'await', cancel: 'cancel' });
    expect(line).toMatch(/conversation could not be identified, so the task cannot be continued/);
  });

  it('adds the line that the task cannot be continued to a waited result too', () => {
    const text = describeTaskReply({ kind: 'result', result: { taskId: 'sz-aaaaaa', agent: 'helper', status: 'completed', summary: 'ok' }, continuable: false }, undefined, { collect: 'await', cancel: 'cancel' });
    expect(text.split('\n')[0]).toBe('task: sz-aaaaaa · helper · status: completed');
    expect(text.split('\n').at(-1)).toMatch(/conversation could not be identified, so the task cannot be continued/);
  });

  it('gives the status line or first result line of a task a continuation did not reach', () => {
    const tools = { collect: 'await', cancel: 'cancel' };
    expect(describeContinueReply({ kind: 'not_delivered', taskId: 'sz-aaaaaa', reason: 'this task belongs to another conversation', status: 'task: sz-aaaaaa · helper · status: completed' }, tools)).toBe(
      'task: sz-aaaaaa · not delivered: this task belongs to another conversation; task: sz-aaaaaa · helper · status: completed',
    );
  });

  it('covers AE3: words a queued task by its model and place, and the text does not change while it waits', () => {
    const start = Date.parse('2026-01-01T00:00:00.000Z');
    const here = formatStatusLine({ state: 'queued', model: 'local/qwen', place: 2 }, start);
    expect(here).toBe("queued, not launched yet: no child is running; it starts when model local/qwen has room (place 2 in this session's queue)");
    expect(formatStatusLine({ state: 'queued', model: 'local/qwen', place: 2 }, start + 60_000)).toBe(here);
    expect(here).not.toMatch(/waiting|\d+s\b/);
  });

  it('words a task queued in another process by its model and that queue, with no place and no time', () => {
    const line = formatStatusLine({ state: 'queued', model: 'local/qwen' }, Date.parse('2026-01-01T00:00:00.000Z'));
    expect(line).toBe("queued, not launched yet: no child is running; it starts when model local/qwen has room (in another session's queue)");
    expect(line).not.toMatch(/place \d|waiting|\d+s\b/);
  });

  it('covers AE3: a running task keeps its elapsed time from launch', () => {
    const line = formatStatusLine({ state: 'running', startedAt: '2026-01-01T00:00:00.000Z' }, Date.parse('2026-01-01T00:01:00.000Z'));
    expect(line).toBe('running, started 2026-01-01T00:00:00.000Z (1m00s ago)');
  });

  it('reads a task with no start time as queued, and carries no enqueue time', () => {
    const record = { createdAt: '2026-01-01T00:00:00.000Z', enqueuedAt: '2026-01-01T01:00:00.000Z', model: 'local/qwen', queuePlace: 1 };
    expect(statusFacts(record)).toEqual({ state: 'queued', model: 'local/qwen', place: 1 });
  });

  it('names turn 2 in a completion notice and lists no turn for turn 1', () => {
    expect(completionNotice('sz-aaaaaa', 'completed', [], 'subzero_await', 2)).toMatch(/^task sz-aaaaaa turn 2 completed/);
    expect(completionNotice('sz-aaaaaa', 'completed', [], 'subzero_await')).toMatch(/^task sz-aaaaaa completed/);
  });

  describe('task id errors', () => {
    it('AE6: names the position of the first bad value and never repeats it', () => {
      const garbage = 'Status: timeout while waiting for the child. '.repeat(6);
      expect(badTaskIdAt('tasks', [garbage])).toBe('tasks[0]');
      const text = invalidTaskIdText('tasks[0]', ['sz-aaaaaa']);
      expect(text).not.toContain('Status');
      expect(text).toContain('invalid task id at tasks[0]; a task id is "sz-" followed by six letters or digits, such as sz-abc234');
    });

    it('finds a bad id behind a good one, treats a non-string as bad, and passes an empty list', () => {
      expect(badTaskIdAt('tasks', ['sz-aaaaaa', 'nope'])).toBe('tasks[1]');
      expect(badTaskIdAt('tasks', [42])).toBe('tasks[0]');
      expect(badTaskIdAt('tasks', [null])).toBe('tasks[0]');
      expect(badTaskIdAt('tasks', ['sz-aaaaaa', 'sz-bbbbbb'])).toBeUndefined();
      expect(badTaskIdAt('tasks', [])).toBeUndefined();
    });

    it('counts a repeated id once, keeping the first-seen order', () => {
      expect(uniqueIds(['sz-aaaaaa', 'sz-bbbbbb', 'sz-aaaaaa'])).toEqual(['sz-aaaaaa', 'sz-bbbbbb']);
    });

    it('lists at most 20 session ids and counts the rest, or says the session has none, or adds no line', () => {
      const ids = Array.from({ length: 25 }, (_, i) => `sz-a${String(i).padStart(5, '0')}`);
      const long = sessionTasksText(ids);
      expect(long).toBe(`this session's tasks, newest first: ${ids.slice(0, 20).join(', ')}, and 5 more`);
      expect(sessionTasksText(ids.slice(0, 3))).toBe(`this session's tasks, newest first: ${ids.slice(0, 3).join(', ')}`);
      expect(sessionTasksText([])).toBe('this session has no tasks');
      expect(invalidTaskIdText('task')).not.toContain('\n');
      expect(unknownTaskIdText('tasks[0]')).toBe('unknown task id at tasks[0]; no task has that id');
      expect(unknownTaskIdText('tasks[0]', ['sz-aaaaaa'])).toBe("unknown task id at tasks[0]; no task has that id\nthis session's tasks, newest first: sz-aaaaaa");
    });
  });

  describe('failure advice and leftovers', () => {
    const base = { taskId: 'sz-aaaaaa', agent: 'builder', status: 'failed' as const, summary: 'partial' };
    const KINDS: FailureKind[] = ['timeout', 'crashed', 'error', 'skill_mismatch', 'idle_timeout', 'max_turns', 'max_tokens'];

    it('R12: each limit kind prints the failure and one advice line, and the older kinds print what they always did', () => {
      for (const kind of ['idle_timeout', 'max_turns', 'max_tokens'] as const) {
        const text = formatResult({ ...base, failureKind: kind, message: `${kind} 5: seen` });
        expect(text.split('\n')[0]).toBe(`task: sz-aaaaaa · builder · status: failed · failure: ${kind}`);
        expect(text).toContain('note: the run was stopped by a limit of its agent; its session and worktree are kept');
        expect(text.indexOf('message:')).toBeLessThan(text.indexOf('note:'));
      }
      for (const kind of ['timeout', 'crashed', 'error', 'skill_mismatch'] as const) {
        expect(formatResult({ ...base, failureKind: kind })).not.toContain('note:');
      }
    });

    it('prints a line for every failure kind without throwing', () => {
      for (const kind of KINDS) expect(formatResult({ ...base, failureKind: kind })).toContain(`failure: ${kind}`);
    });

    it('AE6 and AE7: prints a killed block and a running block, each cut by its own and-more line', () => {
      const proc = (pid: number, extra = {}) => ({ pid, command: `pytest -x tests/${pid}`, memoryKb: 3.5 * 1024 * 1024, ...extra });
      const text = formatResult({
        ...base,
        status: 'cancelled',
        leftovers: {
          killed: [proc(86908), proc(86909, { byWorkingDirectory: true })],
          killedMore: 2,
          running: [{ pid: 7, command: 'node server.js', memoryKb: 210 * 1024 }],
          runningMore: 1,
        },
      });
      const lines = text.split('\n');
      expect(lines).toContain('killed leftover: pid 86908 · pytest -x tests/86908 · 3.5 GB');
      expect(lines).toContain('killed leftover: pid 86909 · pytest -x tests/86909 · 3.5 GB (matched by working directory)');
      expect(lines).toContain('and 2 more');
      expect(lines).toContain('still running (not killed): pid 7 · node server.js · 210 MB');
      expect(lines).toContain('and 1 more');
      expect(lines.indexOf('and 2 more')).toBeLessThan(lines.indexOf('still running (not killed): pid 7 · node server.js · 210 MB'));
    });

    it('prints no leftover line for a result with none', () => {
      expect(formatResult({ ...base, status: 'completed' })).not.toMatch(/leftover|still running/);
    });
  });
});

describe('live status line', () => {
  const NOW = Date.parse('2026-01-01T04:00:00.000Z');
  const STARTED = '2026-01-01T00:00:00.000Z';
  const live = (overrides: Partial<LiveStatus> = {}): LiveStatus => ({
    piTurns: 12,
    activeTool: { tool: 'bash', startedAt: '2026-01-01T00:09:00.000Z' },
    lastEventAt: '2026-01-01T03:59:50.000Z',
    tokens: 48210,
    contextPercent: 81.6,
    updatedAt: '2026-01-01T03:59:55.000Z',
    ...overrides,
  });

  it('covers AE7: prints the tool and its run time, the turn count, the last event age, the tokens and the context', () => {
    expect(formatLiveStatus(live(), NOW)).toBe('bash for 231m00s, pi turn 12, last event 10s ago, tokens 48210, context 82%');
    expect(formatStatusLine({ state: 'running', startedAt: STARTED, live: live() }, NOW))
      .toBe('running, started 2026-01-01T00:00:00.000Z (240m00s ago); bash for 231m00s, pi turn 12, last event 10s ago, tokens 48210, context 82%');
  });

  it('covers AE7: a figure the driver could not report reads unavailable', () => {
    const text = formatLiveStatus(live({ tokens: { unavailable: 'no usage yet' }, contextPercent: { unavailable: 'no window' } }), NOW);
    expect(text).toContain('tokens unavailable');
    expect(text).toContain('context unavailable');
  });

  it('covers AE7: a null live reads no live status reported yet, and an undefined one leaves the old line unchanged', () => {
    expect(formatStatusLine({ state: 'running', startedAt: STARTED, live: null }, NOW))
      .toBe('running, started 2026-01-01T00:00:00.000Z (240m00s ago); no live status reported yet');
    expect(formatStatusLine({ state: 'running', startedAt: STARTED }, NOW)).toBe('running, started 2026-01-01T00:00:00.000Z (240m00s ago)');
  });

  it('marks a quiet last event neutrally: under five minutes none, then a note that tells an open tool from none', () => {
    expect(formatLiveStatus(live({ lastEventAt: '2026-01-01T03:55:01.000Z' }), NOW)).not.toMatch(/\(/);
    expect(formatLiveStatus(live({ lastEventAt: '2026-01-01T03:55:00.000Z' }), NOW)).toContain('last event 5m00s ago (tool still running, no output), ');
    const { activeTool: _tool, ...idle } = live({ lastEventAt: '2026-01-01T03:40:00.000Z' });
    expect(formatLiveStatus(idle, NOW)).toBe('no tool running, pi turn 12, last event 20m00s ago (no recent events), tokens 48210, context 82%');
    expect(formatLiveStatus(live({ lastEventAt: '2026-01-01T03:40:00.000Z' }), NOW)).not.toMatch(/cancel|stuck|hung/i);
  });

  it('reads no active tool as no tool running, an unparseable time as unavailable, a future time as 0s', () => {
    const { activeTool: _tool, ...none } = live();
    expect(formatLiveStatus(none, NOW)).toMatch(/^no tool running, pi turn 12/);
    expect(formatLiveStatus(live({ lastEventAt: 'not a time' }), NOW)).toContain('last event unavailable, tokens');
    expect(formatLiveStatus(live({ activeTool: { tool: 'bash', startedAt: 'soon' } }), NOW)).toMatch(/^bash for unavailable, /);
    expect(formatLiveStatus(live({ lastEventAt: '2026-01-01T04:00:30.000Z' }), NOW)).toContain('last event 0s ago');
  });

  it('carries the live part through a listing row of a running task, and only that', () => {
    const row = { taskId: 'sz-aaaaaa', agent: 'helper', status: 'running' as const, createdAt: STARTED, updatedAt: STARTED, enqueuedAt: STARTED, startedAt: STARTED };
    expect(listingStatus({ ...row, live: live() }, NOW)).toContain('; bash for 231m00s, pi turn 12');
    expect(listingStatus({ ...row, live: null }, NOW)).toContain('; no live status reported yet');
    expect(listingStatus(row, NOW)).toBe('running, started 2026-01-01T00:00:00.000Z (240m00s ago)');
    expect(statusFacts({ startedAt: STARTED, live: live() })).toMatchObject({ state: 'running', live: expect.anything() });
    expect(statusFacts({ model: 'm', live: live() })).toEqual({ state: 'queued', model: 'm' });
  });

  it('prints the live part of a running reply and of a reply about a task of another process', () => {
    const running = describeTaskReply({ kind: 'running', taskId: 'sz-aaaaaa', startedAt: STARTED, live: live() }, undefined, { collect: 'await', cancel: 'cancel' }, NOW);
    expect(running).toContain('; bash for 231m00s, pi turn 12');
    const other = describeTaskReply({ kind: 'other_process', taskId: 'sz-aaaaaa', enqueuedAt: STARTED, startedAt: STARTED, live: null }, undefined, { collect: 'await', cancel: 'cancel' }, NOW);
    expect(other).toContain('; no live status reported yet; it belongs to another process');
  });

  describe('formatStarterResult', () => {
    const LIMITS = 'limits written to .agents/subzero.yaml (edit or remove them there)';
    const GENERAL = 'the general agent max_turns 140 and max_tokens 40000000';
    const FALLBACK = 'the fallback agent max_turns 50 and max_tokens 20000000';

    it('names the added entries and the limits of both agents when all three were added (AE1)', () => {
      expect(formatStarterResult({ added: ['medium', 'general', 'fallback'], present: [] })).toEqual([
        'added the medium tier, the general agent, the fallback agent',
        `${LIMITS}: ${GENERAL}; ${FALLBACK}`,
      ]);
    });

    it('names only the fallback limits when only the fallback was added, after the already-there line (AE3)', () => {
      expect(formatStarterResult({ added: ['fallback'], present: ['medium', 'general'] })).toEqual([
        'added the fallback agent',
        'already there: the medium tier, the general agent',
        `${LIMITS}: ${FALLBACK}`,
      ]);
    });

    it('prints no limits line when only the medium tier was added', () => {
      expect(formatStarterResult({ added: ['medium'], present: ['general', 'fallback'] })).toEqual([
        'added the medium tier',
        'already there: the general agent, the fallback agent',
      ]);
    });

    it('keeps the text exactly as it was when nothing was added', () => {
      expect(formatStarterResult({ added: [], present: ['medium', 'general', 'fallback'] })).toEqual([
        'all three entries (the medium tier, the general agent and the fallback agent) are already there; nothing changed',
      ]);
    });
  });
});
