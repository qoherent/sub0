// @sigil implements design/workspace.sigil Workspace (git)
//
// The one place that runs git: the git program, never a shell, with the variables that repoint git
// removed, no prompt and every hook disabled, and a short retry for a lock another git process holds.
import { execFile } from 'node:child_process';
import { devNull } from 'node:os';

/** The variables that make git work on another repository than the folder it runs in. */
const REPOINTING = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_CEILING_DIRECTORIES',
];

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** git is not installed, or not on the PATH of the process. */
export class GitMissingError extends Error {
  constructor() {
    super('git is not installed or is not on the PATH');
    this.name = 'GitMissingError';
  }
}

export interface GitOptions {
  /** Extra environment variables for this call, such as the author of a commit. */
  env?: Record<string, string>;
  /** How many times a call that failed on a held lock is tried again. Defaults to 3. */
  retries?: number;
  /** The wait between two tries, in milliseconds. Defaults to 200. */
  retryDelayMs?: number;
}

/** The environment of a git call: the caller's, without what repoints git, with no terminal prompt. */
export function gitEnvironment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of REPOINTING) delete env[name];
  return { ...env, GIT_TERMINAL_PROMPT: '0', ...extra };
}

/** True when git failed because another git process holds a lock, which a short wait can clear. */
export function isLockError(stderr: string): boolean {
  return /Unable to create '[^']*\.lock': File exists|another git process seems to be running/.test(stderr);
}

function once(cwd: string, args: string[], env: Record<string, string>): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-c', `core.hooksPath=${devNull}`, ...args],
      { cwd, env: gitEnvironment(env), maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error === null) return resolve({ code: 0, stdout, stderr });
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') return reject(new GitMissingError());
        // A signal or spawn failure is not Git's ordinary exit code 1 (for example, non-ancestor).
        resolve({ code: typeof code === 'number' ? code : 2, stdout, stderr });
      },
    );
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run git in a folder and return its exit code and output; a non-zero exit is a result, not a throw. A call that
 * fails on a held lock is tried again a few times, and any other failure is returned at once.
 */
export async function runGit(cwd: string, args: string[], options: GitOptions = {}): Promise<GitResult> {
  const retries = options.retries ?? 3;
  const delay = options.retryDelayMs ?? 200;
  let result = await once(cwd, args, options.env ?? {});
  for (let attempt = 0; attempt < retries && result.code !== 0 && isLockError(result.stderr); attempt++) {
    await sleep(delay);
    result = await once(cwd, args, options.env ?? {});
  }
  return result;
}

/** The first line of what git printed, for a message that stays on one line. */
export function firstLine(text: string): string {
  return text.trim().split('\n')[0] ?? '';
}
