import { createRequire as __subzeroCreateRequire } from 'node:module';
const require = __subzeroCreateRequire(import.meta.url);

// src/mcp/prompt-hook.ts
import { realpathSync } from "node:fs";

// src/mcp/parent-session.ts
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
function setting(value) {
  if (value === void 0 || value === "" || /^\$\{[^}]*\}$/.test(value)) return void 0;
  return value;
}
function dataDir(env) {
  return setting(env.SUBZERO_DATA) ?? setting(env.CLAUDE_PLUGIN_DATA) ?? path.join(homedir(), ".subzero");
}
function projectKey(projectRoot) {
  return createHash("sha256").update(projectRoot).digest("hex").slice(0, 16);
}
var SESSION_TTL_MS = 7 * 24 * 3600 * 1e3;
function sessionFolder(dir, projectRoot) {
  return path.join(dir, "sessions", projectKey(projectRoot));
}
var CALL_TTL_MS = 3600 * 1e3;
function atomicWrite(file, text) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 448 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 384 });
  renameSync(tmp, file);
}
function promptFile(dir, projectRoot, sessionId) {
  return path.join(sessionFolder(dir, projectRoot), "prompts", `${createHash("sha256").update(sessionId).digest("hex").slice(0, 32)}.json`);
}
function writePromptMarker(dir, projectRoot, sessionId, time = Date.now()) {
  atomicWrite(promptFile(dir, projectRoot, sessionId), JSON.stringify({ sessionId, at: time }) + "\n");
}

// src/mcp/prompt-hook.ts
try {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const project = setting(process.env.CLAUDE_PROJECT_DIR);
  if (typeof input.session_id === "string" && input.session_id.trim() !== "" && project) {
    writePromptMarker(dataDir(process.env), realpathSync(project), input.session_id, Date.now());
  }
} catch {
}
process.exit(0);
