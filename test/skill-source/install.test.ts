import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { install } from '../../src/skill-source/install.js';
import { SourceError } from '../../src/skill-source/parse.js';
import { stage } from '../../src/skill-source/stage.js';
import { tempDir } from '../helpers.js';
import { fixtureRepo, git } from './helpers.js';

const SKILL = '---\nname: sec\ndescription: Security.\n---\nBody\n';
const URL_OF = 'https://github.com/octo/skills/tree/main/skills/sec';

async function staged(extra: Record<string, string | { content: string; executable?: boolean }> = {}) {
  const fixture = fixtureRepo({ 'skills/sec/SKILL.md': SKILL, 'skills/sec/cloud.md': 'cloud\n', 'skills/sec/run.sh': { content: '#!/bin/sh\necho 1\n', executable: true }, ...extra });
  const root = tempDir('subzero-project-');
  const summary = await stage({ source: URL_OF, projectRoot: root }, fixture.stage);
  return { fixture, root, summary, stagingRoot: fixture.stage.stagingRoot!, deps: { stagingRoot: fixture.stage.stagingRoot! } };
}

async function refusal(promise: Promise<unknown>): Promise<SourceError> {
  try { await promise; } catch (err) { return err as SourceError; }
  throw new Error('expected a refusal');
}

describe('install', () => {
  it('AE17: copies the files byte-identical to the fixture commit and keeps the executable bit', async () => {
    const { fixture, root, summary, deps } = await staged();
    const result = await install({ id: summary.id, projectRoot: root }, deps);
    expect(result).toMatchObject({ ok: true, name: 'sec', installed: '.agents/subzero-skills/sec', replaced: false });
    const dest = path.join(root, '.agents', 'subzero-skills', 'sec');
    const expected = (file: string) => git(fixture.root, '--git-dir', path.join(fixture.root, 'octo', 'skills.git'), 'show', `${fixture.head}:skills/sec/${file}`);
    for (const file of ['SKILL.md', 'cloud.md', 'run.sh']) expect(readFileSync(path.join(dest, file), 'utf8').trim()).toBe(expected(file));
    expect(statSync(path.join(dest, 'run.sh')).mode & 0o111).not.toBe(0);
    expect(statSync(path.join(dest, 'cloud.md')).mode & 0o111).toBe(0);
    expect(readdirSync(path.join(root, '.agents', 'subzero-skills'))).toEqual(['sec']);
  });

  it('AE27: refuses an existing folder, and with replace removes only that folder and writes the new one', async () => {
    const { root, summary, deps } = await staged();
    const skills = path.join(root, '.agents', 'subzero-skills');
    mkdirSync(path.join(skills, 'sec'), { recursive: true });
    writeFileSync(path.join(skills, 'sec', 'old.md'), 'old');
    mkdirSync(path.join(skills, 'other'));
    writeFileSync(path.join(skills, 'other', 'keep.md'), 'keep');
    expect((await refusal(install({ id: summary.id, projectRoot: root }, deps))).code).toBe('exists');
    expect(existsSync(path.join(skills, 'sec', 'old.md'))).toBe(true);
    const result = await install({ id: summary.id, projectRoot: root, replace: true }, deps);
    expect(result.replaced).toBe(true);
    expect(existsSync(path.join(skills, 'sec', 'old.md'))).toBe(false);
    expect(existsSync(path.join(skills, 'sec', 'cloud.md'))).toBe(true);
    expect(readFileSync(path.join(skills, 'other', 'keep.md'), 'utf8')).toBe('keep');
    expect(readdirSync(skills).sort()).toEqual(['other', 'sec']);
  });

  it('refuses a staged file edited after staging, a file added, and writes nothing', async () => {
    const { root, summary, deps } = await staged();
    writeFileSync(path.join(summary.stagedFolder, 'cloud.md'), 'tampered\n');
    expect((await refusal(install({ id: summary.id, projectRoot: root }, deps))).code).toBe('stage_changed');
    expect(existsSync(path.join(root, '.agents'))).toBe(false);
    writeFileSync(path.join(summary.stagedFolder, 'cloud.md'), 'cloud\n');
    writeFileSync(path.join(summary.stagedFolder, 'extra.md'), 'added\n');
    expect((await refusal(install({ id: summary.id, projectRoot: root }, deps))).code).toBe('stage_changed');
    expect(existsSync(path.join(root, '.agents'))).toBe(false);
  });

  it('refuses a deleted staging folder, and an id that is not the exact form stage prints', async () => {
    const { root, summary, stagingRoot, deps } = await staged();
    for (const id of ['', '../x', 'A'.repeat(32), summary.id.slice(1), `${summary.id}/..`, 'a/b', `${summary.id}\n`]) {
      expect((await refusal(install({ id, projectRoot: root }, deps))).code, JSON.stringify(id)).toBe('stage_missing');
    }
    rmSync(path.join(stagingRoot, summary.id), { recursive: true });
    expect((await refusal(install({ id: summary.id, projectRoot: root }, deps))).code).toBe('stage_missing');
  });

  it('refuses a manifest edited to carry a folder name or a path outside the rules, even with matching hashes', async () => {
    for (const edit of [
      (m: { name: string }) => { m.name = '../escape'; },
      (m: { name: string }) => { m.name = 'A B'; },
      (m: { files: { path: string }[] }) => { m.files[0]!.path = '../evil'; },
      (m: { files: { path: string }[] }) => { m.files[0]!.path = 'a/.git/config'; },
      (m: { files: { path: string }[] }) => { m.files[0]!.path = 'x\ny'; },
      (m: { files: { path: string }[] }) => { m.files.push({ ...m.files[0]!, path: m.files[0]!.path.toUpperCase() }); },
    ]) {
      const { root, summary, stagingRoot, deps } = await staged();
      const file = path.join(stagingRoot, summary.id, 'manifest.json');
      const manifest = JSON.parse(readFileSync(file, 'utf8'));
      edit(manifest);
      writeFileSync(file, JSON.stringify(manifest));
      const err = await refusal(install({ id: summary.id, projectRoot: root }, deps));
      expect(['bad_name', 'stage_changed']).toContain(err.code);
      expect(existsSync(path.join(root, '.agents'))).toBe(false);
    }
  });

  it('writes only under .agents/subzero-skills and leaves no temporary folder after a refusal', async () => {
    const { root, summary, deps } = await staged();
    const skills = path.join(root, '.agents', 'subzero-skills');
    await install({ id: summary.id, projectRoot: root }, deps);
    expect(readdirSync(path.join(root, '.agents'))).toEqual(['subzero-skills']);
    await refusal(install({ id: summary.id, projectRoot: root }, deps));
    expect(readdirSync(skills)).toEqual(['sec']);
    chmodSync(skills, 0o755);
  });
});
