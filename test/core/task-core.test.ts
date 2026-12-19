import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getAgent } from '../../src/config/agent-config.js';
import { TaskCore } from '../../src/core/task-core.js';
import { unavailableUsage, type CapturedWorkspace, type ChildOutcome, type ChildPort, type ChildRunRequest, type DomainEvent, type WorkspacePort } from '../../src/core/types.js';
import { TaskStore } from '../../src/store/task-store.js';
import { SessionMissingError } from '../../src/core/types.js';
import { makeProject, manualPort, until } from '../helpers.js';

/** A child port whose runs the test settles by hand. */
function scriptedPort() {
  const runs: {
    emit: (e: DomainEvent) => void;
    settle: (o: ChildOutcome) => void;
    cancelled: boolean;
    brief: string;
    request: ChildRunRequest;
  }[] = [];
  const port: ChildPort = {
    start(request, onEvent) {
      let settle!: (o: ChildOutcome) => void;
      const outcome = new Promise<ChildOutcome>((r) => (settle = r));
      const run = { emit: onEvent, settle, cancelled: false, brief: request.brief, request };
      runs.push(run);
      return {
        outcome,
        cancel: () => {
          run.cancelled = true;
          settle({ lastAssistantText: null, status: 'cancelled', usage: unavailableUsage('stopped') });
        },
      };
    },
  };
  return { port, runs };
}

function setup() {
  const root = makeProject();
  const store = new TaskStore(root, { warn: () => {} });
  const { port, runs } = scriptedPort();
  const core = new TaskCore({ projectRoot: root, store });
  return { root, store, core, port, runs, agent: getAgent(root, 'helper') };
}

const usage = unavailableUsage('n/a');

describe('TaskCore', () => {
  it('keeps the child run Pending until released, then passes the brief to the port', () => {
    const { core, port, runs, agent } = setup();
    const task = core.start({ agent, port, brief: 'do it' });
    expect(task.state).toBe('Pending');
    expect(runs.length).toBe(0);
    task.release();
    expect(task.state).toBe('Starting');
    expect(runs[0]!.brief).toBe('do it');
  });

  it('hands the port the project root, the sessions folder and the driver-files folder of the task on each start', () => {
    const { core, port, runs, agent, root, store } = setup();
    const a = core.start({ agent, port, brief: 'a' });
    const b = core.start({ agent, port, brief: 'b' });
    a.release();
    b.release();
    expect(runs[0]!.request).toMatchObject({
      taskId: a.taskId,
      projectRoot: root,
      sessionsFolder: store.sessionsFolder,
      driverFilesFolder: store.driverFilesFolder(a.taskId),
    });
    expect(runs[1]!.request.driverFilesFolder).toBe(store.driverFilesFolder(b.taskId));
    expect(runs[1]!.request.driverFilesFolder).not.toBe(runs[0]!.request.driverFilesFolder);
  });

  it('keeps a long summary whole, whatever its status, and puts the task id first', async () => {
    for (const status of ['completed', 'truncated'] as const) {
      const { core, port, runs, agent } = setup();
      const task = core.start({ agent, port, brief: 'b' });
      task.release();
      const text = '```ts\n' + 'line\n'.repeat(12_000);
      runs[0]!.settle({ lastAssistantText: text, status, usage });
      const result = await task.result;
      expect(Object.keys(result)[0]).toBe('taskId');
      expect(result.status).toBe(status);
      expect(result.summary).toBe(text);
    }
  });

  it('gives a failed run its failure kind and a cancelled run none', async () => {
    const { core, port, runs, agent } = setup();
    const a = core.start({ agent, port, brief: 'b' });
    a.release();
    runs[0]!.settle({ lastAssistantText: 'x', status: 'failed', failureKind: 'error', message: 'boom', usage });
    expect(await a.result).toMatchObject({ status: 'failed', failureKind: 'error', message: 'boom' });
    expect(a.state).toBe('Failed');

    const b = core.start({ agent, port, brief: 'b' });
    b.release();
    const cancelled = await b.cancel();
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.failureKind).toBeUndefined();
    expect(b.state).toBe('Cancelled');
  });

  it('never starts a child for a task cancelled while Pending', async () => {
    const { core, port, runs, agent, store } = setup();
    const task = core.start({ agent, port, brief: 'b' });
    const result = await task.cancel();
    task.release();
    expect(runs.length).toBe(0);
    expect(result).toEqual({ taskId: task.taskId, agent: 'helper', status: 'cancelled' });
    expect(store.readTask(task.taskId)!.status).toBe('cancelled');
  });

  it('writes the launch spec of the run started event before the run settles', async () => {
    const { core, port, runs, agent, store } = setup();
    const task = core.start({ agent, port, brief: 'b' });
    task.release();
    const launchSpec = { command: ['pi', '--mode', 'rpc'], cwd: '/p', envNames: ['PI_OFFLINE'], version: '0.87.0', skillFolders: [], thinkingLevel: 'high' };
    runs[0]!.emit({ kind: 'run_started', launchSpec });
    expect(store.readTaskJson(task.taskId)!.launchSpec).toEqual(launchSpec);
    expect(store.readTask(task.taskId)!.status).toBe('running');
    runs[0]!.emit({ kind: 'skills_verified', skills: ['alpha'] });
    expect(task.state).toBe('Starting');
    runs[0]!.emit({ kind: 'prompt_sent' });
    expect(task.state).toBe('Live');
  });

  it('produces exactly one result and writes it to the task record', async () => {
    const { core, port, runs, agent, store } = setup();
    const task = core.start({ agent, port, brief: 'b' });
    task.release();
    runs[0]!.settle({ lastAssistantText: 'ok', status: 'completed', usage });
    await task.result;
    await task.cancel();
    expect(store.readResult(task.taskId)!.status).toBe('completed');
    expect((await task.result).status).toBe('completed');
  });

  it('fills an unavailable usage and an empty summary when the driver fails', async () => {
    const root = makeProject();
    const port: ChildPort = { start: () => ({ outcome: Promise.reject(new Error('boom')), cancel: () => {} }) };
    const core = new TaskCore({ projectRoot: root, store: new TaskStore(root, { warn: () => {} }), warn: () => {} });
    const task = core.start({ agent: getAgent(root, 'helper'), port, brief: 'b' });
    task.release();
    const result = await task.result;
    expect(result).toMatchObject({ status: 'failed', failureKind: 'crashed', summary: '' });
    expect(result.usage!.totalTokens).toMatchObject({ unavailable: expect.any(String) });
  });

  it('carries no changed-files field in the result', async () => {
    const { core, port, runs, agent } = setup();
    const task = core.start({ agent, port, brief: 'b' });
    task.release();
    runs[0]!.settle({ lastAssistantText: 'ok', status: 'completed', usage });
    const result = await task.result;
    expect(Object.keys(result).sort()).toEqual(['agent', 'durationMs', 'status', 'summary', 'taskId', 'usage']);
  });
});

