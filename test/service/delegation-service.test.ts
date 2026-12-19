import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AgentRequiredError, LoadError, MissingAgentFileError, ProjectDisabledError, TierError, UnknownAgentError, UnresolvedRootError } from '../../src/config/agent-config.js';
import { unavailableUsage, type ChildPort, type LiveStatus, type StarterTools } from '../../src/core/types.js';
import { DelegationService, EmptyBriefError, renderBrief, type DelegateReply } from '../../src/service/delegation-service.js';
import { describeTaskReply, formatResult } from '../../src/service/status-text.js';
import { TaskStore } from '../../src/store/task-store.js';
import { Kernel } from '../../src/kernel/kernel.js';
import { DEFAULT_YAML, FAKE_PI_COMMAND, GLOBAL_MEDIUM_YAML, TIERED_YAML, fakePiEnv, isAlive, kernelWithPort, makeProject, manualPort, piKernel, tempDir, until, useDefaultGlobalConfig, useGlobalConfig } from '../helpers.js';

function service(root: string, port: ChildPort, starterTools?: () => StarterTools) {
  return new DelegationService({
    env: { SUBZERO_PROJECT_DIR: root },
    warn: () => {},
    kernel: kernelWithPort(port, starterTools),
  });
}

/** What a child driver offers for the built-in general and fallback agents. */
const STARTER: StarterTools = { general: ['read', 'bash'], fallback: ['read'] };

