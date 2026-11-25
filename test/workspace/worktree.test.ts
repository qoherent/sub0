import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WorkspaceError, Worktrees } from '../../src/workspace/worktree.js';
import { git, makeBareRepo, makeEmptyRepo, makeLinkedRoot, makeNonRepo, makeRepo, makeSubfolderRepo, type TestRepo } from './helpers.js';

const A = 'sz-aaaaaa';
const B = 'sz-bbbbbb';

function worktreesOf(repo: TestRepo): Worktrees {
  return new Worktrees({ projectRoot: repo.root, storeFolder: repo.store, retryDelayMs: 1 });
}

/** Fills the index of a worktree with garbage, so that git cannot read the status of it. */
function corruptIndex(wt: string): void {
  writeFileSync(path.join(git(wt, 'rev-parse', '--absolute-git-dir'), 'index'), 'not an index\n');
}

function branchExists(repo: TestRepo, taskId: string): boolean {
  return git(repo.repo, 'branch', '--list', `subzero/${taskId}`) !== '';
}

/** Runs prepare and rejects with the error it throws, so a test can read its message. */
async function failure(promise: Promise<unknown>): Promise<WorkspaceError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(WorkspaceError);
    return err as WorkspaceError;
  }
  throw new Error('expected a WorkspaceError');
}

