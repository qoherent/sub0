// @sigil implements design/skill-source.sigil SkillSource (github)
//
// Reads one folder of a public GitHub repository with git alone, over https and only on
// github.com. Every git call runs with the person's git configuration off, no prompt, no
// credential helper and only the https transport, with an environment built from a short
// allowlist, so a rewrite rule, a stored token or an ssh command of the person cannot leak
// credentials or change the host. Blobs are read by id, so no checkout, filter or line-ending
// rule touches the bytes.
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { badEntryPath, COMMIT_ID, MAX_FILES, SourceError, splitRef, type ParsedSource } from './parse.js';

export interface SourceEntry {
  /** The path inside the skill folder. */
  path: string;
  size: number;
  executable: boolean;
  /** What the reader needs to fetch the bytes: a blob id for GitHub, an absolute path for a local folder. */
  handle: string;
}

export interface SkippedEntry {
  path: string;
  kind: 'link' | 'submodule' | 'special';
}

export type Origin =
  | { kind: 'github'; url: string; commit: string; upstreamFolder: string }
  | { kind: 'local'; path: string };

/** A source that has been opened: list it, then read each file that passed the ceilings. */
export interface SourceHandle {
  origin: Origin;
  list(): Promise<{ entries: SourceEntry[]; skipped: SkippedEntry[] }>;
  read(entry: SourceEntry): Promise<Buffer>;
  dispose(): Promise<void>;
}

