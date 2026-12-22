// Stages the standalone Antigravity plugin bundle in dist-antigravity-plugin/.
// Run `npm run release:antigravity:build` so dist/server.js is freshly built first.
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist-antigravity-plugin');
const SERVER_BUNDLE = path.join(ROOT, 'dist', 'server.js');
const PLUGIN_SRC = path.join(ROOT, 'antigravity-plugin');

if (!existsSync(SERVER_BUNDLE)) {
  console.error('dist/server.js is missing; run `npm run build` first.');
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

rmSync(OUT, { recursive: true, force: true });
mkdirSync(path.join(OUT, 'dist'), { recursive: true });

copyFileSync(SERVER_BUNDLE, path.join(OUT, 'dist', 'server.js'));
copyFileSync(path.join(ROOT, 'LICENSE'), path.join(OUT, 'LICENSE'));

// Copy native Antigravity plugin rules and skills.
cpSync(path.join(PLUGIN_SRC, 'rules'), path.join(OUT, 'rules'), { recursive: true });
cpSync(path.join(PLUGIN_SRC, 'skills'), path.join(OUT, 'skills'), { recursive: true });

// Native Antigravity plugin manifest.
writeFileSync(
  path.join(OUT, 'plugin.json'),
  `${JSON.stringify(
    {
      name: 'subzero',
      repository: pkg.repository,
    },
    null,
    2,
  )}\n`,
);

// So Node reads the ESM dist/server.js bundle as a module outside the repo root.
writeFileSync(
  path.join(OUT, 'package.json'),
  `${JSON.stringify({ name: 'subzero-antigravity-plugin', version: pkg.version, private: true, type: 'module' }, null, 2)}\n`,
);

// Stdio MCP server config for Antigravity.
writeFileSync(
  path.join(OUT, 'mcp_config.json'),
  `${JSON.stringify(
    {
      mcpServers: {
        subzero: {
          command: 'node',
          args: ['./dist/server.js'],
          env: {
            SUBZERO_PARENT_ADAPTER: 'antigravity',
          },
        },
      },
    },
    null,
    2,
  )}\n`,
);

console.log(`Built Antigravity plugin at ${OUT}`);