const steering = () => manualPort({ steers: true, resume: true });
const DEAD_OWNER = { pid: 999_999, startTime: 'then' };

/** A started, prompted, released task on a port that steers and resumes. */
function prompted() {
  const root = makeProject();
  const store = new TaskStore(root, { warn: () => {} });
  const { port, runs } = steering();
  const core = new TaskCore({ projectRoot: root, store, warn: () => {} });
  const task = core.start({ agent: getAgent(root, 'helper'), port, brief: 'the brief' });
  return { root, store, core, port, runs, task };
}

describe('TaskCore child host options source', () => {
  function withSource(source: () => Record<string, unknown>) {
    const root = makeProject();
    const store = new TaskStore(root, { warn: () => {} });
    const { port, runs } = steering();
    const core = new TaskCore({ projectRoot: root, store, warn: () => {} });
    const task = core.start({ agent: getAgent(root, 'helper'), port, brief: 'the brief', childHostOptionsSource: source });
    return { task, runs };
  }

  it('asks the source each time a run of the task starts, for a first turn, a continued turn and an opened turn', async () => {
    let version = 1;
    const { task, runs } = withSource(() => ({ version }));
    task.release();
    expect(runs[0]!.request.childHostOptions).toEqual({ version: 1 });
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle({ unreadSteers: ['unread'] });
    await task.turns[0]!.result;
    await until(() => runs.length === 2);
    // The turn that settling opened on its own took the value at its start, not the one of the first turn.
    expect(runs[1]!.request.childHostOptions).toEqual({ version: 1 });
    version = 2;
    runs[1]!.emit({ kind: 'prompt_sent' });
    runs[1]!.settle();
    await task.turns[1]!.result;
    const reply = await task.followUp('again');
    reply.turn!.release();
    expect(runs[2]!.request.childHostOptions).toEqual({ version: 2 });
  });

  it('reads the source when a Pending run is released, not when the task was made', () => {
    let version = 1;
    const { task, runs } = withSource(() => ({ version }));
    version = 2;
    task.release();
    expect(runs[0]!.request.childHostOptions).toEqual({ version: 2 });
  });

  it('fails the run with the message of the source when it throws, and starts no child', async () => {
    const { task, runs } = withSource(() => {
      throw new Error('the global file does not load');
    });
    task.release();
    const result = await task.turns[0]!.result;
    expect(runs).toHaveLength(0);
    expect(result).toMatchObject({ status: 'failed' });
    expect(JSON.stringify(result)).toContain('the global file does not load');
  });

  it('hands no childHostOptions when the source gives none', () => {
    const { task, runs } = withSource(() => ({}));
    task.release();
    expect(runs[0]!.request.childHostOptions).toBeUndefined();
  });
});

