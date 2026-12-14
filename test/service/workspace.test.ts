import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChildPort } from '../../src/core/types.js';
import { BaseRefusedError, DelegationService, type DelegateReply } from '../../src/service/delegation-service.js';
import { TaskStore } from '../../src/store/task-store.js';
import { WorkspaceError } from '../../src/workspace/worktree.js';
import { commitAll, git } from '../workspace/helpers.js';
import { DEFAULT_YAML, kernelWithPort, makeProject, manualPort, until } from '../helpers.js';

const YAML =
  DEFAULT_YAML +
  `  builder:
    description: Builds in a worktree of its own
    tools: [read, write]
    timeout: 30
    workspace: worktree
`;

/** A project root that is a git repository with one commit, so a worktree can be cut from it. */
function gitProject(): string {
  const root = makeProject(YAML);
  commitAll(root);
  return root;
}

function service(root: string, port: ChildPort) {
  return new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, warn: () => {}, kernel: kernelWithPort(port) });
}

function liveReply(reply: DelegateReply): { taskId: string } {
  if (reply.kind === 'result') throw new Error('expected a live task');
  return reply;
}

/** Delegates one builder task, lets its child write a file in its working directory, and settles it. */
async function settledBuilder(root: string, svc: DelegationService, started: ReturnType<typeof manualPort>['started'], file = 'out.txt', parentSessionId = 'A') {
  const index = started.length;
  const reply = liveReply(await svc.delegate({ agent: 'builder', briefText: 'build', parentSessionId }, { wait: false }));
  await until(() => started.length === index + 1);
  const run = started[index]!;
  run.emit({ kind: 'run_started', launchSpec: { command: ['pi'], cwd: run.request.workingDirectory ?? root, envNames: [], version: '1', skillFolders: [], thinkingLevel: 'low' } });
  run.emit({ kind: 'prompt_sent' });
  if (file !== '') writeFileSync(path.join(run.request.workingDirectory!, file), 'built\n');
  run.settle();
  expect(await svc.waitFor(reply.taskId, 5000)).toMatchObject({ kind: 'result' });
  return { taskId: reply.taskId, run };
}

