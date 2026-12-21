// @sigil implements design/skill-source.sigil SkillSource (local)
//
// Reads a skill from a folder on this machine the way the GitHub read lists a repository
// folder: files only. Links and special files are left out and named, and the same ceilings
// and path rules apply, so both kinds of source reach the staging step in one shape.
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { badEntryPath, MAX_FILES, SourceError } from './parse.js';
import type { SkippedEntry, SourceEntry, SourceHandle } from './github.js';

/** Open a local folder; it must exist and hold a SKILL.md at its top. */
export async function openLocal(folder: string): Promise<SourceHandle> {
  let root: string;
  try {
    root = await realpath(folder);
    if (!(await stat(root)).isDirectory()) throw new Error('not a folder');
  } catch {
    throw new SourceError('unreadable', `${folder} is not a folder that can be read`);
  }
  return {
    origin: { kind: 'local', path: root },
    async list() {
      const entries: SourceEntry[] = [];
      const skipped: SkippedEntry[] = [];
      const walk = async (dir: string, prefix: string): Promise<void> => {
        for (const name of (await readdir(dir)).sort()) {
          const relative = prefix === '' ? name : `${prefix}/${name}`;
          const reason = badEntryPath(relative);
          if (reason !== undefined) throw new SourceError('bad_source', `the folder holds ${reason}: ${JSON.stringify(relative)}`);
          const absolute = path.join(dir, name);
          const info = await lstat(absolute);
          if (info.isSymbolicLink()) skipped.push({ path: relative, kind: 'link' });
          else if (info.isDirectory()) await walk(absolute, relative);
          else if (info.isFile()) {
            entries.push({ path: relative, size: info.size, executable: (info.mode & 0o111) !== 0, handle: absolute });
            if (entries.length > MAX_FILES) throw new SourceError('too_large', `the folder holds more than ${MAX_FILES} files`);
          }
          else skipped.push({ path: relative, kind: 'special' });
        }
      };
      await walk(root, '');
      return { entries, skipped };
    },
    async read(entry) {
      const bytes = await readFile(entry.handle);
      if (bytes.length !== entry.size) throw new SourceError('unreadable', `${entry.path} changed while it was read`);
      return bytes;
    },
    async dispose() {},
  };
}
