// @sigil implements design/pi-driver.sigil PiDriver (shared child identity)
//
// Host-agnostic child identity and run-tag environment helpers shared across child drivers
// (pi and antigravity) and leftover-process cleanup.
import { realpathSync } from 'node:fs';
import { entryNameOf, type AgentDefinition } from '../config/agent-config.js';

/**
 * The identity variables of a child run of a task. Their names and meanings are a contract
 * for extensions and MCP servers invoked inside a child run. Subzero never reads them as input.
 */
export const IDENTITY_ENV = ['SUBZERO_AGENT_NAME', 'SUBZERO_TASK_ID', 'SUBZERO_PROJECT_ROOT'] as const;

/**
 * The tag of a child run of a task: its value is the task id, and every process the child starts
 * inherits it, so leftover-process cleanup can find what the run left behind.
 */
export const RUN_TASK_ENV = 'SUBZERO_RUN_TASK';

/** Who a child run is: the values of the three identity variables. */
export interface ChildIdentity {
  /** The agent entry's name, never with a model tier. */
  agentName: string;
  taskId: string;
  projectRoot: string;
}

/** The three variables with their values; the type keeps this in step with `IDENTITY_ENV`. */
export function identityVariables(identity: ChildIdentity): Record<(typeof IDENTITY_ENV)[number], string> {
  return {
    SUBZERO_AGENT_NAME: identity.agentName,
    SUBZERO_TASK_ID: identity.taskId,
    SUBZERO_PROJECT_ROOT: identity.projectRoot,
  };
}

/** The identity of a child run of a task. */
export function identityOf(agent: Pick<AgentDefinition, 'name' | 'entryName'>, taskId: string, projectRoot: string): ChildIdentity {
  return { agentName: entryNameOf(agent), taskId, projectRoot };
}

export interface ChildEnvironmentOptions {
  /** Present only for a child run of a task, or an attach to one. */
  identity?: ChildIdentity;
  /** The task id for the run tag. Only the child run of a task passes it. */
  runTask?: string;
  /** Extra host-specific static env vars (such as PI_OFFLINE=1 for pi). */
  hostEnv?: Readonly<Record<string, string>>;
}

/**
 * Build a clean child environment: strip any inherited identity/run-tag variables first so a
 * process never inherits another task's identity, then apply host vars, run tag, and identity.
 */
export function childEnvironment(inherited: NodeJS.ProcessEnv, options: ChildEnvironmentOptions = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...inherited };
  for (const name of IDENTITY_ENV) delete env[name];
  delete env[RUN_TASK_ENV];
  if (options.runTask !== undefined) env[RUN_TASK_ENV] = options.runTask;
  if (options.hostEnv !== undefined) Object.assign(env, options.hostEnv);
  if (options.identity !== undefined) Object.assign(env, identityVariables(options.identity));
  return env;
}

export function realPathOf(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}
