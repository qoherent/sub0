import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChildPort } from '../../src/core/types.js';
import { DelegationService, type DelegateReply } from '../../src/service/delegation-service.js';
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