const indexLines = (root: string) => {
  const file = path.join(root, '.agents', 'subzero', 'index.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
};

describe('DelegationService', () => {
  it('returns task-specific warnings from a session cancellation', async () => {
    let finish!: (value: any) => void;
    const port: ChildPort = { start: () => ({
      outcome: new Promise((resolve) => { finish = resolve; }),
      cancel: () => finish({ lastAssistantText: null, status: 'cancelled', message: 'cleanup failed: worktree remains', usage: unavailableUsage('cancelled') }),
    }) };
    const svc = service(makeProject(), port);
    const task = await svc.delegate({ agent: 'helper', briefText: 'work', parentSessionId: 'A' }, { wait: false });
    if (task.kind === 'result') throw new Error('expected live task');
    await until(() => typeof finish === 'function');
    expect(await svc.cancelSession('A')).toMatchObject({ warnings: [{ taskId: task.taskId, message: 'cleanup failed: worktree remains' }] });
  });
  it('missing names the well-formed ids that no task has, counts another session\'s task as found, and marks nothing', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    const mine = await svc.delegate({ agent: 'helper', briefText: 'work', parentSessionId: 'A' }, { wait: false });
    const other = await svc.delegate({ agent: 'helper', briefText: 'work', parentSessionId: 'B' }, { wait: false });
    if (mine.kind === 'result' || other.kind === 'result') throw new Error('expected live tasks');
    await until(() => started.length === 1);
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle({ lastAssistantText: 'done' });
    await until(() => svc.store.readTurns(mine.taskId).some((t) => t.result !== undefined));
    expect(svc.store.isCollected(mine.taskId, 1)).toBe(false);
    expect(await svc.missing(['sz-aaaaaa', mine.taskId, other.taskId])).toEqual(['sz-aaaaaa']);
    expect(svc.store.isCollected(mine.taskId, 1)).toBe(false);
  });
  it('sessionTaskIds lists the ids of one parent session, newest first', async () => {
    const { port } = manualPort();
    const svc = service(makeProject(), port);
    const first = await svc.delegate({ agent: 'helper', briefText: 'work', parentSessionId: 'A' }, { wait: false });
    await new Promise((resolve) => setTimeout(resolve, 15));
    const second = await svc.delegate({ agent: 'helper', briefText: 'more work', parentSessionId: 'A' }, { wait: false });
    const other = await svc.delegate({ agent: 'helper', briefText: 'work', parentSessionId: 'B' }, { wait: false });
    if (first.kind === 'result' || second.kind === 'result' || other.kind === 'result') throw new Error('expected live tasks');
    expect(await svc.sessionTaskIds('A')).toEqual([second.taskId, first.taskId]);
    expect(await svc.sessionTaskIds('B')).toEqual([other.taskId]);
    expect(await svc.sessionTaskIds('C')).toEqual([]);
  });
  describe('waitAny', () => {
    async function three() {
      const { port, started } = manualPort();
      const svc = service(makeProject(), port);
      const ids: string[] = [];
      for (const brief of ['one', 'two', 'three']) {
        const reply = await svc.delegate({ agent: 'free', briefText: brief, parentSessionId: 'A' }, { wait: false });
        if (reply.kind === 'result') throw new Error('expected live task');
        ids.push(reply.taskId);
      }
      await until(() => started.length === 3);
      for (const run of started) run.emit({ kind: 'prompt_sent' });
      return { svc, started, ids };
    }

    it('AE1: returns the first result, lists the others as running, and loses no result of theirs', async () => {
      const { svc, started, ids } = await three();
      const waiting = svc.waitAny(ids);
      await new Promise((resolve) => setTimeout(resolve, 30));
      started[1]!.settle({ lastAssistantText: 'second is first' });
      const { replies, idle } = await waiting;
      expect(idle).toBe(false);
      expect(replies.map((r) => r.kind)).toEqual(['running', 'result', 'running']);
      expect(replies[1]).toMatchObject({ result: { taskId: ids[1], summary: 'second is first' } });
      expect(svc.store.isCollected(ids[1]!, 1)).toBe(true);
      expect(svc.store.isCollected(ids[0]!, 1)).toBe(false);
      started[0]!.settle({ lastAssistantText: 'late' });
      await until(() => svc.store.readTurns(ids[0]!).some((t) => t.result !== undefined));
      expect(await svc.collect(ids[0]!, { onlyNew: true })).toMatchObject({ kind: 'result', result: { summary: 'late' } });
      expect(await svc.collect(ids[0]!, { onlyNew: true })).toMatchObject({ kind: 'delivered' });
      started[2]!.settle();
    });

    it('AE2: returns every settled uncollected result at once', async () => {
      const { svc, started, ids } = await three();
      started[0]!.settle({ lastAssistantText: 'a' });
      started[2]!.settle({ lastAssistantText: 'c' });
      await until(() => [ids[0]!, ids[2]!].every((id) => svc.store.readTurns(id).some((t) => t.result !== undefined)));
      const { replies, idle } = await svc.waitAny(ids);
      expect(idle).toBe(false);
      expect(replies.map((r) => r.kind)).toEqual(['result', 'running', 'result']);
      started[1]!.settle();
    });

    it('two tasks that settle in the same tick are both returned', async () => {
      const { svc, started, ids } = await three();
      const waiting = svc.waitAny(ids);
      await new Promise((resolve) => setTimeout(resolve, 30));
      started[0]!.settle({ lastAssistantText: 'a' });
      started[1]!.settle({ lastAssistantText: 'b' });
      const { replies } = await waiting;
      expect(replies.filter((r) => r.kind === 'result')).toHaveLength(2);
      started[2]!.settle();
    });

    it('AE3: returns at once, idle and marking nothing, when every task was collected', async () => {
      const { svc, started, ids } = await three();
      for (const run of started) run.settle();
      await until(() => ids.every((id) => svc.store.readTurns(id).some((t) => t.result !== undefined)));
      for (const id of ids) await svc.collect(id);
      const { replies, idle } = await svc.waitAny(ids);
      expect(idle).toBe(true);
      expect(replies.map((r) => r.kind)).toEqual(['delivered', 'delivered', 'delivered']);
    });

    it('never waits on a task of another process, an abandoned task or an id with no task', async () => {
      const root = makeProject();
      const svc = service(root, manualPort().port);
      await svc.start();
      new TaskStore(root, { owner: { pid: 999_999, startTime: 'then' } }).createTaskRecord({ taskId: 'sz-deadaa', agent: { name: 'helper' } as never, brief: 'b', createdAt: new Date().toISOString() });
      const other = service(root, manualPort().port);
      const away = await other.delegate({ agent: 'helper', briefText: 'elsewhere' }, { wait: false });
      if (away.kind === 'result') throw new Error('expected live task');
      const { replies, idle } = await svc.waitAny(['sz-deadaa', away.taskId, 'sz-nobody']);
      expect(idle).toBe(true);
      expect(replies.map((r) => r.kind)).toEqual(['abandoned', 'other_process', 'not_found']);
    });

    it('a task that settles between the peek and the wait is returned, never reported idle', async () => {
      const { port, started } = manualPort();
      const svc = service(makeProject(), port);
      const reply = await svc.delegate({ agent: 'free', briefText: 'one', parentSessionId: 'A' }, { wait: false });
      if (reply.kind === 'result') throw new Error('expected live task');
      await until(() => started.length === 1);
      started[0]!.emit({ kind: 'prompt_sent' });
      const registry = (svc as unknown as { registry: Map<string, { settledResult?: unknown }> }).registry;
      const realCollect = svc.collect.bind(svc);
      let peeked = false;
      // The peek reads the task as running, and the task settles before the peek returns.
      svc.collect = async (id, options) => {
        const answer = await realCollect(id, options);
        if (!peeked && options?.mark === false) {
          peeked = true;
          started[0]!.settle({ lastAssistantText: 'just done' });
          await until(() => registry.get(id)?.settledResult !== undefined);
        }
        return answer;
      };
      const { replies, idle } = await svc.waitAny([reply.taskId]);
      expect(peeked).toBe(true);
      expect(idle).toBe(false);
      expect(replies[0]).toMatchObject({ kind: 'result', result: { taskId: reply.taskId, summary: 'just done' } });
    });

    it('lists a repeated id once', async () => {
      const { svc, started, ids } = await three();
      started[0]!.settle();
      const { replies } = await svc.waitAny([ids[0]!, ids[0]!, ids[1]!]);
      expect(replies).toHaveLength(2);
      started[1]!.settle();
      started[2]!.settle();
    });

    it('AE5: the until signal ends the wait with running statuses, marks nothing and cancels nothing', async () => {
      const { svc, started, ids } = await three();
      const typing = new AbortController();
      const waiting = svc.waitAny(ids, { until: typing.signal });
      await new Promise((resolve) => setTimeout(resolve, 30));
      typing.abort();
      const { replies, idle } = await waiting;
      expect(idle).toBe(false);
      expect(replies.map((r) => r.kind)).toEqual(['running', 'running', 'running']);
      expect(started.map((r) => r.cancelled)).toEqual([false, false, false]);
      for (const run of started) run.settle();
    });

    it('a completion notice does not mark a turn collected, so a collect after it returns the result once', async () => {
      const { svc, started, ids } = await three();
      started[0]!.settle({ lastAssistantText: 'done' });
      await until(() => svc.store.readTurns(ids[0]!).some((t) => t.result !== undefined));
      await svc.notice(ids[0]!, 'completed', 'A', 'subzero_await');
      expect(svc.store.isCollected(ids[0]!, 1)).toBe(false);
      expect(await svc.collect(ids[0]!, { onlyNew: true })).toMatchObject({ kind: 'result', result: { summary: 'done' } });
      expect(svc.store.isCollected(ids[0]!, 1)).toBe(true);
      started[1]!.settle();
      started[2]!.settle();
    });
  });
  it('leaves a no-timeout task running when a result wait expires, then cancels it', async () => {
    const root = makeProject(DEFAULT_YAML.replace(/  general:\n    tools: \[read, bash, write, edit\]\n    timeout: 9\n/, ''));
    const { port } = manualPort();
    const svc = service(root, port, () => STARTER);
    const reply = await svc.delegate({ briefText: 'work', parentSessionId: 'A' }, { wait: false });
    if (reply.kind === 'result') throw new Error('expected live task');
    expect(await svc.waitFor(reply.taskId, 1)).toMatchObject({ kind: 'running' });
    expect(await svc.cancel(reply.taskId)).toMatchObject({ kind: 'result', result: { status: 'cancelled' } });
  });
  it('waits without a bound until the task settles', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    const reply = await svc.delegate({ agent: 'helper', briefText: 'work', parentSessionId: 'A' }, { wait: false });
    if (reply.kind === 'result') throw new Error('expected live task');
    await until(() => started.length === 1);
    let returned = false;
    const waiting = svc.waitFor(reply.taskId, undefined).then((answer) => { returned = true; return answer; });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(returned).toBe(false);
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle({ lastAssistantText: 'done at last' });
    expect(await waiting).toMatchObject({ kind: 'result', result: { status: 'completed', summary: 'done at last' } });
  });
  it('ends a wait without a bound with the until signal, and the child keeps running', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    const reply = await svc.delegate({ agent: 'helper', briefText: 'work', parentSessionId: 'A' }, { wait: false });
    if (reply.kind === 'result') throw new Error('expected live task');
    await until(() => started.length === 1);
    const typing = new AbortController();
    const waiting = svc.waitFor(reply.taskId, undefined, { until: typing.signal });
    await new Promise((resolve) => setTimeout(resolve, 20));
    typing.abort();
    expect(await waiting).toMatchObject({ kind: 'running' });
    expect(started[0]!.cancelled).toBe(false);
    started[0]!.settle();
  });
  it('records cancellation when a child does not stop before shutdown expires', async () => {
    const root = makeProject();
    const svc = service(root, { start: () => ({ outcome: new Promise(() => {}), cancel: () => {} }) });
    const reply = await svc.delegate({ agent: 'helper', briefText: 'stuck', parentSessionId: 'A' }, { wait: false });
    if (reply.kind === 'result') throw new Error('expected live task');
    expect(await svc.shutdown(10)).toBe(false);
    expect(svc.store.readTask(reply.taskId)?.status).toBe('cancelled');
    expect(await svc.collect(reply.taskId)).toMatchObject({ kind: 'result', result: { status: 'cancelled' } });
  });
  it('marks the result of a cancelled live task collected, so a later collect does not deliver it again', async () => {
    const { port } = manualPort();
    const svc = service(makeProject(), port);
    const reply = await svc.delegate({ agent: 'helper', briefText: 'x', parentSessionId: 'A' }, { wait: false });
    if (reply.kind === 'result') throw new Error('expected live task');
    expect(await svc.cancel(reply.taskId)).toMatchObject({ kind: 'result', result: { status: 'cancelled' } });
    expect(await svc.collect(reply.taskId, { onlyNew: true })).toMatchObject({ kind: 'delivered', status: 'cancelled' });
  });
  it('cancels only live and queued tasks of the selected session', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    const a = await svc.delegate({ agent: 'helper', briefText: 'a', parentSessionId: 'A' }, { wait: false });
    const queued = await svc.delegate({ agent: 'other', briefText: 'queued', parentSessionId: 'A' }, { wait: false });
    const otherA = await svc.delegate({ agent: 'free', briefText: 'a2', parentSessionId: 'A' }, { wait: false });
    const b = await svc.delegate({ agent: 'free', briefText: 'b', parentSessionId: 'B' }, { wait: false });
    if (a.kind === 'result' || queued.kind === 'result' || otherA.kind === 'result' || b.kind === 'result') throw new Error('expected live tasks');
    expect((await svc.listLiveSession('A')).map((task) => task.taskId).sort()).toEqual([a.taskId, queued.taskId, otherA.taskId].sort());
    const notice = await svc.notice(a.taskId, 'completed', 'A', 'subzero_await');
    expect(notice).toContain(queued.taskId);
    expect(notice).toContain(otherA.taskId);
    expect(notice).not.toContain(b.taskId);
    expect(await svc.notice(a.taskId, 'cancelled', 'A', 'subzero_await')).toMatch(/stopped.*no action/i);
    expect(await svc.cancelSession(undefined)).toEqual({ kind: 'unknown_session', taskIds: [], count: 0 });
    expect(await svc.cancelSession('A')).toEqual({ kind: 'cancelled', taskIds: [a.taskId, queued.taskId, otherA.taskId], count: 3 });
    expect((await svc.collect(a.taskId))).toMatchObject({ kind: 'result', result: { status: 'cancelled' } });
    expect((await svc.collect(queued.taskId))).toMatchObject({ kind: 'result', result: { status: 'cancelled' } });
    expect((await svc.collect(otherA.taskId))).toMatchObject({ kind: 'result', result: { status: 'cancelled' } });
    expect((await svc.collect(b.taskId)).kind).toBe('running');
    started[2]!.settle();
  });
  it('returns the load error while the agent file is malformed and writes no task record', async () => {
    const root = makeProject();
    writeFileSync(path.join(root, '.agents', 'subzero.yaml'), 'agents: [');
    const svc = service(root, manualPort().port);
    await expect(svc.delegate({ agent: 'helper', briefText: 'b' }, { wait: false })).rejects.toBeInstanceOf(LoadError);
    expect(existsSync(path.join(root, '.agents', 'subzero'))).toBe(false);
  });

  it('refuses an empty brief text whatever its files hold', async () => {
    const svc = service(makeProject(), manualPort().port);
    await expect(svc.delegate({ agent: 'helper', briefText: '  ', files: ['a'] }, { wait: false })).rejects.toBeInstanceOf(EmptyBriefError);
  });

  it('returns the unresolved root error until a root is known, then runs the start-up sweep', async () => {
    const env: NodeJS.ProcessEnv = {};
    const root = makeProject();
    // A task of a dead owner process, left running in the index.
    const dead = new TaskStore(root, { owner: { pid: 999_999, startTime: 'then' } });
    dead.createTaskRecord({ taskId: 'sz-dddddd', agent: { name: 'helper' } as never, brief: 'b', createdAt: new Date().toISOString() });
    const svc = new DelegationService({ env, roots: () => [], warn: () => {}, kernel: kernelWithPort(manualPort().port) });
    await expect(svc.delegate({ agent: 'helper', briefText: 'b' }, { wait: false })).rejects.toBeInstanceOf(UnresolvedRootError);
    expect(svc.projectRoot).toBeUndefined();
    env.SUBZERO_PROJECT_DIR = root;
    await svc.start();
    expect(svc.projectRoot).toBe(root);
    expect(svc.store.readTask('sz-dddddd')!.status).toBe('abandoned');
    // The root does not change once resolved.
    env.SUBZERO_PROJECT_DIR = tempDir();
    await svc.start();
    expect(svc.projectRoot).toBe(root);
  });

  it('renders files and the expected output after the unchanged brief text', () => {
    expect(renderBrief({ briefText: 'Do X.', files: ['a.ts', 'b.ts'], expectedOutput: 'A list.' })).toBe(
      'Do X.\n\n## Files\n\n- a.ts\n- b.ts\n\n## Expected output\n\nA list.',
    );
    expect(renderBrief({ briefText: 'Do X.' })).toBe('Do X.');
  });

  it('renders the reply size after the files and the expected output only when a reply budget is given', () => {
    expect(renderBrief({ briefText: 'Do X.', files: ['a.ts'], expectedOutput: 'A list.', replyBudgetChars: 48_000 })).toBe(
      'Do X.\n\n## Files\n\n- a.ts\n\n## Expected output\n\nA list.\n\n' +
        '## Reply size\n\nKeep your final reply under 48,000 characters. It is returned to the parent whole, never cut.',
    );
    expect(renderBrief({ briefText: 'Do X.', replyBudgetChars: 1000 })).toBe(
      'Do X.\n\n## Reply size\n\nKeep your final reply under 1,000 characters. It is returned to the parent whole, never cut.',
    );
    expect(renderBrief({ briefText: 'Do X.', files: ['a.ts'] })).not.toMatch(/Reply size/);
  });

  it('renders the start of the workspace last, after the reply size, only when a base is given', () => {
    const base = { ref: 'subzero/sz-aaaaaa', commit: 'abcdef0123456789' };
    expect(renderBrief({ briefText: 'Do X.', replyBudgetChars: 1000 }, base)).toBe(
      'Do X.\n\n## Reply size\n\nKeep your final reply under 1,000 characters. It is returned to the parent whole, never cut.\n\n' +
        '## Workspace\n\nWorkspace starts from subzero/sz-aaaaaa at commit abcdef0',
    );
    expect(renderBrief({ briefText: 'Do X.' }, { ref: 'abcdef0', commit: 'abcdef0123456789' })).toBe('Do X.\n\n## Workspace\n\nWorkspace starts from commit abcdef0');
    expect(renderBrief({ briefText: 'Do X.' })).toBe('Do X.');
  });

  it('covers R17: tiers that name one model share its limit, and a model on the same endpoint with no entry does not', async () => {
    const root = makeProject(DEFAULT_YAML.replace('    cloud: { host: pi, model: cloud/model, thinking: low }', '    cloud: { host: pi, model: local/qwen-free, thinking: low }'));
    const { port, started } = manualPort();
    const svc = service(root, port);
    await svc.delegate({ agent: 'helper', briefText: 'medium' }, { wait: false });
    const sameModel = await svc.delegate({ agent: 'other', briefText: 'small tier, same model' }, { wait: false });
    const otherModel = await svc.delegate({ agent: 'free', briefText: 'same endpoint, other model' }, { wait: false });
    expect(sameModel).toMatchObject({ kind: 'queued', model: 'local/qwen', place: 1 });
    expect(otherModel).toMatchObject({ kind: 'started' });
    expect(started.length).toBe(2);
  });

  it('reads the limit again at each admission, so a limit raised between two delegations applies to the second', async () => {
    const root = makeProject();
    const { port, started } = manualPort();
    const svc = service(root, port);
    await svc.delegate({ agent: 'helper', briefText: 'one' }, { wait: false });
    writeFileSync(path.join(root, '.agents', 'subzero.yaml'), DEFAULT_YAML.replace('    local/qwen: 1', '    local/qwen: 2'));
    const second = await svc.delegate({ agent: 'other', briefText: 'two' }, { wait: false });
    expect(second).toMatchObject({ kind: 'started' });
    expect(started.length).toBe(2);
  });

  it('keeps the second of two runs on a limit-1 model Pending until the first ends, in each way', async () => {
    for (const end of ['settle', 'fail', 'cancel'] as const) {
      const { port, started } = manualPort();
      const svc = service(makeProject(), port);
      const first = await svc.delegate({ agent: 'helper', briefText: 'one' }, { wait: false });
      const states: string[] = [];
      const second = svc.delegate({ agent: 'other', briefText: 'two' }, { wait: true, onState: (s) => states.push(s) });
      await until(() => states.length > 0);
      expect(started.length).toBe(1);
      expect(states).toEqual(['Pending']);
      if (end === 'settle') started[0]!.settle();
      if (end === 'fail') started[0]!.settle({ status: 'failed', failureKind: 'timeout' });
      if (end === 'cancel') await svc.cancel((first as { taskId: string }).taskId);
      await until(() => started.length === 2);
      started[1]!.settle();
      expect((await second).kind).toBe('result');
    }
  });

  it('does not report Pending for a run released at once', async () => {
    const { port } = manualPort();
    const svc = service(makeProject(), port);
    const states: string[] = [];
    await svc.delegate({ agent: 'free', briefText: 'one' }, { wait: false, onState: (s) => states.push(s) });
    expect(states).toEqual(['Starting']);
  });

  it('starts no child for a Pending run that is cancelled', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    await svc.delegate({ agent: 'helper', briefText: 'one' }, { wait: false });
    const second = (await svc.delegate({ agent: 'other', briefText: 'two' }, { wait: false })) as { taskId: string };
    const reply = await svc.cancel(second.taskId);
    expect(reply).toMatchObject({ kind: 'result', result: { status: 'cancelled' } });
    started[0]!.settle();
    await new Promise((r) => setTimeout(r, 50));
    expect(started.length).toBe(1);
  });

  it('runs agents on different models, or on one with no limit, at once', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    await svc.delegate({ agent: 'helper', briefText: 'one' }, { wait: false });
    await svc.delegate({ agent: 'free', briefText: 'two' }, { wait: false });
    await svc.delegate({ agent: 'free', briefText: 'three' }, { wait: false });
    expect(started.length).toBe(3);
  });

  it('does not count a child run of another process', async () => {
    const root = makeProject();
    const other = service(root, manualPort().port);
    await other.delegate({ agent: 'helper', briefText: 'elsewhere' }, { wait: false });
    const { port, started } = manualPort();
    const svc = service(root, port);
    await svc.delegate({ agent: 'helper', briefText: 'here' }, { wait: false });
    expect(started.length).toBe(1);
  });

  it('says that a task whose owner died after start-up is abandoned, since the sweep runs again', async () => {
    const root = makeProject();
    const svc = service(root, manualPort().port);
    await svc.start();
    new TaskStore(root, { owner: { pid: 999_999, startTime: 'then' } }).createTaskRecord({
      taskId: 'sz-latedd',
      agent: { name: 'helper' } as never,
      brief: 'b',
      createdAt: new Date().toISOString(),
    });
    expect(await svc.collect('sz-latedd')).toEqual({ kind: 'abandoned', taskId: 'sz-latedd' });
  });

  it('collects the stored result after a restart, and says an abandoned task has none', async () => {
    const root = makeProject();
    const { port, started } = manualPort();
    const first = service(root, port);
    const { taskId } = (await first.delegate({ agent: 'free', briefText: 'b' }, { wait: false })) as { taskId: string };
    started[0]!.settle({ lastAssistantText: 'stored' });
    await until(() => indexLines(root).length === 2);
    const restarted = service(root, manualPort().port);
    expect(await restarted.collect(taskId)).toMatchObject({ kind: 'result', result: { summary: 'stored' } });
    // A cancel of a settled task returns its stored result unchanged.
    expect(await restarted.cancel(taskId)).toMatchObject({ kind: 'result', result: { status: 'completed' } });
  });

  it('reports a running task of another live process and changes nothing', async () => {
    const root = makeProject();
    const owner = service(root, manualPort().port);
    const { taskId } = (await owner.delegate({ agent: 'free', briefText: 'b' }, { wait: false })) as { taskId: string };
    const here = service(root, manualPort().port);
    const before = indexLines(root).length;
    expect(await here.cancel(taskId)).toMatchObject({ kind: 'other_process', taskId });
    expect(await here.collect(taskId)).toMatchObject({ kind: 'other_process', taskId, model: 'cloud/model' });
    expect(indexLines(root).length).toBe(before);
    expect(here.store.readTask(taskId)!.status).toBe('running');
  });

  it('lists the tasks of one parent session id after the sweep', async () => {
    const svc = service(makeProject(), manualPort().port);
    await svc.delegate({ agent: 'free', briefText: 'a', parentSessionId: 's1' }, { wait: false });
    await svc.delegate({ agent: 'free', briefText: 'b', parentSessionId: 's2' }, { wait: false });
    expect((await svc.list('s1')).length).toBe(1);
    expect((await svc.list()).length).toBe(2);
  });

  it('kills a child run that ignores every stop once the shutdown deadline passes', async () => {
    const root = makeProject();
    const fake = fakePiEnv({ turn: [{ hang: true }], ignoreAbort: true, ignoreStdinEnd: true, ignoreSigterm: true });
    const { kernel, driver } = piKernel({ piCommand: FAKE_PI_COMMAND, env: fake.env, piAgentDir: tempDir() });
    const svc = new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, warn: () => {}, kernel });
    await svc.delegate({ agent: 'helper', briefText: 'go' }, { wait: false });
    await until(() => fake.log().some((l) => l.command === 'prompt'));
    // As the entry point does: the service reports what outlived the deadline, the driver kills it.
    expect(await svc.shutdown(300)).toBe(false);
    driver.killAll();
    await until(() => !isAlive(fake.log()[0].pid));
  });

  it('covers R9: time queued behind the parallel limit counts toward no limit', async () => {
    const yaml = DEFAULT_YAML.replace('    skills: [alpha, beta]\n    tools: [read, write]\n    timeout: 30\n', '    skills: [alpha, beta]\n    tools: [read, write]\n    timeout: 30\n    idle_timeout: 0.6\n');
    const root = makeProject(yaml);
    const busy = [
      { emit: { type: 'turn_start' } },
      { stream: { everyMs: 100, forMs: 1200 } },
      { emit: { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], stopReason: 'stop' } } },
      { emit: { type: 'turn_end', message: {}, toolResults: [] } },
      { emit: { type: 'agent_end', messages: [], willRetry: false } },
      { emit: { type: 'agent_settled' } },
    ];
    const fake = fakePiEnv({ turn: busy });
    const svc = new DelegationService({
      env: { SUBZERO_PROJECT_DIR: root },
      warn: () => {},
      kernel: piKernel({ piCommand: FAKE_PI_COMMAND, env: fake.env, piAgentDir: tempDir() }).kernel,
    });
    const first = await svc.delegate({ agent: 'helper', briefText: 'one', parentSessionId: 'A' }, { wait: false });
    const second = await svc.delegate({ agent: 'helper', briefText: 'two', parentSessionId: 'A' }, { wait: false });
    expect(second.kind).toBe('queued');
    const taskId = (reply: DelegateReply) => (reply.kind === 'result' ? reply.result.taskId : reply.taskId);
    // The second task waits about 1.3 s, more than twice its idle limit, and still runs to the end.
    for (const reply of [first, second]) {
      expect(await svc.waitFor(taskId(reply), 20_000)).toMatchObject({ kind: 'result', result: { status: 'completed' } });
    }
  }, 30_000);

  it('covers AE6: cancelling a task kills the reparented process it left, and the formatted result names it', async () => {
    const root = makeProject();
    const fake = fakePiEnv({ turn: [{ emit: { type: 'turn_start' } }, { grandchild: 'reparented' }, { hang: true }] });
    const svc = new DelegationService({
      env: { SUBZERO_PROJECT_DIR: root },
      warn: () => {},
      kernel: piKernel({ piCommand: FAKE_PI_COMMAND, env: fake.env, piAgentDir: tempDir(), killWaitMs: 300, abortWaitMs: 300 }).kernel,
    });
    const reply = await svc.delegate({ agent: 'helper', briefText: 'go', parentSessionId: 'A' }, { wait: false });
    if (reply.kind === 'result') throw new Error('expected a live task');
    await until(() => fake.log().some((l) => l.reparented));
    const pid = fake.log().find((l) => l.reparented).grandchild as number;
    const cancelled = await svc.cancel(reply.taskId);
    expect(cancelled).toMatchObject({ kind: 'result', result: { status: 'cancelled', leftovers: { killed: [{ pid }] } } });
    if (cancelled.kind !== 'result') throw new Error('expected a result');
    const text = formatResult(cancelled.result);
    expect(text).toContain(`killed leftover: pid ${pid} · `);
    expect(text).toMatch(/killed leftover: pid \d+ · .*node.* · \d+ MB/);
    await until(() => !isAlive(pid));
  });

  it('runs a delegation end to end on the fake pi', async () => {
    const root = makeProject();
    const fake = fakePiEnv();
    const svc = new DelegationService({
      env: { SUBZERO_PROJECT_DIR: root },
      warn: () => {},
      kernel: piKernel({ piCommand: FAKE_PI_COMMAND, env: fake.env, piAgentDir: tempDir() }).kernel,
    });
    const events: string[] = [];
    const reply = await svc.delegate({ agent: 'helper', briefText: 'go' }, { wait: true, onEvent: (e) => events.push(e.kind) });
    expect(reply).toMatchObject({ kind: 'result', result: { status: 'completed', summary: 'Done: wrote the answer.' } });
    expect(events).toContain('skills_verified');
  });

  it('hands the child port the folders of the project, the sessions and the driver files of the task', async () => {
    const root = makeProject();
    let request: any;
    const port: ChildPort = {
      start(r) {
        request = r;
        return { outcome: Promise.resolve({ lastAssistantText: 'ok', status: 'completed', usage: unavailableUsage('n/a') }), cancel() {} };
      },
    };
    const svc = service(root, port);
    await svc.delegate({ agent: 'helper', briefText: 'go' }, { wait: true });
    expect(request).toMatchObject({
      projectRoot: root,
      sessionsFolder: path.join(root, '.agents', 'subzero', 'sessions'),
      driverFilesFolder: path.join(root, '.agents', 'subzero', 'tasks', request.taskId),
    });
  });

  it('hands the child port the extensions of the merged config, none when the global file names none', async () => {
    const root = makeProject();
    const requests: any[] = [];
    const port: ChildPort = {
      start(r) {
        requests.push(r);
        return { outcome: Promise.resolve({ lastAssistantText: 'ok', status: 'completed', usage: unavailableUsage('n/a') }), cancel() {} };
      },
    };
    await service(root, port).delegate({ agent: 'helper', briefText: 'go' }, { wait: true });
    expect(requests[0].childHostOptions ?? {}).toEqual({});
    const ext = path.join(tempDir(), 'ext.ts');
    writeFileSync(ext, '');
    useDefaultGlobalConfig(`hosts:\n  pi:\n    extensions:\n      - ${ext}\n${GLOBAL_MEDIUM_YAML}`);
    await service(root, port).delegate({ agent: 'helper', briefText: 'go' }, { wait: true });
    expect(requests[1].childHostOptions).toEqual({ extensions: [ext] });
  });

  it('records the extensions in the launch spec of the task record on the fake pi', async () => {
    const root = makeProject();
    const ext = path.join(tempDir(), 'ext.ts');
    writeFileSync(ext, '');
    useDefaultGlobalConfig(`hosts:\n  pi:\n    extensions:\n      - ${ext}\n`);
    const fake = fakePiEnv();
    const svc = new DelegationService({
      env: { SUBZERO_PROJECT_DIR: root },
      warn: () => {},
      kernel: piKernel({ piCommand: FAKE_PI_COMMAND, env: fake.env, piAgentDir: tempDir() }).kernel,
    });
    const reply = await svc.delegate({ agent: 'helper', briefText: 'go' }, { wait: true });
    if (reply.kind !== 'result') throw new Error('expected a result');
    const command: string[] = svc.store.readTask(reply.result.taskId)!.task!.launchSpec!.command;
    expect(command.slice(command.indexOf('-ne'), command.indexOf('-ne') + 3)).toEqual(['-ne', '-nc', '-np']);
    expect(command.slice(command.indexOf('-e'), command.indexOf('-e') + 2)).toEqual(['-e', ext]);
    expect(fake.log()[0].argv).toContain(ext);
  });

  it('refuses a host with no registered driver, naming the host and the supported hosts, and makes no task', async () => {
    const root = makeProject();
    const kernel = new Kernel();
    const svc = new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, warn: () => {}, kernel });
    await expect(svc.delegate({ agent: 'helper', briefText: 'go' }, { wait: false })).rejects.toThrow(/"pi".*supported hosts: \(none\)/s);
    expect(await svc.list()).toEqual([]);
    expect(indexLines(root)).toEqual([]);
  });
  it('freezes the definition resolved at the tier of the agent, with its host from the tier', async () => {
    const root = makeProject();
    const { port } = manualPort();
    const frozen: any[] = [];
    const svc = service(root, { start: (request, onEvent) => (frozen.push(request.agent), port.start(request, onEvent)) });
    await svc.delegate({ agent: 'other', briefText: 'go' }, { wait: false });
    expect(frozen[0]).toMatchObject({ name: 'other', host: 'pi', model: 'local/qwen', thinking: 'low', parallel: 1 });
  });

  it('runs general when no agent is named, and names the host when its driver has no starter tools for a missing general entry', async () => {
    const withGeneral = makeProject(DEFAULT_YAML);
    const frozen: any[] = [];
    const { port } = manualPort();
    const svc = service(withGeneral, { start: (request, onEvent) => (frozen.push(request.agent), port.start(request, onEvent)) });
    await svc.delegate({ briefText: 'go' }, { wait: false });
    expect(frozen[0]).toMatchObject({ name: 'general', model: 'local/qwen', tools: ['read', 'bash', 'write', 'edit'], timeout: 9 });

    const noGeneral = DEFAULT_YAML.replace(/  general:\n    tools: \[read, bash, write, edit\]\n    timeout: 9\n/, '');
    const bare = service(makeProject(noGeneral), manualPort().port);
    await expect(bare.delegate({ briefText: 'go' }, { wait: false })).rejects.toThrow(/child driver of the host "pi" offers no starter tools/);
  });

  it('returns the tier error, naming the host and the supported hosts, when the tier host has no driver, and makes no task', async () => {
    const root = makeProject(DEFAULT_YAML.replace('cloud: { host: pi,', 'cloud: { host: claude,'));
    const svc = service(root, manualPort().port);
    const err = await svc.delegate({ agent: 'free', briefText: 'go' }, { wait: false }).catch((e) => e);
    expect(err).toBeInstanceOf(TierError);
    expect(err.message).toMatch(/"cloud".*"claude".*supported hosts: pi/s);
    expect(indexLines(root)).toEqual([]);
  });

});