describe('DelegationService workspace', () => {
  it('reports a cancelled worktree capture warning in the session result and stop notice', async () => {
    const root = gitProject();
    const { port, started } = manualPort();
    const svc = service(root, port);
    const task = liveReply(await svc.delegate({ agent: 'builder', briefText: 'work', parentSessionId: 'A' }, { wait: false }));
    await until(() => started.length === 1);
    git(started[0]!.request.workingDirectory!, 'checkout', '--detach', '-q');
    const cancelled = await svc.cancelSession('A');
    expect(cancelled.warnings).toEqual([{ taskId: task.taskId, message: expect.stringMatching(/detached HEAD/) }]);
    expect(await svc.notice(task.taskId, 'cancelled', 'A', 'subzero_await')).toMatch(/attention needed.*detached HEAD/);
  });
  it('AE1: the agent sets the default, a call overrides it in either direction', async () => {
    const root = gitProject();
    const { port, started } = manualPort();
    const svc = service(root, port);
    // The cloud tier has no parallel limit, so none of the four tasks waits in the queue.
    const agentDefault = liveReply(await svc.delegate({ agent: 'builder', tier: 'cloud', briefText: 'a' }, { wait: false }));
    const shared = liveReply(await svc.delegate({ agent: 'builder', tier: 'cloud', briefText: 'b', workspace: 'shared' }, { wait: false }));
    const forced = liveReply(await svc.delegate({ agent: 'free', briefText: 'c', workspace: 'worktree' }, { wait: false }));
    const plain = liveReply(await svc.delegate({ agent: 'free', briefText: 'd' }, { wait: false }));
    await until(() => started.length === 4);
    expect(svc.store.readTask(agentDefault.taskId)!.task!.workspace?.kind).toBe('worktree');
    expect(svc.store.readTask(shared.taskId)!.task!.workspace).toBeUndefined();
    expect(svc.store.readTask(forced.taskId)!.task!.workspace?.kind).toBe('worktree');
    expect(svc.store.readTask(plain.taskId)!.task!.workspace).toBeUndefined();
    const byTask = (id: string) => started.find((run) => run.taskId === id)!;
    expect(byTask(agentDefault.taskId).request.workingDirectory).toBe(path.join(root, '.agents', 'subzero', 'worktrees', agentDefault.taskId));
    expect(byTask(shared.taskId).request.workingDirectory).toBeUndefined();
    expect(byTask(plain.taskId).request.workingDirectory).toBeUndefined();
    await svc.shutdown(50);
  });

  it('AE3: a delegate reply for a worktree task states that the child starts from HEAD without uncommitted changes, queued or started', async () => {
    const root = gitProject();
    const { port } = manualPort();
    const svc = service(root, port);
    const first = await svc.delegate({ agent: 'builder', briefText: 'a' }, { wait: false });
    const queued = await svc.delegate({ agent: 'builder', briefText: 'b' }, { wait: false });
    for (const reply of [first, queued]) {
      expect(reply.notice).toMatch(/worktree/);
      expect(reply.notice).toMatch(/HEAD of the project root without its uncommitted changes/);
    }
    expect(queued.kind).toBe('queued');
    const shared = await svc.delegate({ agent: 'free', briefText: 'c' }, { wait: false });
    expect(shared.notice).toBeUndefined();
    await svc.shutdown(50);
  });

  it('AE7: discard refuses a running task, and a settled task with unmerged commits without force, and removes it with force', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const running = liveReply(await svc.delegate({ agent: 'builder', briefText: 'a', parentSessionId: 'A' }, { wait: false }));
    await until(() => started.length === 1);
    expect(await svc.discard({ taskId: running.taskId })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/still running/) });
    started[0]!.settle();
    await svc.waitFor(running.taskId, 5000);

    const { taskId } = await settledBuilder(root, svc, started);
    const refused = await svc.discard({ taskId });
    expect(refused).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/1 commit.*force/) });
    const forced = await svc.discard({ taskId, force: true });
    expect(forced).toMatchObject({ kind: 'discarded' });
    expect(existsSync(path.join(root, '.agents', 'subzero', 'worktrees', taskId))).toBe(false);
    expect(git(root, 'branch', '--list', `subzero/${taskId}`)).toBe('');
    expect(svc.store.readTask(taskId)!.task!.workspace).toEqual({ kind: 'worktree', discarded: true });
  });

  it('AE8: a parent discards only the tasks of its conversation, needs force for an unmerged one, and a merged one needs none', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const loser = await settledBuilder(root, svc, started, 'loser.txt');
    const winner = await settledBuilder(root, svc, started, 'winner.txt');
    expect(await svc.discard({ taskId: loser.taskId, parentSessionId: 'B' })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/another conversation/) });
    expect(await svc.discard({ taskId: loser.taskId, parentSessionId: 'A' })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/force/) });

    git(root, 'merge', '-q', '--ff-only', `subzero/${winner.taskId}`);
    expect(await svc.discard({ taskId: winner.taskId, parentSessionId: 'A' })).toMatchObject({ kind: 'discarded' });
    expect(await svc.discard({ taskId: loser.taskId, parentSessionId: 'A', force: true })).toMatchObject({ kind: 'discarded' });
    // The command line names no conversation and reaches any task, even a second discard.
    expect(await svc.discard({ taskId: loser.taskId })).toMatchObject({ kind: 'discarded' });
  });

  it('refuses to discard a task with no worktree or no record', async () => {
    const root = gitProject();
    const { port, started } = manualPort();
    const svc = service(root, port);
    const shared = liveReply(await svc.delegate({ agent: 'free', briefText: 'a', parentSessionId: 'A' }, { wait: false }));
    await until(() => started.length === 1);
    started[0]!.settle();
    await svc.waitFor(shared.taskId, 5000);
    expect(await svc.discard({ taskId: shared.taskId })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/no worktree/) });
    expect(await svc.discard({ taskId: 'sz-nosuch' })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/no such task/) });
  });

  it('AE6 and AE12: a continue after the worktree was removed or its directory deleted creates it again, and a discarded task takes no more turns', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const quiet = await settledBuilder(root, svc, started, '');
    expect(existsSync(path.join(root, '.agents', 'subzero', 'worktrees', quiet.taskId))).toBe(false);
    expect(svc.store.readTask(quiet.taskId)!.task!.workspace).toMatchObject({ removed: true });
    const again = await svc.continue({ taskId: quiet.taskId, message: 'again', parentSessionId: 'A' }, { wait: false });
    expect(again).toMatchObject({ kind: 'new_turn' });
    await until(() => started.length === 2);
    expect(existsSync(started[1]!.request.workingDirectory!)).toBe(true);
    started[1]!.settle();
    await svc.waitFor(quiet.taskId, 5000);

    const busy = await settledBuilder(root, svc, started, 'work.txt');
    const dir = path.join(root, '.agents', 'subzero', 'worktrees', busy.taskId);
    rmSync(dir, { recursive: true, force: true });
    const reply = await svc.continue({ taskId: busy.taskId, message: 'more', parentSessionId: 'A' }, { wait: false });
    expect(reply).toMatchObject({ kind: 'new_turn' });
    await until(() => started.length === 4);
    expect(existsSync(path.join(dir, 'work.txt'))).toBe(true);
    started[3]!.settle();
    await svc.waitFor(busy.taskId, 5000);

    await svc.discard({ taskId: busy.taskId, force: true });
    expect(await svc.continue({ taskId: busy.taskId, message: 'no', parentSessionId: 'A' }, { wait: false })).toMatchObject({
      kind: 'not_delivered',
      reason: expect.stringMatching(/discarded/),
    });
  });

  it('R12: a listing shows the path and branch while the worktree exists, and says when its directory is missing, removed or discarded', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const busy = await settledBuilder(root, svc, started, 'work.txt');
    const quiet = await settledBuilder(root, svc, started, '');
    const row = async (taskId: string) => (await svc.list('A')).find((t) => t.taskId === taskId)!;
    const dir = path.join(root, '.agents', 'subzero', 'worktrees', busy.taskId);
    expect((await row(busy.taskId)).workspace).toBe(`worktree ${dir} (task branch subzero/${busy.taskId})`);
    expect((await row(quiet.taskId)).workspace).toMatch(/removed/);
    rmSync(dir, { recursive: true, force: true });
    expect((await row(busy.taskId)).workspace).toMatch(/directory is missing.*subzero\//);
    await svc.discard({ taskId: busy.taskId, force: true });
    expect((await row(busy.taskId)).workspace).toMatch(/discarded/);
  });

  it('R16: the settle notice of a worktree task names its branch, its commit and its path', async () => {
    const root = gitProject();
    const { port, started } = manualPort();
    const svc = service(root, port);
    const { taskId } = await settledBuilder(root, svc, started, 'work.txt');
    const notice = await svc.notice(taskId, 'completed', 'A', 'subzero_await');
    expect(notice).toContain(`branch subzero/${taskId} at commit ${git(root, 'rev-parse', `subzero/${taskId}`)}`);
    expect(notice).toContain(path.join(root, '.agents', 'subzero', 'worktrees', taskId));
  });

  it('a discard and a continue of one task never run at once: one wins and the other reports what it found', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const { taskId } = await settledBuilder(root, svc, started, 'work.txt');
    const [continued, discarded] = await Promise.all([
      svc.continue({ taskId, message: 'more', parentSessionId: 'A' }, { wait: false }),
      svc.discard({ taskId, force: true }),
    ]);
    const continuedWon = continued.kind === 'new_turn';
    const discardedWon = discarded.kind === 'discarded';
    expect(continuedWon).not.toBe(discardedWon);
    if (continuedWon) expect(discarded).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/still running/) });
    else expect(continued).toMatchObject({ kind: 'not_delivered', reason: expect.stringMatching(/discarded/) });
    await svc.shutdown(50);
  });

  it('a discard that finds another process claimed a turn after its first read removes nothing and clears its marker', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const { taskId } = await settledBuilder(root, svc, started, 'work.txt');
    const dir = path.join(root, '.agents', 'subzero', 'worktrees', taskId);
    const elsewhere = new TaskStore(root, { warn: () => {}, owner: { pid: 4242, startTime: 'other' } });
    const mark = svc.store.markDiscarding.bind(svc.store);
    // The other process claims the next turn between the first read of the discard and its marker.
    svc.store.markDiscarding = (id) => {
      const held = mark(id);
      expect(elsewhere.claimTurn(id, 2, { message: 'from elsewhere', enqueuedAt: new Date().toISOString() })).toBe(true);
      return held;
    };
    expect(await svc.discard({ taskId, force: true })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/continued in another process/) });
    expect(existsSync(dir)).toBe(true);
    expect(git(root, 'branch', '--list', `subzero/${taskId}`)).not.toBe('');
    expect(svc.store.isDiscarding(taskId)).toBe(false);
    expect(svc.store.readTask(taskId)!.task!.workspace?.discarded).toBeUndefined();
  });

  it('a continuation that claims its turn while another process discards cancels it and starts no child', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const { taskId } = await settledBuilder(root, svc, started, 'work.txt');
    const dir = path.join(root, '.agents', 'subzero', 'worktrees', taskId);
    // Another live process is in the middle of a discard: its marker is written and its Git calls have not finished.
    svc.store.markDiscarding(taskId);
    const refused = await svc.continue({ taskId, message: 'more', parentSessionId: 'A' }, { wait: false });
    expect(refused).toMatchObject({ kind: 'not_delivered', reason: expect.stringMatching(/being discarded in another process/) });
    expect(started).toHaveLength(1);
    expect(existsSync(dir)).toBe(true);
    // Its turn was claimed, then cancelled, so the record holds no turn that is still running.
    expect(svc.store.readTask(taskId)!.status).not.toBe('running');
    svc.store.clearDiscarding(taskId);
    await svc.shutdown(50);
  });

  it('a marker of a dead process is stale and keeps no continuation out', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const { taskId } = await settledBuilder(root, svc, started, 'work.txt');
    new TaskStore(root, { warn: () => {}, owner: { pid: 999_999, startTime: 'then' } }).markDiscarding(taskId);
    expect(svc.store.isDiscarding(taskId)).toBe(false);
    expect(await svc.continue({ taskId, message: 'more', parentSessionId: 'A' }, { wait: false })).toMatchObject({ kind: 'new_turn' });
    await svc.shutdown(50);
  });

  it('a discard held by another live process refuses a second one, and the first one finishing is the only way the marker clears', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const probe = { startTime: (pid: number) => (pid === process.pid ? 'now' : pid === 4242 ? 'other' : null) };
    const svc = new DelegationService({
      env: { SUBZERO_PROJECT_DIR: root },
      warn: () => {},
      kernel: kernelWithPort(port),
      store: { probe, owner: { pid: process.pid, startTime: 'now' } },
    });
    const { taskId } = await settledBuilder(root, svc, started, 'work.txt');
    const dir = path.join(root, '.agents', 'subzero', 'worktrees', taskId);
    const first = new TaskStore(root, { warn: () => {}, probe, owner: { pid: 4242, startTime: 'other' } });
    const second = new TaskStore(root, { warn: () => {}, probe, owner: { pid: process.pid, startTime: 'now' } });
    expect(first.markDiscarding(taskId)).toBe(true);
    // The second discard does not get the marker, and its end cannot clear the first one's.
    expect(second.markDiscarding(taskId)).toBe(false);
    second.clearDiscarding(taskId);
    expect(second.isDiscarding(taskId)).toBe(true);
    expect(await svc.discard({ taskId, force: true })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/already being discarded/) });
    expect(existsSync(dir)).toBe(true);
    first.clearDiscarding(taskId);
    expect(second.isDiscarding(taskId)).toBe(false);
    expect(second.markDiscarding(taskId)).toBe(true);
    second.clearDiscarding(taskId);
  });

  it('a stale marker of a dead process is taken over by the next discard', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const { taskId } = await settledBuilder(root, svc, started, 'work.txt');
    new TaskStore(root, { warn: () => {}, owner: { pid: 999_999, startTime: 'then' } }).markDiscarding(taskId);
    expect(await svc.discard({ taskId, force: true })).toMatchObject({ kind: 'discarded' });
    expect(svc.store.isDiscarding(taskId)).toBe(false);
  });

  it('an attach of a worktree task whose directory is gone refuses and names the path', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const { taskId, run } = await settledBuilder(root, svc, started, 'work.txt');
    expect(run.request.workingDirectory).toBeDefined();
    const dir = path.join(root, '.agents', 'subzero', 'worktrees', taskId);
    rmSync(dir, { recursive: true, force: true });
    const reply = await svc.attachCommand(taskId);
    expect(reply).toMatchObject({ kind: 'error' });
    expect((reply as { message: string }).message).toContain(dir);
  });
});

