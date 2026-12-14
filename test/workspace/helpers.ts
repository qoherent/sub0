import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from '../helpers.js';

const IDENTITY = {
  GIT_AUTHOR_NAME: 'tester',
  GIT_AUTHOR_EMAIL: 'tester@example.com',
  GIT_COMMITTER_NAME: 'tester',
  GIT_COMMITTER_EMAIL: 'tester@example.com',
};

/** Runs git in a folder as a test user and returns its trimmed output. */
export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...IDENTITY } }).trim();
}

/** Makes a project folder a repository on main with one commit of everything in it. */
export function commitAll(root: string): void {
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
}

export interface TestRepo {
  /** The project root: the repository itself, or a folder inside it. */
  root: string;
  /** The top of the repository. */
  repo: string;
  /** The store folder of the project root, which ignores itself like the real one. */
  store: string;
}

function storeOf(root: string): string {
  const store = path.join(root, '.agents', 'subzero');
  mkdirSync(store, { recursive: true });
  writeFileSync(path.join(store, '.gitignore'), '*\n');
  return store;
}

/** A repository with one commit holding src/app.ts and a store folder that ignores itself. */
export function makeRepo(): TestRepo {
  const repo = tempDir('subzero-ws-');
  git(repo, 'init', '-q', '-b', 'main');
  mkdirSync(path.join(repo, 'src'));
  writeFileSync(path.join(repo, 'src', 'app.ts'), 'export const a = 1;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  return { root: repo, repo, store: storeOf(repo) };
}

/** A repository whose project root is the folder pkg/web inside it. */
export function makeSubfolderRepo(): TestRepo {
  const repo = tempDir('subzero-ws-');
  git(repo, 'init', '-q', '-b', 'main');
  const root = path.join(repo, 'pkg', 'web');
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, 'index.ts'), 'export {};\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  return { root, repo, store: storeOf(root) };
}

/** A project root that is itself a linked worktree of a repository. */
export function makeLinkedRoot(): TestRepo {
  const main = makeRepo();
  const linked = path.join(tempDir('subzero-linked-'), 'checkout');
  git(main.repo, 'worktree', 'add', '-q', '-b', 'feature', linked);
  return { root: linked, repo: linked, store: storeOf(linked) };
}

export function makeBareRepo(): string {
  const bare = tempDir('subzero-bare-');
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  return bare;
}

export function makeEmptyRepo(): TestRepo {
  const repo = tempDir('subzero-empty-');
  git(repo, 'init', '-q', '-b', 'main');
  return { root: repo, repo, store: storeOf(repo) };
}

export function makeNonRepo(): TestRepo {
  const root = tempDir('subzero-plain-');
  return { root, repo: root, store: storeOf(root) };
}
