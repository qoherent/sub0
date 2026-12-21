import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { runCli } from '../../src/cli/cli.js';
import { tempDir, kernelWithPort, manualPort } from '../helpers.js';

const root = path.resolve(import.meta.dirname, '..', '..');
const bundle = path.join(root, 'dist', 'skill-source.js');
const GIT_ENV = { PATH: process.env.PATH ?? '', HOME: tempDir('subzero-home-'), SUBZERO_TEST: '1' };

beforeAll(() => {
  if (existsSync(bundle) && statSync(bundle).mtimeMs >= newest()) return;
  const built = spawnSync('npm', ['run', 'build'], { cwd: root, encoding: 'utf8' });
  if (built.status !== 0) throw new Error(`build failed: ${built.stderr}`);
}, 180_000);

function newest(): number {
  const files = spawnSync('find', ['src/skill-source', '-name', '*.ts'], { cwd: root, encoding: 'utf8' }).stdout.trim().split('\n');
  return Math.max(...files.map((file) => statSync(path.join(root, file)).mtimeMs), statSync(path.join(root, 'build.mjs')).mtimeMs);
}

/** The bundle copied to a folder with no node_modules around it, run with an explicit project folder. */
function runBundle(args: string[], project: string, tmp: string, extraEnv: NodeJS.ProcessEnv = {}) {
  const bare = tempDir('subzero-bare-');
  const copy = path.join(bare, 'skill-source.js');
  copyFileSync(bundle, copy);
  const run = spawnSync(process.execPath, [copy, ...args], { cwd: bare, encoding: 'utf8', env: { ...GIT_ENV, SUBZERO_PROJECT_DIR: project, TMPDIR: tmp, ...extraEnv } });
  return { status: run.status, out: run.stdout, err: run.stderr };
}

/** The staging id and folder differ between two runs, so they are masked before comparing. */
const masked = (text: string) => text.replace(/[0-9a-f]{32}/g, '<id>').replace(/"stagedFolder": "[^"]*"/, '"stagedFolder": "<folder>"');

describe('the standalone skill-source bundle', () => {
  it('holds no import of a pi or typebox package', () => {
    const text = readFileSync(bundle, 'utf8');
    expect(text).not.toMatch(/from ["']@earendil-works\//);
    expect(text).not.toMatch(/from ["']typebox/);
    expect(text).not.toMatch(/require\(["']@earendil-works\//);
  });

  it('AE28: prints the same JSON as the subzero verb for a local fixture, and runs with no node_modules around it', async () => {
    const source = tempDir('subzero-skill-src-');
    writeFileSync(path.join(source, 'SKILL.md'), '---\nname: mine\ndescription: A local skill.\n---\nBody\n');
    mkdirSync(path.join(source, 'sub'));
    writeFileSync(path.join(source, 'sub', 'a.md'), 'a\n');
    const project = tempDir('subzero-project-');
    const tmp = tempDir('subzero-tmp-');
    const viaBundle = runBundle(['stage', source, '--tools', 'read', '--context-window', '131072'], project, tmp);
    expect(viaBundle.status, viaBundle.err).toBe(0);
    const out: string[] = [];
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = tempDir('subzero-tmp-');
    try {
      const code = await runCli(['skill', 'stage', source, '--tools', 'read', '--context-window', '131072'], { out: (t) => out.push(t), err: () => {} }, {
        env: { SUBZERO_PROJECT_DIR: project }, warn: () => {}, interactive: false, kernel: kernelWithPort(manualPort().port),
      });
      expect(code).toBe(0);
    } finally {
      if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous;
    }
    expect(masked(viaBundle.out.trim())).toBe(masked(out.join('\n')));
    const id = JSON.parse(viaBundle.out).id as string;
    const installed = runBundle(['install', id], project, tmp);
    expect(installed.status, installed.err).toBe(0);
    expect(readFileSync(path.join(project, '.agents', 'subzero-skills', 'mine', 'sub', 'a.md'), 'utf8')).toBe('a\n');
  });

  it('prints a refusal as ok: false with its code and exits 1, and a malformed call prints the usage and exits 2', () => {
    const project = tempDir('subzero-project-');
    const tmp = tempDir('subzero-tmp-');
    const refused = runBundle(['stage', 'security-review'], project, tmp);
    expect(runBundle(['stage', 'http://github.com/a/b/tree/main/x'], project, tmp).status).toBe(1);
    expect(runBundle(['stage', 'https://example.com/a/b/tree/main/x'], project, tmp).status).toBe(1);
    expect(refused.status).toBe(1);
    expect(JSON.parse(refused.out)).toMatchObject({ ok: false, code: 'bad_source' });
    const usage = runBundle(['stage'], project, tmp);
    expect(usage.status).toBe(2);
    expect(usage.err).toMatch(/subzero skill stage <source>/);
  });
});