describe('Worktrees prepare', () => {
  it('AE2: two tasks get two worktrees on their own branches, and an edit in one is seen in neither the other nor the root', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const one = await ws.prepare(A);
    const two = await ws.prepare(B);
    expect(one.path).toBe(path.join(repo.store, 'worktrees', A));
    expect(one.branch).toBe(`subzero/${A}`);
    expect(one.startCommit).toBe(git(repo.repo, 'rev-parse', 'HEAD'));
    expect(two.startCommit).toBe(one.startCommit);
    writeFileSync(path.join(one.workingDirectory, 'src', 'app.ts'), 'export const a = 2;\n');
    expect(readFileSync(path.join(two.workingDirectory, 'src', 'app.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(readFileSync(path.join(repo.repo, 'src', 'app.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(git(repo.repo, 'status', '--porcelain')).toBe('');
  });

  it('AE3: a dirty root starts the child from HEAD without the edit and reports it', async () => {
    const repo = makeRepo();
    writeFileSync(path.join(repo.repo, 'src', 'app.ts'), 'export const a = 99;\n');
    const prepared = await worktreesOf(repo).prepare(A);
    expect(prepared.dirtyRoot).toBe(true);
    expect(readFileSync(path.join(prepared.workingDirectory, 'src', 'app.ts'), 'utf8')).toBe('export const a = 1;\n');
    const clean = await worktreesOf(makeRepo()).prepare(A);
    expect(clean.dirtyRoot).toBe(false);
  });

  it('AE4: a folder that is not in a repository, a bare repository and a repository with no commits each fail with their reason and leave nothing', async () => {
    const plain = makeNonRepo();
    expect((await failure(worktreesOf(plain).prepare(A))).message).toMatch(/not inside a git repository/);
    expect(existsSync(path.join(plain.store, 'worktrees', A))).toBe(false);

    const bare = makeBareRepo();
    const bareTest: TestRepo = { root: bare, repo: bare, store: path.join(bare, 'store') };
    expect((await failure(worktreesOf(bareTest).prepare(A))).message).toMatch(/bare repository/);

    const empty = makeEmptyRepo();
    expect((await failure(worktreesOf(empty).prepare(A))).message).toMatch(/no commits yet/);
    expect(branchExists(empty, A)).toBe(false);
    expect(existsSync(path.join(empty.store, 'worktrees', A))).toBe(false);
  });

  it('AE11: a project root inside the repository gives the same folder inside the worktree', async () => {
    const repo = makeSubfolderRepo();
    const prepared = await worktreesOf(repo).prepare(A);
    expect(prepared.workingDirectory).toBe(path.join(prepared.path, 'pkg', 'web'));
    expect(existsSync(path.join(prepared.workingDirectory, 'index.ts'))).toBe(true);
  });

  it('a project root that is a linked worktree bases the new worktree on that checkout, and a detached HEAD works', async () => {
    const linked = makeLinkedRoot();
    const prepared = await worktreesOf(linked).prepare(A);
    expect(prepared.startCommit).toBe(git(linked.root, 'rev-parse', 'HEAD'));

    const repo = makeRepo();
    git(repo.repo, 'checkout', '-q', '--detach');
    const detached = await worktreesOf(repo).prepare(B);
    expect(detached.startCommit).toBe(git(repo.repo, 'rev-parse', 'HEAD'));
  });

  it('a post-checkout hook that always fails does not stop the worktree from being created', async () => {
    const repo = makeRepo();
    const hook = path.join(repo.repo, '.git', 'hooks', 'post-checkout');
    writeFileSync(hook, '#!/bin/sh\nexit 1\n');
    chmodSync(hook, 0o755);
    const prepared = await worktreesOf(repo).prepare(A);
    expect(existsSync(path.join(prepared.path, 'src', 'app.ts'))).toBe(true);
  });

  it('a creation that fails for any reason leaves no worktree and no branch, and a held ref lock is retried and then reported as retryable', async () => {
    const repo = makeRepo();
    const refs = path.join(repo.repo, '.git', 'refs', 'heads', 'subzero');
    mkdirSync(refs, { recursive: true });
    writeFileSync(path.join(refs, `${A}.lock`), '');
    const error = await failure(worktreesOf(repo).prepare(A));
    expect(error.retryable).toBe(true);
    expect(error.message).toMatch(/try again/);
    expect(existsSync(path.join(repo.store, 'worktrees', A))).toBe(false);
    expect(git(repo.repo, 'worktree', 'list', '--porcelain')).not.toMatch(/worktrees/);
  });

  it('git settings in the caller environment do not redirect any call', async () => {
    const repo = makeRepo();
    const other = makeRepo();
    const saved = { dir: process.env.GIT_DIR, tree: process.env.GIT_WORK_TREE };
    process.env.GIT_DIR = path.join(other.repo, '.git');
    process.env.GIT_WORK_TREE = other.repo;
    try {
      const prepared = await worktreesOf(repo).prepare(A);
      expect(prepared.path.startsWith(repo.store)).toBe(true);
    } finally {
      if (saved.dir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved.dir;
      if (saved.tree === undefined) delete process.env.GIT_WORK_TREE;
      else process.env.GIT_WORK_TREE = saved.tree;
    }
    expect(branchExists(other, A)).toBe(false);
  });

  it('AE9 and AE12: a worktree still locked after a crash is reused, and with its directory deleted it is unlocked, pruned and added again on its branch', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const first = await ws.prepare(A);
    writeFileSync(path.join(first.workingDirectory, 'src', 'app.ts'), 'export const a = 7;\n');
    git(first.path, 'add', '-A');
    git(first.path, 'commit', '-q', '-m', 'work');
    const committed = git(first.path, 'rev-parse', 'HEAD');

    const again = await ws.prepare(A, { startCommit: first.startCommit });
    expect(again.path).toBe(first.path);
    expect(again.startCommit).toBe(first.startCommit);

    rmSync(first.path, { recursive: true, force: true });
    const recreated = await ws.prepare(A, { startCommit: first.startCommit });
    expect(recreated.startCommit).toBe(first.startCommit);
    expect(git(recreated.path, 'rev-parse', 'HEAD')).toBe(committed);
    expect(git(recreated.path, 'symbolic-ref', '--short', 'HEAD')).toBe(`subzero/${A}`);
  });

  it('with the directory and the branch both gone, prepare cuts a fresh worktree from the current HEAD', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const first = await ws.prepare(A);
    await ws.discard(A, { force: true });
    writeFileSync(path.join(repo.repo, 'src', 'other.ts'), 'x\n');
    git(repo.repo, 'add', '-A');
    git(repo.repo, 'commit', '-q', '-m', 'move head');
    const fresh = await ws.prepare(A);
    expect(fresh.startCommit).toBe(git(repo.repo, 'rev-parse', 'HEAD'));
    expect(fresh.startCommit).not.toBe(first.startCommit);
  });

  it('several prepares at once for different tasks all succeed, retrying a lock they hold for one another', async () => {
    const repo = makeRepo();
    const ws = new Worktrees({ projectRoot: repo.root, storeFolder: repo.store });
    const ids = ['sz-cccccc', 'sz-dddddd', 'sz-eeeeee', 'sz-ffffff', 'sz-gggggg', 'sz-hhhhhh'];
    const prepared = await Promise.all(ids.map((id) => ws.prepare(id)));
    for (const one of prepared) expect(existsSync(one.path)).toBe(true);
    expect(git(repo.repo, 'worktree', 'list', '--porcelain').split('\n\n').length).toBe(ids.length + 1);
  });

  it('a creation that fails on a directory git does not list leaves that directory and its files, and no branch', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const dir = ws.pathOf(A);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'keep.txt'), 'mine\n');
    const error = await failure(ws.prepare(A));
    expect(error.message).toMatch(/could not create the worktree/);
    expect(existsSync(path.join(dir, 'keep.txt'))).toBe(true);
    expect(branchExists(repo, A)).toBe(false);
  });

  it('an aborted preparation removes what it made and rejects', async () => {
    const repo = makeRepo();
    const controller = new AbortController();
    controller.abort();
    await expect(worktreesOf(repo).prepare(A, { signal: controller.signal })).rejects.toThrow(/cancelled/);
    expect(existsSync(path.join(repo.store, 'worktrees', A))).toBe(false);
    expect(branchExists(repo, A)).toBe(false);
  });
});

