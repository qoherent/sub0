// @sigil implements design/skill-source.sigil SkillSource (stage)
//
// `skill stage`: read a source, refuse what must not come in, work out the flags a person
// should see, and write the files and a manifest into a short-lived folder of the OS temp
// folder. Nothing reaches the project. The summary it returns holds no file text, only
// bounded, validated facts, so text of a third party reaches the model only when the person
// asks to see a file.
import { isUtf8 } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, rm, stat, writeFile, chmod } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { frontmatter } from './frontmatter.js';
import { openGithub, type GithubOptions, type Origin, type SourceEntry, type SourceHandle } from './github.js';
import { openLocal } from './local.js';
import { caseDuplicate, CONTROL_CHARACTER, isSkillName, MAX_BYTES, MAX_FILES, oneLine, parseSource, SourceError, type ParsedSource } from './parse.js';

export const SKILLS_FOLDER = path.join('.agents', 'subzero-skills');
export const STAGE_ID = /^[0-9a-f]{32}$/;
const STAGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Estimated tokens are the text bytes divided by 4; the flag fires above this share of the model's context window. */
const CONTEXT_SHARE = 0.2;
const SCRIPT_EXTENSIONS = new Set(['.sh', '.bash', '.zsh', '.py', '.js', '.mjs', '.ts', '.rb', '.pl', '.ps1']);
const CLAUDE_TOOLS = /\b(Task|WebFetch|WebSearch|AskUserQuestion|TodoWrite|Skill|NotebookEdit)\b/g;
const PI_TOOLS = /`(read|bash|edit|write|grep|find|ls)`/g;
const LICENCE_FILE = /^(licen[cs]e|copying|notice)/i;

export interface StageRequest {
  source: string;
  projectRoot: string;
  /** The names of the skills the agent already lists, the role skill included. */
  taken?: string[];
  /** The agent's tools, for the flags about scripts and tool names. */
  tools?: string[];
  /** The context window of the agent's model, in tokens. */
  contextWindow?: number;
}

export interface StageDeps {
  /** Replaces the opening of a source, for tests that must see no process start. */
  open?: (source: ParsedSource) => Promise<SourceHandle>;
  github?: GithubOptions;
  stagingRoot?: string;
  home?: string;
  now?: () => number;
}

export type FileKind = 'text' | 'script' | 'binary';

export interface Flag {
  code: string;
  message: string;
}

export interface StageSummary {
  ok: true;
  id: string;
  name: string;
  description: string;
  installFolder: string;
  exists: boolean;
  source: Origin & { upstreamFolder?: string };
  stagedFolder: string;
  files: { path: string; size: number; kind: FileKind }[];
  totalBytes: number;
  estimatedTokens: number;
  flags: Flag[];
  licenceFiles: string[];
  comment: string;
}

export interface Manifest {
  version: 1;
  name: string;
  files: { path: string; size: number; sha256: string; executable: boolean }[];
}

/** One staging folder per user, so another user of a shared temp folder cannot own it. */
export const stagingRootDefault = (): string => path.join(os.tmpdir(), `subzero-skill-stage-${process.getuid?.() ?? 'user'}`);

/**
 * Refuses a staging folder that is a link, is not ours or that others can write: what install
 * verifies is only the stage the person saw if nobody else could have changed it.
 */
export async function requirePrivate(root: string): Promise<void> {
  const info = await lstat(root).catch(() => undefined);
  if (info === undefined) return;
  const uid = process.getuid?.();
  if (!info.isDirectory() || (uid !== undefined && info.uid !== uid) || (info.mode & 0o077) !== 0) {
    throw new SourceError('stage_missing', `the staging folder ${root} is not a private folder of yours; remove it and stage again`);
  }
}

export const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

function classify(file: string, bytes: Buffer, executable: boolean): FileKind {
  if (!isUtf8(bytes)) return 'binary';
  if (executable || bytes.subarray(0, 2).toString('latin1') === '#!' || SCRIPT_EXTENSIONS.has(path.extname(file).toLowerCase())) return 'script';
  return 'text';
}

async function open(source: ParsedSource, deps: StageDeps): Promise<SourceHandle> {
  if (deps.open !== undefined) return deps.open(source);
  return source.kind === 'github' ? openGithub(source, deps.github) : openLocal(source.path);
}

