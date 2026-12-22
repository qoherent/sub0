// @sigil implements design/claude-mcp-server.sigil ClaudeMcpServer (process entry)
//
// node dist/server.js, started by Claude Code from the plugin's .mcp.json. The
// project root comes from SUBZERO_PROJECT_DIR or the roots Claude Code reports,
// never from this process's working directory. This entry point imports and
// registers the child driver and the parent adapter this process needs, before its
// first request.
import { randomUUID } from 'node:crypto';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ANTIGRAVITY_HOST, AntigravityDriver } from '../antigravity/driver.js';
import { Kernel } from '../kernel/kernel.js';
import { PI_HOST, PiDriver } from '../pi/driver.js';
import { DelegationService } from '../service/delegation-service.js';
import { dataDir, parentIsNonInteractive, readParentSessionId, removeReadinessMarker, setting, writeReadinessMarker } from './parent-session.js';
import { createSubzeroServer, type McpParentAdapter } from './server.js';

// Stamped by build.mjs from package.json; absent when this file runs unbundled.
declare const __SUBZERO_VERSION__: string | undefined;
const version = typeof __SUBZERO_VERSION__ === 'string' ? __SUBZERO_VERSION__ : undefined;

const env = { ...process.env };
if (setting(env.SUBZERO_PROJECT_DIR) === undefined) delete env.SUBZERO_PROJECT_DIR;

const adapter: McpParentAdapter = setting(env.SUBZERO_PARENT_ADAPTER) === 'antigravity' ? 'antigravity' : 'claude-code';
const isAntigravity = adapter === 'antigravity';
const antigravitySessionId = isAntigravity ? `antigravity-${randomUUID()}` : undefined;

let server: ReturnType<typeof createSubzeroServer>;
const pi = setting(env.SUBZERO_PI);
const agy = setting(env.SUBZERO_AGY);
const piDriver = new PiDriver(pi !== undefined ? { piCommand: [pi] } : {});
const antigravityDriver = new AntigravityDriver(agy !== undefined ? { agyCommand: [agy] } : {});
const kernel = new Kernel();
kernel.registerChildDriver(PI_HOST, piDriver);
kernel.registerChildDriver(ANTIGRAVITY_HOST, antigravityDriver);
kernel.registerParentAdapter(adapter);
const service = new DelegationService({
  env,
  kernel,
  roots: async () => {
    if (!server.getClientCapabilities()?.roots) return [];
    const { roots } = await server.listRoots();
    return roots.map((root) => root.uri);
  },
});
const data = dataDir(env);

// The readiness marker says to the PreToolUse hook that this server can serve its
// project: written once the project root resolves, removed on exit. A killed server
// leaves a marker whose pid is dead, which counts as absent.
let markedRoot: string | undefined;
function markReady(): void {
  if (isAntigravity) return;
  const root = service.projectRoot;
  if (root === undefined || markedRoot !== undefined) return;
  try {
    writeReadinessMarker(data, root, process.pid, process.ppid);
    markedRoot = root;
  } catch {
    // Without a marker the hook lets every spawn through, which is the safe side.
  }
}
process.on('exit', () => {
  if (markedRoot === undefined) return;
  try {
    removeReadinessMarker(data, markedRoot, process.pid);
  } catch {
    // A marker left behind names a dead pid and counts as absent.
  }
});

const nonInteractive = isAntigravity ? false : parentIsNonInteractive();
server = createSubzeroServer({
  service,
  version,
  parentAdapter: adapter,
  ...(isAntigravity ? {} : { wakeDataDir: data }),
  nonInteractive,
  parentSessionId: () => {
    if (isAntigravity) return antigravitySessionId;
    markReady(); // a root that resolved later, through a reported root, is marked on the next call
    return readParentSessionId(data, service.projectRoot, process.ppid);
  },
});

// Start-up goes through the service so the start-up sweep runs; when no root
// resolves yet, each later call tries again and reports the error.
server.oninitialized = () => void service.start().then(markReady, () => undefined);

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  // Leave no child run behind: past the deadline the service kills what is left.
  // If this process is killed first, pi still sees EOF on its stdin and exits.
  if (!(await service.shutdown(8000))) {
    piDriver.killAll();
    antigravityDriver.killAll();
  }
  process.exit(0);
}
process.stdin.on('end', () => void shutdown());
process.stdin.on('close', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());

await server.connect(new StdioServerTransport());