describe('TaskCore follow-up messages', () => {
  it('covers R2: a message to a Pending task answers queued and reaches steer right after prompt_sent', async () => {
    const { task, runs } = prompted();
    const reply = await task.followUp('hold me');
    expect(reply.outcome).toBe('queued');
    task.release();
    expect(runs[0]!.steers).toEqual([]);
    runs[0]!.emit({ kind: 'prompt_sent' });
    await until(() => runs[0]!.steers.length === 1);
    expect(runs[0]!.steers).toEqual(['hold me']);
  });

  it('covers R3: a message to a Live run answers steered, and the turn settles with one result', async () => {
    const { task, runs, store } = prompted();
    task.release();
    runs[0]!.emit({ kind: 'prompt_sent' });
    const reply = await task.followUp('new info');
    expect(reply.outcome).toBe('steered');
    expect(runs[0]!.steers).toEqual(['new info']);
    runs[0]!.settle({ lastAssistantText: 'done with the info' });
    expect((await task.result).summary).toBe('done with the info');
    expect(task.turns).toHaveLength(1);
    expect(store.readTurns(task.taskId)).toHaveLength(1);
  });

  it('delivers held messages in the order received, before a message that arrives while they are being delivered', async () => {
    const { task, runs } = prompted();
    await task.followUp('one');
    await task.followUp('two');
    task.release();
    runs[0]!.steerAnswer = async () => {
      await new Promise((r) => setTimeout(r, 5));
      return 'delivered' as const;
    };
    runs[0]!.emit({ kind: 'prompt_sent' });
    const late = task.followUp('three');
    expect((await late).outcome).toBe('steered');
    expect(runs[0]!.steers).toEqual(['one', 'two', 'three']);
  });

  it('records that a held message was delivered only when its steer answers, so a message still pending when the process dies is undelivered', async () => {
    const { task, runs, store } = prompted();
    await task.followUp('held one');
    task.release();
    let answer: ((value: 'delivered') => void) | undefined;
    runs[0]!.steerAnswer = () => new Promise((resolve) => (answer = resolve));
    runs[0]!.emit({ kind: 'prompt_sent' });
    const record = () => store.undeliveredMessages(store.readTurn(task.taskId, 1)!, store.readEvents(task.taskId));
    await until(() => answer !== undefined);
    // The prompt went out and the steer is on its way: the process could die here.
    expect(record()).toEqual(['held one']);
    answer!('delivered');
    await until(() => record().length === 0);
    expect(store.readEvents(task.taskId).filter((e) => e.kind === 'held_message_handled')).toMatchObject([{ text: 'held one', answer: 'delivered', turn: 1 }]);
  });

  it('records a held message answered settled as handled only once the next turn holds it', async () => {
    const { task, runs, store } = prompted();
    await task.followUp('late message');
    task.release();
    runs[0]!.steerAnswer = 'settled';
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle({ lastAssistantText: 'turn one answer' });
    await task.turns[0]!.result;
    await until(() => runs.length === 2);
    expect(store.readTurn(task.taskId, 2)).toMatchObject({ viaHeld: true, message: 'late message' });
    expect(store.undeliveredMessages(store.readTurn(task.taskId, 1)!, store.readEvents(task.taskId))).toEqual([]);
    expect(store.readEvents(task.taskId).filter((e) => e.kind === 'held_message_handled')).toMatchObject([{ text: 'late message', answer: 'settled', turn: 1 }]);
  });

  it('covers R9: a held message whose run settles after prompt_sent but before delivery opens turn 2 with it as the prompt', async () => {
    const { task, runs } = prompted();
    await task.followUp('late message');
    task.release();
    runs[0]!.steerAnswer = 'settled';
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle({ lastAssistantText: 'turn one answer' });
    await task.turns[0]!.result;
    await until(() => runs.length === 2);
    expect(task.latest.number).toBe(2);
    expect(runs[1]).toMatchObject({ kind: 'resume', prompt: 'late message' });
    runs[1]!.emit({ kind: 'prompt_sent' });
    runs[1]!.settle({ lastAssistantText: 'turn two answer' });
    expect(await task.latest.result).toMatchObject({ taskId: task.taskId, turn: 2, summary: 'turn two answer' });
  });

  it('covers R9: a held message whose run fails skill_mismatch before its prompt is not delivered, the result says so, and no turn opens', async () => {
    const { task, runs } = prompted();
    await task.followUp('never reaches it');
    task.release();
    runs[0]!.settle({ status: 'failed', failureKind: 'skill_mismatch', lastAssistantText: null });
    const result = await task.result;
    expect(result).toMatchObject({ status: 'failed', failureKind: 'skill_mismatch', heldNotDelivered: 1 });
    expect(runs).toHaveLength(1);
    expect(task.latest.number).toBe(1);
  });

  it('counts a held message the steer answered stopping as not delivered when the run still completes, and opens no turn 2', async () => {
    const { task, runs } = prompted();
    expect(await task.followUp('held one')).toMatchObject({ outcome: 'queued' });
    task.release();
    runs[0]!.steerAnswer = 'stopping';
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle({ lastAssistantText: 'done' });
    expect(await task.result).toMatchObject({ status: 'completed', heldNotDelivered: 1 });
    expect(runs).toHaveLength(1);
    expect(task.latest.number).toBe(1);
  });

  it('counts a held message answered settled as not delivered when the run was cancelled, and starts no new run', async () => {
    const { task, runs } = prompted();
    expect(await task.followUp('held one')).toMatchObject({ outcome: 'queued' });
    task.release();
    runs[0]!.steerAnswer = 'settled';
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle({ status: 'cancelled' });
    expect(await task.result).toMatchObject({ status: 'cancelled', heldNotDelivered: 1 });
    expect(runs).toHaveLength(1);
    expect(task.latest.number).toBe(1);
  });

  it('covers R2: a message to a task cancelled while Pending releases it with the brief, then steers the message', async () => {
    const { task, runs } = prompted();
    await task.cancel();
    const reply = await task.followUp('start it now');
    expect(reply).toMatchObject({ outcome: 'new_turn' });
    expect(reply.turn!.number).toBe(2);
    reply.turn!.release();
    expect(runs[0]).toMatchObject({ kind: 'start', prompt: 'the brief' });
    runs[0]!.emit({ kind: 'prompt_sent' });
    await until(() => runs[0]!.steers.length === 1);
    expect(runs[0]!.steers).toEqual(['start it now']);
  });

  it('covers R10: a turn abandoned before its prompt has its messages replayed, in order, before the next message', async () => {
    const dead = prompted();
    const first = dead.task;
    first.release();
    dead.runs[0]!.emit({ kind: 'prompt_sent' });
    dead.runs[0]!.settle({});
    await first.result;
    // Turn 2 opens in a process that then dies, with a second message held for it.
    const owner = new TaskStore(dead.root, { warn: () => {}, owner: DEAD_OWNER });
    const ownerCore = new TaskCore({ projectRoot: dead.root, store: owner, warn: () => {} });
    const loaded = ownerCore.load(first.taskId, dead.port)!;
    const opened = await loaded.followUp('first lost');
    expect(opened.outcome).toBe('new_turn');
    expect(await loaded.followUp('second lost')).toMatchObject({ outcome: 'queued' });

    // A later process takes the task over.
    const store = new TaskStore(dead.root, { warn: () => {} });
    const { port, runs } = steering();
    const core = new TaskCore({ projectRoot: dead.root, store, warn: () => {} });
    const task = core.load(first.taskId, port)!;
    const reply = await task.followUp('third');
    expect(reply).toMatchObject({ outcome: 'new_turn', replayed: 2 });
    expect(reply.turn!.number).toBe(3);
    reply.turn!.release();
    expect(runs[0]).toMatchObject({ kind: 'resume', prompt: 'first lost' });
    runs[0]!.emit({ kind: 'prompt_sent' });
    await until(() => runs[0]!.steers.length === 2);
    expect(runs[0]!.steers).toEqual(['second lost', 'third']);
    expect(store.readTurns(first.taskId)[2]).toMatchObject({ turn: 3, message: 'third', replayed: ['first lost', 'second lost'] });
  });

  it('answers not delivered, and opens no turn, when the steer answers stopping', async () => {
    const { task, runs } = prompted();
    task.release();
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.steerAnswer = 'stopping';
    expect(await task.followUp('too late')).toMatchObject({ outcome: 'not_delivered' });
    expect(task.turns).toHaveLength(1);
  });

  it('opens a new turn when the steer answers that the run had already settled', async () => {
    const { task, runs } = prompted();
    task.release();
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.steerAnswer = () => {
      // The driver learns of the settle first; the outcome follows.
      queueMicrotask(() => runs[0]!.settle({ lastAssistantText: 'finished' }));
      return 'settled';
    };
    const reply = await task.followUp('just missed');
    expect(reply).toMatchObject({ outcome: 'new_turn' });
    expect(reply.turn!.number).toBe(2);
    expect((await task.turns[0]!.result).summary).toBe('finished');
  });

  it('answers not delivered for a Pending task and for a never-started release when the port cannot steer', async () => {
    const root = makeProject();
    const core = new TaskCore({ projectRoot: root, store: new TaskStore(root, { warn: () => {} }), warn: () => {} });
    const { port } = manualPort({ resume: true });
    const task = core.start({ agent: getAgent(root, 'helper'), port, brief: 'b' });
    expect(await task.followUp('held?')).toMatchObject({ outcome: 'not_delivered' });
    await task.cancel();
    expect(await task.followUp('release?')).toMatchObject({ outcome: 'not_delivered' });
    expect(task.turns).toHaveLength(1);
  });

  it('answers not delivered for a settled task whose port cannot resume', async () => {
    const root = makeProject();
    const core = new TaskCore({ projectRoot: root, store: new TaskStore(root, { warn: () => {} }), warn: () => {} });
    const { port, runs } = manualPort({ steers: true });
    const task = core.start({ agent: getAgent(root, 'helper'), port, brief: 'b' });
    task.release();
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle();
    await task.result;
    expect(await task.followUp('again')).toMatchObject({ outcome: 'not_delivered' });
  });

  it('fires the listeners of turn 2 once when it settles, and those of turn 1 not again', async () => {
    const { task, runs } = prompted();
    task.release();
    runs[0]!.emit({ kind: 'prompt_sent' });
    let first = 0;
    task.turns[0]!.onStateChange(() => first++);
    runs[0]!.settle();
    await task.result;
    const settledAtOne = first;
    const reply = await task.followUp('again');
    let second: string[] = [];
    reply.turn!.onStateChange((s) => second.push(s));
    reply.turn!.release();
    runs[1]!.emit({ kind: 'prompt_sent' });
    runs[1]!.settle();
    await reply.turn!.result;
    expect(first).toBe(settledAtOne);
    expect(second.filter((s) => s === 'Settled')).toHaveLength(1);
  });

  it('continues a task loaded from its record with turn 2, and never sends the brief again', async () => {
    const { root, task: original, runs: originalRuns } = prompted();
    original.release();
    originalRuns[0]!.emit({ kind: 'prompt_sent' });
    originalRuns[0]!.settle();
    await original.result;
    const store = new TaskStore(root, { warn: () => {} });
    const { port, runs } = steering();
    const loaded = new TaskCore({ projectRoot: root, store, warn: () => {} }).load(original.taskId, port)!;
    const reply = await loaded.followUp('what next?');
    expect(reply).toMatchObject({ outcome: 'new_turn' });
    reply.turn!.release();
    expect(reply.turn!.number).toBe(2);
    expect(runs[0]).toMatchObject({ kind: 'resume', prompt: 'what next?' });
    expect(runs[0]!.prompt).not.toBe('the brief');
  });

  it('covers R5: a continuation runs on the frozen agent definition, whatever the agent file now says', async () => {
    const { root, task: original, runs: originalRuns } = prompted();
    original.release();
    originalRuns[0]!.emit({ kind: 'prompt_sent' });
    originalRuns[0]!.settle();
    await original.result;
    const file = path.join(root, '.agents', 'subzero.yaml');
    writeFileSync(file, readFileSync(file, 'utf8').replace('model: local/qwen,', 'model: local/other,'));
    const store = new TaskStore(root, { warn: () => {} });
    const { port, runs } = steering();
    const loaded = new TaskCore({ projectRoot: root, store, warn: () => {} }).load(original.taskId, port)!;
    const reply = await loaded.followUp('go on');
    reply.turn!.release();
    expect(runs[0]!.request.agent).toMatchObject({ model: 'local/qwen', thinking: 'high' });
  });

  it('preserves an omitted or numeric timeout in a saved task on continuation', async () => {
    for (const timeout of [undefined, 7]) {
      const root = makeProject();
      const store = new TaskStore(root, { warn: () => {} });
      const first = steering();
      const agent = { ...getAgent(root, 'helper'), timeout };
      const original = new TaskCore({ projectRoot: root, store }).start({ agent, port: first.port, brief: 'work' });
      original.release();
      first.runs[0]!.emit({ kind: 'prompt_sent' });
      first.runs[0]!.settle();
      await original.result;
      const resumed = steering();
      const loaded = new TaskCore({ projectRoot: root, store }).load(original.taskId, resumed.port)!;
      const reply = await loaded.followUp('continue');
      reply.turn!.release();
      expect(resumed.runs[0]!.request.agent.timeout).toBe(timeout);
    }
  });

  it('opens turn 2 with the steering messages the driver reports unread at settle, in order', async () => {
    const { task, runs } = prompted();
    task.release();
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle({ unreadSteers: ['unread one', 'unread two'] });
    await task.turns[0]!.result;
    await until(() => runs.length === 2);
    expect(runs[1]).toMatchObject({ kind: 'resume', prompt: 'unread one' });
    runs[1]!.emit({ kind: 'prompt_sent' });
    await until(() => runs[1]!.steers.length === 1);
    expect(runs[1]!.steers).toEqual(['unread two']);
  });

  it('records the session-end stop reason on the turn of a run stopped by a session cancel', async () => {
    const { task, runs, store } = prompted();
    task.release();
    runs[0]!.emit({ kind: 'prompt_sent' });
    await task.cancel('session_end');
    expect(store.readTurns(task.taskId)[0]).toMatchObject({ stopReason: 'session_end', result: { status: 'cancelled' } });
  });

  it('writes the brief event and each follow-up message whole with its outcome to the event log', async () => {
    const { task, runs, store } = prompted();
    await task.followUp('held message');
    task.release();
    runs[0]!.emit({ kind: 'prompt_sent' });
    await until(() => runs[0]!.steers.length === 1);
    await task.followUp('live message');
    const events = store.readEvents(task.taskId);
    expect(events[0]).toMatchObject({ kind: 'brief', text: 'the brief' });
    expect(events.filter((e) => e.kind === 'follow_up_message')).toMatchObject([
      { text: 'held message', outcome: 'queued', turn: 1 },
      { text: 'live message', outcome: 'steered', turn: 1 },
    ]);
  });

  it('releases a task with its brief and holds the message when the driver says the child session is gone', async () => {
    const { root, task: original, runs: originalRuns } = prompted();
    original.release();
    originalRuns[0]!.emit({ kind: 'prompt_sent' });
    originalRuns[0]!.settle();
    await original.result;
    const store = new TaskStore(root, { warn: () => {} });
    const { port, runs } = manualPort({
      steers: true,
      resume: (request) => {
        throw new SessionMissingError(request.taskId);
      },
    });
    const loaded = new TaskCore({ projectRoot: root, store, warn: () => {} }).load(original.taskId, port)!;
    const reply = await loaded.followUp('after the loss');
    reply.turn!.release();
    expect(runs[0]).toMatchObject({ kind: 'start', prompt: 'the brief' });
    runs[0]!.emit({ kind: 'prompt_sent' });
    await until(() => runs[0]!.steers.length === 1);
    expect(runs[0]!.steers).toEqual(['after the loss']);
  });

  it('answers not delivered, taken, when another process claimed the turn first', async () => {
    const { root, task: original, runs } = prompted();
    original.release();
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle();
    await original.result;
    const other = new TaskStore(root, { warn: () => {}, owner: { pid: process.pid, startTime: 'elsewhere' } });
    expect(other.claimTurn(original.taskId, 2, { message: 'theirs', enqueuedAt: 't' })).toBe(true);
    expect(await original.followUp('mine')).toMatchObject({ outcome: 'not_delivered', taken: true });
    expect(original.turns).toHaveLength(1);
  });
  it('marks the brief as the prompt in the turn file of a turn released with the brief, and in no other', async () => {
    const { task, runs, store } = prompted();
    await task.cancel();
    const reply = await task.followUp('start it now');
    expect(store.readTurns(task.taskId)[1]).toMatchObject({ turn: 2, message: 'start it now', briefPrompt: true });
    reply.turn!.release();
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle();
    await reply.turn!.result;
    const next = await task.followUp('later');
    expect(store.readTurns(task.taskId)[2]).toMatchObject({ turn: 3, message: 'later' });
    expect(store.readTurns(task.taskId)[2]!.briefPrompt).toBeUndefined();
    expect(next.outcome).toBe('new_turn');
  });

  it('marks the brief as the prompt in the turn file when the child session is gone', async () => {
    const { root, task: original, runs: originalRuns } = prompted();
    original.release();
    originalRuns[0]!.emit({ kind: 'prompt_sent' });
    originalRuns[0]!.settle();
    await original.result;
    const store = new TaskStore(root, { warn: () => {} });
    const { port } = manualPort({
      steers: true,
      resume: (request) => {
        throw new SessionMissingError(request.taskId);
      },
    });
    const loaded = new TaskCore({ projectRoot: root, store, warn: () => {} }).load(original.taskId, port)!;
    const reply = await loaded.followUp('after the loss');
    expect(store.readTurns(original.taskId)[1]!.briefPrompt).toBeUndefined();
    reply.turn!.release();
    expect(store.readTurns(original.taskId)[1]).toMatchObject({ turn: 2, message: 'after the loss', briefPrompt: true });
  });

  it('records for a front end that the stop of a turn was reported, once', async () => {
    const { core, task, runs, store } = prompted();
    task.release();
    runs[0]!.emit({ kind: 'prompt_sent' });
    await task.cancel('session_end');
    expect(store.isReported(task.taskId, 1)).toBe(false);
    core.recordStopReported(task.taskId, 1);
    core.recordStopReported(task.taskId, 1);
    expect(store.isReported(task.taskId, 1)).toBe(true);
  });

  it('covers R10: every message of a turn that held messages opened is replayed when that turn dies before its prompt', async () => {
    const { root, task, runs } = prompted();
    task.release();
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle({ unreadSteers: ['unread one', 'unread two'] });
    await until(() => runs.length === 2);
    // Turn 2 never sends its prompt, and its process is gone; a later process takes the task over.
    const store = new TaskStore(root, { warn: () => {} });
    const { port, runs: laterRuns } = steering();
    const loaded = new TaskCore({ projectRoot: root, store, warn: () => {} }).load(task.taskId, port)!;
    const reply = await loaded.followUp('third');
    expect(reply).toMatchObject({ outcome: 'new_turn', replayed: 2 });
    reply.turn!.release();
    expect(laterRuns[0]).toMatchObject({ kind: 'resume', prompt: 'unread one' });
    laterRuns[0]!.emit({ kind: 'prompt_sent' });
    await until(() => laterRuns[0]!.steers.length === 2);
    expect(laterRuns[0]!.steers).toEqual(['unread two', 'third']);
  });
});