/** The message of the refusal a delegate call with a base ends with, or fails the test when it is not one. */
async function refusal(svc: DelegationService, base: string, extra: Partial<Parameters<DelegationService['delegate']>[0]> = {}): Promise<string> {
  try {
    await svc.delegate({ agent: 'builder', tier: 'cloud', briefText: 'next', base, ...extra }, { wait: false });
  } catch (err) {
    expect(err).toBeInstanceOf(BaseRefusedError);
    return (err as Error).message;
  }
  throw new Error(`expected base ${JSON.stringify(base)} to be refused`);
}

const wtDir = (root: string, taskId: string) => path.join(root, '.agents', 'subzero', 'worktrees', taskId);

describe('DelegationService base', () => {
  it('AE1: a task id as the base starts the child on that work, and the brief, the record and the notice say where', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const base = await settledBuilder(root, svc, started, 'first.txt');
    const tip = git(root, 'rev-parse', `subzero/${base.taskId}`);
    const reply = liveReply(await svc.delegate({ agent: 'builder', tier: 'cloud', briefText: 'next', replyBudgetChars: 2000, base: base.taskId }, { wait: false }));
    await until(() => started.length === 2);
    const line = `Workspace starts from subzero/${base.taskId} at commit ${tip.slice(0, 7)}`;
    const record = svc.store.readTask(reply.taskId)!;
    expect(record.task!.brief.endsWith(`\n\n## Workspace\n\n${line}`)).toBe(true);
    expect(record.task!.brief).toMatch(/## Reply size[\s\S]*## Workspace/);
    expect(record.task!.workspace).toMatchObject({ kind: 'worktree', startCommit: tip, base: { ref: `subzero/${base.taskId}`, commit: tip } });
    expect(started[1]!.request.brief.endsWith(line)).toBe(true);
    expect((reply as { notice?: string }).notice).toBe(
      `workspace: worktree; the child starts from subzero/${base.taskId} at commit ${tip.slice(0, 7)}, not from the HEAD of the project root`,
    );
    expect(existsSync(path.join(started[1]!.request.workingDirectory!, 'first.txt'))).toBe(true);
    await svc.shutdown(50);
  });

  it('AE1: the same with the task branch as the base, a plain branch, a tag and a commit id; a commit id reads without a ref', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const base = await settledBuilder(root, svc, started, 'first.txt', 'other-session');
    const head = git(root, 'rev-parse', 'HEAD');
    git(root, 'branch', 'feature/x');
    git(root, 'tag', 'v1');
    for (const value of [`subzero/${base.taskId}`, 'feature/x', 'v1', head, 'main']) {
      const reply = await svc.delegate({ agent: 'builder', tier: 'cloud', briefText: 'n', base: value, parentSessionId: 'B' }, { wait: false });
      expect(reply.kind).not.toBe('result');
    }
    const byCommit = await svc.delegate({ agent: 'builder', tier: 'cloud', briefText: 'n', base: head }, { wait: false });
    expect(byCommit.notice).toBe(`workspace: worktree; the child starts from commit ${head.slice(0, 7)}, not from the HEAD of the project root`);
    const brief = svc.store.readTask((byCommit as { taskId: string }).taskId)!.task!.brief;
    expect(brief.endsWith(`## Workspace\n\nWorkspace starts from commit ${head.slice(0, 7)}`)).toBe(true);
    await svc.shutdown(50);
  });

  it('AE2: a base with an explicit shared workspace is refused and makes no task; a shared-default agent runs in a worktree and says so', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    expect(await refusal(svc, 'main', { workspace: 'shared' })).toBe('base needs a worktree, but the workspace is shared; omit base or use a worktree');
    expect(svc.store.list()).toEqual([]);
    const reply = await svc.delegate({ agent: 'free', briefText: 'c', base: 'main' }, { wait: false });
    expect(reply.notice).toMatch(/^base needs a worktree, so this task runs in one; workspace: worktree; the child starts from main at commit [0-9a-f]{7}, not from the HEAD of the project root$/);
    await until(() => started.length === 1);
    expect(svc.store.readTask((reply as { taskId: string }).taskId)!.task!.workspace?.kind).toBe('worktree');
    await svc.shutdown(50);
  });

  it('AE3: a task that waits in the queue starts from the commit the base had when the call was made', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    git(root, 'branch', 'feature/x');
    const old = git(root, 'rev-parse', 'feature/x');
    const first = liveReply(await svc.delegate({ agent: 'builder', briefText: 'hold the slot' }, { wait: false }));
    await until(() => started.length === 1);
    const queued = await svc.delegate({ agent: 'builder', briefText: 'queued', base: 'feature/x' }, { wait: false });
    expect(queued.kind).toBe('queued');
    git(root, 'checkout', '-q', 'feature/x');
    writeFileSync(path.join(root, 'later.txt'), 'later\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'later');
    git(root, 'checkout', '-q', 'main');
    expect(git(root, 'rev-parse', 'feature/x')).not.toBe(old);
    started[0]!.settle();
    await svc.waitFor(first.taskId, 5000);
    await until(() => started.length === 2);
    const taskId = (queued as { taskId: string }).taskId;
    expect(svc.store.readTask(taskId)!.task!.workspace).toMatchObject({ startCommit: old, base: { ref: 'feature/x', commit: old } });
    expect(git(started[1]!.request.workingDirectory!, 'rev-parse', 'HEAD')).toBe(old);
    expect(existsSync(path.join(started[1]!.request.workingDirectory!, 'later.txt'))).toBe(false);
    await svc.shutdown(50);
  });

  it('AE4: a running, a queued and a continued task are refused as a base by id and by branch; main and a raw commit id are not', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const running = liveReply(await svc.delegate({ agent: 'builder', briefText: 'a', parentSessionId: 'A' }, { wait: false }));
    await until(() => started.length === 1);
    const queued = liveReply(await svc.delegate({ agent: 'builder', briefText: 'b', parentSessionId: 'A' }, { wait: false }));
    for (const id of [running.taskId, queued.taskId]) {
      for (const value of [id, `subzero/${id}`]) {
        expect(await refusal(svc, value)).toBe(`base names task ${id}, which has not finished (it is queued or running); wait for it to end, then try again`);
      }
    }
    const tip = git(root, 'rev-parse', `subzero/${running.taskId}`);
    expect(tip).toBe(git(root, 'rev-parse', 'main'));
    const ok = await svc.delegate({ agent: 'builder', tier: 'cloud', briefText: 'c', base: 'main' }, { wait: false });
    expect(ok.kind).not.toBe('result');
    const byCommit = await svc.delegate({ agent: 'builder', tier: 'cloud', briefText: 'd', base: tip }, { wait: false });
    expect(byCommit.kind).not.toBe('result');
    await svc.shutdown(50);

    const again = gitProject();
    const second = manualPort({ resume: true });
    const svc2 = service(again, second.port);
    const settled = await settledBuilder(again, svc2, second.started, 'x.txt');
    await svc2.continue({ taskId: settled.taskId, message: 'more', parentSessionId: 'A' }, { wait: false });
    await until(() => second.started.length === 2);
    expect(await refusal(svc2, settled.taskId)).toMatch(/has not finished/);
    expect(await refusal(svc2, `subzero/${settled.taskId}`)).toMatch(/has not finished/);
    await svc2.shutdown(50);
  });

  it('AE5: a base whose last result carries a capture note, one ended by a forced cancel and an abandoned one are refused with the advice', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true, lateCancel: true });
    const svc = service(root, port);
    const advice = (id: string) => `base names task ${id}, whose work was not fully recorded; continue that task to finish it, or discard it`;

    const reply = liveReply(await svc.delegate({ agent: 'builder', tier: 'cloud', briefText: 'note', parentSessionId: 'A' }, { wait: false }));
    await until(() => started.length === 1);
    writeFileSync(path.join(started[0]!.request.workingDirectory!, 'x.txt'), 'x\n');
    git(started[0]!.request.workingDirectory!, 'checkout', '--detach', '-q');
    started[0]!.settle();
    await svc.waitFor(reply.taskId, 5000);
    expect(svc.store.readResult(reply.taskId)!.workspace!.note).toBeDefined();
    expect(await refusal(svc, reply.taskId)).toBe(advice(reply.taskId));
    expect(await refusal(svc, `subzero/${reply.taskId}`)).toBe(advice(reply.taskId));

    const dead = 'sz-abcdef';
    new TaskStore(root, { owner: { pid: 999_999, startTime: 'then' } }).createTaskRecord({
      taskId: dead,
      agent: { name: 'builder' } as never,
      brief: 'b',
      workspace: { kind: 'worktree', path: wtDir(root, dead), branch: `subzero/${dead}`, startCommit: git(root, 'rev-parse', 'HEAD') },
      createdAt: new Date().toISOString(),
    });
    expect(await refusal(svc, dead)).toBe(advice(dead));

    const hung = liveReply(await svc.delegate({ agent: 'builder', tier: 'cloud', briefText: 'forced', parentSessionId: 'A' }, { wait: false }));
    await until(() => started.length === 2);
    expect(await svc.shutdown(20)).toBe(false);
    expect(svc.store.readResult(hung.taskId)!.workspace).toBeUndefined();
    expect(await refusal(svc, hung.taskId)).toBe(advice(hung.taskId));
  });

  it('AE6: each refusal that is not about a running or incomplete task has a message of its own, and none repeats a value that is not a task id', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const quiet = await settledBuilder(root, svc, started, '');
    expect(await refusal(svc, quiet.taskId)).toBe(`base names task ${quiet.taskId}, which made no changes, so it has no branch; omit base`);
    const shared = liveReply(await svc.delegate({ agent: 'free', briefText: 'a', parentSessionId: 'A' }, { wait: false }));
    await until(() => started.length === 2);
    started[1]!.settle();
    await svc.waitFor(shared.taskId, 5000);
    expect(await refusal(svc, shared.taskId)).toBe(`base names task ${shared.taskId}, which has no worktree and so no branch`);
    const busy = await settledBuilder(root, svc, started, 'w.txt');
    await svc.discard({ taskId: busy.taskId, force: true });
    expect(await refusal(svc, busy.taskId)).toBe(`base names task ${busy.taskId}, whose worktree was discarded`);
    expect(await refusal(svc, 'sz-zzzzzz')).toBe('base names task sz-zzzzzz, which does not exist');
    const gone = await settledBuilder(root, svc, started, 'g.txt');
    git(root, 'worktree', 'remove', '--force', wtDir(root, gone.taskId));
    git(root, 'branch', '-D', `subzero/${gone.taskId}`);
    expect(await refusal(svc, gone.taskId)).toBe(`base names task ${gone.taskId}, whose branch is gone`);

    for (const garbled of ['no-such-branch', 'sz-AAAAAA', '-x', '--output=/tmp/leak', 'a\nb', '', 'x'.repeat(300), 'subzero/sz-zzzzzz']) {
      const message = await refusal(svc, garbled);
      expect(message).toBe('base names no commit in this project');
      if (garbled !== '') expect(message).not.toContain(garbled);
    }
    expect(svc.store.list().some((row) => row.status === 'running')).toBe(false);
  });

  it('a task that was cancelled before it started, with no worktree made, is refused as having made no changes', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const holder = liveReply(await svc.delegate({ agent: 'builder', briefText: 'a', parentSessionId: 'A' }, { wait: false }));
    await until(() => started.length === 1);
    const queued = liveReply(await svc.delegate({ agent: 'builder', briefText: 'b', parentSessionId: 'A' }, { wait: false }));
    await svc.cancel(queued.taskId);
    await svc.waitFor(queued.taskId, 5000);
    expect(await refusal(svc, queued.taskId)).toBe(`base names task ${queued.taskId}, which made no changes, so it has no branch; omit base`);
    started[0]!.settle();
    await svc.waitFor(holder.taskId, 5000);
  });

  it('a subzero branch of a task that is not in this store is accepted like any other branch', async () => {
    const root = gitProject();
    const { port } = manualPort({ resume: true });
    const svc = service(root, port);
    git(root, 'branch', 'subzero/sz-qqqqqq', 'main');
    const reply = await svc.delegate({ agent: 'builder', tier: 'cloud', briefText: 'n', base: 'subzero/sz-qqqqqq' }, { wait: false });
    expect(reply.kind).not.toBe('result');
    await svc.shutdown(50);
  });

  it('a base in a project root that is not a git repository fails with the workspace error and makes no task', async () => {
    const root = makeProject(YAML);
    const { port } = manualPort({ resume: true });
    const svc = service(root, port);
    await expect(svc.delegate({ agent: 'builder', tier: 'cloud', briefText: 'n', base: 'main' }, { wait: false })).rejects.toBeInstanceOf(WorkspaceError);
    expect(svc.store.list()).toEqual([]);
  });

  it('AE7: a stacked task that changed nothing is continued after its worktree was removed and starts at the base commit, not at main', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const base = await settledBuilder(root, svc, started, 'first.txt');
    const tip = git(root, 'rev-parse', `subzero/${base.taskId}`);
    const stacked = liveReply(await svc.delegate({ agent: 'builder', tier: 'cloud', briefText: 'n', base: base.taskId, parentSessionId: 'A' }, { wait: false }));
    await until(() => started.length === 2);
    started[1]!.emit({ kind: 'prompt_sent' });
    started[1]!.settle();
    await svc.waitFor(stacked.taskId, 5000);
    expect(svc.store.readTask(stacked.taskId)!.task!.workspace).toMatchObject({ removed: true, base: { commit: tip } });
    expect(existsSync(wtDir(root, stacked.taskId))).toBe(false);
    expect(git(root, 'branch', '--list', `subzero/${base.taskId}`)).not.toBe('');
    git(root, 'commit', '-q', '--allow-empty', '-m', 'main moves');
    await svc.continue({ taskId: stacked.taskId, message: 'again', parentSessionId: 'A' }, { wait: false });
    await until(() => started.length === 3);
    expect(git(started[2]!.request.workingDirectory!, 'rev-parse', 'HEAD')).toBe(tip);
    await svc.shutdown(50);
  });

  it('AE9: a stacked task with 2 new and 3 inherited commits is refused by discard with both counts, and force still removes it', async () => {
    const root = gitProject();
    const { port, started } = manualPort({ resume: true });
    const svc = service(root, port);
    const base = await settledBuilder(root, svc, started, 'first.txt');
    const baseWt = wtDir(root, base.taskId);
    for (const name of ['i2', 'i3']) {
      writeFileSync(path.join(baseWt, `${name}.txt`), name);
      git(baseWt, 'add', '-A');
      git(baseWt, 'commit', '-q', '-m', name);
    }
    const stacked = liveReply(await svc.delegate({ agent: 'builder', tier: 'cloud', briefText: 'n', base: base.taskId, parentSessionId: 'A' }, { wait: false }));
    await until(() => started.length === 2);
    const wt = started[1]!.request.workingDirectory!;
    for (const name of ['n1', 'n2']) {
      writeFileSync(path.join(wt, `${name}.txt`), name);
      git(wt, 'add', '-A');
      git(wt, 'commit', '-q', '-m', name);
    }
    started[1]!.emit({ kind: 'prompt_sent' });
    started[1]!.settle();
    await svc.waitFor(stacked.taskId, 5000);
    const refused = await svc.discard({ taskId: stacked.taskId });
    expect(refused).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/holds 5 commits.*2 new since its start and 3 inherited from its base.*force/) });
    expect(await svc.discard({ taskId: stacked.taskId, force: true })).toMatchObject({ kind: 'discarded' });
    expect(svc.store.readTask(stacked.taskId)!.task!.workspace).toEqual({ kind: 'worktree', discarded: true });
  });
});
