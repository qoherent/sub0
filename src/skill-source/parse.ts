// @sigil implements design/skill-source.sigil SkillSource (parse)
//
// What a person may name as the source of a skill, and the rules every name and path of an
// imported skill must pass before anything is read or written. Pure functions: no network
// and no file access, so a hostile argument is refused before any process starts.
import os from 'node:os';
import path from 'node:path';

export type SourceErrorCode =
  | 'bad_source'
  | 'unreadable'
  | 'no_skill'
  | 'bad_description'
  | 'bad_name'
  | 'name_taken'
  | 'too_large'
  | 'stage_missing'
  | 'stage_changed'
  | 'exists';

/** A refusal of the import, with the code a caller switches on. */
export class SourceError extends Error {
  constructor(readonly code: SourceErrorCode, message: string) {
    super(message);
    this.name = 'SourceError';
  }
}

export const ACCEPTED_FORMS =
  'a github.com folder link such as https://github.com/<owner>/<repo>/tree/<branch, tag or commit>/<folder> of a public repository, ' +
  'or the path of a local folder that holds a SKILL.md and starts with /, ~/, ./ or ../';

/** Ceilings on what one import may bring in, decided from the listing before any file is read. */
export const MAX_FILES = 200;
export const MAX_BYTES = 5 * 1024 * 1024;
/** The longest path inside a skill, and the longest part of one: a summary prints paths, so they are bounded too. */
const MAX_PATH_LENGTH = 200;
const MAX_PART_LENGTH = 100;

/** The name an imported skill is installed under: also a folder name, so no separator and no leading dot. */
export const SKILL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const isSkillName = (name: string): boolean => SKILL_NAME.test(name);

export const COMMIT_ID = /^[0-9a-fA-F]{40}$/;
const OWNER_OR_REPO = /^[A-Za-z0-9_.-]+$/;
/** A control character or a line separator: none may be in a source, a path or the one-line comment. */
// eslint-disable-next-line no-control-regex
export const CONTROL_CHARACTER = /[\u0000-\u001f\u007f\u2028\u2029]/;
/** The same, and a backslash: none may be in a path inside a skill or in a link. */
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARACTER = /[\u0000-\u001f\u007f\u2028\u2029\\]/;

export type ParsedSource =
  | { kind: 'github'; owner: string; repo: string; /** The words after `tree/`: the ref, then the folder. */ segments: string[]; url: string }
  | { kind: 'local'; path: string };

const refuse = (what: string): never => {
  throw new SourceError('bad_source', `${what}. A skill source is ${ACCEPTED_FORMS}.`);
};

/** The segments of a path that must each be a plain name: no empty one, no `.`, no `..`. */
function plainSegments(words: string[], what: string): string[] {
  for (const word of words) if (word === '' || word === '.' || word === '..') refuse(`${what} has an empty, "." or ".." part`);
  return words;
}

/**
 * Classify what the person gave. A GitHub folder link is rebuilt from validated parts. A local
 * path must say it is a path by its start, so a bare skill name is never read as a folder.
 * Relative paths resolve against `base`.
 */
export function parseSource(input: string, base: string, home: string = os.homedir()): ParsedSource {
  const text = input.trim();
  if (text === '') return refuse('no skill source was given');
  if (CONTROL_CHARACTER.test(text)) return refuse('the source holds a control character or a line break');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const link = /^https:\/\/github\.com\/([^/?#%\\]+)\/([^/?#%\\]+)\/tree\/([^?#%\\]+?)\/?$/.exec(text);
    if (link === null) return refuse('the link is not a https://github.com/<owner>/<repo>/tree/<ref>/<folder> link');
    const [, owner, repo, rest] = link as unknown as [string, string, string, string];
    if (!OWNER_OR_REPO.test(owner) || !OWNER_OR_REPO.test(repo) || owner === '.' || owner === '..' || repo === '.' || repo === '..') {
      return refuse('the owner or repository name is not valid');
    }
    if (FORBIDDEN_CHARACTER.test(rest)) return refuse('the link holds a control character or a backslash');
    const segments = plainSegments(rest.split('/'), 'the link path');
    if (segments.length < 2) return refuse('the link names no folder (a repository root is refused)');
    return { kind: 'github', owner, repo, segments, url: `https://github.com/${owner}/${repo}/tree/${segments.join('/')}` };
  }
  if (FORBIDDEN_CHARACTER.test(text)) return refuse('the path holds a control character, a line break or a backslash');
  if (text.startsWith('~/')) return { kind: 'local', path: path.resolve(home, text.slice(2)) };
  if (path.isAbsolute(text)) return { kind: 'local', path: path.resolve(text) };
  if (text.startsWith('./') || text.startsWith('../')) return { kind: 'local', path: path.resolve(base, text) };
  return refuse(`"${text.length > 80 ? `${text.slice(0, 80)}...` : text}" is not a link or a local folder path`);
}

export interface RefChoice {
  /** The full ref to fetch (`refs/heads/main`), or the commit id. */
  fetch: string;
  /** The words of the link that are the folder inside the repository. */
  folder: string[];
  /** The ref as the link spelled it. */
  name: string;
}

/**
 * A ref can hold slashes, so the remote decides where the ref ends and the folder starts: a 40-hex
 * first word is a commit; otherwise the longest listed branch or tag that is a prefix of the words wins.
 * A short commit id is read as a branch name, so it is not listed and is refused.
 */
export function splitRef(segments: string[], refs: { heads: Set<string>; tags: Set<string> }): RefChoice | undefined {
  const first = segments[0]!;
  if (COMMIT_ID.test(first)) {
    if (segments.length < 2) return undefined;
    return { fetch: first.toLowerCase(), folder: segments.slice(1), name: first.toLowerCase() };
  }
  for (let count = segments.length - 1; count >= 1; count -= 1) {
    const name = segments.slice(0, count).join('/');
    if (refs.heads.has(name)) return { fetch: `refs/heads/${name}`, folder: segments.slice(count), name };
    if (refs.tags.has(name)) return { fetch: `refs/tags/${name}`, folder: segments.slice(count), name };
  }
  return undefined;
}

/**
 * A path inside a skill folder, as a tree entry or a manifest names it: relative, normalized, with no
 * `.git` part and nothing that could escape or break a one-line comment. Returns the reason, or undefined.
 */
export function badEntryPath(entry: string): string | undefined {
  if (entry === '') return 'an empty path';
  if (FORBIDDEN_CHARACTER.test(entry)) return 'a path with a control character, a line break or a backslash';
  if (entry.startsWith('/')) return 'an absolute path';
  const parts = entry.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return 'a path that is not normalized';
  if (parts.some((part) => part.toLowerCase() === '.git')) return 'a path with a .git part';
  if (entry.length > MAX_PATH_LENGTH || parts.some((part) => part.length > MAX_PART_LENGTH)) return 'a path that is too long';
  return undefined;
}

/** The first pair of paths that are equal when case is ignored, which macOS would write over each other. */
export function caseDuplicate(paths: readonly string[]): [string, string] | undefined {
  const seen = new Map<string, string>();
  for (const entry of paths) {
    const key = entry.toLowerCase();
    const earlier = seen.get(key);
    if (earlier !== undefined) return [earlier, entry];
    seen.set(key, entry);
  }
  return undefined;
}

/** A description as the summary shows it: one line, no control character, at most 200 characters. */
export function oneLine(text: string, limit = 200): string {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit - 3)}...` : flat;
}