/** A workspace port the test controls: a gate before it answers, a failure to raise, and what capture returns. */
function fakeWorkspace(options: { gate?: Promise<void>; failWith?: string; abortError?: string; captured?: Partial<CapturedWorkspace>; captureGate?: Promise<void> } = {}) {
  const prepares: { taskId: string; startCommit?: string; base?: string; signal?: AbortSignal }[] = [];
  const captures: { taskId: string; startCommit: string }[] = [];
  const port: WorkspacePort = {
    async prepare(taskId, opts) {
      prepares.push({ taskId, ...(opts.startCommit !== undefined ? { startCommit: opts.startCommit } : {}), ...(opts.base !== undefined ? { base: opts.base } : {}), ...(opts.signal !== undefined ? { signal: opts.signal } : {}) });
      await new Promise<void>((resolve, reject) => {
        opts.signal?.addEventListener('abort', () => reject(options.abortError !== undefined
          ? Object.assign(new Error(options.abortError), { cleanupFailure: options.abortError })
          : new Error('cancelled while preparing')), { once: true });
        void (options.gate ?? Promise.resolve()).then(resolve);
      });
      if (options.failWith !== undefined) throw new Error(options.failWith);
      return {
        workingDirectory: `/wt/${taskId}/sub`,
        path: `/wt/${taskId}`,
        branch: `subzero/${taskId}`,
        startCommit: opts.startCommit ?? opts.base ?? 'start-1',
        dirtyRoot: true,
      };
    },
    async capture(taskId, startCommit) {
      captures.push({ taskId, startCommit });
      await options.captureGate;
      return { commit: 'commit-1', changed: true, removed: false, ...options.captured };
    },
  };
  return { port, prepares, captures };
}