describe('DelegationService require_agent', () => {
  const REQUIRED = `require_agent: true\n${DEFAULT_YAML}`;
  /** general and fallback are not declared, so the loader fills them in from the starter tools. */
  const NO_STARTERS = REQUIRED.replace(/  general:\n    tools: \[read, bash, write, edit\]\n    timeout: 9\n  fallback:\n    tools: \[read, grep\]\n    timeout: 8\n/, '');
  const named = (err: unknown) => (err as AgentRequiredError).named;

  it('refuses an omitted agent, lists the named agents and makes no task, and runs general without the key (AE1)', async () => {
    const root = makeProject(NO_STARTERS);
    const { port, started } = manualPort();
    const svc = service(root, port, () => STARTER);
    const err = await svc.delegate({ briefText: 'go' }, { wait: false }).catch((e) => e);
    expect(err).toBeInstanceOf(AgentRequiredError);
    expect(err.message).toMatch(/^this project requires a named agent; pass agent as one of: helper, other, free$/);
    expect(named(err)).toEqual(['helper', 'other', 'free']);
    expect(indexLines(root)).toEqual([]);
    expect(started).toEqual([]);

    const plain = service(makeProject(DEFAULT_YAML), manualPort().port);
    expect(await plain.delegate({ briefText: 'go' }, { wait: false })).toMatchObject({ kind: 'started' });
  });

  it('refuses general and fallback that the file does not declare, a typo and an empty name, and does not run fallback for a typo (AE2)', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(NO_STARTERS), port, () => STARTER);
    for (const agent of ['general', 'fallback', 'buidler']) {
      const err = await svc.delegate({ agent, briefText: 'go' }, { wait: false }).catch((e) => e);
      expect(err, agent).toBeInstanceOf(AgentRequiredError);
      expect(err.message).toContain(`agent "${agent}" is not an agent this project defines`);
    }
    const empty = await svc.delegate({ agent: '', briefText: 'go' }, { wait: false }).catch((e) => e);
    expect(empty.message).toMatch(/^this project requires a named agent; pass agent as one of/);
    expect(started).toEqual([]);
    expect(await svc.delegate({ agent: 'helper', briefText: 'go' }, { wait: false })).toMatchObject({ kind: 'started' });
  });

  it('allows a declared general and fallback when named, and refuses an omitted agent even then', async () => {
    const svc = service(makeProject(REQUIRED), manualPort().port);
    for (const agent of ['general', 'fallback']) {
      expect(await svc.delegate({ agent, briefText: 'go' }, { wait: false }), agent).toMatchObject({ kind: expect.stringMatching(/started|queued/) });
    }
    const err = await svc.delegate({ briefText: 'go' }, { wait: false }).catch((e) => e);
    expect(err).toBeInstanceOf(AgentRequiredError);
    expect(named(err)).toEqual(['general', 'fallback', 'helper', 'other', 'free']);
  });

  it('flattens and cuts a long or control-character name and a long entry name, and shows at most ten names and a count', async () => {
    const many = Array.from({ length: 12 }, (_, i) => `  agent${i}:\n    description: d\n    tools: [read]\n`).join('');
    const long = `  ${'x'.repeat(60)}:\n    description: d\n    tools: [read]\n`;
    const svc = service(makeProject(NO_STARTERS.replace('agents:\n', `agents:\n${long}${many}`)), manualPort().port, () => STARTER);
    const err = await svc.delegate({ agent: `bad\nname ${'y'.repeat(60)}`, briefText: 'go' }, { wait: false }).catch((e) => e);
    expect(err.message).not.toContain('\n');
    expect(err.message).toContain(`agent "bad name ${'y'.repeat(30)}…"`);
    expect(err.message).toContain(`${'x'.repeat(39)}…`);
    expect(err.message).toMatch(/and 6 more$/);
  });
});

describe('DelegationService duplicate suppression', () => {
  const S = 'session-A';
  const call = (svc: DelegationService, extra: Partial<Parameters<DelegationService['delegate']>[0]> = {}, wait = false) =>
    svc.delegate({ agent: 'free', briefText: 'build a4', parentSessionId: S, ...extra }, { wait });
  const idOf = (reply: DelegateReply) => (reply as { taskId: string }).taskId;
  const noticeOf = (reply: DelegateReply) => (reply as { notice?: string }).notice;
  const storedIds = (svc: DelegationService) => svc.store.list().map((t) => t.taskId);

  it('covers AE8: a second call with the same key and another brief returns the first task with the notice and starts nothing', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    const first = await call(svc, { key: 'a4' });
    const second = await call(svc, { key: 'a4', briefText: 'build a4 final', files: ['x'], priority: 'high', meta: { goal: 'g' } });
    expect(idOf(second)).toBe(idOf(first));
    expect(second.kind).toBe('started');
    expect(noticeOf(second)).toBe(`no new task started: ${idOf(first)} is already running (matched on key "a4"); this call's brief, files, priority and meta were not used; cancel ${idOf(first)} first to replace it`);
    expect(started).toHaveLength(1);
    expect(storedIds(svc)).toEqual([idOf(first)]);
    expect(noticeOf(first)).toBeUndefined();
  });

  it('covers AE9: the same agent, model, workspace, base and brief returns the first task; another model, files or workspace starts a second', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    const first = await call(svc);
    const same = await call(svc);
    expect(idOf(same)).toBe(idOf(first));
    expect(noticeOf(same)).toContain('matched as an identical call');
    const second = await call(svc, { tier: 'small' });
    const third = await call(svc, { files: ['a.txt'] });
    const fourth = await call(svc, { workspace: 'worktree' }).catch((e) => e);
    expect(new Set([idOf(first), idOf(second), idOf(third)]).size).toBe(3);
    expect(started.length).toBeGreaterThanOrEqual(3);
    expect(fourth).not.toMatchObject({ taskId: idOf(first) });
  });

  it('covers AE10: the same brief with different keys starts two tasks; a keyed call does not match an unkeyed task; an unkeyed call matches the earliest keyed one', async () => {
    const { port } = manualPort();
    const svc = service(makeProject(), port);
    const a = await call(svc, { key: 'one' });
    const b = await call(svc, { key: 'two' });
    expect(idOf(a)).not.toBe(idOf(b));
    const svc2 = service(makeProject(), manualPort().port);
    const unkeyed = await call(svc2);
    const keyed = await call(svc2, { key: 'k' });
    expect(idOf(keyed)).not.toBe(idOf(unkeyed));
    const svc3 = service(makeProject(), manualPort().port);
    const k1 = await call(svc3, { key: 'k1' });
    await call(svc3, { key: 'k2' });
    expect(idOf(await call(svc3))).toBe(idOf(k1));
  });

  it('covers AE11: a settled task never suppresses, failed, uncollected or cancelled', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    const first = await call(svc, { key: 'a4' });
    started[0]!.settle({ status: 'failed', message: 'boom', lastAssistantText: null });
    await until(() => svc.store.readTurns(idOf(first)).some((t) => t.result !== undefined));
    const again = await call(svc, { key: 'a4' });
    expect(idOf(again)).not.toBe(idOf(first));
    expect(noticeOf(again)).toBeUndefined();
    await svc.cancel(idOf(again));
    const third = await call(svc, { key: 'a4' });
    expect(idOf(third)).not.toBe(idOf(again));
    const identical = await call(svc);
    await svc.cancel(idOf(identical));
    expect(idOf(await call(svc))).not.toBe(idOf(identical));
  });

  it('a settled task that a continuation reopened suppresses while its new turn runs', async () => {
    const { port, started } = manualPort({ steers: true, resume: true });
    const svc = service(makeProject(), port);
    const first = await call(svc, { key: 'a4' });
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    await until(() => svc.store.readTask(idOf(first))?.status === 'completed');
    expect(await svc.continue({ taskId: idOf(first), message: 'go on', parentSessionId: S }, { wait: false })).toMatchObject({ kind: 'new_turn' });
    expect(idOf(await call(svc, { key: 'a4' }))).toBe(idOf(first));
    started[1]!.emit({ kind: 'prompt_sent' });
    started[1]!.settle();
    await until(() => svc.runningTurn(idOf(first)) === undefined);
    expect(idOf(await call(svc, { key: 'a4' }))).not.toBe(idOf(first));
  });

  it('a task a restarted service continued suppresses an identical unkeyed call while its new turn runs', async () => {
    const root = makeProject();
    const first = manualPort();
    const before = service(root, first.port);
    const made = await call(before);
    first.started[0]!.emit({ kind: 'prompt_sent' });
    first.started[0]!.settle();
    await until(() => before.store.readTask(idOf(made))?.status === 'completed');
    // A new service has no match data for the task: it loads the task from its record to continue it.
    const second = manualPort({ steers: true, resume: true });
    const after = service(root, second.port);
    expect(await after.continue({ taskId: idOf(made), message: 'go on', parentSessionId: S }, { wait: false })).toMatchObject({ kind: 'new_turn' });
    const same = await call(after);
    expect(idOf(same)).toBe(idOf(made));
    expect(noticeOf(same)).toContain('matched as an identical call');
    expect(second.started).toHaveLength(1);
    expect(storedIds(after)).toEqual([idOf(made)]);
    // A different brief still starts its own task.
    expect(idOf(await call(after, { briefText: 'something else' }))).not.toBe(idOf(made));
    second.started[0]!.emit({ kind: 'prompt_sent' });
    second.started[0]!.settle();
    await until(() => after.runningTurn(idOf(made)) === undefined);
    expect(idOf(await call(after))).not.toBe(idOf(made));
  });

  it('a queued task suppresses a matching call, and the reply is queued with its place', async () => {
    const { port } = manualPort();
    const svc = service(makeProject(), port);
    await svc.delegate({ agent: 'helper', briefText: 'one', parentSessionId: S }, { wait: false });
    const queued = await svc.delegate({ agent: 'helper', briefText: 'two', parentSessionId: S }, { wait: false });
    const dup = await svc.delegate({ agent: 'helper', briefText: 'two', parentSessionId: S }, { wait: false });
    expect(queued.kind).toBe('queued');
    expect(dup).toMatchObject({ kind: 'queued', taskId: idOf(queued), place: 1 });
    expect(noticeOf(dup)).toContain('is already queued');
  });

  it('covers AE12: aborting a suppressed waited call leaves the existing task running, reports no task, and a waited duplicate returns the existing result and marks it collected', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    const first = await call(svc, { key: 'a4' });
    const controller = new AbortController();
    const seen: string[] = [];
    const waited = svc.delegate({ agent: 'free', briefText: 'other', key: 'a4', parentSessionId: S }, { wait: true, signal: controller.signal, onTask: (id) => seen.push(id), onEvent: () => seen.push('event') });
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started[0]!.cancelled).toBe(false);
    expect(seen).toEqual([]);
    started[0]!.settle({ lastAssistantText: 'the result' });
    const reply = await waited;
    expect(reply).toMatchObject({ kind: 'result', result: { taskId: idOf(first), status: 'completed' } });
    expect(noticeOf(reply)).toContain('matched on key "a4"');
    expect(svc.store.isCollected(idOf(first), 1)).toBe(true);
  });

  it('covers AE14: a call with no session or an empty session id is never suppressed, and another session starts its own task', async () => {
    const { port } = manualPort();
    const svc = service(makeProject(), port);
    const none = [await call(svc, { parentSessionId: undefined }), await call(svc, { parentSessionId: undefined })];
    expect(idOf(none[0]!)).not.toBe(idOf(none[1]!));
    const empty = [await call(svc, { parentSessionId: '' }), await call(svc, { parentSessionId: '' })];
    expect(idOf(empty[0]!)).not.toBe(idOf(empty[1]!));
    const mine = await call(svc, { key: 'k' });
    const other = await call(svc, { key: 'k', parentSessionId: 'session-B' });
    expect(idOf(other)).not.toBe(idOf(mine));
  });

  it('covers AE15: two identical calls issued together start one task and both replies name it', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    const [a, b] = await Promise.all([call(svc), call(svc)]);
    expect(idOf(a)).toBe(idOf(b));
    expect(started).toHaveLength(1);
    expect([noticeOf(a), noticeOf(b)].filter((n) => n !== undefined)).toHaveLength(1);
    const [k1, k2] = await Promise.all([call(svc, { key: 'z', briefText: 'x' }), call(svc, { key: 'z', briefText: 'y' })]);
    expect(idOf(k1)).toBe(idOf(k2));
    expect(storedIds(svc)).toHaveLength(2);
  });

  it('a suppressed reply has no worktree or agent notice and writes nothing to the store', async () => {
    const { port } = manualPort();
    const root = makeProject();
    const svc = service(root, port);
    const first = await call(svc, { agent: 'reviewr', key: 'k9x' });
    const before = readFileSync(path.join(root, '.agents', 'subzero', 'tasks', idOf(first), 'task.json'), 'utf8');
    const lines = indexLines(root);
    const second = await call(svc, { agent: 'reviewr', key: 'k9x' });
    expect(noticeOf(first)).toMatch(/not configured/);
    expect(noticeOf(second)).not.toMatch(/not configured|worktree/);
    expect(readFileSync(path.join(root, '.agents', 'subzero', 'tasks', idOf(first), 'task.json'), 'utf8')).toBe(before);
    expect(indexLines(root)).toEqual(lines);
    expect(readFileSync(path.join(root, '.agents', 'subzero', 'tasks', idOf(first), 'task.json'), 'utf8')).not.toContain('k9x');
  });
});

