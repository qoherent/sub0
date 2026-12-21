import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { LoadError, STARTER_LIMITS, loadCatalog, type AgentCatalog } from '../../src/config/agent-config.js';
import { tempDir, useGlobalConfig } from '../helpers.js';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const FILE = path.join(REPO, 'skills', 'new-agent', 'archetypes.md');
const RAW = existsSync(FILE) ? readFileSync(FILE, 'utf8') : '';
const STARTER = () => ({ general: ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'], fallback: ['read', 'grep', 'find', 'ls'] });

const TIERS = `models:
  tiers:
    small: { host: pi, model: local/s, thinking: low }
    medium: { host: pi, model: local/m, thinking: medium }
    large: { host: pi, model: local/l, thinking: high }
`;

/** The `### <name>` sections of the document, each with its yaml block. */
function presets(): Map<string, string> {
  const found = new Map<string, string>();
  for (const part of RAW.split(/^### /m).slice(1)) {
    const name = part.split('\n', 1)[0]!.trim();
    const block = /```yaml\n([\s\S]*?)\n```/.exec(part);
    if (block !== null) found.set(name, block[1]! + '\n');
  }
  return found;
}

/** A project with the three tiers and the preset appended to its agent file. */
function load(yaml: string, tiers = TIERS): AgentCatalog {
  const root = tempDir('subzero-archetypes-');
  mkdirSync(path.join(root, '.agents'), { recursive: true });
  writeFileSync(path.join(root, '.agents', 'subzero.yaml'), `${tiers}${yaml}`);
  return loadCatalog(root, { starterAgents: STARTER });
}

const EXPECTED = {
  explorer: { workspace: 'shared', tier: 'small', idleTimeout: 900, maxTurns: 50, maxTokens: 20_000_000, tools: ['read', 'grep', 'find', 'ls'] },
  builder: { workspace: 'worktree', tier: 'medium', idleTimeout: 1200, maxTurns: 140, maxTokens: 40_000_000, tools: ['read', 'edit', 'write', 'bash', 'grep', 'find', 'ls'] },
  reviewer: { workspace: 'shared', tier: 'medium', idleTimeout: 1200, maxTurns: 80, maxTokens: 30_000_000, tools: ['read', 'bash', 'grep', 'find', 'ls'] },
  trainer: { workspace: 'worktree', tier: 'medium', idleTimeout: 1800, maxTurns: 140, maxTokens: 40_000_000, tools: ['read', 'edit', 'write', 'bash', 'grep', 'find', 'ls'] },
} as const;

describe('skills/new-agent/archetypes.md', () => {
  beforeEach(() => {
    useGlobalConfig('routing:\n  hook: false\n');
  });

  it('holds the four archetype sections, each with one yaml preset', () => {
    expect([...presets().keys()]).toEqual(['explorer', 'builder', 'reviewer', 'trainer']);
  });

  it.each(Object.entries(EXPECTED))('AE6: the %s preset loads and resolves to the values of the table', (name, expected) => {
    const catalog = load(presets().get(name)!);
    expect(catalog.entries.get(name)).toMatchObject(expected);
  });

  it('reads the trainer await block back as heartbeat 600 and max_heartbeat 3600', () => {
    expect(load(presets().get('trainer')!).awaitSettings).toMatchObject({ heartbeat: 600, maxHeartbeat: 3600 });
  });

  it('AE6: a preset whose tier the project does not define fails to load and names the tier', () => {
    const noLarge = TIERS.replace(/ {4}large:.*\n/, '');
    const preset = presets().get('reviewer')!.replace('tier: medium', 'tier: large');
    expect(() => load(preset, noLarge)).toThrow(LoadError);
    expect(() => load(preset, noLarge)).toThrow(/large/);
    expect(() => load(presets().get('explorer')!, 'models:\n  tiers:\n    medium: { host: pi, model: local/m, thinking: low }\n')).toThrow(/small/);
  });

  it('keeps edit and write out of the explorer and reviewer, and bash out of the explorer', () => {
    const catalog = (name: string) => load(presets().get(name)!).entries.get(name)!.tools;
    for (const name of ['explorer', 'reviewer']) {
      expect(catalog(name)).not.toContain('edit');
      expect(catalog(name)).not.toContain('write');
    }
    expect(catalog('explorer')).not.toContain('bash');
  });

  it('keeps the starter limits equal to the builder (general) and the explorer (fallback)', () => {
    expect(STARTER_LIMITS.general).toEqual({ max_turns: EXPECTED.builder.maxTurns, max_tokens: EXPECTED.builder.maxTokens });
    expect(STARTER_LIMITS.fallback).toEqual({ max_turns: EXPECTED.explorer.maxTurns, max_tokens: EXPECTED.explorer.maxTokens });
  });

  it('AE7: the scaling section holds the formula, the floors and a 32K row that stops at the writer floor', () => {
    const scaling = RAW.slice(RAW.indexOf('## Scaling to your model'), RAW.indexOf('## Why the starter files'));
    expect(scaling).toContain('baseline x min(1, usable context / 200K)');
    expect(scaling).toContain('5,000,000 for a read-only role');
    expect(scaling).toContain('10,000,000 for a writer');
    const row = /^\| 32K \| ([\d,]+) \(the floor\) \| ([\d,]+) \(the floor\) \|$/m.exec(scaling);
    expect(row).not.toBeNull();
    const writer = Number(row![1]!.replaceAll(',', ''));
    expect(writer).toBe(10_000_000);
    expect(writer).toBeLessThan(EXPECTED.builder.maxTokens);
    expect(/^\| 64K \| 12,800,000 \| 6,400,000 \|$/m.test(scaling)).toBe(true);
  });

  it('gives each archetype a Provenance line that names a benchmark or says not tied to a run group', () => {
    for (const [name] of presets()) {
      const section = RAW.slice(RAW.indexOf(`### ${name}\n`)).split(/^### |^## /m)[1] ?? '';
      const provenance = /Provenance: ([\s\S]*?)\n\n/.exec(section)?.[1] ?? '';
      expect(provenance, name).toMatch(/commit0\/tinydb|commit0\/minitorch|mle_bench\/spaceship-titanic|not tied to a run group/);
    }
  });

  it('states each model context figure once', () => {
    for (const figure of ['471,859', '235,929', '8,192']) expect(RAW.split(figure)).toHaveLength(2);
  });

  it('says max_tokens counts cache reads, and says why starters carry no idle_timeout', () => {
    expect(RAW.replace(/\s+/g, ' ')).toContain('`max_tokens` counts cache reads');
    expect(RAW).toContain('## Why the starter files carry no `idle_timeout`');
  });

  it('has no em dash, no banned words, and only links that resolve', () => {
    expect(RAW).not.toContain('—');
    expect(RAW).not.toMatch(/\b(seamless(ly)?|powerful|robust|leverage|supercharge|effortless(ly)?|cutting-edge)\b/i);
    for (const link of [...RAW.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]!)) {
      if (/^[a-z]+:/i.test(link) || link.startsWith('#')) continue;
      expect(existsSync(path.resolve(path.dirname(FILE), link.split('#')[0]!)), `links to ${link}`).toBe(true);
    }
  });
});
