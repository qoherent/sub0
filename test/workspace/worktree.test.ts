import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

/** Counts the git programs that run while fn does, by a wrapper that logs each call before it runs the real one. */
async function countGitCalls(fn: () => Promise<void>): Promise<number> {
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const dir = mkdtempSync(path.join(tmpdir(), 'subzero-git-count-'));
  const log = path.join(dir, 'calls');
  const wrapper = path.join(dir, 'git');
  writeFileSync(wrapper, `#!/bin/sh\necho call >> '${log}'\nexec '${realGit.replaceAll("'", "'\\''")}' "$@"\n`);
  chmodSync(wrapper, 0o755);
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${oldPath ?? ''}`;
  try {
    await fn();
    return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0;
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Inject a failing prune while leaving every other Git operation real. */
async function withFailingPrune<T>(fn: () => Promise<T>): Promise<T> {
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const dir = mkdtempSync(path.join(tmpdir(), 'subzero-git-failure-'));
  const wrapper = path.join(dir, 'git');
  writeFileSync(wrapper, `#!/bin/sh\nif [ "$3" = worktree ] && [ "$4" = prune ]; then echo 'prune failed' >&2; exit 1; fi\nexec '${realGit.replaceAll("'", "'\\''")}' "$@"\n`);
  chmodSync(wrapper, 0o755);
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${oldPath ?? ''}`;
  try { return await fn(); }
  finally { process.env.PATH = oldPath; rmSync(dir, { recursive: true, force: true }); }
}

/** Fail one Git query while using the real Git executable for all operations. */
async function withFailingQuery<T>(condition: string, fn: () => Promise<T>, failure = "echo 'query failed' >&2; exit 2"): Promise<T> {
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const dir = mkdtempSync(path.join(tmpdir(), 'subzero-git-query-'));
  const wrapper = path.join(dir, 'git');
  writeFileSync(wrapper, `#!/bin/sh\nif ${condition}; then ${failure}; fi\nexec '${realGit.replaceAll("'", "'\\''")}' "$@"\n`);
  chmodSync(wrapper, 0o755);
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${oldPath ?? ''}`;
  try { return await fn(); }
  finally { process.env.PATH = oldPath; rmSync(dir, { recursive: true, force: true }); }
}

describe('Worktrees prepare', () => {
  it('reports cleanup failure alongside a cancelled preparation', async () => {
    const repo = makeRepo();
    let checks = 0;
    const signal = { get aborted() { return ++checks >= 2; } } as AbortSignal;
    const error = await withFailingPrune(() => failure(worktreesOf(repo).prepare(A, { signal })));
    expect(error.message).toMatch(/cancelled/);
    expect(error.message).toMatch(/cleanup.*prune/i);
    expect(branchExists(repo, A)).toBe(true);
  });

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

  it('captures new files even when Git status is configured to hide them', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    git(repo.repo, 'config', 'status.showUntrackedFiles', 'no');
    const prepared = await ws.prepare(A);
    writeFileSync(path.join(prepared.path, 'new.txt'), 'child output\n');

    const captured = await ws.capture(A, prepared.startCommit);
    expect(captured).toMatchObject({ changed: true, removed: false });
    expect(git(repo.repo, 'show', `${captured.commit}:new.txt`)).toBe('child output');
  });

  it('reports when clean worktree removal cannot delete its branch', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    const lock = path.join(repo.repo, '.git', 'refs', 'heads', 'subzero', `${A}.lock`);
    writeFileSync(lock, '');
    const captured = await ws.capture(A, prepared.startCommit);
    expect(captured.removed).toBe(false);
    expect(captured.note).toMatch(/could not delete.*branch/i);
    expect(branchExists(repo, A)).toBe(true);
    rmSync(lock);
  });

  it.skipIf(process.getuid?.() === 0)('keeps the branch and reports a worktree directory that cannot be removed', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    chmodSync(prepared.path, 0o555);
    try {
      const captured = await ws.capture(A, prepared.startCommit);
      expect(captured.removed).toBe(false);
      expect(captured.note).toMatch(/could not remove the worktree/i);
      expect(branchExists(repo, A)).toBe(true);
    } finally {
      if (existsSync(prepared.path)) chmodSync(prepared.path, 0o755);
    }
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
  it('keeps a replacement checkout and its files even when discard is forced', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    rmSync(prepared.path, { recursive: true, force: true });
    mkdirSync(prepared.path);
    git(prepared.path, 'init', '-q');
    const keep = path.join(prepared.path, 'keep.txt');
    writeFileSync(keep, 'my files\n');

    const report = await ws.discard(A, { force: true });
    expect(report).toMatchObject({ ok: false, refused: expect.stringMatching(/registered task worktree/), steps: [] });
    expect(readFileSync(keep, 'utf8')).toBe('my files\n');
    expect(branchExists(repo, A)).toBe(true);
    await expect(ws.prepare(A)).rejects.toThrow(/registered task worktree/);
    expect(await ws.capture(A, prepared.startCommit)).toMatchObject({
      removed: false, note: expect.stringMatching(/registered task worktree/),
    });
  });

  it.each(['linked', 'moved'])('keeps another task worktree when it is %s to this path', async (replacement) => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const first = await ws.prepare(A);
    const other = await ws.prepare(B);
    const keep = path.join(other.path, 'keep.txt');
    writeFileSync(keep, 'other task files\n');
    rmSync(first.path, { recursive: true, force: true });
    if (replacement === 'linked') symlinkSync(other.path, first.path, 'junction');
    else renameSync(other.path, first.path);

    const report = await ws.discard(A, { force: true });
    expect(report).toMatchObject({ ok: false, refused: expect.stringMatching(/registered task worktree/), steps: [] });
    expect(readFileSync(path.join(first.path, 'keep.txt'), 'utf8')).toBe('other task files\n');
    expect(branchExists(repo, B)).toBe(true);
    await expect(ws.prepare(A)).rejects.toThrow(/registered task worktree/);
  });

  it('keeps an unregistered directory under the project even when it appears clean to git', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const directory = ws.pathOf(A);
    mkdirSync(directory, { recursive: true });
    const keep = path.join(directory, 'keep.txt');
    writeFileSync(keep, 'my files\n');

    const report = await ws.discard(A);
    expect(report).toMatchObject({ ok: false, refused: expect.stringMatching(/registered task worktree/), steps: [] });
    expect(readFileSync(keep, 'utf8')).toBe('my files\n');
  });

  it('protects new files even when Git status is configured to hide them', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    git(repo.repo, 'config', 'status.showUntrackedFiles', 'no');
    const prepared = await ws.prepare(A);
    const keep = path.join(prepared.path, 'keep.txt');
    writeFileSync(keep, 'new file\n');

    expect(await ws.discard(A)).toMatchObject({
      ok: false, refused: expect.stringMatching(/uncommitted changes/), steps: [],
    });
    expect(readFileSync(keep, 'utf8')).toBe('new file\n');
  });

  it('reports failed pruning and preserves the branch for later cleanup', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    const report = await withFailingPrune(() => ws.discard(A));
    expect(report.ok).toBe(false);
    expect(report.refused).toMatch(/prune/i);
    expect(report.steps).toContain('removed the worktree');
    expect(report.steps).not.toContain('pruned stale worktree records');
    expect(existsSync(prepared.path)).toBe(false);
    expect(branchExists(repo, A)).toBe(true);
  });

  it('does not claim branch commits were lost when forced discard stops before deleting the branch', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    writeFileSync(path.join(prepared.path, 'src', 'app.ts'), 'committed work\n');
    await ws.capture(A, prepared.startCommit);
    writeFileSync(path.join(prepared.path, 'src', 'app.ts'), 'uncommitted work\n');
    const report = await withFailingPrune(() => ws.discard(A, { force: true }));
    expect(report.ok).toBe(false);
    expect(report.refused).not.toMatch(/lost \d+ commit/);
    expect(report.refused).toMatch(/lost the uncommitted changes/);
    expect(branchExists(repo, A)).toBe(true);
  });

  it.each([
    ['unreadable HEAD', '[ "$3" = rev-parse ] && [ "$4" = --verify ] && [ "$5" = --quiet ] && [ "$6" = HEAD ]', /HEAD could not be read.*commits may become unreachable/],
    ['unknown HEAD ancestry', '[ "$3" = merge-base ] && [ "$4" = --is-ancestor ] && [ "${5#refs/heads/}" = "$5" ]', /could not determine whether worktree HEAD.*commits may become unreachable/],
    ['unknown branch ancestry', '[ "$3" = merge-base ] && [ "$4" = --is-ancestor ] && [ "${5#refs/heads/}" != "$5" ]', /could not determine whether deleting branch.*may lose commits/],
  ])('reports %s when a forced discard cannot assess commit loss', async (_label, condition, warning) => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    git(prepared.path, 'checkout', '-q', '--detach');
    writeFileSync(path.join(prepared.path, 'src', 'app.ts'), 'detached work\n');
    git(prepared.path, 'add', '-A');
    git(prepared.path, 'commit', '-q', '-m', 'detached work');

    const refused = await withFailingQuery(condition, () => ws.discard(A));
    expect(refused.ok).toBe(false);
    expect(existsSync(prepared.path)).toBe(true);
    const forced = await withFailingQuery(condition, () => ws.discard(A, { force: true }));
    expect(forced.ok).toBe(true);
    expect(forced.steps.join('\n')).toMatch(warning);
    expect(existsSync(prepared.path)).toBe(false);
  });

  it.each(['dirty', 'unreadable'] as const)('reports potential partial loss when removal fails with %s status', async (status) => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    const file = path.join(prepared.path, 'src', 'app.ts');
    writeFileSync(file, 'uncommitted work\n');
    if (status === 'unreadable') corruptIndex(prepared.path);
    const report = await withFailingQuery(
      '[ "$3" = worktree ] && [ "$4" = remove ]',
      () => ws.discard(A, { force: true }),
      'rm "$7/src/app.ts"; echo "removal failed" >&2; exit 1',
    );
    expect(report.ok).toBe(false);
    expect(report.refused).toMatch(/could not remove the worktree.*may be partially removed/);
    expect(report.refused).toMatch(status === 'dirty' ? /uncommitted changes may have been lost/ : /status.*could not be read.*uncommitted changes may be lost/);
    expect(existsSync(file)).toBe(false);
    expect(branchExists(repo, A)).toBe(true);
  });

  it('treats an ancestry query terminated by a signal as unknown, not unmerged', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    const report = await withFailingQuery(
      '[ "$3" = merge-base ] && [ "$4" = --is-ancestor ]',
      () => ws.discard(A),
      'kill -TERM $$',
    );
    expect(report.ok).toBe(false);
    expect(report.refused).toMatch(/could not determine whether the branch.*is merged/);
    expect(report.refused).not.toMatch(/holds .* commits/);
    expect(existsSync(prepared.path)).toBe(true);
    expect(branchExists(repo, A)).toBe(true);
  });

  it('protects detached commits until forced, and reports what force can lose', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    git(prepared.path, 'checkout', '-q', '--detach');
    writeFileSync(path.join(prepared.path, 'src', 'app.ts'), 'detached work\n');
    git(prepared.path, 'add', '-A');
    git(prepared.path, 'commit', '-q', '-m', 'detached work');
    const tip = git(prepared.path, 'rev-parse', '--short=7', 'HEAD');
    expect((await ws.capture(A, prepared.startCommit)).note).toMatch(/detached HEAD/);
    const refused = await ws.discard(A);
    expect(refused.ok).toBe(false);
    expect(refused.refused).toContain(tip);
    expect(existsSync(prepared.path)).toBe(true);
    const forced = await ws.discard(A, { force: true });
    expect(forced.ok).toBe(true);
    expect(forced.steps.join('\n')).toMatch(new RegExp(`detached.*${tip}.*may become unreachable`));
  });

  it('refuses unmerged work on another checked-out branch without deleting that branch', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const prepared = await ws.prepare(A);
    git(prepared.path, 'checkout', '-q', '-b', 'other-work');
    writeFileSync(path.join(prepared.path, 'src', 'app.ts'), 'other work\n');
    git(prepared.path, 'add', '-A');
    git(prepared.path, 'commit', '-q', '-m', 'other work');
    const refused = await ws.discard(A);
    expect(refused.ok).toBe(false);
    expect(refused.refused).toMatch(/other-work/);
    expect(existsSync(prepared.path)).toBe(true);
    expect((await ws.discard(A, { force: true })).ok).toBe(true);
    expect(git(repo.repo, 'branch', '--list', 'other-work')).toContain('other-work');
  });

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
    expect(forced.steps.join('\n')).toMatch(/status.*could not be read.*uncommitted changes may be lost/);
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

/** A settled base task: its branch holds one commit that main does not have. */
async function settledBase(repo: TestRepo, ws: Worktrees, taskId = A): Promise<string> {
  const prepared = await ws.prepare(taskId);
  writeFileSync(path.join(prepared.workingDirectory, 'src', 'base.ts'), `export const base = '${taskId}';\n`);
  await ws.capture(taskId, prepared.startCommit);
  return git(repo.repo, 'rev-parse', `subzero/${taskId}`);
}

describe('Worktrees base', () => {
  it('cuts the branch at the base commit even when another worktree has that branch checked out', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const tip = await settledBase(repo, ws);
    expect(existsSync(path.join(repo.store, 'worktrees', A))).toBe(true);
    const stacked = await ws.prepare(B, { base: tip });
    expect(stacked.startCommit).toBe(tip);
    expect(git(repo.repo, 'rev-parse', `subzero/${B}`)).toBe(tip);
    expect(readFileSync(path.join(stacked.workingDirectory, 'src', 'base.ts'), 'utf8')).toBe(`export const base = '${A}';\n`);
  });

  it('AE1: a task with no base still starts at HEAD', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    await settledBase(repo, ws);
    const plain = await ws.prepare(B);
    expect(plain.startCommit).toBe(git(repo.repo, 'rev-parse', 'HEAD'));
    expect(existsSync(path.join(plain.workingDirectory, 'src', 'base.ts'))).toBe(false);
  });

  it('AE7: a worktree created again, with its branch gone, is cut from the base and not from HEAD', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const tip = await settledBase(repo, ws);
    const first = await ws.prepare(B, { base: tip });
    expect(await ws.capture(B, first.startCommit)).toMatchObject({ changed: false, removed: true });
    expect(branchExists(repo, B)).toBe(false);
    writeFileSync(path.join(repo.repo, 'src', 'other.ts'), 'x\n');
    git(repo.repo, 'add', '-A');
    git(repo.repo, 'commit', '-q', '-m', 'move head');
    const again = await ws.prepare(B, { base: tip });
    expect(again.startCommit).toBe(tip);
    expect(git(repo.repo, 'rev-parse', `subzero/${B}`)).toBe(tip);
  });

  it('AE8: a task that adds nothing to its base is removed at settle with its branch, and the base branch stays', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const tip = await settledBase(repo, ws);
    const stacked = await ws.prepare(B, { base: tip });
    expect(await ws.capture(B, stacked.startCommit)).toMatchObject({ changed: false, removed: true });
    expect(existsSync(stacked.path)).toBe(false);
    expect(branchExists(repo, B)).toBe(false);
    expect(branchExists(repo, A)).toBe(true);
    expect(git(repo.repo, 'rev-parse', `subzero/${A}`)).toBe(tip);
  });

  it('a stacked task that commits keeps its branch and its commit sits on top of the base', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const tip = await settledBase(repo, ws);
    const stacked = await ws.prepare(B, { base: tip });
    writeFileSync(path.join(stacked.workingDirectory, 'src', 'more.ts'), 'export {};\n');
    const captured = await ws.capture(B, stacked.startCommit);
    expect(captured).toMatchObject({ changed: true, removed: false });
    expect(git(repo.repo, 'rev-parse', `subzero/${B}~1`)).toBe(tip);
  });

  it('a reused worktree keeps its start commit, whatever base is passed', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const tip = await settledBase(repo, ws);
    const first = await ws.prepare(B, { base: tip });
    const reused = await ws.prepare(B, { startCommit: first.startCommit, base: tip });
    expect(reused.startCommit).toBe(tip);
  });
});

describe('Worktrees discard of a stacked task', () => {
  /** A base task with 3 commits ahead of main, and a task on top of it with 2 more. */
  async function stacked() {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const base = await ws.prepare(A);
    for (const name of ['i1', 'i2', 'i3']) {
      writeFileSync(path.join(base.workingDirectory, `${name}.txt`), name);
      git(base.path, 'add', '-A');
      git(base.path, 'commit', '-q', '-m', name);
    }
    const tip = git(repo.repo, 'rev-parse', `subzero/${A}`);
    const top = await ws.prepare(B, { base: tip });
    for (const name of ['n1', 'n2']) {
      writeFileSync(path.join(top.workingDirectory, `${name}.txt`), name);
      git(top.path, 'add', '-A');
      git(top.path, 'commit', '-q', '-m', name);
    }
    return { repo, ws, tip, top };
  }

  it('AE9: refuses with the new and the inherited commits counted apart, and force still discards and lists the loss', async () => {
    const { repo, ws, tip } = await stacked();
    const refused = await ws.discard(B, { startCommit: tip });
    expect(refused.ok).toBe(false);
    expect(refused.refused).toContain(
      `the branch subzero/${B} holds 5 commits that the project root's HEAD does not reach: 2 new since its start and 3 inherited from its base ` +
        '(a squash or rebase merge is not seen as merged)',
    );
    const forced = await ws.discard(B, { force: true, startCommit: tip });
    expect(forced.ok).toBe(true);
    expect(forced.steps.join('\n')).toMatch(/lost 5 commits that the project root's HEAD does not reach/);
    expect(branchExists(repo, B)).toBe(false);
  });

  it('a task cut from HEAD keeps today\'s text, also when the root has moved to another branch', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const one = await ws.prepare(A);
    writeFileSync(path.join(one.workingDirectory, 'x.txt'), 'x');
    await ws.capture(A, one.startCommit);
    git(repo.repo, 'checkout', '-q', '-b', 'elsewhere');
    writeFileSync(path.join(repo.repo, 'y.txt'), 'y');
    git(repo.repo, 'add', '-A');
    git(repo.repo, 'commit', '-q', '-m', 'elsewhere');
    git(repo.repo, 'checkout', '-q', '--detach', 'HEAD~1');
    const refused = await ws.discard(A);
    expect(refused.refused).toContain(`the branch subzero/${A} holds 1 commit that the project root's HEAD does not reach (a squash or rebase merge is not seen as merged)`);
    expect(refused.refused).not.toMatch(/inherited/);
  });

  it('reports today\'s text with the total when the start commit was merged into HEAD', async () => {
    const { repo, ws, tip } = await stacked();
    git(repo.repo, 'merge', '-q', '--ff-only', tip);
    const refused = await ws.discard(B, { startCommit: tip });
    expect(refused.refused).toContain(`the branch subzero/${B} holds 2 commits that the project root's HEAD does not reach (a squash or rebase merge is not seen as merged)`);
    expect(refused.refused).not.toMatch(/inherited/);
  });

  it('does not refuse a merged stacked branch', async () => {
    const { repo, ws, tip } = await stacked();
    git(repo.repo, 'merge', '-q', '--ff-only', `subzero/${B}`);
    expect((await ws.discard(B, { startCommit: tip })).ok).toBe(true);
  });
});