describe('Worktrees capture', () => {
  it('AE2 and AE5: commits an edit and an untracked file as subzero, and a second capture adds a second commit to the same branch', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    writeFileSync(path.join(prepared.workingDirectory, 'src', 'app.ts'), 'export const a = 2;\n');
    writeFileSync(path.join(prepared.workingDirectory, 'src', 'new.ts'), 'export {};\n');
    const first = await ws.capture(A, prepared.startCommit);
    expect(first.changed).toBe(true);
    expect(first.removed).toBe(false);
    expect(first.commit).toBe(git(repo.repo, 'rev-parse', `subzero/${A}`));
    expect(git(repo.repo, 'log', '-1', '--format=%an', `subzero/${A}`)).toBe('subzero');
    expect(git(repo.repo, 'show', '--stat', '--format=', `subzero/${A}`)).toMatch(/new\.ts/);
    expect(git(repo.repo, 'show', `subzero/${A}:src/app.ts`)).toBe('export const a = 2;');
    expect(git(repo.repo, 'status', '--porcelain')).toBe('');

    await ws.prepare(A, { startCommit: prepared.startCommit });
    writeFileSync(path.join(prepared.workingDirectory, 'src', 'app.ts'), 'export const a = 3;\n');
    const second = await ws.capture(A, prepared.startCommit);
    expect(second.commit).not.toBe(first.commit);
    expect(git(repo.repo, 'rev-list', '--count', `${prepared.startCommit}..subzero/${A}`)).toBe('2');
  });

  it('ignores a repository hook that always fails and a signing setting that cannot work', async () => {
    const repo = makeRepo();
    for (const name of ['pre-commit', 'post-commit', 'commit-msg']) {
      const hook = path.join(repo.repo, '.git', 'hooks', name);
      writeFileSync(hook, '#!/bin/sh\nexit 1\n');
      chmodSync(hook, 0o755);
    }
    git(repo.repo, 'config', 'commit.gpgsign', 'true');
    git(repo.repo, 'config', 'gpg.program', '/usr/bin/false');
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    writeFileSync(path.join(prepared.workingDirectory, 'src', 'app.ts'), 'export const a = 5;\n');
    const captured = await ws.capture(A, prepared.startCommit);
    expect(captured.changed).toBe(true);
    expect(captured.note).toBeUndefined();
    expect(git(repo.repo, 'rev-parse', `subzero/${A}`)).toBe(captured.commit);
  });

  it('AE10: a worktree switched to another branch commits nothing and names that branch', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    git(prepared.path, 'checkout', '-q', '-b', 'elsewhere');
    writeFileSync(path.join(prepared.workingDirectory, 'src', 'app.ts'), 'export const a = 8;\n');
    const captured = await ws.capture(A, prepared.startCommit);
    expect(captured.commit).toBeUndefined();
    expect(captured.changed).toBe(true);
    expect(captured.removed).toBe(false);
    expect(captured.note).toMatch(/elsewhere/);
    expect(git(prepared.path, 'status', '--porcelain')).toMatch(/app\.ts/);
  });

  it('a commit that fails on a held index lock keeps the worktree and says so', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    writeFileSync(path.join(prepared.workingDirectory, 'src', 'app.ts'), 'export const a = 4;\n');
    const gitDir = git(prepared.path, 'rev-parse', '--absolute-git-dir');
    writeFileSync(path.join(gitDir, 'index.lock'), '');
    const captured = await ws.capture(A, prepared.startCommit);
    expect(captured.commit).toBeUndefined();
    expect(captured.changed).toBe(true);
    expect(captured.removed).toBe(false);
    expect(captured.note).toMatch(/could not commit/);
    expect(existsSync(prepared.path)).toBe(true);
  });

  it('a worktree whose status cannot be read is kept with its branch and says so', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    corruptIndex(prepared.path);
    const captured = await ws.capture(A, prepared.startCommit);
    expect(captured.changed).toBe(true);
    expect(captured.removed).toBe(false);
    expect(captured.commit).toBeUndefined();
    expect(captured.note).toMatch(/could not read the status/);
    expect(existsSync(prepared.path)).toBe(true);
    expect(branchExists(repo, A)).toBe(true);
  });

  it('AE6: a worktree with no changes is removed with its branch, and one the child committed itself with a clean tree is kept', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const quiet = await ws.prepare(A);
    const none = await ws.capture(A, quiet.startCommit);
    expect(none).toMatchObject({ changed: false, removed: true });
    expect(existsSync(quiet.path)).toBe(false);
    expect(branchExists(repo, A)).toBe(false);

    const busy = await ws.prepare(B);
    writeFileSync(path.join(busy.workingDirectory, 'src', 'app.ts'), 'export const a = 6;\n');
    git(busy.path, 'add', '-A');
    git(busy.path, 'commit', '-q', '-m', 'by the child');
    const kept = await ws.capture(B, busy.startCommit);
    expect(kept.changed).toBe(true);
    expect(kept.removed).toBe(false);
    expect(kept.commit).toBe(git(repo.repo, 'rev-parse', `subzero/${B}`));
    expect(existsSync(busy.path)).toBe(true);
  });

  it('a second turn that edits nothing keeps the worktree and branch that the first turn committed to', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    writeFileSync(path.join(prepared.workingDirectory, 'src', 'app.ts'), 'export const a = 2;\n');
    await ws.capture(A, prepared.startCommit);
    const again = await ws.prepare(A, { startCommit: prepared.startCommit });
    expect(again.startCommit).toBe(prepared.startCommit);
    const second = await ws.capture(A, again.startCommit);
    expect(second.changed).toBe(true);
    expect(second.removed).toBe(false);
    expect(branchExists(repo, A)).toBe(true);
  });

  it('reports a missing directory instead of throwing', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    rmSync(prepared.path, { recursive: true, force: true });
    const captured = await ws.capture(A, prepared.startCommit);
    expect(captured.commit).toBeUndefined();
    expect(captured.note).toMatch(/directory is missing/);
  });
});

