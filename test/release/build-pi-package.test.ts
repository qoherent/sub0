import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { tempDir } from '../helpers.js';

const root = path.resolve(import.meta.dirname, '..', '..');
const script = path.join(root, 'scripts', 'build-pi-package.mjs');
const guide = path.join(root, 'skills', 'init', 'guided-init.md');
const agentGuide = path.join(root, 'skills', 'new-agent', 'guided-agent.md');
const archetypes = path.join(root, 'skills', 'new-agent', 'archetypes.md');
const skillSourceBundle = path.join(root, 'dist', 'skill-source.js');

/** The newest modification time among the bundle's inputs: the sources, the guide and the build script. */
function newestInput(): number {
  const files = [guide, agentGuide, archetypes, path.join(root, 'build.mjs'), ...readdirSync(path.join(root, 'src'), { recursive: true, encoding: 'utf8' }).map((f) => path.join(root, 'src', f))];
  return Math.max(...files.map((file) => statSync(file).mtimeMs));
}

beforeAll(() => {
  const bundle = path.join(root, 'dist', 'pi-extension.js');
  if (existsSync(bundle) && existsSync(skillSourceBundle) && statSync(bundle).mtimeMs >= newestInput() && statSync(skillSourceBundle).mtimeMs >= newestInput()) return;
  const built = spawnSync('npm', ['run', 'build'], { cwd: root, encoding: 'utf8' });
  if (built.status !== 0) throw new Error(`build failed: ${built.stderr}`);
}, 180_000);

describe('pi package staging', () => {
  it('stages the extension, the skill-source script, license, changelog and host-provided peers', () => {
    const out = tempDir();
    const run = spawnSync(process.execPath, [script, '--out', out], { cwd: root, encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    expect(readdirSync(out).sort()).toEqual(['CHANGELOG.md', 'LICENSE', 'dist', 'package.json']);
    expect(readdirSync(path.join(out, 'dist')).sort()).toEqual(['pi-extension.js', 'skill-source.js']);
    const manifest = JSON.parse(readFileSync(path.join(out, 'package.json'), 'utf8'));
    expect(manifest.version).toBe(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version);
    expect(manifest.version).toBe(JSON.parse(readFileSync(path.join(root, '.claude-plugin/plugin.json'), 'utf8')).version);
    expect(manifest.keywords).toContain('pi-package');
    // skill-source.js is not an extension: pi must not load it.
    expect(manifest.pi.extensions).toEqual(['./dist/pi-extension.js']);
    expect(manifest.peerDependencies).toMatchObject({ '@earendil-works/pi-coding-agent': '*', typebox: '*' });
    expect(manifest.dependencies).toBeUndefined();
    expect(existsSync(path.join(out, 'dist', 'pi-extension.js'))).toBe(true);
    const bundle = readFileSync(path.join(out, 'dist', 'pi-extension.js'), 'utf8');
    expect(bundle).not.toMatch(/node_modules\/(?:typebox|@earendil-works)\//);
    // The guided init text is embedded in the bundle, since the package ships no skills folder.
    expect(bundle).toContain(JSON.stringify('Ask about `medium` first, because it is required.').slice(1, -1));
    // The new-agent guide and its archetype table are embedded too.
    expect(bundle).toContain(JSON.stringify('You help the user turn a goal into one agent entry').slice(1, -1));
    expect(bundle).toContain(JSON.stringify('Four measured starting points for an agent').slice(1, -1));
    expect(spawnSync(process.execPath, [script, '--out', out], { cwd: root, encoding: 'utf8' }).status).toBe(0);
    writeFileSync(path.join(out, 'dist', 'stray.js'), 'stray');
    expect(spawnSync(process.execPath, [script, '--out', out], { cwd: root, encoding: 'utf8' }).status).not.toBe(0);
    rmSync(path.join(out, 'dist', 'stray.js'));
    writeFileSync(path.join(out, 'keep.txt'), 'keep');
    expect(spawnSync(process.execPath, [script, '--out', out], { cwd: root, encoding: 'utf8' }).status).not.toBe(0);
    expect(readFileSync(path.join(out, 'keep.txt'), 'utf8')).toBe('keep');
  });
});

describe('pi package staging with a missing file', () => {
  it('fails with the missing-file message when dist/skill-source.js is missing', () => {
    const source = tempDir();
    mkdirSync(path.join(source, 'dist'), { recursive: true });
    mkdirSync(path.join(source, '.claude-plugin'));
    for (const file of ['package.json', 'LICENSE', 'CHANGELOG.md', '.claude-plugin/plugin.json', 'dist/pi-extension.js']) cpSync(path.join(root, file), path.join(source, file));
    const run = spawnSync(process.execPath, [script, '--root', source, '--out', path.join(tempDir(), 'out')], { cwd: root, encoding: 'utf8' });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('dist/skill-source.js is missing');
  });
});