function worktreeSetup(options: Parameters<typeof fakeWorkspace>[0] = {}) {
  const root = makeProject();
  const store = new TaskStore(root, { warn: () => {} });
  const workspace = fakeWorkspace(options);
  const { port, runs } = manualPort({ resume: true });
  const core = new TaskCore({ projectRoot: root, store, workspace: workspace.port, warn: () => {} });
  const agent = getAgent(root, 'helper');
  return { root, store, core, port, runs, workspace, agent };
}

describe('TaskCore workspace', () => {
  it('AE2: starts the child of a worktree task in the working directory the port returns, with the project root unchanged', async () => {
    const { core, port, runs, workspace, agent, root, store } = worktreeSetup();
    const task = core.start({ agent, port, brief: 'build it', workspace: 'worktree' });
    task.release();
    await until(() => runs.length === 1);
    expect(workspace.prepares).toHaveLength(1);
    expect(runs[0]!.request.workingDirectory).toBe(`/wt/${task.taskId}/sub`);
    expect(runs[0]!.request.projectRoot).toBe(root);
    expect(store.readTask(task.taskId)!.task!.workspace).toMatchObject({
      kind: 'worktree',
      path: `/wt/${task.taskId}`,
      branch: `subzero/${task.taskId}`,
      startCommit: 'start-1',
    });
  });

  it('never calls the port for a shared task, and gives its child no working directory', async () => {
    const { core, port, runs, workspace, agent } = worktreeSetup();
    const task = core.start({ agent, port, brief: 'plain' });
    task.release();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.request.workingDirectory).toBeUndefined();
    expect(workspace.prepares).toHaveLength(0);
    runs[0]!.settle();
    await task.result;
    expect(workspace.captures).toHaveLength(0);
  });

  it('AE3: puts the facts of capture and the dirty root in the result of a completed turn', async () => {
    const { core, port, runs, agent } = worktreeSetup();
    const task = core.start({ agent, port, brief: 'build it', workspace: 'worktree' });
    task.release();
    await until(() => runs.length === 1);
    runs[0]!.settle();
    const result = await task.result;
    expect(result.workspace).toEqual({
      kind: 'worktree',
      path: `/wt/${task.taskId}`,
      branch: `subzero/${task.taskId}`,
      startCommit: 'start-1',
      commit: 'commit-1',
      changed: true,
      dirtyRoot: true,
    });
  });

  it('captures after a failed, a timed-out and a cancelled run, and reports the partial work', async () => {
    for (const settle of [
      { status: 'failed' as const, failureKind: 'timeout' as const, message: 'too slow' },
      { status: 'failed' as const, failureKind: 'crashed' as const },
      { status: 'cancelled' as const },
    ]) {
      const { core, port, runs, workspace, agent } = worktreeSetup();
      const task = core.start({ agent, port, brief: 'b', workspace: 'worktree' });
      task.release();
      await until(() => runs.length === 1);
      runs[0]!.settle(settle);
      const result = await task.result;
      expect(result.status).toBe(settle.status);
      expect(workspace.captures).toHaveLength(1);
      expect(result.workspace).toMatchObject({ commit: 'commit-1', changed: true });
    }
  });

  it('reports preparation and cleanup failures without claiming the worktree was removed', async () => {
    const { core, port, runs, agent, workspace } = worktreeSetup({ failWith: 'preparation failed; cleanup failed: worktree remains' });
    const task = core.start({ agent, port, brief: 'b', workspace: 'worktree' });
    task.release();
    const result = await task.result;
    expect(result.status).toBe('failed');
    expect(result.failureKind).toBe('error');
    expect(result.message).toMatch(/cleanup failed: worktree remains/);
    expect(result.message).not.toMatch(/no worktree or branch remains/);
    expect(runs).toHaveLength(0);
    expect(workspace.captures).toHaveLength(0);
    expect(task.state).toBe('Failed');
  });

  it('a cancel while the port prepares aborts the preparation, starts no child and ends the turn cancelled', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const { core, port, runs, agent, workspace } = worktreeSetup({ gate });
    const task = core.start({ agent, port, brief: 'b', workspace: 'worktree' });
    task.release();
    await until(() => workspace.prepares.length === 1);
    const cancelled = task.cancel();
    const result = await cancelled;
    open();
    expect(workspace.prepares[0]!.signal!.aborted).toBe(true);
    expect(result.status).toBe('cancelled');
    expect(runs).toHaveLength(0);
    expect(workspace.captures).toHaveLength(0);
  });

  it('reports cleanup failure when cancellation interrupts preparation', async () => {
    const gate = new Promise<void>(() => {});
    const { core, port, runs, agent, workspace } = worktreeSetup({ gate, abortError: 'preparation cancelled; cleanup failed: worktree remains' });
    const task = core.start({ agent, port, brief: 'b', workspace: 'worktree' });
    task.release();
    await until(() => workspace.prepares.length === 1);
    const result = await task.cancel();
    expect(result.status).toBe('cancelled');
    expect(result.message).toContain('cleanup failed: worktree remains');
    expect(runs).toHaveLength(0);
  });

  it('a forced cancel while the port prepares starts no child and asks for no capture', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const { core, port, runs, agent, workspace } = worktreeSetup({ gate });
    const task = core.start({ agent, port, brief: 'b', workspace: 'worktree' });
    task.release();
    await until(() => workspace.prepares.length === 1);
    task.forceCancel();
    open();
    const result = await task.result;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.status).toBe('cancelled');
    expect(runs).toHaveLength(0);
    expect(workspace.captures).toHaveLength(0);
  });

  it('a forced cancel during a run asks for no capture, and one that lands during capture leaves the cancelled result alone', async () => {
    const { core, port, runs, agent, workspace } = worktreeSetup();
    const live = core.start({ agent, port, brief: 'b', workspace: 'worktree' });
    live.release();
    await until(() => runs.length === 1);
    live.forceCancel();
    const forced = await live.result;
    expect(forced.status).toBe('cancelled');
    expect(forced.workspace).toBeUndefined();
    runs[0]!.settle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(workspace.captures).toHaveLength(0);

    let open!: () => void;
    const captureGate = new Promise<void>((resolve) => (open = resolve));
    const late = worktreeSetup({ captureGate });
    const task = late.core.start({ agent: late.agent, port: late.port, brief: 'b', workspace: 'worktree' });
    task.release();
    await until(() => late.runs.length === 1);
    late.runs[0]!.settle();
    await until(() => late.workspace.captures.length === 1);
    task.forceCancel();
    open();
    const result = await task.result;
    expect(result.status).toBe('cancelled');
    expect(result.workspace).toBeUndefined();
  });

  it('a failure after the preparation, as a child port that throws, still captures and reports the facts', async () => {
    const root = makeProject();
    const store = new TaskStore(root, { warn: () => {} });
    const workspace = fakeWorkspace();
    const throwing: ChildPort = {
      start() {
        throw new Error('spawn failed');
      },
    };
    const core = new TaskCore({ projectRoot: root, store, workspace: workspace.port, warn: () => {} });
    const task = core.start({ agent: getAgent(root, 'helper'), port: throwing, brief: 'b', workspace: 'worktree' });
    task.release();
    const result = await task.result;
    expect(result.status).toBe('failed');
    expect(result.message).toMatch(/spawn failed/);
    expect(workspace.captures).toHaveLength(1);
    expect(result.workspace).toMatchObject({ commit: 'commit-1' });
  });

  it('AE5: a task loaded from its record continues in the same worktree with the start commit it was cut from', async () => {
    const { core, port, runs, agent, root, workspace } = worktreeSetup();
    const task = core.start({ agent, port, brief: 'first', workspace: 'worktree' });
    task.release();
    await until(() => runs.length === 1);
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle();
    await task.result;

    const store = new TaskStore(root, { warn: () => {} });
    const again = fakeWorkspace();
    const resumed = manualPort({ resume: true });
    const loaded = new TaskCore({ projectRoot: root, store, workspace: again.port, warn: () => {} }).load(task.taskId, resumed.port)!;
    const reply = await loaded.followUp('next');
    reply.turn!.release();
    await until(() => resumed.runs.length === 1);
    expect(again.prepares[0]).toMatchObject({ taskId: task.taskId, startCommit: 'start-1' });
    expect(resumed.runs[0]!.request.workingDirectory).toBe(`/wt/${task.taskId}/sub`);
    expect(workspace.prepares).toHaveLength(1);
  });

  it('AE6: a capture that removed the worktree is reported, and the next turn asks for a fresh worktree', async () => {
    const { core, port, runs, agent, root, store } = worktreeSetup({ captured: { changed: false, removed: true, commit: undefined as unknown as string } });
    const task = core.start({ agent, port, brief: 'first', workspace: 'worktree' });
    task.release();
    await until(() => runs.length === 1);
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle();
    const result = await task.result;
    expect(result.workspace).toMatchObject({ changed: false, removed: true });
    expect(store.readTask(task.taskId)!.task!.workspace).toMatchObject({ removed: true });

    const again = fakeWorkspace();
    const resumed = manualPort({ resume: true });
    const loaded = new TaskCore({ projectRoot: root, store: new TaskStore(root, { warn: () => {} }), workspace: again.port, warn: () => {} }).load(task.taskId, resumed.port)!;
    const reply = await loaded.followUp('next');
    reply.turn!.release();
    await until(() => again.prepares.length === 1);
    expect(again.prepares[0]!.startCommit).toBeUndefined();
  });

  describe('with a base', () => {
    const base = { ref: 'subzero/sz-aaaaaa', commit: 'base-commit' };

    it('AE1: writes the base into the task record at creation and prepares from its commit', async () => {
      const { core, port, runs, workspace, agent, store } = worktreeSetup();
      const task = core.start({ agent, port, brief: 'stacked', workspace: 'worktree', base });
      expect(store.readTask(task.taskId)!.task!.workspace).toEqual({ kind: 'worktree', base });
      expect(task.workspaceRecord).toEqual({ kind: 'worktree', base });
      task.release();
      await until(() => runs.length === 1);
      expect(workspace.prepares[0]).toMatchObject({ base: 'base-commit' });
      expect(workspace.prepares[0]!.startCommit).toBeUndefined();
      expect(store.readTask(task.taskId)!.task!.workspace).toEqual({
        kind: 'worktree',
        path: `/wt/${task.taskId}`,
        branch: `subzero/${task.taskId}`,
        startCommit: 'base-commit',
        base,
      });
    });

    it('still passes the base on a later turn when a start commit is recorded', async () => {
      const { core, port, runs, workspace, agent, root, store } = worktreeSetup();
      const task = core.start({ agent, port, brief: 'first', workspace: 'worktree', base });
      task.release();
      await until(() => runs.length === 1);
      runs[0]!.emit({ kind: 'prompt_sent' });
      runs[0]!.settle();
      await task.result;
      const again = fakeWorkspace();
      const resumed = manualPort({ resume: true });
      const loaded = new TaskCore({ projectRoot: root, store: new TaskStore(root, { warn: () => {} }), workspace: again.port, warn: () => {} }).load(task.taskId, resumed.port)!;
      expect(loaded.workspaceRecord.base).toEqual(base);
      const reply = await loaded.followUp('next');
      reply.turn!.release();
      await until(() => again.prepares.length === 1);
      expect(again.prepares[0]).toMatchObject({ startCommit: 'base-commit', base: 'base-commit' });
      expect(workspace.prepares).toHaveLength(1);
      expect(store.readTask(task.taskId)!.task!.workspace!.base).toEqual(base);
    });

    it('AE7: a capture that removed the worktree keeps the base, and the next turn prepares from it', async () => {
      const { core, port, runs, agent, root, store } = worktreeSetup({ captured: { changed: false, removed: true, commit: undefined as unknown as string } });
      const task = core.start({ agent, port, brief: 'first', workspace: 'worktree', base });
      task.release();
      await until(() => runs.length === 1);
      runs[0]!.emit({ kind: 'prompt_sent' });
      runs[0]!.settle();
      await task.result;
      expect(store.readTask(task.taskId)!.task!.workspace).toEqual({ kind: 'worktree', removed: true, base });
      expect(task.workspaceRecord).toEqual({ kind: 'worktree', removed: true, base });

      const again = fakeWorkspace();
      const resumed = manualPort({ resume: true });
      const loaded = new TaskCore({ projectRoot: root, store: new TaskStore(root, { warn: () => {} }), workspace: again.port, warn: () => {} }).load(task.taskId, resumed.port)!;
      const reply = await loaded.followUp('next');
      reply.turn!.release();
      await until(() => again.prepares.length === 1);
      expect(again.prepares[0]!.startCommit).toBeUndefined();
      expect(again.prepares[0]!.base).toBe('base-commit');
      await until(() => resumed.runs.length === 1);
      expect(store.readTask(task.taskId)!.task!.workspace).toMatchObject({ startCommit: 'base-commit', base });
      expect(store.readTask(task.taskId)!.task!.workspace).not.toHaveProperty('removed');
    });

    it('puts the base ref in the workspace facts of the result, and no base key for a task without one', async () => {
      const stacked = worktreeSetup();
      const one = stacked.core.start({ agent: stacked.agent, port: stacked.port, brief: 'b', workspace: 'worktree', base });
      one.release();
      await until(() => stacked.runs.length === 1);
      stacked.runs[0]!.settle();
      expect((await one.result).workspace).toMatchObject({ base: 'subzero/sz-aaaaaa', startCommit: 'base-commit' });

      const plain = worktreeSetup();
      const two = plain.core.start({ agent: plain.agent, port: plain.port, brief: 'b', workspace: 'worktree' });
      two.release();
      await until(() => plain.runs.length === 1);
      plain.runs[0]!.settle();
      expect((await two.result).workspace).not.toHaveProperty('base');
    });

    it('records no base for a shared task even when one is passed', () => {
      const { core, port, agent, store } = worktreeSetup();
      const task = core.start({ agent, port, brief: 'b', base });
      expect(store.readTask(task.taskId)!.task).not.toHaveProperty('workspace');
    });
  });

  it('a task record written without workspace fields loads and runs as shared', async () => {
    const { root, task: original, runs: originalRuns } = prompted();
    original.release();
    originalRuns[0]!.emit({ kind: 'prompt_sent' });
    originalRuns[0]!.settle();
    await original.result;
    expect(new TaskStore(root, { warn: () => {} }).readTask(original.taskId)!.task!.workspace).toBeUndefined();
    const resumed = manualPort({ resume: true });
    const loaded = new TaskCore({ projectRoot: root, store: new TaskStore(root, { warn: () => {} }), workspace: fakeWorkspace().port, warn: () => {} }).load(original.taskId, resumed.port)!;
    const reply = await loaded.followUp('again');
    reply.turn!.release();
    expect(resumed.runs[0]!.request.workingDirectory).toBeUndefined();
  });
});