describe('Worktrees resolveBase', () => {
  it('names a branch, a tag and a remote ref by their short names', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const head = git(repo.repo, 'rev-parse', 'HEAD');
    git(repo.repo, 'branch', 'feature/x');
    git(repo.repo, 'tag', 'v1');
    git(repo.repo, 'update-ref', 'refs/remotes/origin/dev', head);
    expect(await ws.resolveBase('feature/x')).toEqual({ commit: head, ref: 'feature/x' });
    expect(await ws.resolveBase('v1')).toEqual({ commit: head, ref: 'v1' });
    expect(await ws.resolveBase('origin/dev')).toEqual({ commit: head, ref: 'origin/dev' });
    expect(await ws.resolveBase('main')).toEqual({ commit: head, ref: 'main' });
  });

  it('names a commit id by its 7-character commit and any other expression the same way', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const head = git(repo.repo, 'rev-parse', 'HEAD');
    expect(await ws.resolveBase(head)).toEqual({ commit: head, ref: head.slice(0, 7) });
    expect(await ws.resolveBase('HEAD')).toMatchObject({ commit: head });
    expect(await ws.resolveBase('main~0')).toEqual({ commit: head, ref: head.slice(0, 7) });
  });

  it('gives the task id of a task branch', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const tip = await settledBase(repo, ws);
    expect(await ws.resolveBase(`subzero/${A}`)).toEqual({ commit: tip, ref: `subzero/${A}`, taskId: A });
    expect(await ws.resolveBase(`refs/heads/subzero/${A}`)).toMatchObject({ commit: tip, taskId: A });
  });

  it('resolves to nothing, and runs no git command, for a value that could be read as a flag or is malformed', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    const bad = ['', '-x', '--output=/tmp/x', 'a\nb', 'a\u0000b', 'x'.repeat(257)];
    const calls = await countGitCalls(async () => {
      for (const value of bad) expect(await ws.resolveBase(value)).toBeUndefined();
    });
    expect(calls).toBe(0);
  });

  it('resolves to nothing for a name that is no commit', async () => {
    const repo = makeRepo();
    const ws = worktreesOf(repo);
    expect(await ws.resolveBase('no-such-branch')).toBeUndefined();
    expect(await ws.resolveBase('HEAD:src/app.ts')).toBeUndefined();
  });

  it('fails with the error of locate in a project root that is not a git repository', async () => {
    const err = await failure(worktreesOf(makeNonRepo()).resolveBase('main'));
    expect(err.message).toMatch(/not inside a git repository/);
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