/** Remove staged folders older than a day; a folder that is not a staged id is never touched. */
export async function cleanStaging(root: string, now: number): Promise<void> {
  let names: string[];
  try { names = await readdir(root); } catch { return; }
  for (const name of names) {
    if (!STAGE_ID.test(name)) continue;
    try {
      if (now - (await stat(path.join(root, name))).mtimeMs > STAGE_MAX_AGE_MS) await rm(path.join(root, name), { recursive: true, force: true });
    } catch { /* A folder that cannot be read stays. */ }
  }
}

function skippedFlags(skipped: { path: string; kind: string }[]): Flag[] {
  const words: Record<string, string> = { link: 'a link', submodule: 'a submodule', special: 'a special file' };
  return skipped.map((entry) => ({ code: `${entry.kind}_left_out`, message: `${entry.path} is ${words[entry.kind]} and was left out of the copy` }));
}

export async function stage(request: StageRequest, deps: StageDeps = {}): Promise<StageSummary> {
  const now = deps.now ?? Date.now;
  const root = deps.stagingRoot ?? stagingRootDefault();
  const parsed = parseSource(request.source, request.projectRoot, deps.home);
  const handle = await open(parsed, deps);
  try {
    const { entries, skipped } = await handle.list();
    if (entries.length > MAX_FILES) throw new SourceError('too_large', `the folder holds ${entries.length} files; the ceiling is ${MAX_FILES}`);
    const listedBytes = entries.reduce((sum, entry) => sum + entry.size, 0);
    if (listedBytes > MAX_BYTES) throw new SourceError('too_large', `the folder holds ${listedBytes} bytes; the ceiling is ${MAX_BYTES}`);
    const duplicate = caseDuplicate(entries.map((entry) => entry.path));
    if (duplicate !== undefined) throw new SourceError('bad_source', `two files differ only in case: ${duplicate[0]} and ${duplicate[1]}`);
    const skillEntry = entries.find((entry) => entry.path === 'SKILL.md');
    if (skillEntry === undefined) throw new SourceError('no_skill', 'the folder holds no SKILL.md at its top');

    const contents = new Map<SourceEntry, Buffer>();
    for (const entry of entries) contents.set(entry, await handle.read(entry));
    const skillText = contents.get(skillEntry)!;
    if (!isUtf8(skillText)) throw new SourceError('bad_description', 'SKILL.md is not text');
    const { name: declared, description } = frontmatter(skillText.toString('utf8'));
    if (description === '') throw new SourceError('bad_description', 'SKILL.md has no description in its frontmatter');
    const upstream = handle.origin.kind === 'github' ? handle.origin.upstreamFolder.split('/').pop()! : path.basename(handle.origin.path);
    const name = declared === '' ? upstream : declared;
    if (!isSkillName(name)) throw new SourceError('bad_name', `the skill name ${JSON.stringify(oneLine(name, 80))} is not a lower-case name of at most 64 characters (letters, digits, ".", "_" and "-")`);
    if ((request.taken ?? []).includes(name)) throw new SourceError('name_taken', `another skill of the agent is already named ${name}; a child cannot start with two skills of one name`);

    const installFolder = path.posix.join('.agents', 'subzero-skills', name);
    const destination = path.join(request.projectRoot, SKILLS_FOLDER, name);
    if (handle.origin.kind === 'local' && path.resolve(handle.origin.path) === path.resolve(destination)) {
      throw new SourceError('bad_source', 'the source is the folder the skill would be installed into');
    }
    const comment = handle.origin.kind === 'github' ? `# ${name}: ${handle.origin.url} @ ${handle.origin.commit}` : `# ${name}: ${handle.origin.path}`;
    if (CONTROL_CHARACTER.test(comment)) throw new SourceError('bad_source', 'the source holds a control character or a line break');
    const exists = await lstat(destination).then(() => true, () => false);

    const kinds = new Map<SourceEntry, FileKind>();
    for (const entry of entries) kinds.set(entry, classify(entry.path, contents.get(entry)!, entry.executable));
    const flags = [
      ...skippedFlags(skipped),
      ...fileFlags(entries, kinds, request.tools),
      ...toolNameFlags(entries, kinds, contents, request.tools),
    ];
    const textBytes = entries.filter((entry) => kinds.get(entry) !== 'binary').reduce((sum, entry) => sum + entry.size, 0);
    const estimatedTokens = Math.ceil(textBytes / 4);
    if (request.contextWindow === undefined) {
      flags.push({ code: 'context_unknown', message: `about ${estimatedTokens} tokens of text; the context window of the agent's model is unknown` });
    } else if (estimatedTokens > CONTEXT_SHARE * request.contextWindow) {
      flags.push({ code: 'large_for_context', message: `about ${estimatedTokens} tokens of text, ${Math.round((estimatedTokens / request.contextWindow) * 100)}% of the ${request.contextWindow}-token context window of the agent's model` });
    }
    const licenceFiles = entries.map((entry) => path.posix.basename(entry.path)).filter((base) => LICENCE_FILE.test(base));
    if (licenceFiles.length > 0) flags.push({ code: 'licence_file', message: `the folder holds ${licenceFiles.join(', ')}; its terms are for you to read` });
    if (name !== upstream) flags.push({ code: 'installed_as', message: `installed as ${installFolder}, named after the skill's own name and not the folder ${JSON.stringify(upstream)}` });

    await mkdir(root, { recursive: true, mode: 0o700 });
    await requirePrivate(root);
    await cleanStaging(root, now());
    const id = randomBytes(16).toString('hex');
    const dir = path.join(root, id);
    await mkdir(path.join(dir, 'files'), { recursive: true, mode: 0o700 });
    const manifest: Manifest = { version: 1, name, files: [] };
    for (const entry of entries) {
      const bytes = contents.get(entry)!;
      const target = path.join(dir, 'files', ...entry.path.split('/'));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes, { mode: entry.executable ? 0o755 : 0o644 });
      await chmod(target, entry.executable ? 0o755 : 0o644);
      manifest.files.push({ path: entry.path, size: bytes.length, sha256: sha256(bytes), executable: entry.executable });
    }
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    return {
      ok: true,
      id,
      name,
      description: oneLine(description),
      installFolder,
      exists,
      source: handle.origin,
      stagedFolder: path.join(dir, 'files'),
      files: entries.map((entry) => ({ path: entry.path, size: entry.size, kind: kinds.get(entry)! })),
      totalBytes: listedBytes,
      estimatedTokens,
      flags,
      licenceFiles,
      comment,
    };
  } finally {
    await handle.dispose();
  }
}