describe('TaskCore task meta', () => {
  it('keeps the metadata in the task record and on the task', () => {
    const { store, core, port, agent } = setup();
    const task = core.start({ agent, port, brief: 'b', meta: { goal_id: 'g7' } });
    expect(task.meta).toEqual({ goal_id: 'g7' });
    expect(store.readTask(task.taskId)!.task!.meta).toEqual({ goal_id: 'g7' });
  });

  it('gives it back on a task loaded from its record, in a fresh core', () => {
    const { root, core, port, agent } = setup();
    const task = core.start({ agent, port, brief: 'b', meta: { goal_id: 'g7', lane: 'critic' } });
    const later = new TaskCore({ projectRoot: root, store: new TaskStore(root, { warn: () => {} }), warn: () => {} });
    expect(later.load(task.taskId, port)!.meta).toEqual({ goal_id: 'g7', lane: 'critic' });
  });

  it('writes no meta for a task without one, and loads such a record with none', () => {
    const { root, store, core, port, agent } = setup();
    const task = core.start({ agent, port, brief: 'b' });
    expect(task.meta).toBeUndefined();
    expect(store.readTask(task.taskId)!.task).not.toHaveProperty('meta');
    const later = new TaskCore({ projectRoot: root, store: new TaskStore(root, { warn: () => {} }), warn: () => {} });
    expect(later.load(task.taskId, port)!.meta).toBeUndefined();
  });

  it('gives the child port neither the metadata keys nor its values', () => {
    const { core, port, runs, agent } = setup();
    const task = core.start({ agent, port, brief: 'do the thing', meta: { secret_goal: 'zebra-value' } });
    task.latest.release();
    const seen = JSON.stringify({ brief: runs[0]!.brief, request: runs[0]!.request });
    expect(seen).not.toContain('secret_goal');
    expect(seen).not.toContain('zebra-value');
  });
});

