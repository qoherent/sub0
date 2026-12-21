import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { GithubOptions } from '../../src/skill-source/github.js';
import type { StageDeps } from '../../src/skill-source/stage.js';
import { tempDir } from '../helpers.js';

const GIT_ENV = { PATH: process.env.PATH ?? '', HOME: '/nonexistent', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };

export function git(cwd: string, ...args: string[]): string {
  const run = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'protocol.file.allow=always', ...args], { cwd, env: GIT_ENV, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout.trim();
}

export interface FixtureFile {
  content: string | Buffer;
  executable?: boolean;
}

export interface Fixture {
  /** The folder of bare repositories that github.com is mapped to: `<root>/<owner>/<repo>.git`. */
  root: string;
  /** The commit of `main` after the last `commit`. */
  head: string;
  github: GithubOptions;
  stage: StageDeps;
}

/**
 * A bare repository at `<owner>/<repo>.git` served as github.com/<owner>/<repo>. `files` is the tree
 * of the commit on `main`; `links` are symlinks and `submodules` are gitlinks (mode 160000), by path.
 */
export function fixtureRepo(
  files: Record<string, string | Buffer | FixtureFile>,
  options: { owner?: string; repo?: string; links?: Record<string, string>; submodules?: string[]; branches?: string[]; tags?: string[]; root?: string } = {},
): Fixture {
  const root = options.root ?? tempDir('subzero-github-');
  const work = tempDir('subzero-work-');
  git(work, 'init', '-q', '-b', 'main');
  for (const [file, value] of Object.entries(files)) {
    const entry = typeof value === 'string' || Buffer.isBuffer(value) ? { content: value } : value;
    mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
    writeFileSync(path.join(work, file), entry.content);
    if (entry.executable === true) chmodSync(path.join(work, file), 0o755);
  }
  for (const [file, target] of Object.entries(options.links ?? {})) {
    mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
    symlinkSync(target, path.join(work, file));
  }
  git(work, 'add', '-A');
  for (const file of options.submodules ?? []) git(work, 'update-index', '--add', '--cacheinfo', `160000,${'a'.repeat(40)},${file}`);
  git(work, 'commit', '-q', '-m', 'fixture');
  for (const branch of options.branches ?? []) git(work, 'branch', branch);
  for (const tag of options.tags ?? []) git(work, 'tag', tag);
  const head = git(work, 'rev-parse', 'HEAD');
  const bare = path.join(root, options.owner ?? 'octo', `${options.repo ?? 'skills'}.git`);
  mkdirSync(path.dirname(bare), { recursive: true });
  git(root, 'clone', '-q', '--bare', work, bare);
  const fixture = { env: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${root}/.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/' }, allowProtocols: 'https:file' };
  return { root, head, github: { fixture }, stage: { github: { fixture }, stagingRoot: tempDir('subzero-stage-') } };
}