describe('DelegationService queued and started status', () => {
  const idOf = (reply: { taskId?: string }) => reply.taskId!;
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('answers started for the first of three no-wait delegations and queued at places 1 and 2 for the others', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    const first = await svc.delegate({ agent: 'helper', briefText: 'one' }, { wait: false });
    const second = await svc.delegate({ agent: 'other', briefText: 'two' }, { wait: false });
    const third = await svc.delegate({ agent: 'other', briefText: 'three' }, { wait: false });
    expect(first).toMatchObject({ kind: 'started', startedAt: expect.any(String) });
    expect(second).toMatchObject({ kind: 'queued', model: 'local/qwen', place: 1, enqueuedAt: expect.any(String) });
    expect(third).toMatchObject({ kind: 'queued', model: 'local/qwen', place: 2 });
    expect(started.length).toBe(1);
    // A queued reply never carries a start time.
    expect(second).not.toHaveProperty('startedAt');
  });

  it('reports the next task running with a start time later than its enqueue time once the running one settles', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    await svc.delegate({ agent: 'helper', briefText: 'one' }, { wait: false });
    const second = (await svc.delegate({ agent: 'other', briefText: 'two' }, { wait: false })) as any;
    await pause(30);
    expect(await svc.collect(second.taskId)).toMatchObject({ kind: 'queued', place: 1 });
    started[0]!.settle();
    await until(() => started.length === 2);
    const running = (await svc.collect(second.taskId)) as any;
    expect(running.kind).toBe('running');
    expect(Date.parse(running.startedAt)).toBeGreaterThan(Date.parse(second.enqueuedAt));
    expect(running).not.toHaveProperty('place');
  });

  it('lists a queued task with its place and a released one with its start time', async () => {
    const { port } = manualPort();
    const svc = service(makeProject(), port);
    await svc.delegate({ agent: 'helper', briefText: 'one' }, { wait: false });
    await svc.delegate({ agent: 'other', briefText: 'two' }, { wait: false });
    const views = await svc.list();
    const byAgent = new Map(views.map((v) => [v.agent, v]));
    expect(byAgent.get('helper')).toMatchObject({ status: 'running', startedAt: expect.any(String) });
    expect(byAgent.get('helper')!.queuePlace).toBeUndefined();
    expect(byAgent.get('other')).toMatchObject({ status: 'running', queuePlace: 1, model: 'local/qwen' });
    expect(byAgent.get('other')!.startedAt).toBeUndefined();
  });

  it('removes a cancelled queued task from the queue and moves the next one to place 1', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    await svc.delegate({ agent: 'helper', briefText: 'one' }, { wait: false });
    const second = await svc.delegate({ agent: 'other', briefText: 'two' }, { wait: false });
    const third = await svc.delegate({ agent: 'other', briefText: 'three' }, { wait: false });
    expect(await svc.cancel(idOf(second as any))).toMatchObject({ kind: 'result', result: { status: 'cancelled' } });
    expect(await svc.collect(idOf(third as any))).toMatchObject({ kind: 'queued', place: 1 });
    expect(started.length).toBe(1);
  });

  it('starts the timeout of a queued task at its release, so a task queued longer than its timeout still runs', async () => {
    const yaml = DEFAULT_YAML.replace('    tier: small\n    skills: [alpha]\n    tools: [read]\n    timeout: 30', '    tier: small\n    skills: [alpha]\n    tools: [read]\n    timeout: 0.8');
    const root = makeProject(yaml);
    const fake = fakePiEnv();
    const pi = piKernel({ piCommand: FAKE_PI_COMMAND, env: fake.env, piAgentDir: tempDir() }).kernel.childPort('pi');
    // The first start is held by hand; later ones run on the fake pi, whose child lives far shorter than the timeout.
    const manual = manualPort();
    let starts = 0;
    const kernel = kernelWithPort({ start: (request, onEvent) => (starts++ === 0 ? manual.port.start(request, onEvent) : pi.start(request, onEvent)) });
    const svc = new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, warn: () => {}, kernel });
    await svc.delegate({ agent: 'helper', briefText: 'holds the endpoint' }, { wait: false });
    const waiting = svc.delegate({ agent: 'other', briefText: 'queued' }, { wait: true });
    await pause(1200); // longer than the 0.8 s timeout of the queued agent
    manual.started[0]!.settle();
    expect(await waiting).toMatchObject({ kind: 'result', result: { status: 'completed', summary: 'Done: wrote the answer.' } });
  });

  it('persists the start time at release so a second process sees it, and shows a task still queued elsewhere as queued with no place', async () => {
    const root = makeProject();
    const { port } = manualPort();
    const owner = service(root, port);
    const first = (await owner.delegate({ agent: 'helper', briefText: 'one' }, { wait: false })) as any;
    const second = (await owner.delegate({ agent: 'other', briefText: 'two' }, { wait: false })) as any;
    const here = service(root, manualPort().port);
    const firstReply = (await here.collect(first.taskId)) as any;
    expect(firstReply).toMatchObject({ kind: 'other_process', model: 'local/qwen', startedAt: first.startedAt });
    const secondReply = (await here.collect(second.taskId)) as any;
    expect(secondReply).toMatchObject({ kind: 'other_process', model: 'local/qwen', enqueuedAt: second.enqueuedAt });
    expect(secondReply.startedAt).toBeUndefined();
    const views = new Map((await here.list()).map((v) => [v.taskId, v]));
    expect(views.get(first.taskId)).toMatchObject({ status: 'running', startedAt: first.startedAt });
    expect(views.get(second.taskId)).toMatchObject({ status: 'running' });
    expect(views.get(second.taskId)!.startedAt).toBeUndefined();
    expect(views.get(second.taskId)!.queuePlace).toBeUndefined();
  });

  it('marks the queued task of a dead process abandoned, because its stored status is running', async () => {
    const root = makeProject();
    const dead = new TaskStore(root, { owner: { pid: 999_999, startTime: 'then' } });
    dead.createTaskRecord({ taskId: 'sz-qdeadd', agent: { name: 'other' } as never, brief: 'b', model: 'local/qwen', createdAt: new Date().toISOString() });
    const svc = service(root, manualPort().port);
    expect(await svc.collect('sz-qdeadd')).toEqual({ kind: 'abandoned', taskId: 'sz-qdeadd' });
  });
});