describe('TaskCore live status and limit trips', () => {
  const status = (piTurns: number) => ({ piTurns, lastEventAt: '2026-01-01T00:00:01.000Z', tokens: 10, contextPercent: { unavailable: 'x' }, updatedAt: '2026-01-01T00:00:02.000Z' });

  it('hands a live status to a listener, writes it to the turn file, and leaves the event log alone', async () => {
    const { core, port, runs, agent, store } = worktreeSetup();
    const task = core.start({ agent, port, brief: 'b' });
    const heard: DomainEvent[] = [];
    task.onEvent((e) => heard.push(e));
    task.release();
    await until(() => runs.length === 1);
    runs[0]!.emit({ kind: 'prompt_sent' });
    const before = store.readEvents(task.taskId).length;
    runs[0]!.emit({ kind: 'live_status', status: status(1) });
    expect(heard.some((e) => e.kind === 'live_status')).toBe(true);
    expect(store.readLive(task.taskId)).toEqual(status(1));
    runs[0]!.emit({ kind: 'live_status', status: status(2) });
    expect(store.readLive(task.taskId)).toEqual(status(2));
    expect(store.readEvents(task.taskId)).toHaveLength(before);
    expect(store.readEvents(task.taskId).some((e) => e.kind === 'live_status')).toBe(false);
    runs[0]!.settle();
    await task.result;
    expect(store.readLive(task.taskId)).toBeNull();
  });

  it('warns once when a live write throws, and goes on handing events to listeners', async () => {
    const warnings: string[] = [];
    const root = makeProject();
    const store = new TaskStore(root, { warn: () => {} });
    store.writeLive = () => {
      throw new Error('disk full');
    };
    const { port, runs } = manualPort();
    const core = new TaskCore({ projectRoot: root, store, warn: (m) => warnings.push(m) });
    const task = core.start({ agent: getAgent(root, 'helper'), port, brief: 'b' });
    const heard: string[] = [];
    task.onEvent((e) => heard.push(e.kind));
    task.release();
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.emit({ kind: 'live_status', status: status(1) });
    runs[0]!.emit({ kind: 'live_status', status: status(2) });
    expect(heard.filter((k) => k === 'live_status')).toHaveLength(2);
    expect(warnings.filter((m) => /live status/.test(m))).toHaveLength(1);
    runs[0]!.settle();
    expect((await task.result).status).toBe('completed');
  });

  it.each(['idle_timeout', 'max_turns', 'max_tokens'] as const)('R11: a %s outcome builds a failed result that keeps its message and the worktree facts', async (kind) => {
    const { core, port, runs, agent } = worktreeSetup();
    const task = core.start({ agent, port, brief: 'b', workspace: 'worktree' });
    task.release();
    await until(() => runs.length === 1);
    runs[0]!.settle({ status: 'failed', failureKind: kind, message: `${kind} 3: tripped`, lastAssistantText: null });
    const result = await task.result;
    expect(result).toMatchObject({ status: 'failed', failureKind: kind, message: `${kind} 3: tripped`, workspace: { kind: 'worktree', branch: `subzero/${task.taskId}`, commit: 'commit-1' } });
  });

  it('copies the leftover report of the outcome into the result', async () => {
    const { core, port, runs, agent } = worktreeSetup();
    const task = core.start({ agent, port, brief: 'b' });
    task.release();
    const leftovers = { killed: [{ pid: 9, command: 'node x', memoryKb: 1024 }], running: [] };
    runs[0]!.settle({ leftovers });
    expect((await task.result).leftovers).toEqual(leftovers);
  });
});