/** Flags about files that are not plain text: binary files, and scripts with whether the agent can run them. */
function fileFlags(entries: SourceEntry[], kinds: Map<SourceEntry, FileKind>, tools: string[] | undefined): Flag[] {
  const flags: Flag[] = [];
  const hasBash = tools?.map((tool) => tool.toLowerCase()).includes('bash');
  for (const entry of entries) {
    const kind = kinds.get(entry);
    if (kind === 'binary') flags.push({ code: 'binary_file', message: `${entry.path} is not text` });
    if (kind === 'script') {
      const runs = tools === undefined ? 'it runs only if the agent has bash' : hasBash ? 'the agent has bash, so it can run' : 'the agent has no bash, so it cannot run';
      flags.push({ code: 'script', message: `${entry.path} is a script; ${runs}` });
    }
  }
  return flags;
}

/** Tool names the text uses that the agent's tools do not hold; advisory, and skipped when the tools are unknown. */
function toolNameFlags(entries: SourceEntry[], kinds: Map<SourceEntry, FileKind>, contents: Map<SourceEntry, Buffer>, tools: string[] | undefined): Flag[] {
  if (tools === undefined) return [];
  const have = new Set(tools.map((tool) => tool.toLowerCase()));
  const used = new Set<string>();
  for (const entry of entries) {
    if (kinds.get(entry) === 'binary') continue;
    const text = contents.get(entry)!.toString('utf8');
    for (const match of text.matchAll(CLAUDE_TOOLS)) used.add(match[1]!);
    for (const match of text.matchAll(PI_TOOLS)) used.add(match[1]!);
  }
  return [...used].sort().filter((tool) => !have.has(tool.toLowerCase())).map((tool) => ({ code: 'tool_not_available', message: `the text names the tool ${tool}, which the agent does not have` }));
}