describe('DelegationService tiers, general and fallback', () => {
  /** A service that records each frozen agent definition and settles nothing by itself. */
  function recording(root: string) {
    const frozen: any[] = [];
    const { port, started } = manualPort();
    const svc = service(root, { start: (request, onEvent) => (frozen.push(request.agent), port.start(request, onEvent)) });
    return { svc, frozen, started };
  }

  it('runs general on the tier model and records general:<tier>, and accepts tier:<tier> the same way', async () => {
    const root = makeProject(TIERED_YAML);
    const { svc, frozen } = recording(root);
    await svc.delegate({ briefText: 'go', tier: 'medium' }, { wait: false });
    await svc.delegate({ briefText: 'go', tier: 'tier:medium' }, { wait: false });
    for (const f of frozen) {
      expect(f).toMatchObject({ name: 'general:medium', host: 'pi', model: 'r9700/Qwen3.8', thinking: 'medium', tools: ['read', 'bash', 'write', 'edit'] });
    }
    const agents = (await svc.list()).map((v) => v.agent);
    expect(agents).toEqual(['general:medium', 'general:medium']);
  });

  it('covers AE11: no agent and no tier, or the agent general, runs general on its default model and records general', async () => {
    const { svc, frozen, started } = recording(makeProject(TIERED_YAML));
    const none = await svc.delegate({ briefText: 'go' }, { wait: false });
    started[0]!.settle(); // the default endpoint runs one child at a time
    const named = await svc.delegate({ agent: 'general', briefText: 'go' }, { wait: false });
    expect(frozen[0]).toMatchObject({ name: 'general', model: 'r9700/Qwen3.8' });
    expect(frozen[1]).toMatchObject({ name: 'general', model: 'r9700/Qwen3.8' });
    expect(none).not.toHaveProperty('notice');
    expect(named).not.toHaveProperty('notice');
  });

  it('runs a named agent at a tier with its own override, and records <agent>:<tier>', async () => {
    const { svc, frozen } = recording(makeProject(TIERED_YAML));
    await svc.delegate({ agent: 'reviewer', briefText: 'go', tier: 'large' }, { wait: false });
    await svc.delegate({ agent: 'reviewer', briefText: 'go' }, { wait: false });
    expect(frozen[0]).toMatchObject({ name: 'reviewer:large', model: 'cloud/reviewer-large', thinking: 'high' });
    expect(frozen[1]).toMatchObject({ name: 'reviewer', model: 'r9700/Qwen3.8' });
  });

  it('returns the tier error for an unknown tier or a tier host with no driver, and makes no task', async () => {
    const root = makeProject(TIERED_YAML);
    const svc = service(root, manualPort().port);
    const unknown = await svc.delegate({ briefText: 'go', tier: 'huge' }, { wait: false }).catch((e) => e);
    expect(unknown).toBeInstanceOf(TierError);
    expect(unknown.message).toMatch(/"huge".*configured tiers: .*medium/s);
    const far = await svc.delegate({ agent: 'reviewer', briefText: 'go', tier: 'far' }, { wait: false }).catch((e) => e);
    expect(far).toBeInstanceOf(TierError);
    expect(far.message).toMatch(/"claude".*supported hosts: pi/s);
    expect(indexLines(root)).toEqual([]);
  });

  it('covers AE10: an unknown name runs fallback with its tools, records fallback and carries the notice, waiting or not', async () => {
    const { svc, frozen, started } = recording(makeProject(TIERED_YAML));
    const noWait = (await svc.delegate({ agent: 'reviewr', briefText: 'go' }, { wait: false })) as any;
    expect(frozen[0]).toMatchObject({ name: 'fallback', tools: ['read', 'grep'], timeout: 8 });
    expect(noWait.notice).toMatch(/reviewr.*not configured/);
    started[0]!.settle(); // the default endpoint runs one child at a time
    const waited = svc.delegate({ agent: 'reviewr', briefText: 'go' }, { wait: true });
    await until(() => started.length === 2);
    started[1]!.settle();
    const reply = (await waited) as any;
    expect(reply).toMatchObject({ kind: 'result', result: { agent: 'fallback' } });
    expect(reply.notice).toMatch(/reviewr.*not configured/);
  });

  it('names fallback itself with no notice, and records fallback:<tier> when a tier is named', async () => {
    const { svc, frozen } = recording(makeProject(TIERED_YAML));
    const reply = await svc.delegate({ agent: 'fallback', briefText: 'go' }, { wait: false });
    expect(reply).not.toHaveProperty('notice');
    expect(frozen[0]).toMatchObject({ name: 'fallback', tools: ['read', 'grep'] });
    await svc.delegate({ agent: 'reviewr', briefText: 'go', tier: 'medium' }, { wait: false });
    expect(frozen[1]).toMatchObject({ name: 'fallback:medium', model: 'r9700/Qwen3.8' });
  });

  it('runs the built-in fallback with its notice for an unknown name when the file has no fallback entry', async () => {
    const root = makeProject(TIERED_YAML.replace(/  fallback:\n    tools: \[read, grep\]\n    timeout: 8\n/, ''));
    const frozen: any[] = [];
    const { port } = manualPort();
    const svc = service(root, { start: (request, onEvent) => (frozen.push(request.agent), port.start(request, onEvent)) }, () => STARTER);
    const reply: any = await svc.delegate({ agent: 'reviewr', briefText: 'go' }, { wait: false });
    expect(frozen[0]).toMatchObject({ name: 'fallback', tools: ['read'] });
    expect(reply.notice).toMatch(/the agent "reviewr" is not configured, so the fallback agent ran instead/);
  });

  it('fails with the host-naming error and no task for a missing general or fallback when the driver has no starter tools', async () => {
    const root = makeProject(TIERED_YAML.replace(/  fallback:\n    tools: \[read, grep\]\n    timeout: 8\n/, ''));
    const svc = service(root, manualPort().port);
    const err = await svc.delegate({ agent: 'reviewr', briefText: 'go' }, { wait: false }).catch((e) => e);
    expect(err).toBeInstanceOf(LoadError);
    expect(err.message).toMatch(/host "pi" offers no starter tools.*fallback/);
    expect(indexLines(root)).toEqual([]);
  });

  it('fills a missing general from the starter tools of the driver, for no agent, general and a tier alike', async () => {
    const root = makeProject(DEFAULT_YAML.replace(/  general:\n    tools: \[read, bash, write, edit\]\n    timeout: 9\n/, '').replace('  parallel:\n    local/qwen: 1\n', ''));
    const frozen: any[] = [];
    const { port } = manualPort();
    const svc = service(root, { start: (request, onEvent) => (frozen.push(request.agent), port.start(request, onEvent)) }, () => STARTER);
    for (const delegation of [{ briefText: 'go' }, { agent: 'general', briefText: 'go' }, { briefText: 'go', tier: 'small' }]) {
      await svc.delegate(delegation, { wait: false });
    }
    expect(frozen.map((f) => [f.name, f.tools, f.timeout])).toEqual([
      ['general', ['read', 'bash'], undefined],
      ['general', ['read', 'bash'], undefined],
      ['general:small', ['read', 'bash'], undefined],
    ]);
  });

  it('covers AE2: with a global medium and no project file, general runs on the medium model with the starter tools of its host', async () => {
    useGlobalConfig(GLOBAL_MEDIUM_YAML);
    const root = tempDir('subzero-project-');
    const frozen: any[] = [];
    const { port } = manualPort();
    const svc = service(root, { start: (request, onEvent) => (frozen.push(request.agent), port.start(request, onEvent)) }, () => STARTER);
    await svc.delegate({ briefText: 'go' }, { wait: false });
    expect(frozen[0]).toMatchObject({ name: 'general', host: 'pi', model: 'local/global-medium', thinking: 'low', tools: ['read', 'bash'] });
  });

  it('fails with the host-naming error for a global-only project whose child driver has no starter tools', async () => {
    useGlobalConfig(GLOBAL_MEDIUM_YAML);
    const root = tempDir('subzero-project-');
    const err = await service(root, manualPort().port).delegate({ briefText: 'go' }, { wait: false }).catch((e) => e);
    expect(err).toBeInstanceOf(LoadError);
    expect(err.message).toMatch(/host "pi" offers no starter tools/);
    expect(indexLines(root)).toEqual([]);
  });

  it('refuses with a missing-file error and no task when there is no project file and no global medium', async () => {
    const root = tempDir('subzero-project-');
    const err = await service(root, manualPort().port, () => STARTER).delegate({ briefText: 'go' }, { wait: false }).catch((e) => e);
    expect(err).toBeInstanceOf(MissingAgentFileError);
    expect(indexLines(root)).toEqual([]);
  });

  it('covers AE4: enabled false refuses with the disabled error and no task, even with a global medium', async () => {
    useGlobalConfig(GLOBAL_MEDIUM_YAML);
    const root = makeProject('enabled: false\n');
    const err = await service(root, manualPort().port, () => STARTER).delegate({ briefText: 'go' }, { wait: false }).catch((e) => e);
    expect(err).toBeInstanceOf(ProjectDisabledError);
    expect(err.message).toMatch(/enabled: false/);
    expect(indexLines(root)).toEqual([]);
  });

  it('keeps the queued scenarios for tiered tasks: the second general:medium task waits at place 1, never started', async () => {
    const root = makeProject(TIERED_YAML.replace('  parallel:\n', '  parallel:\n    r9700/Qwen3.8: 1\n'));
    const { svc, started } = recording(root);
    const first = await svc.delegate({ briefText: 'one', tier: 'medium' }, { wait: false });
    const second = await svc.delegate({ briefText: 'two', tier: 'medium' }, { wait: false });
    expect(first).toMatchObject({ kind: 'started' });
    expect(second).toMatchObject({ kind: 'queued', model: 'r9700/Qwen3.8', place: 1 });
    expect(started.length).toBe(1);
    expect(await svc.list()).toEqual(
      expect.arrayContaining([expect.objectContaining({ agent: 'general:medium', queuePlace: 1 })]),
    );
    started[0]!.settle();
    await until(() => started.length === 2);
    expect(await svc.collect((second as any).taskId)).toMatchObject({ kind: 'running' });
  });

  it('launches a general child on the fake pi with bash, write and edit among its tools and the tier model', async () => {
    const root = makeProject(TIERED_YAML);
    const fake = fakePiEnv();
    const svc = new DelegationService({
      env: { SUBZERO_PROJECT_DIR: root },
      warn: () => {},
      kernel: piKernel({ piCommand: FAKE_PI_COMMAND, env: fake.env, piAgentDir: tempDir() }).kernel,
    });
    const reply = (await svc.delegate({ briefText: 'go', tier: 'medium' }, { wait: true })) as any;
    expect(reply.result.agent).toBe('general:medium');
    const argv: string[] = fake.log()[0].argv;
    expect(argv[argv.indexOf('--model') + 1]).toBe('r9700/Qwen3.8');
    const tools = argv[argv.indexOf('--tools') + 1]!.split(',');
    expect(tools).toEqual(expect.arrayContaining(['bash', 'write', 'edit']));
  });
});

