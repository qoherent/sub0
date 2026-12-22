import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'dist-antigravity-plugin');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('Antigravity plugin bundle', () => {
  it.skipIf(!existsSync(path.join(OUT, 'mcp_config.json')))(
    'emits valid plugin metadata and answers initialize + tools/list outside the repo root',
    async () => {
      const pluginJson = JSON.parse(readFileSync(path.join(OUT, 'plugin.json'), 'utf8'));
      expect(pluginJson.name).toBe('subzero');

      const pkgJson = JSON.parse(readFileSync(path.join(OUT, 'package.json'), 'utf8'));
      expect(pkgJson.type).toBe('module');

      expect(existsSync(path.join(OUT, 'LICENSE'))).toBe(true);
      expect(existsSync(path.join(OUT, 'rules', 'AGENTS.md'))).toBe(true);
      expect(existsSync(path.join(OUT, 'skills', 'subzero', 'SKILL.md'))).toBe(true);

      const mcpConfig = JSON.parse(readFileSync(path.join(OUT, 'mcp_config.json'), 'utf8'));
      const entry = mcpConfig.mcpServers.subzero;
      expect(entry.env.SUBZERO_PARENT_ADAPTER).toBe('antigravity');

      const outsideCwd = mkdtempSync(path.join(tmpdir(), 'subzero-ag-outside-'));
      dirs.push(outsideCwd);

      const transport = new StdioClientTransport({
        command: entry.command,
        args: entry.args.map((arg: string) => (arg.startsWith('./') ? path.join(OUT, arg) : arg)),
        env: { ...process.env, ...entry.env, SUBZERO_PROJECT_DIR: outsideCwd },
        cwd: outsideCwd,
      });
      const client = new Client({ name: 'smoke-client', version: '0.0.1' });
      try {
        await client.connect(transport);
        const { tools } = await client.listTools();
        const names = tools.map((t) => t.name).sort();
        expect(names).toEqual(['await', 'cancel', 'continue', 'delegate', 'discard', 'tasks']);
        const delegate = tools.find((t) => t.name === 'delegate')!;
        expect(delegate.inputSchema.properties).toHaveProperty('meta');
        expect(delegate.inputSchema.properties).toHaveProperty('key');
        expect(tools.find((t) => t.name === 'await')!.inputSchema.properties).toHaveProperty('wait_for');
      } finally {
        await client.close();
      }
    },
  );
});