/** Runs one git command and resolves its stdout; rejects with the first line of its stderr. */
export type GitRunner = (args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<Buffer>;

export interface GithubOptions {
  /** Replaces the process that runs git, for tests that must see no process start. */
  run?: GitRunner;
  /** Where the short-lived repository is made; the OS temp folder by default. */
  tempRoot?: string;
  /** Test only: extra environment (a rewrite of github.com to a local folder) and the protocols to allow. */
  fixture?: { env: Record<string, string>; allowProtocols: string };
  environment?: NodeJS.ProcessEnv;
}

const KEPT = ['PATH', 'LANG', 'LANGUAGE', 'TMPDIR', 'TZ', 'SYSTEMROOT', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];

/**
 * The environment of every git call: a short allowlist of the caller's variables (no GIT_*, SSH_*,
 * GCM_* or askpass variable), the person's git configuration off, no prompt, and only the given protocols.
 */
export function gitEnvironment(home: string, options: GithubOptions = {}): NodeJS.ProcessEnv {
  const source = options.environment ?? process.env;
  const env: NodeJS.ProcessEnv = {};
  for (const key of Object.keys(source)) if (KEPT.includes(key) || key.startsWith('LC_')) env[key] = source[key]!;
  env.HOME = home;
  env.XDG_CONFIG_HOME = path.join(home, '.config');
  env.GIT_CONFIG_GLOBAL = os.devNull;
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_TERMINAL_PROMPT = '0';
  // A folder name from a link is a path, never git pathspec magic such as `:(top)`.
  env.GIT_LITERAL_PATHSPECS = '1';
  env.GIT_ALLOW_PROTOCOL = options.fixture?.allowProtocols ?? 'https';
  return { ...env, ...(options.fixture?.env ?? {}) };
}

const SAFE_CONFIG = ['-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'core.fsmonitor=false'];

const defaultRun: GitRunner = (args, { cwd, env }) =>
  new Promise((resolve, reject) => {
    execFile('git', [...SAFE_CONFIG, ...args], { cwd, env, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 120_000 }, (error, stdout, stderr) => {
      if (error === null) { resolve(stdout); return; }
      const detail = stderr.toString('utf8').split('\n').map((line) => line.trim()).find((line) => line !== '') ?? error.message;
      reject(new Error((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'git is not installed' : detail));
    });
  });

/** `refs/heads/x` and `refs/tags/x` names from `git ls-remote --heads --tags` (peeled tag lines are dropped). */
export function parseRefs(text: string): { heads: Set<string>; tags: Set<string> } {
  const heads = new Set<string>();
  const tags = new Set<string>();
  for (const line of text.split('\n')) {
    const name = line.split('\t')[1];
    if (name === undefined || name.endsWith('^{}')) continue;
    if (name.startsWith('refs/heads/')) heads.add(name.slice('refs/heads/'.length));
    else if (name.startsWith('refs/tags/')) tags.add(name.slice('refs/tags/'.length));
  }
  return { heads, tags };
}

/** One `git ls-tree -r -l -z` record: `<mode> <type> <id> <size>\t<path>`. */
function parseTree(output: Buffer, folder: string): { entries: SourceEntry[]; skipped: SkippedEntry[] } {
  const entries: SourceEntry[] = [];
  const skipped: SkippedEntry[] = [];
  for (const record of output.toString('utf8').split('\0')) {
    if (record === '') continue;
    const tab = record.indexOf('\t');
    const [mode, type, id, size] = record.slice(0, tab).split(/\s+/);
    const full = record.slice(tab + 1);
    if (full === folder) throw new SourceError('unreadable', `${folder} is a file, not a folder`);
    if (!full.startsWith(`${folder}/`)) throw new SourceError('bad_source', `the listing holds a path outside the folder: ${JSON.stringify(full)}`);
    const relative = full.slice(folder.length + 1);
    const reason = badEntryPath(relative);
    if (reason !== undefined) throw new SourceError('bad_source', `the folder holds ${reason}: ${JSON.stringify(full)}`);
    if (mode === '120000') skipped.push({ path: relative, kind: 'link' });
    else if (mode === '160000' || type === 'commit') skipped.push({ path: relative, kind: 'submodule' });
    else if (type === 'blob' && (mode === '100644' || mode === '100755')) entries.push({ path: relative, size: Number(size), executable: mode === '100755', handle: id! });
    else skipped.push({ path: relative, kind: 'special' });
  }
  return { entries, skipped };
}

export async function openGithub(source: Extract<ParsedSource, { kind: 'github' }>, options: GithubOptions = {}): Promise<SourceHandle> {
  const run = options.run ?? defaultRun;
  const repoUrl = `https://github.com/${source.owner}/${source.repo}.git`;
  const work = await mkdtemp(path.join(options.tempRoot ?? os.tmpdir(), 'subzero-skill-git-'));
  const env = gitEnvironment(work, options);
  const git = async (args: string[]) => run(args, { cwd: work, env });
  const unreadable = (err: unknown): never => {
    throw new SourceError('unreadable', `could not read ${repoUrl}: ${(err as Error).message}`);
  };
  const dispose = async () => { await rm(work, { recursive: true, force: true }); };
  try {
    // A commit id needs no listing; otherwise the remote says which words are the ref.
    const first = source.segments[0]!;
    let refs = { heads: new Set<string>(), tags: new Set<string>() };
    if (!COMMIT_ID.test(first)) {
      refs = parseRefs((await git(['ls-remote', '--heads', '--tags', repoUrl]).catch(unreadable)).toString('utf8'));
    }
    const choice = splitRef(source.segments, refs);
    if (choice === undefined) throw new SourceError('unreadable', `${repoUrl} has no branch or tag at the start of ${source.segments.join('/')}`);
    const folder = choice.folder.join('/');
    await git(['init', '-q']).catch(unreadable);
    await git(['remote', 'add', 'origin', repoUrl]).catch(unreadable);
    await git(['fetch', '-q', '--depth', '1', '--filter=blob:none', 'origin', choice.fetch]).catch(unreadable);
    const commit = (await git(['rev-parse', 'FETCH_HEAD^{commit}']).catch(unreadable)).toString('utf8').trim();
    return {
      origin: { kind: 'github', url: source.url, commit, upstreamFolder: folder },
      async list() {
        // Names only, which reads trees and downloads no file: the count ceiling holds before any blob is fetched.
        const names = await git(['ls-tree', '-r', '-z', '--name-only', 'FETCH_HEAD', '--', folder]).catch(unreadable);
        const count = names.toString('utf8').split('\0').filter((name) => name !== '').length;
        if (count > MAX_FILES) throw new SourceError('too_large', `the folder holds ${count} files; the ceiling is ${MAX_FILES}`);
        // Sizes need the blobs; this one call is bounded by git's own timeout.
        const tree = await git(['ls-tree', '-r', '-l', '-z', 'FETCH_HEAD', '--', folder]).catch(unreadable);
        if (tree.length === 0) throw new SourceError('unreadable', `${repoUrl} has no folder ${folder} at ${commit}`);
        return parseTree(tree, folder);
      },
      async read(entry) {
        const bytes = await git(['cat-file', 'blob', entry.handle]).catch(unreadable);
        if (bytes.length !== entry.size) throw new SourceError('unreadable', `${entry.path} read ${bytes.length} bytes, not the ${entry.size} the tree listed`);
        return bytes;
      },
      dispose,
    };
  } catch (err) {
    await dispose();
    throw err;
  }
}