describe('DelegationService continue', () => {
  const live = () => manualPort({ steers: true, resume: true });
  const ids = (reply: DelegateReply) => (reply.kind === 'result' ? reply.result.taskId : reply.taskId);

  /** A task of conversation A, prompted and settled once, with its service. */
  async function settledTask(options: { yaml?: string } = {}) {
    const root = makeProject(options.yaml);
    const { port, started } = live();
    const svc = service(root, port);
    const reply = await svc.delegate({ agent: 'helper', briefText: 'first', parentSessionId: 'A' }, { wait: false });
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle({ lastAssistantText: 'turn one answer' });
    await until(() => svc.store.readTask(ids(reply))?.status === 'completed');
    return { root, port, started, svc, taskId: ids(reply) };
  }

  it('covers R4: a continuation from another conversation answers not delivered, with no result', async () => {
    const { svc, taskId, started } = await settledTask();
    const reply = await svc.continue({ taskId, message: 'hello', parentSessionId: 'B' }, { wait: false });
    expect(reply).toMatchObject({ kind: 'not_delivered', taskId, reason: expect.stringMatching(/another conversation/) });
    // The first line of the result text, never the result itself.
    expect((reply as { status?: string }).status).toBe(`task: ${taskId} · helper · status: completed`);
    expect(JSON.stringify(reply)).not.toContain('turn one answer');
    expect(started).toHaveLength(1);
    expect(svc.store.readTurns(taskId)).toHaveLength(1);
  });

  it('answers that the conversation could not be identified when no session id is given, or the task has none', async () => {
    const { svc, taskId } = await settledTask();
    expect(await svc.continue({ taskId, message: 'm' }, { wait: false })).toMatchObject({ kind: 'not_delivered', reason: expect.stringMatching(/could not be identified/) });
    const orphan = await svc.delegate({ agent: 'helper', briefText: 'no session' }, { wait: false });
    expect(orphan).toMatchObject({ continuable: false });
    expect(await svc.continue({ taskId: ids(orphan), message: 'm', parentSessionId: 'A' }, { wait: false })).toMatchObject({
      kind: 'not_delivered',
      reason: expect.stringMatching(/could not be identified/),
    });
  });

  it('covers R3: a continuation hands the child the containment limits the task was created with', async () => {
    const limits = (n: number | null) => (n === null ? '' : `    idle_timeout: ${n * 10}\n    max_turns: ${n}\n    max_tokens: ${n * 1000}\n`);
    const yamlWith = (n: number | null) => DEFAULT_YAML.replace('    skills: [alpha, beta]\n    tools: [read, write]\n    timeout: 30\n', `    skills: [alpha, beta]\n    tools: [read, write]\n    timeout: 30\n${limits(n)}`);
    const { root, svc, taskId, started } = await settledTask({ yaml: yamlWith(5) });
    expect(started[0]!.request.agent).toMatchObject({ idleTimeout: 50, maxTurns: 5, maxTokens: 5000 });
    for (const edited of [9, null]) {
      writeFileSync(path.join(root, '.agents', 'subzero.yaml'), yamlWith(edited));
      const before = started.length;
      await svc.continue({ taskId, message: 'again', parentSessionId: 'A' }, { wait: false });
      await until(() => started.length === before + 1);
      expect(started[before]!.request.agent).toMatchObject({ idleTimeout: 50, maxTurns: 5, maxTokens: 5000 });
      started[before]!.emit({ kind: 'prompt_sent' });
      started[before]!.settle();
      await until(() => svc.store.readTask(taskId)?.status === 'completed');
    }
  });

  it('names an unknown task id in the error of a continuation', async () => {
    const { svc } = await settledTask();
    await expect(svc.continue({ taskId: 'sz-nosuch', message: 'm', parentSessionId: 'A' }, { wait: false })).rejects.toThrow(/sz-nosuch/);
  });

  it('covers R4: drops a task whose latest turn another process now owns, and reads it from the task record', async () => {
    const root = makeProject();
    const { port, started } = live();
    const svc = new DelegationService({
      env: { SUBZERO_PROJECT_DIR: root },
      warn: () => {},
      kernel: kernelWithPort(port),
      store: { probe: { startTime: (pid) => (pid === process.pid ? 'now' : pid === 4242 ? 'other' : null) }, owner: { pid: process.pid, startTime: 'now' } },
    });
    const reply = await svc.delegate({ agent: 'helper', briefText: 'first', parentSessionId: 'A' }, { wait: false });
    const taskId = ids(reply);
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle({ lastAssistantText: 'turn one answer' });
    await until(() => svc.store.readTask(taskId)?.status === 'completed');
    const other = new TaskStore(root, { warn: () => {}, owner: { pid: 4242, startTime: 'other' } });
    expect(other.claimTurn(taskId, 2, { message: 'from elsewhere', enqueuedAt: new Date().toISOString() })).toBe(true);
    const registry = (svc as unknown as { registry: Map<string, unknown> }).registry;
    expect(registry.has(taskId)).toBe(true);
    // A listing drops it, and the next read comes from the task record, whose latest turn runs in the other process.
    await svc.list('A');
    expect(registry.has(taskId)).toBe(false);
    expect(await svc.collect(taskId)).toMatchObject({ kind: 'results', then: { kind: 'other_process' } });
    const refused = await svc.continue({ taskId, message: 'mine', parentSessionId: 'A' }, { wait: false });
    expect(refused).toMatchObject({ kind: 'not_delivered', reason: expect.stringMatching(/running in another process/) });
    expect(svc.store.readTurns(taskId)).toHaveLength(2);
    expect(started).toHaveLength(1);
  });

  it('gives the status line of a task whose latest turn runs in another live process', async () => {
    const root = makeProject();
    const other = new TaskStore(root, { warn: () => {}, owner: { pid: 4242, startTime: 'other' } });
    const agent = (await import('../../src/config/agent-config.js')).getAgent(root, 'helper');
    other.createTaskRecord({ taskId: 'sz-runnng', agent, brief: 'b', model: agent.model, parentSessionId: 'A', createdAt: new Date().toISOString() });
    const { port } = live();
    const svc = new DelegationService({
      env: { SUBZERO_PROJECT_DIR: root },
      warn: () => {},
      kernel: kernelWithPort(port),
      store: { probe: { startTime: (pid) => (pid === process.pid ? 'now' : pid === 4242 ? 'other' : null) }, owner: { pid: process.pid, startTime: 'now' } },
    });
    const refused = await svc.continue({ taskId: 'sz-runnng', message: 'no', parentSessionId: 'A' }, { wait: false });
    expect(refused).toMatchObject({ kind: 'not_delivered', status: expect.stringMatching(/^queued, not launched yet: .*model .* has room \(in another session's queue\)$/) });
  });

  it('covers R4: takes over a settled task whose owner process is alive elsewhere, and refuses a running turn in a live other owner', async () => {
    const root = makeProject();
    const other = new TaskStore(root, { warn: () => {}, owner: { pid: 4242, startTime: 'other' } });
    const agent = (await import('../../src/config/agent-config.js')).getAgent(root, 'helper');
    const record = (taskId: string) => other.createTaskRecord({ taskId, agent, brief: 'b', model: agent.model, parentSessionId: 'A', createdAt: new Date().toISOString() });
    record('sz-settld');
    other.appendEvent('sz-settld', { kind: 'prompt_sent' }, 1);
    other.writeResult('sz-settld', { taskId: 'sz-settld', agent: 'helper', status: 'completed', summary: 'done' });
    record('sz-runnng');
    const { port, started } = live();
    const svc = new DelegationService({
      env: { SUBZERO_PROJECT_DIR: root },
      warn: () => {},
      kernel: kernelWithPort(port),
      store: { probe: { startTime: (pid) => (pid === process.pid ? 'now' : pid === 4242 ? 'other' : null) }, owner: { pid: process.pid, startTime: 'now' } },
    });
    const taken = await svc.continue({ taskId: 'sz-settld', message: 'take it', parentSessionId: 'A' }, { wait: false });
    expect(taken).toMatchObject({ kind: 'new_turn', turn: 2 });
    expect(started).toHaveLength(1);
    expect(svc.store.readTask('sz-settld')!.owner).toEqual({ pid: process.pid, startTime: 'now' });
    const refused = await svc.continue({ taskId: 'sz-runnng', message: 'no', parentSessionId: 'A' }, { wait: false });
    expect(refused).toMatchObject({ kind: 'not_delivered', reason: expect.stringMatching(/running in another process/) });
    expect(svc.store.readTurns('sz-runnng')).toHaveLength(1);
  });

  it('refuses a running turn of another process when the probe cannot tell whether that process is alive', async () => {
    const root = makeProject();
    const other = new TaskStore(root, { warn: () => {}, owner: { pid: 4242, startTime: 'other' } });
    const agent = (await import('../../src/config/agent-config.js')).getAgent(root, 'helper');
    other.createTaskRecord({ taskId: 'sz-unsure', agent, brief: 'b', model: agent.model, parentSessionId: 'A', createdAt: new Date().toISOString() });
    other.appendEvent('sz-unsure', { kind: 'prompt_sent' }, 1);
    const { port, started } = live();
    const svc = new DelegationService({
      env: { SUBZERO_PROJECT_DIR: root },
      warn: () => {},
      kernel: kernelWithPort(port),
      store: { probe: { startTime: (pid) => (pid === process.pid ? 'now' : undefined) }, owner: { pid: process.pid, startTime: 'now' } },
    });
    const refused = await svc.continue({ taskId: 'sz-unsure', message: 'no', parentSessionId: 'A' }, { wait: false });
    expect(refused).toMatchObject({ kind: 'not_delivered', reason: expect.stringMatching(/running in another process/) });
    expect(svc.store.readTurns('sz-unsure')).toHaveLength(1);
    expect(started).toHaveLength(0);
  });

  it('covers R8: a held message that opens turn 2 reaches the parent as turn 1\'s result, the opened-turn line and turn 2\'s status', async () => {
    const root = makeProject();
    const { port, started } = live();
    const svc = service(root, port);
    const first = await svc.delegate({ agent: 'helper', briefText: 'first', parentSessionId: 'A' }, { wait: false });
    const taskId = ids(first);
    expect(await svc.continue({ taskId, message: 'held', parentSessionId: 'A' }, { wait: false })).toMatchObject({ kind: 'queued' });
    started[0]!.steerAnswer = 'settled';
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle({ lastAssistantText: 'turn one answer' });
    await until(() => started.length === 2);
    const reply = await svc.collect(taskId);
    expect(reply).toMatchObject({ kind: 'results', results: [{ result: { summary: 'turn one answer' }, openedTurn: 2 }], then: { kind: 'running' } });
    const text = describeTaskReply(reply, undefined, { collect: 'await', cancel: 'cancel' });
    expect(text.indexOf('turn one answer')).toBeLessThan(text.indexOf('opened turn 2'));
    expect(text.indexOf('opened turn 2')).toBeLessThan(text.indexOf('running, started'));
    // Once turn 2 settles, a second collect returns only turn 2.
    started[1]!.emit({ kind: 'prompt_sent' });
    started[1]!.settle({ lastAssistantText: 'turn two answer' });
    await until(() => svc.store.readTask(taskId)?.status === 'completed' && svc.store.readTask(taskId)?.turn === 2);
    const second = await svc.collect(taskId);
    expect(second).toMatchObject({ kind: 'result', result: { turn: 2, summary: 'turn two answer' } });
    expect(await svc.collect(taskId, { onlyNew: true })).toMatchObject({ kind: 'delivered', turn: 2 });
  });

  it('returns only turn 2 from a fresh service that loads a task with turn 1 collected and turn 2 settled', async () => {
    const { root, port, started, svc, taskId } = await settledTask();
    expect(await svc.collect(taskId)).toMatchObject({ kind: 'result', result: { summary: 'turn one answer' } });
    const reply = await svc.continue({ taskId, message: 'go on', parentSessionId: 'A' }, { wait: false });
    expect(reply).toMatchObject({ kind: 'new_turn', turn: 2 });
    started[1]!.emit({ kind: 'prompt_sent' });
    started[1]!.settle({ lastAssistantText: 'turn two answer' });
    await until(() => svc.store.readTask(taskId)?.turn === 2 && svc.store.readTask(taskId)?.status === 'completed');
    const fresh = service(root, port);
    expect(await fresh.collect(taskId)).toMatchObject({ kind: 'result', result: { turn: 2, summary: 'turn two answer' } });
  });

  it('steers a running task although the agent file no longer loads, and a new turn answers not delivered with the load error and claims no turn', async () => {
    const { root, svc, started, taskId } = await settledTask();
    const reply = await svc.continue({ taskId, message: 'turn two', parentSessionId: 'A' }, { wait: false });
    expect(reply).toMatchObject({ kind: 'new_turn' });
    started[1]!.emit({ kind: 'prompt_sent' });
    writeFileSync(path.join(root, '.agents', 'subzero.yaml'), 'agents: [broken');
    expect(await svc.continue({ taskId, message: 'live', parentSessionId: 'A' }, { wait: false })).toMatchObject({ kind: 'steered' });
    started[1]!.settle();
    await until(() => svc.store.readTask(taskId)?.status === 'completed' && svc.store.readTask(taskId)?.turn === 2);
    const blocked = await svc.continue({ taskId, message: 'turn three', parentSessionId: 'A' }, { wait: false });
    expect(blocked).toMatchObject({ kind: 'not_delivered', reason: expect.stringMatching(/configuration does not load/) });
    expect(svc.store.readTurns(taskId)).toHaveLength(2);
  });

  it('refuses a new turn, and starts no child, when the configuration broke while a steer found the run already settled', async () => {
    const { root, svc, started, taskId } = await settledTask();
    expect(await svc.continue({ taskId, message: 'turn two', parentSessionId: 'A' }, { wait: false })).toMatchObject({ kind: 'new_turn' });
    started[1]!.emit({ kind: 'prompt_sent' });
    // The run is Live when the message arrives; by the time its steer answers, the run has ended and the file is broken.
    started[1]!.steerAnswer = () => {
      writeFileSync(path.join(root, '.agents', 'subzero.yaml'), 'agents: [broken');
      queueMicrotask(() => started[1]!.settle({ lastAssistantText: 'two' }));
      return 'settled' as const;
    };
    const reply = await svc.continue({ taskId, message: 'late message', parentSessionId: 'A' }, { wait: false });
    expect(reply).toMatchObject({ kind: 'not_delivered', reason: expect.stringMatching(/configuration does not load/) });
    expect(started).toHaveLength(2);
    expect(svc.store.readTurns(taskId)).toHaveLength(2);
  });

  it('leaves no state listener on any of 20 settled turns of one task', async () => {
    const { svc, started, taskId } = await settledTask();
    for (let n = 2; n <= 20; n++) {
      const reply = await svc.continue({ taskId, message: `m${n}`, parentSessionId: 'A' }, { wait: false });
      expect(reply).toMatchObject({ kind: 'new_turn', turn: n });
      started[n - 1]!.emit({ kind: 'prompt_sent' });
      started[n - 1]!.settle();
      await until(() => svc.store.readTask(taskId)?.turn === n && svc.store.readTask(taskId)?.status === 'completed');
    }
    // The registry holds the task with every turn; none keeps a listener of the limiter.
    const task = (svc as unknown as { registry: Map<string, { turns: { stateListenerCount: number }[] }> }).registry.get(taskId)!;
    expect(task.turns).toHaveLength(20);
    expect(task.turns.map((t) => t.stateListenerCount)).toEqual(new Array(20).fill(0));
  });

  it('opens exactly one turn for two continuations in one tick, the second holding into it', async () => {
    const { svc, started, taskId } = await settledTask();
    const [one, two] = await Promise.all([
      svc.continue({ taskId, message: 'one', parentSessionId: 'A' }, { wait: false }),
      svc.continue({ taskId, message: 'two', parentSessionId: 'A' }, { wait: false }),
    ]);
    expect([one.kind, two.kind].sort()).toEqual(['new_turn', 'queued']);
    expect(svc.store.readTurns(taskId)).toHaveLength(2);
    expect(started).toHaveLength(2);
    started[1]!.emit({ kind: 'prompt_sent' });
    await until(() => started[1]!.steers.length === 1);
    expect(started[1]!.steers).toEqual(['two']);
  });

  it('does not hold the task\'s chain while a waited continue waits for its turn, so a second continue joins that turn', async () => {
    const { svc, started, taskId } = await settledTask();
    let firstDone = false;
    const first = svc.continue({ taskId, message: 'one', parentSessionId: 'A' }, { wait: true }).then((reply) => {
      firstDone = true;
      return reply;
    });
    await until(() => started.length === 2);
    const second = await svc.continue({ taskId, message: 'two', parentSessionId: 'A' }, { wait: false });
    expect(['queued', 'steered']).toContain(second.kind);
    expect(firstDone).toBe(false);
    started[1]!.emit({ kind: 'prompt_sent' });
    await until(() => started[1]!.steers.length === 1);
    expect(started[1]!.steers).toEqual(['two']);
    started[1]!.settle({ lastAssistantText: 'turn two answer' });
    expect(await first).toMatchObject({ kind: 'new_turn', turn: 2, status: { kind: 'result', result: { turn: 2, summary: 'turn two answer' } } });
  });

  it('prevents the turn from starting when a session cancel arrives while the continuation is being delivered', async () => {
    const { svc, started, taskId } = await settledTask();
    const pending = svc.continue({ taskId, message: 'too late', parentSessionId: 'A' }, { wait: false });
    await svc.cancelSession('A');
    expect(await pending).toMatchObject({ kind: 'not_delivered', reason: expect.stringMatching(/cancelled/) });
    expect(started).toHaveLength(1);
    expect(svc.store.readTurns(taskId)).toHaveLength(1);
  });

  it('cancels the turn it just claimed when a session cancel lands while the message is steered into a run that then ends', async () => {
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const first = await svc.delegate({ agent: 'helper', briefText: 'first', parentSessionId: 'A' }, { wait: false });
    const taskId = ids(first);
    started[0]!.emit({ kind: 'prompt_sent' });
    // The run answers "settled" only after the conversation was cancelled, so the message goes on to claim a new turn.
    started[0]!.steerAnswer = async (): Promise<'settled'> => {
      await svc.cancelSession('A');
      return 'settled';
    };
    const reply = await svc.continue({ taskId, message: 'racing', parentSessionId: 'A' }, { wait: false });
    expect(reply).toMatchObject({ kind: 'not_delivered', reason: expect.stringMatching(/cancelled/) });
    // No run starts for the turn the claim opened, and that turn does not stay running.
    expect(started).toHaveLength(1);
    const turns = svc.store.readTurns(taskId);
    expect(turns).toHaveLength(2);
    expect(turns[1]!.result).toMatchObject({ status: 'cancelled' });
    expect(await svc.collect(taskId, { onlyNew: true })).not.toMatchObject({ kind: 'running' });
  });

  it('ends a waited delegate with the until signal, returns its status line, and the child keeps running', async () => {
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const typing = new AbortController();
    const waiting = svc.delegate({ agent: 'helper', briefText: 'long', parentSessionId: 'A' }, { wait: true, until: typing.signal });
    await until(() => started.length === 1);
    typing.abort();
    const reply = await waiting;
    expect(reply).toMatchObject({ kind: 'started' });
    expect(started[0]!.cancelled).toBe(false);
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle({ lastAssistantText: 'finished later' });
    await until(() => svc.runningTurn(ids(reply)) === undefined);
    expect(await svc.collect(ids(reply))).toMatchObject({ kind: 'result', result: { summary: 'finished later' } });
  });

  it('waits through a held-message turn with followOn: both results, turn 2 last, both turns collected', async () => {
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const waiting = svc.delegate({ agent: 'helper', briefText: 'first', parentSessionId: 'A' }, { wait: true, followOn: true });
    await until(() => started.length === 1);
    const taskId = (await svc.list('A'))[0]!.taskId;
    expect(await svc.continue({ taskId, message: 'held', parentSessionId: 'A' }, { wait: false })).toMatchObject({ kind: 'queued' });
    started[0]!.steerAnswer = 'settled';
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle({ lastAssistantText: 'turn one answer' });
    await until(() => started.length === 2);
    started[1]!.emit({ kind: 'prompt_sent' });
    started[1]!.settle({ lastAssistantText: 'turn two answer' });
    const reply = await waiting;
    expect(reply).toMatchObject({ kind: 'result', result: { turn: 2, summary: 'turn two answer' }, results: [{ summary: 'turn one answer' }, { turn: 2 }] });
    expect(svc.store.isCollected(taskId, 1)).toBe(true);
    expect(svc.store.isCollected(taskId, 2)).toBe(true);
    expect(await svc.collect(taskId, { onlyNew: true })).toMatchObject({ kind: 'delivered', turn: 2 });
  });

  it.each([
    ['a session cancel', (svc: DelegationService, _taskId: string) => svc.cancelSession('A', 'session_end')],
    ['a task cancel', (svc: DelegationService, taskId: string) => svc.cancel(taskId)],
  ] as const)('opens no turn for held messages when %s loses the race to a clean settle, and counts them not delivered', async (_name, cancel) => {
    const { port, started } = manualPort({ steers: true, resume: true, lateCancel: true });
    const svc = service(makeProject(), port);
    void svc.delegate({ agent: 'helper', briefText: 'first', parentSessionId: 'A' }, { wait: false });
    await until(() => started.length === 1);
    const taskId = (await svc.list('A'))[0]!.taskId;
    expect(await svc.continue({ taskId, message: 'held', parentSessionId: 'A' }, { wait: false })).toMatchObject({ kind: 'queued' });
    started[0]!.steerAnswer = 'settled';
    started[0]!.emit({ kind: 'prompt_sent' });
    const cancelling = cancel(svc, taskId);
    await until(() => started[0]!.cancelled);
    started[0]!.settle({ lastAssistantText: 'finished first' });
    await cancelling;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toHaveLength(1);
    expect(svc.runningTurn(taskId)).toBeUndefined();
    expect(await svc.collect(taskId)).toMatchObject({ kind: 'result', result: { status: 'completed', heldNotDelivered: 1 } });
  });

  it('counts a held message whose steer answer comes after the drain as not delivered, and a late answer opens no turn', async () => {
    const { port, started } = manualPort({ steers: true, resume: true });
    const svc = service(makeProject(), port);
    void svc.delegate({ agent: 'helper', briefText: 'first', parentSessionId: 'A' }, { wait: false });
    await until(() => started.length === 1);
    const taskId = (await svc.list('A'))[0]!.taskId;
    expect(await svc.continue({ taskId, message: 'held', parentSessionId: 'A' }, { wait: false })).toMatchObject({ kind: 'queued' });
    let answerLate!: (answer: 'settled') => void;
    started[0]!.steerAnswer = () => new Promise((resolve) => (answerLate = resolve));
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle({ lastAssistantText: 'done' });
    await until(() => svc.runningTurn(taskId) === undefined, 3000);
    expect(await svc.collect(taskId)).toMatchObject({ kind: 'result', result: { status: 'completed', heldNotDelivered: 1 } });
    answerLate('settled');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toHaveLength(1);
  });

  it('keeps turn 1\'s result when the until signal ends a followOn wait while turn 2 still runs', async () => {
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const typing = new AbortController();
    const waiting = svc.delegate({ agent: 'helper', briefText: 'first', parentSessionId: 'A' }, { wait: true, followOn: true, until: typing.signal });
    await until(() => started.length === 1);
    const taskId = (await svc.list('A'))[0]!.taskId;
    expect(await svc.continue({ taskId, message: 'held', parentSessionId: 'A' }, { wait: false })).toMatchObject({ kind: 'queued' });
    started[0]!.steerAnswer = 'settled';
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle({ lastAssistantText: 'turn one answer' });
    await until(() => started.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    typing.abort();
    const reply = await waiting;
    expect(reply).toMatchObject({ kind: 'result', result: { summary: 'turn one answer' } });
    expect(svc.store.isCollected(taskId, 1)).toBe(true);
    expect(started[1]!.cancelled).toBe(false);
    started[1]!.settle();
  });

  it('reports a turn that held messages opened through the notice sink, when it opens and once when it settles', async () => {
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const heard: string[] = [];
    svc.onNotice((n) => heard.push(`${n.phase}:${n.turn}`));
    const first = await svc.delegate({ agent: 'helper', briefText: 'first', parentSessionId: 'A' }, { wait: false });
    await svc.continue({ taskId: ids(first), message: 'held', parentSessionId: 'A' }, { wait: false });
    started[0]!.steerAnswer = 'settled';
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    await until(() => started.length === 2);
    started[1]!.emit({ kind: 'prompt_sent' });
    started[1]!.settle({ lastAssistantText: 'second' });
    await until(() => heard.includes('settled:2'));
    expect(heard).toEqual(['opened:2', 'settled:2']);
  });

  it('opens a new turn on an abandoned task and names this process as its owner', async () => {
    const root = makeProject();
    const dead = new TaskStore(root, { warn: () => {}, owner: { pid: 999_999, startTime: 'then' } });
    const agent = (await import('../../src/config/agent-config.js')).getAgent(root, 'helper');
    dead.createTaskRecord({ taskId: 'sz-abandn', agent, brief: 'b', model: agent.model, parentSessionId: 'A', createdAt: new Date().toISOString() });
    dead.appendEvent('sz-abandn', { kind: 'prompt_sent' }, 1);
    const { port, started } = live();
    const svc = service(root, port);
    const reply = await svc.continue({ taskId: 'sz-abandn', message: 'pick this up', parentSessionId: 'A' }, { wait: false });
    expect(reply).toMatchObject({ kind: 'new_turn', turn: 2 });
    expect(started[0]).toMatchObject({ kind: 'resume', prompt: 'pick this up' });
    expect(svc.store.readTask('sz-abandn')!.owner!.pid).toBe(process.pid);
  });
});

describe('DelegationService child host options at every run start', () => {
  const live = () => manualPort({ steers: true, resume: true });
  const ids = (reply: DelegateReply) => (reply.kind === 'result' ? reply.result.taskId : reply.taskId);
  const extension = (name: string) => {
    const file = path.join(tempDir(), name);
    writeFileSync(file, '');
    return file;
  };
  const globalWith = (file: string) => `hosts:\n  pi:\n    named_extensions:\n      egg-memory: ${file}\n${GLOBAL_MEDIUM_YAML}`;

  it('reads the global file when a queued turn starts, not when it was delegated', async () => {
    const [e1, e2] = [extension('e1.ts'), extension('e2.ts')];
    const { file } = useDefaultGlobalConfig(globalWith(e1));
    const { port, started } = live();
    const svc = service(makeProject(), port);
    await svc.delegate({ agent: 'helper', briefText: 'a', parentSessionId: 'A' }, { wait: false });
    await svc.delegate({ agent: 'helper', briefText: 'b', parentSessionId: 'A' }, { wait: false });
    expect(started).toHaveLength(1);
    expect(started[0]!.request.childHostOptions).toEqual({ named_extensions: { 'egg-memory': e1 } });
    writeFileSync(file, globalWith(e2));
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    await until(() => started.length === 2);
    expect(started[1]!.request.childHostOptions).toEqual({ named_extensions: { 'egg-memory': e2 } });
  });

  it('starts a queued turn from the global file alone when the project file stopped loading meanwhile', async () => {
    const e1 = extension('e1.ts');
    useDefaultGlobalConfig(globalWith(e1));
    const root = makeProject();
    const { port, started } = live();
    const svc = service(root, port);
    await svc.delegate({ agent: 'helper', briefText: 'a', parentSessionId: 'A' }, { wait: false });
    const queued = await svc.delegate({ agent: 'helper', briefText: 'b', parentSessionId: 'A' }, { wait: false });
    writeFileSync(path.join(root, '.agents', 'subzero.yaml'), 'agents: [broken');
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    await until(() => started.length === 2);
    expect(started[1]!.request.childHostOptions).toEqual({ named_extensions: { 'egg-memory': e1 } });
    expect(svc.store.readTask(ids(queued))?.status).not.toBe('failed');
  });

  it('fails a queued turn with the load error, and frees its slot, when the global file stopped loading', async () => {
    const e1 = extension('e1.ts');
    const { file } = useDefaultGlobalConfig(globalWith(e1));
    const { port, started } = live();
    const svc = service(makeProject(), port);
    await svc.delegate({ agent: 'helper', briefText: 'a', parentSessionId: 'A' }, { wait: false });
    const queued = await svc.delegate({ agent: 'helper', briefText: 'b', parentSessionId: 'A' }, { wait: false });
    const behind = await svc.delegate({ agent: 'helper', briefText: 'c', parentSessionId: 'A' }, { wait: false });
    writeFileSync(file, 'hosts: [broken');
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    // Each queued turn reads the file at its own start: both fail with the load error and start no child.
    await until(() => svc.store.readTask(ids(queued))?.status === 'failed' && svc.store.readTask(ids(behind))?.status === 'failed');
    expect(JSON.stringify(await svc.collect(ids(queued)))).toMatch(/global file/);
    expect(started).toHaveLength(1);
    // Neither kept the slot: a delegation after the file is repaired starts at once.
    writeFileSync(file, globalWith(e1));
    await svc.delegate({ agent: 'helper', briefText: 'd', parentSessionId: 'A' }, { wait: false });
    expect(started).toHaveLength(2);
    expect(started[1]!.brief).toBe('d');
  });

  it('gives a continued turn the global file as it is at that turn', async () => {
    const [e1, e2] = [extension('e1.ts'), extension('e2.ts')];
    const { file } = useDefaultGlobalConfig(globalWith(e1));
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const first = await svc.delegate({ agent: 'helper', briefText: 'a', parentSessionId: 'A' }, { wait: false });
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    await until(() => svc.store.readTask(ids(first))?.status === 'completed');
    writeFileSync(file, globalWith(e2));
    expect(await svc.continue({ taskId: ids(first), message: 'again', parentSessionId: 'A' }, { wait: false })).toMatchObject({ kind: 'new_turn' });
    expect(started[1]!.request.childHostOptions).toEqual({ named_extensions: { 'egg-memory': e2 } });
  });

  it('gives a task loaded from its record the global file as it is at its next turn, also for a turn that opens on its own', async () => {
    const [e1, e2] = [extension('e1.ts'), extension('e2.ts')];
    const { file } = useDefaultGlobalConfig(globalWith(e1));
    const root = makeProject();
    const { port, started } = live();
    const svc = service(root, port);
    const first = await svc.delegate({ agent: 'helper', briefText: 'a', parentSessionId: 'A' }, { wait: false });
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    await until(() => svc.store.readTask(ids(first))?.status === 'completed');
    const { port: port2, started: started2 } = live();
    const fresh = service(root, port2);
    writeFileSync(file, globalWith(e2));
    expect(await fresh.continue({ taskId: ids(first), message: 'again', parentSessionId: 'A' }, { wait: false })).toMatchObject({ kind: 'new_turn' });
    expect(started2[0]!.request.childHostOptions).toEqual({ named_extensions: { 'egg-memory': e2 } });
    // A message held for the turn and unread at its settle opens another turn on its own.
    started2[0]!.emit({ kind: 'prompt_sent' });
    const e3 = extension('e3.ts');
    started2[0]!.steerAnswer = () => {
      writeFileSync(file, globalWith(e3));
      return 'delivered' as const;
    };
    await fresh.continue({ taskId: ids(first), message: 'late', parentSessionId: 'A' }, { wait: false });
    started2[0]!.settle({ unreadSteers: ['late'] });
    await until(() => started2.length === 2);
    expect(started2[1]!.request.childHostOptions).toEqual({ named_extensions: { 'egg-memory': e3 } });
  });
  it('fails the next turn with the extension error, and spawns nothing, when the named extension left the global file, then loads the new file', async () => {
    const [e1, e2] = [extension('e1.ts'), extension('e2.ts')];
    const { file } = useDefaultGlobalConfig(globalWith(e1));
    const yaml = DEFAULT_YAML.replace('    tools: [read, write]\n    timeout: 30\n  other:', '    tools: [read, write]\n    extensions: [egg-memory]\n    timeout: 30\n  other:');
    expect(yaml).not.toBe(DEFAULT_YAML);
    const fake = fakePiEnv();
    const svc = new DelegationService({
      env: { SUBZERO_PROJECT_DIR: makeProject(yaml) },
      warn: () => {},
      kernel: piKernel({ piCommand: FAKE_PI_COMMAND, env: fake.env, piAgentDir: tempDir() }).kernel,
    });
    const first = await svc.delegate({ agent: 'helper', briefText: 'go', parentSessionId: 'A' }, { wait: true });
    if (first.kind !== 'result') throw new Error('expected a result');
    expect(first.result.status).toBe('completed');
    const launches = () => fake.log().filter((l) => l.argv);
    expect(launches()[0].argv).toContain(e1);
    expect(launches()[0].env.SUBZERO_AGENT_NAME).toBe('helper');

    writeFileSync(file, GLOBAL_MEDIUM_YAML);
    const second = await svc.continue({ taskId: first.result.taskId, message: 'again', parentSessionId: 'A' }, { wait: true });
    expect(JSON.stringify(second)).toContain('egg-memory');
    expect(JSON.stringify(second)).toMatch(/failed/);
    expect(launches()).toHaveLength(1);

    writeFileSync(file, globalWith(e2));
    await svc.continue({ taskId: first.result.taskId, message: 'once more', parentSessionId: 'A' }, { wait: true });
    expect(launches()).toHaveLength(2);
    expect(launches()[1].argv).toContain(e2);
    expect(launches()[1].env).toMatchObject({ SUBZERO_AGENT_NAME: 'helper', SUBZERO_TASK_ID: first.result.taskId });
  });
  it('fails the first turn with the extension error, and spawns nothing, when the agent lists a name no entry defines', async () => {
    useDefaultGlobalConfig(GLOBAL_MEDIUM_YAML);
    const yaml = DEFAULT_YAML.replace('    tools: [read, write]\n    timeout: 30\n  other:', '    tools: [read, write]\n    extensions: [egg-memory]\n    timeout: 30\n  other:');
    const fake = fakePiEnv();
    const svc = new DelegationService({
      env: { SUBZERO_PROJECT_DIR: makeProject(yaml) },
      warn: () => {},
      kernel: piKernel({ piCommand: FAKE_PI_COMMAND, env: fake.env, piAgentDir: tempDir() }).kernel,
    });
    const reply = await svc.delegate({ agent: 'helper', briefText: 'go', parentSessionId: 'A' }, { wait: true });
    if (reply.kind !== 'result') throw new Error('expected a result');
    expect(reply.result).toMatchObject({ status: 'failed', failureKind: 'error' });
    expect(JSON.stringify(reply.result)).toContain('egg-memory');
    expect(fake.log().filter((l) => l.argv)).toHaveLength(0);
  });

  it('gives a run at a model tier the bare agent name as its identity, while the task keeps the tiered name', async () => {
    useDefaultGlobalConfig(GLOBAL_MEDIUM_YAML);
    const fake = fakePiEnv();
    const svc = new DelegationService({
      env: { SUBZERO_PROJECT_DIR: makeProject(TIERED_YAML) },
      warn: () => {},
      kernel: piKernel({ piCommand: FAKE_PI_COMMAND, env: fake.env, piAgentDir: tempDir() }).kernel,
    });
    const reply = await svc.delegate({ agent: 'helper', tier: 'large', briefText: 'go', parentSessionId: 'A' }, { wait: true });
    if (reply.kind !== 'result') throw new Error('expected a result');
    expect(svc.store.readTask(reply.result.taskId)!.task!.agent).toMatchObject({ name: 'helper:large', entryName: 'helper' });
    expect(fake.log().find((l) => l.argv).env.SUBZERO_AGENT_NAME).toBe('helper');
  });
});

describe('DelegationService priority', () => {
  const live = () => manualPort({ steers: true, resume: true });
  const ids = (reply: DelegateReply) => (reply.kind === 'result' ? reply.result.taskId : reply.taskId);
  const start = (svc: DelegationService, briefText: string, priority?: 'low' | 'normal' | 'high', agent = 'other') =>
    svc.delegate({ agent, briefText, parentSessionId: 'A', ...(priority !== undefined ? { priority } : {}) }, { wait: false });

  it('covers AE4: a high task queues ahead of waiting normal tasks, the running one is not stopped, and the rest keep their order', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    await start(svc, 'running', undefined, 'helper');
    const b2 = await start(svc, 'b2');
    const b3 = await start(svc, 'b3');
    const b4 = await start(svc, 'b4');
    const critic = await start(svc, 'critic', 'high');
    expect(critic).toMatchObject({ kind: 'queued', place: 1 });
    expect(await svc.collect(ids(b2))).toMatchObject({ kind: 'queued', place: 2 });
    expect(await svc.collect(ids(b3))).toMatchObject({ kind: 'queued', place: 3 });
    expect(await svc.collect(ids(b4))).toMatchObject({ kind: 'queued', place: 4 });
    // Covers AE5: queueing a high task never touches the running one.
    expect(started[0]!.cancelled).toBe(false);
    const order: string[] = [];
    for (let i = 0; i < 4; i++) {
      started[i]!.settle();
      await until(() => started.length === i + 2);
      order.push(started[i + 1]!.request.taskId);
    }
    expect(order).toEqual([ids(critic), ids(b2), ids(b3), ids(b4)]);
  });

  it('covers AE6: a low task starts at once when a slot is free', async () => {
    const svc = service(makeProject(), manualPort().port);
    expect(await start(svc, 'low', 'low')).toMatchObject({ kind: 'started' });
  });

  it('keeps equal priorities in arrival order and starts a low task queued first after a normal one', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    await start(svc, 'running', undefined, 'helper');
    const low = await start(svc, 'low', 'low');
    const normal = await start(svc, 'normal');
    const high1 = await start(svc, 'h1', 'high');
    const high2 = await start(svc, 'h2', 'high');
    const places = [];
    for (const task of [high1, high2, normal, low]) places.push(((await svc.collect(ids(task))) as { place: number }).place);
    expect(places).toEqual([1, 2, 3, 4]);
    const order: string[] = [];
    for (let i = 0; i < 4; i++) {
      started[i]!.settle();
      await until(() => started.length === i + 2);
      order.push(started[i + 1]!.request.taskId);
    }
    expect(order).toEqual([ids(high1), ids(high2), ids(normal), ids(low)]);
  });

  it('moves the places behind a high task that is cancelled while it waits', async () => {
    const { port } = manualPort();
    const svc = service(makeProject(), port);
    await start(svc, 'running', undefined, 'helper');
    const normal = await start(svc, 'normal');
    const high = await start(svc, 'high', 'high');
    expect(await svc.collect(ids(normal))).toMatchObject({ kind: 'queued', place: 2 });
    expect(await svc.cancel(ids(high))).toMatchObject({ kind: 'result', result: { status: 'cancelled' } });
    expect(await svc.collect(ids(normal))).toMatchObject({ kind: 'queued', place: 1 });
  });

  it('shows the new order in the task listing', async () => {
    const svc = service(makeProject(), manualPort().port);
    await start(svc, 'running', undefined, 'helper');
    const normal = await start(svc, 'normal');
    const high = await start(svc, 'high', 'high');
    const places = new Map((await svc.list('A')).map((v) => [v.taskId, v.queuePlace]));
    expect(places.get(ids(high))).toBe(1);
    expect(places.get(ids(normal))).toBe(2);
  });

  it('takes the priority of a continuation that opens a new turn', async () => {
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const done = await start(svc, 'finished first', undefined, 'other');
    started[0]!.settle();
    await until(() => svc.store.readTask(ids(done))?.status === 'completed');
    await start(svc, 'running', undefined, 'helper');
    const waiting = await start(svc, 'waiting');
    expect(await svc.collect(ids(waiting))).toMatchObject({ kind: 'queued', place: 1 });
    const reply = await svc.continue({ taskId: ids(done), message: 'urgent', parentSessionId: 'A', priority: 'high' }, { wait: false });
    expect(reply).toMatchObject({ kind: 'new_turn', status: { kind: 'queued', place: 1 } });
    expect(await svc.collect(ids(waiting))).toMatchObject({ kind: 'queued', place: 2 });
  });

  it('queues a turn that held messages opened at the priority of the turn before it', async () => {
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const first = await start(svc, 'first', 'high', 'helper');
    const waiting = await start(svc, 'waiting');
    await svc.continue({ taskId: ids(first), message: 'held', parentSessionId: 'A' }, { wait: false });
    started[0]!.steerAnswer = 'settled';
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    await until(() => started.length === 2);
    expect(started[1]!.request.taskId).toBe(ids(first));
    expect(started[1]!.kind).toBe('resume');
    expect(await svc.collect(ids(waiting))).toMatchObject({ kind: 'queued', place: 1 });
  });

  it('queues a turn that held messages opened at normal when its task had no priority', async () => {
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const first = await start(svc, 'first', undefined, 'helper');
    const waiting = await start(svc, 'waiting');
    await svc.continue({ taskId: ids(first), message: 'held', parentSessionId: 'A' }, { wait: false });
    started[0]!.steerAnswer = 'settled';
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    await until(() => started.length === 2);
    // Equal priority keeps arrival order, so the task that queued first starts first.
    expect(started[1]!.request.taskId).toBe(ids(waiting));
  });

  it('leaves the place of a waiting turn alone when a continue only holds a message for it', async () => {
    const { port } = live();
    const svc = service(makeProject(), port);
    await start(svc, 'running', undefined, 'helper');
    const waiting = await start(svc, 'waiting');
    const reply = await svc.continue({ taskId: ids(waiting), message: 'held', parentSessionId: 'A', priority: 'high' }, { wait: false });
    expect(reply).toMatchObject({ kind: 'queued' });
    expect(await svc.collect(ids(waiting))).toMatchObject({ kind: 'queued', place: 1 });
  });
});

describe('DelegationService task meta', () => {
  it('keeps the metadata of a delegation in its record and hands none of it to the child', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    const reply = await svc.delegate({ agent: 'helper', briefText: 'work', meta: { secret_goal: 'zebra-value' }, parentSessionId: 'A' }, { wait: false });
    if (reply.kind === 'result') throw new Error('expected a live task');
    expect(svc.store.readTask(reply.taskId)!.task!.meta).toEqual({ secret_goal: 'zebra-value' });
    const seen = JSON.stringify({ brief: started[0]!.brief, request: started[0]!.request });
    expect(seen).not.toContain('secret_goal');
    expect(seen).not.toContain('zebra-value');
  });
});

describe('DelegationService settle listener', () => {
  const live = () => manualPort({ steers: true, resume: true });
  const ids = (reply: DelegateReply) => (reply.kind === 'result' ? reply.result.taskId : reply.taskId);
  const heard = (svc: DelegationService) => {
    const reports: Parameters<Parameters<DelegationService['onSettle']>[0]>[0][] = [];
    svc.onSettle((report) => reports.push(report));
    return reports;
  };

  it('covers AE1: reports a timed-out turn once, with its usage, duration and metadata', async () => {
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const reports = heard(svc);
    const reply = await svc.delegate({ agent: 'helper', briefText: 'w', parentSessionId: 'A', meta: { goal_id: 'g7' } }, { wait: false });
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle({ status: 'failed', failureKind: 'timeout', message: 'timed out after 30s' });
    await until(() => reports.length === 1);
    expect(reports[0]).toMatchObject({
      taskId: ids(reply),
      turn: 1,
      agent: 'helper',
      parentSessionId: 'A',
      meta: { goal_id: 'g7' },
      result: { status: 'failed', failureKind: 'timeout', usage: expect.any(Object), durationMs: expect.any(Number) },
    });
    expect(reports).toHaveLength(1);
  });

  it('covers AE2: reports a turn whose result a waited call returned, once', async () => {
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const reports = heard(svc);
    const waiting = svc.delegate({ agent: 'helper', briefText: 'w', parentSessionId: 'A' }, { wait: true });
    await until(() => started.length === 1);
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    expect(await waiting).toMatchObject({ kind: 'result' });
    expect(reports).toHaveLength(1);
  });

  it('covers AE3: reports a running task that was cancelled, and one cancelled while it waited in the queue', async () => {
    const { port } = live();
    const svc = service(makeProject(), port);
    const reports = heard(svc);
    const running = await svc.delegate({ agent: 'helper', briefText: 'r', parentSessionId: 'A' }, { wait: false });
    const waiting = await svc.delegate({ agent: 'other', briefText: 'w', parentSessionId: 'A' }, { wait: false });
    await svc.cancel(ids(waiting));
    await svc.cancel(ids(running));
    await until(() => reports.length === 2);
    expect(reports.map((r) => [r.taskId, r.result.status]).sort()).toEqual([[ids(running), 'cancelled'], [ids(waiting), 'cancelled']].sort());
  });

  it('reports a continuation that opens turn 2 and a turn that held messages opened, each with the right turn number and the same metadata', async () => {
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const reports = heard(svc);
    const first = await svc.delegate({ agent: 'helper', briefText: 'first', parentSessionId: 'A', meta: { goal_id: 'g7' } }, { wait: false });
    await svc.continue({ taskId: ids(first), message: 'held', parentSessionId: 'A' }, { wait: false });
    started[0]!.steerAnswer = 'settled';
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    await until(() => started.length === 2);
    started[1]!.emit({ kind: 'prompt_sent' });
    started[1]!.settle();
    await until(() => reports.length === 2);
    await svc.continue({ taskId: ids(first), message: 'again', parentSessionId: 'A' }, { wait: false });
    await until(() => started.length === 3);
    started[2]!.emit({ kind: 'prompt_sent' });
    started[2]!.settle();
    await until(() => reports.length === 3);
    expect(reports.map((r) => r.turn)).toEqual([1, 2, 3]);
    expect(reports.every((r) => r.meta?.goal_id === 'g7')).toBe(true);
  });

  it('echoes the metadata of a task that a later process continues', async () => {
    const root = makeProject();
    const first = live();
    const svc1 = service(root, first.port);
    const reply = await svc1.delegate({ agent: 'helper', briefText: 'first', parentSessionId: 'A', meta: { goal_id: 'g7' } }, { wait: false });
    first.started[0]!.emit({ kind: 'prompt_sent' });
    first.started[0]!.settle();
    await until(() => svc1.store.readTask(ids(reply))?.status === 'completed');
    const second = live();
    const svc2 = service(root, second.port);
    const reports = heard(svc2);
    await svc2.continue({ taskId: ids(reply), message: 'more', parentSessionId: 'A' }, { wait: false });
    await until(() => second.started.length === 1);
    second.started[0]!.emit({ kind: 'prompt_sent' });
    second.started[0]!.settle();
    await until(() => reports.length === 1);
    expect(reports[0]).toMatchObject({ turn: 2, meta: { goal_id: 'g7' } });
  });

  it('reports no settle for a delegation with no parent session id', async () => {
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const reports = heard(svc);
    await svc.delegate({ agent: 'helper', briefText: 'w' }, { wait: false });
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    await new Promise((r) => setTimeout(r, 30));
    expect(reports).toHaveLength(0);
  });

  it('warns about a listener that throws and still tells the others', async () => {
    const { port, started } = live();
    const warnings: string[] = [];
    const svc = new DelegationService({ env: { SUBZERO_PROJECT_DIR: makeProject() }, warn: (m) => warnings.push(m), kernel: kernelWithPort(port) });
    svc.onSettle(() => {
      throw new Error('boom');
    });
    const reports = heard(svc);
    await svc.delegate({ agent: 'helper', briefText: 'w', parentSessionId: 'A' }, { wait: false });
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    await until(() => reports.length === 1);
    expect(warnings.join('\n')).toMatch(/settle listener failed: boom/);
  });

  it('runs the listener after the result is in the task record and the turn is in an end state', async () => {
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const seen: { stored?: string; status?: string }[] = [];
    svc.onSettle((report) => {
      const record = svc.store.readTask(report.taskId)!;
      seen.push({ stored: record.result?.status, status: record.status });
    });
    await svc.delegate({ agent: 'helper', briefText: 'w', parentSessionId: 'A' }, { wait: false });
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    await until(() => seen.length === 1);
    expect(seen[0]).toEqual({ stored: 'completed', status: 'completed' });
  });

  it('covers AE3: reports the turn a session cancel stopped while a continuation was claiming it, once', async () => {
    const { port, started } = live();
    const svc = service(makeProject(), port);
    const reports = heard(svc);
    const first = await svc.delegate({ agent: 'helper', briefText: 'first', parentSessionId: 'A' }, { wait: false });
    const taskId = ids(first);
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.steerAnswer = async (): Promise<'settled'> => {
      await svc.cancelSession('A');
      return 'settled';
    };
    await svc.continue({ taskId, message: 'racing', parentSessionId: 'A' }, { wait: false });
    await until(() => reports.some((r) => r.turn === 2));
    expect(reports.filter((r) => r.turn === 2)).toHaveLength(1);
    expect(reports.find((r) => r.turn === 2)).toMatchObject({ taskId, result: { status: 'cancelled' } });
  });
});

describe('DelegationService live status', () => {
  const status = (piTurns: number): LiveStatus => ({
    piTurns,
    activeTool: { tool: 'bash', startedAt: new Date().toISOString() },
    lastEventAt: new Date().toISOString(),
    tokens: 1234,
    contextPercent: 40,
    updatedAt: new Date().toISOString(),
  });
  const ids = (reply: DelegateReply) => (reply.kind === 'result' ? reply.result.taskId : reply.taskId);
  const PROBE = { probe: { startTime: (pid: number) => (pid === process.pid ? 'now' : pid === 4242 ? 'other' : null) }, owner: { pid: process.pid, startTime: 'now' } };

  it('covers AE7: collect and list carry the live status of a running task, null before any, and none after it settles', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    const reply = await svc.delegate({ agent: 'helper', briefText: 'work', parentSessionId: 'A' }, { wait: false });
    const taskId = ids(reply);
    await until(() => started.length === 1);
    started[0]!.emit({ kind: 'prompt_sent' });
    expect(await svc.collect(taskId, { mark: false })).toMatchObject({ kind: 'running', live: null });
    expect((await svc.list('A'))[0]).toMatchObject({ status: 'running', live: null });
    started[0]!.emit({ kind: 'live_status', status: status(3) });
    expect(await svc.collect(taskId, { mark: false })).toMatchObject({ kind: 'running', live: { piTurns: 3 } });
    expect((await svc.list('A'))[0]).toMatchObject({ live: { piTurns: 3 } });
    expect(describeTaskReply(await svc.collect(taskId, { mark: false }), undefined, { collect: 'await', cancel: 'cancel' })).toMatch(/; bash for \d+s, pi turn 3, last event \d+s ago, tokens 1234, context 40%$/);
    started[0]!.settle({ lastAssistantText: 'done' });
    await svc.waitFor(taskId, 5000);
    expect((await svc.list('A'))[0]).not.toHaveProperty('live');
    const settled = await svc.collect(taskId, { mark: false });
    if (settled.kind !== 'result') throw new Error('expected a result');
    expect(formatResult(settled.result)).not.toMatch(/pi turn/);
  });

  it('gives a queued task, a settled task and an abandoned task that still holds a live status no live part', async () => {
    const root = makeProject();
    const { port, started } = manualPort();
    const svc = service(root, port);
    await svc.start();
    const dead = new TaskStore(root, { owner: { pid: 999_999, startTime: 'then' } });
    dead.createTaskRecord({ taskId: 'sz-deadaa', agent: { name: 'helper' } as never, brief: 'b', createdAt: new Date().toISOString() });
    dead.appendEvent('sz-deadaa', { kind: 'prompt_sent' }, 1);
    dead.writeStartTime('sz-deadaa', new Date().toISOString(), 1);
    dead.writeLive('sz-deadaa', 1, status(9));
    const done = ids(await svc.delegate({ agent: 'helper', briefText: 'quick', parentSessionId: 'A' }, { wait: false }));
    await until(() => started.length === 1);
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.settle();
    await svc.waitFor(done, 5000);
    const rows = await svc.list();
    expect(rows.find((row) => row.taskId === 'sz-deadaa')).toMatchObject({ status: 'abandoned' });
    for (const row of rows) expect(row, row.taskId).not.toHaveProperty('live');
  });

  it('covers AE7: a running task of another process carries its live status, and its age grows from the stored time', async () => {
    const root = makeProject();
    const other = new TaskStore(root, { warn: () => {}, owner: { pid: 4242, startTime: 'other' } });
    const agent = (await import('../../src/config/agent-config.js')).getAgent(root, 'helper');
    other.createTaskRecord({ taskId: 'sz-runnng', agent, brief: 'b', model: agent.model, parentSessionId: 'A', createdAt: new Date().toISOString() });
    other.appendEvent('sz-runnng', { kind: 'prompt_sent' }, 1);
    other.writeStartTime('sz-runnng', new Date().toISOString(), 1);
    const { port } = manualPort();
    const svc = new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, warn: () => {}, kernel: kernelWithPort(port), store: PROBE });
    expect(await svc.collect('sz-runnng', { mark: false })).toMatchObject({ kind: 'other_process', live: null });
    other.writeLive('sz-runnng', 1, { ...status(7), lastEventAt: new Date(Date.now() - 600_000).toISOString() });
    const reply = await svc.collect('sz-runnng', { mark: false });
    expect(reply).toMatchObject({ kind: 'other_process', live: { piTurns: 7 } });
    expect(describeTaskReply(reply, undefined, { collect: 'await', cancel: 'cancel' })).toMatch(/last event 10m0\ds ago \(tool still running, no output\)/);
    expect((await svc.list('A'))[0]).toMatchObject({ taskId: 'sz-runnng', live: { piTurns: 7 } });
  });

  it('leaves the rows of listLiveSession and the completion notice without a live part', async () => {
    const { port, started } = manualPort();
    const svc = service(makeProject(), port);
    const first = ids(await svc.delegate({ agent: 'helper', briefText: 'one', parentSessionId: 'A' }, { wait: false }));
    const second = ids(await svc.delegate({ agent: 'helper', briefText: 'two', parentSessionId: 'A' }, { wait: false }));
    await until(() => started.length >= 1);
    started[0]!.emit({ kind: 'prompt_sent' });
    started[0]!.emit({ kind: 'live_status', status: status(2) });
    const rows = await svc.listLiveSession('A');
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).not.toHaveProperty('live');
    const notice = await svc.notice(first, 'completed', 'A', 'subzero_await');
    expect(notice).toContain(second);
    expect(notice).not.toMatch(/pi turn|live status/);
    started[0]!.settle();
    await until(() => started.length === 2);
    started[1]!.settle();
  });
});
