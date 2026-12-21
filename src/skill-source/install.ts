// @sigil implements design/skill-source.sigil SkillSource (install)
//
// `skill install`: copy a staged skill into `.agents/subzero-skills/<name>/` of the project,
// and only what the manifest of its stage binds. The staged files are hashed again first, so
// what the person saw in the summary is what lands. The copy goes into a sibling folder and is
// renamed into place, so a failure leaves no half-installed skill.
import { chmod, cp, lstat, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { badEntryPath, caseDuplicate, isSkillName, SourceError } from './parse.js';
import { requirePrivate, sha256, SKILLS_FOLDER, STAGE_ID, stagingRootDefault, type Manifest } from './stage.js';

export interface InstallRequest {
  id: string;
  projectRoot: string;
  replace?: boolean;
}

export interface InstallResult {
  ok: true;
  name: string;
  installed: string;
  replaced: boolean;
  files: string[];
}

export interface InstallDeps {
  stagingRoot?: string;
}

const changed = (why: string): SourceError => new SourceError('stage_changed', `the staged skill changed after it was shown: ${why}; stage it again`);

/** Every file under a folder, as slash paths relative to it. */
async function filesUnder(folder: string, prefix = ''): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await filesUnder(path.join(folder, entry.name), relative)));
    else found.push(relative);
  }
  return found;
}

/** The manifest of a stage, re-validated: nothing in it is trusted because stage wrote it. */
async function readManifest(dir: string): Promise<Manifest> {
  let raw: string;
  try { raw = await readFile(path.join(dir, 'manifest.json'), 'utf8'); } catch { throw new SourceError('stage_missing', 'there is no staged skill with that id; stage it again'); }
  let manifest: Manifest;
  try { manifest = JSON.parse(raw) as Manifest; } catch { throw changed('its manifest is not readable'); }
  if (manifest.version !== 1 || typeof manifest.name !== 'string' || !Array.isArray(manifest.files)) throw changed('its manifest has the wrong shape');
  if (!isSkillName(manifest.name)) throw new SourceError('bad_name', 'the staged skill has a name that is not a valid folder name');
  for (const file of manifest.files) {
    if (typeof file.path !== 'string' || typeof file.sha256 !== 'string' || typeof file.size !== 'number' || typeof file.executable !== 'boolean') throw changed('its manifest has the wrong shape');
    if (badEntryPath(file.path) !== undefined) throw changed(`a path in its manifest is not allowed: ${JSON.stringify(file.path)}`);
  }
  if (caseDuplicate(manifest.files.map((file) => file.path)) !== undefined) throw changed('two paths in its manifest differ only in case');
  return manifest;
}

export async function install(request: InstallRequest, deps: InstallDeps = {}): Promise<InstallResult> {
  if (!STAGE_ID.test(request.id)) throw new SourceError('stage_missing', 'the stage id is not one that stage prints');
  const stagingRoot = deps.stagingRoot ?? stagingRootDefault();
  await requirePrivate(stagingRoot);
  const stageDir = path.join(stagingRoot, request.id);
  const manifest = await readManifest(stageDir);
  const filesDir = path.join(stageDir, 'files');
  const present = await filesUnder(filesDir).catch(() => { throw changed('its files are gone'); });
  if (present.length !== manifest.files.length || present.some((file) => !manifest.files.some((entry) => entry.path === file))) throw changed('its list of files is not the one that was shown');
  for (const file of manifest.files) {
    const staged = path.join(filesDir, ...file.path.split('/'));
    const info = await lstat(staged).catch(() => undefined);
    if (info === undefined || !info.isFile()) throw changed(`${file.path} is missing`);
    if (sha256(await readFile(staged)) !== file.sha256) throw changed(`${file.path} differs`);
  }

  const skills = path.join(request.projectRoot, SKILLS_FOLDER);
  const destination = path.join(skills, manifest.name);
  if (path.dirname(destination) !== skills) throw new SourceError('bad_name', 'the skill name would leave the skills folder');
  const exists = await lstat(destination).then(() => true, () => false);
  if (exists && request.replace !== true) throw new SourceError('exists', `${path.join(SKILLS_FOLDER, manifest.name)} already exists; install again with --replace to replace it`);

  await mkdir(skills, { recursive: true });
  const temporary = path.join(skills, `.${manifest.name}.installing-${randomBytes(6).toString('hex')}`);
  try {
    for (const file of manifest.files) {
      const target = path.join(temporary, ...file.path.split('/'));
      await mkdir(path.dirname(target), { recursive: true });
      await cp(path.join(filesDir, ...file.path.split('/')), target);
      // Read-only, so an agent's Edit or Write on an imported file fails: the copy stays what upstream held.
      await chmod(target, file.executable ? 0o555 : 0o444);
    }
    for (const file of manifest.files) {
      if (sha256(await readFile(path.join(temporary, ...file.path.split('/')))) !== file.sha256) throw changed(`${file.path} differs after the copy`);
    }
    if (exists) {
      // The old folder is set aside, not removed, until the new one is in place; only the folder the replacement names moves.
      const aside = path.join(skills, `.${manifest.name}.replaced-${randomBytes(6).toString('hex')}`);
      await rename(destination, aside);
      try {
        await rename(temporary, destination);
      } catch (err) {
        await rename(aside, destination).catch(() => {});
        throw err;
      }
      await rm(aside, { recursive: true, force: true });
    } else {
      await rename(temporary, destination);
    }
  } catch (err) {
    await rm(temporary, { recursive: true, force: true });
    throw err;
  }
  return { ok: true, name: manifest.name, installed: path.join(SKILLS_FOLDER, manifest.name), replaced: exists, files: manifest.files.map((file) => file.path) };
}