describe('Worktrees discard', () => {
  it('AE7: refuses unmerged commits and a dirty tree without force, and removes both with it', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    writeFileSync(path.join(prepared.workingDirectory, 'src', 'app.ts'), 'export const a = 2;\n');
    await ws.capture(A, prepared.startCommit);
    const refused = await ws.discard(A);
    expect(refused.ok).toBe(false);
    expect(refused.refused).toMatch(/1 commit/);
    expect(refused.refused).toMatch(/force/);
    expect(existsSync(prepared.path)).toBe(true);

    writeFileSync(path.join(prepared.workingDirectory, 'src', 'app.ts'), 'export const a = 9;\n');
    const dirty = await ws.discard(A);
    expect(dirty.ok).toBe(false);
    expect(dirty.refused).toMatch(/uncommitted/);

    const forced = await ws.discard(A, { force: true });
    expect(forced.ok).toBe(true);
    expect(forced.steps.length).toBeGreaterThan(1);
    expect(forced.steps.join('\n')).toMatch(/lost 1 commit that the project root's HEAD does not reach \(the branch tip was [0-9a-f]{7}\)/);
    expect(forced.steps.join('\n')).toMatch(/lost the uncommitted changes of the worktree/);
    expect(existsSync(prepared.path)).toBe(false);
    expect(branchExists(repo, A)).toBe(false);
    expect(git(repo.repo, 'worktree', 'list', '--porcelain')).not.toMatch(/worktrees/);
  });

  it('AE8: succeeds without force once the project root HEAD reaches the branch, and a squash merge needs force', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const one = await ws.prepare(A);
    writeFileSync(path.join(one.workingDirectory, 'src', 'app.ts'), 'export const a = 2;\n');
    await ws.capture(A, one.startCommit);
    git(repo.repo, 'merge', '-q', '--ff-only', `subzero/${A}`);
    expect((await ws.discard(A)).ok).toBe(true);

    const two = await ws.prepare(B);
    writeFileSync(path.join(two.workingDirectory, 'src', 'extra.ts'), 'export {};\n');
    await ws.capture(B, two.startCommit);
    git(repo.repo, 'merge', '-q', '--squash', `subzero/${B}`);
    git(repo.repo, 'commit', '-q', '-m', 'squash');
    const squashed = await ws.discard(B);
    expect(squashed.ok).toBe(false);
    expect(squashed.refused).toMatch(/squash/);
    expect((await ws.discard(B, { force: true })).ok).toBe(true);
  });

  it('a forced discard of a clean merged branch names nothing as lost', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    writeFileSync(path.join(prepared.workingDirectory, 'src', 'app.ts'), 'export const a = 2;\n');
    await ws.capture(A, prepared.startCommit);
    git(repo.repo, 'merge', '-q', '--ff-only', `subzero/${A}`);
    const forced = await ws.discard(A, { force: true });
    expect(forced.ok).toBe(true);
    expect(forced.steps.join('\n')).not.toMatch(/lost/);
  });

  it('a worktree whose status cannot be read is refused without force and removed with it', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    corruptIndex(prepared.path);
    const refused = await ws.discard(A);
    expect(refused.ok).toBe(false);
    expect(refused.refused).toMatch(/status of the worktree could not be read/);
    expect(refused.refused).toMatch(/force/);
    expect(existsSync(prepared.path)).toBe(true);
    expect(branchExists(repo, A)).toBe(true);

    const forced = await ws.discard(A, { force: true });
    expect(forced.ok).toBe(true);
    expect(existsSync(prepared.path)).toBe(false);
    expect(branchExists(repo, A)).toBe(false);
  });

  it('is idempotent: a deleted directory, a branch already gone and a stale registration each finish, and a task with nothing says so', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    writeFileSync(path.join(prepared.workingDirectory, 'src', 'app.ts'), 'export const a = 2;\n');
    await ws.capture(A, prepared.startCommit);
    rmSync(prepared.path, { recursive: true, force: true });
    const stale = await ws.discard(A, { force: true });
    expect(stale.ok).toBe(true);
    expect(branchExists(repo, A)).toBe(false);
    expect(git(repo.repo, 'worktree', 'list', '--porcelain')).not.toMatch(/worktrees/);

    const nothing = await ws.discard(A, { force: true });
    expect(nothing.ok).toBe(true);
    expect(nothing.steps.join(' ')).toMatch(/nothing/);
  });
});

describe('Worktrees state', () => {
  it('reports whether the directory and the branch exist', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    expect(await ws.state(A)).toEqual({ directory: false, branch: false });
    const prepared = await ws.prepare(A);
    writeFileSync(path.join(prepared.workingDirectory, 'src', 'app.ts'), 'export const a = 2;\n');
    await ws.capture(A, prepared.startCommit);
    expect(await ws.state(A)).toEqual({ directory: true, branch: true });
    rmSync(prepared.path, { recursive: true, force: true });
    expect(await ws.state(A)).toEqual({ directory: false, branch: true });
  });
});
