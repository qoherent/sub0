import { mkdirSync, symlinkSync, writeFileSync, chmodSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openLocal } from '../../src/skill-source/local.js';
import { tempDir } from '../helpers.js';

function skillFolder(extra: (dir: string) => void = () => {}): string {
  const dir = tempDir('subzero-local-');
  writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: local-one\ndescription: Local.\n---\n');
  mkdirSync(path.join(dir, 'sub'));
  writeFileSync(path.join(dir, 'sub', 'a.md'), 'a\n');
  extra(dir);
  return dir;
}

describe('openLocal', () => {
  it('lists files with sizes and the executable bit, walking folders', async () => {
    const dir = skillFolder((d) => { writeFileSync(path.join(d, 'run.sh'), '#!/bin/sh\n'); chmodSync(path.join(d, 'run.sh'), 0o755); });
    const handle = await openLocal(dir);
    const { entries, skipped } = await handle.list();
    expect(entries.map((entry) => entry.path)).toEqual(['SKILL.md', 'run.sh', 'sub/a.md']);
    expect(entries.find((entry) => entry.path === 'run.sh')).toMatchObject({ executable: true, size: 10 });
    expect(skipped).toEqual([]);
    expect((await handle.read(entries[2]!)).toString()).toBe('a\n');
    expect(handle.origin).toEqual({ kind: 'local', path: statSync(dir).isDirectory() ? (await import('node:fs')).realpathSync(dir) : dir });
  });

  it('AE20: leaves out a symlink to a file outside the folder and names it, and never reads it', async () => {
    const dir = skillFolder((d) => { symlinkSync('/etc/passwd', path.join(d, 'passwd')); symlinkSync('sub', path.join(d, 'linkdir')); });
    const { entries, skipped } = await (await openLocal(dir)).list();
    expect(entries.map((entry) => entry.path)).toEqual(['SKILL.md', 'sub/a.md']);
    expect(skipped).toEqual([{ path: 'linkdir', kind: 'link' }, { path: 'passwd', kind: 'link' }]);
  });

  it('refuses a folder that holds a .git part, and a path with a newline in a file name', async () => {
    const withGit = skillFolder((d) => { mkdirSync(path.join(d, '.git')); writeFileSync(path.join(d, '.git', 'config'), 'x'); });
    await expect((await openLocal(withGit)).list()).rejects.toMatchObject({ code: 'bad_source' });
    const withNewline = skillFolder((d) => writeFileSync(path.join(d, 'a\nb'), 'x'));
    await expect((await openLocal(withNewline)).list()).rejects.toMatchObject({ code: 'bad_source' });
  });

  it('stops at the file ceiling while walking, and reports a missing folder or a file as unreadable', async () => {
    const big = skillFolder((d) => { for (let i = 0; i < 201; i += 1) writeFileSync(path.join(d, `f${i}.md`), 'x'); });
    await expect((await openLocal(big)).list()).rejects.toMatchObject({ code: 'too_large' });
    await expect(openLocal(path.join(tempDir(), 'nope'))).rejects.toMatchObject({ code: 'unreadable' });
    const file = path.join(skillFolder(), 'SKILL.md');
    await expect(openLocal(file)).rejects.toMatchObject({ code: 'unreadable' });
  });
});
