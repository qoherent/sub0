// @sigil implements design/pi-driver.sigil PiDriver (launch spec, attach command)
import { entryNameOf, type AgentDefinition } from '../config/agent-config.js';
import { realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildHostOptions, LaunchSpec } from '../core/types.js';

/** Environment variables the driver sets for every child run. Names only are recorded. */
export const CHILD_ENV: Readonly<Record<string, string>> = { PI_OFFLINE: '1', PI_TELEMETRY: '0' };

/**
 * The identity variables of a child run of a task. Their names and meanings are a contract for the authors of a
 * pi extension. Subzero never reads them as input.
 */
export const IDENTITY_ENV = ['SUBZERO_AGENT_NAME', 'SUBZERO_TASK_ID', 'SUBZERO_PROJECT_ROOT'] as const;

/**
 * The tag of a child run of a task: its value is the task id, and every process the child starts inherits it, so
 * the driver can find what the run left behind. It is not an identity variable: the driver reads it, a pi extension
 * must not rely on it, and no attach command sets it, so a terminal attached to a task never looks like its run.
 */
export const RUN_TASK_ENV = 'SUBZERO_RUN_TASK';

/** The three variables with their values; the type keeps this in step with `IDENTITY_ENV`. */
function identityVariables(identity: ChildIdentity): Record<(typeof IDENTITY_ENV)[number], string> {
  return { SUBZERO_AGENT_NAME: identity.agentName, SUBZERO_TASK_ID: identity.taskId, SUBZERO_PROJECT_ROOT: identity.projectRoot };
}

/** Who a child run is: the values of the three identity variables. */
export interface ChildIdentity {
  /** The agent entry's name, never with a model tier. */
  agentName: string;
  taskId: string;
  projectRoot: string;
}

/** The identity of a child run of a task. */
export function identityOf(agent: Pick<AgentDefinition, 'name' | 'entryName'>, taskId: string, projectRoot: string): ChildIdentity {
  return { agentName: entryNameOf(agent), taskId, projectRoot };
}

export interface PiEnvironmentOptions {
  /** Present only for a child run of a task, or an attach to one. */
  identity?: ChildIdentity;
  /** Add `CHILD_ENV`; true unless a process never had it. */
  childEnv?: boolean;
  /** The task id for the run tag. Only the child run of a task passes it. */
  runTask?: string;
}

/**
 * The environment of every pi process of the driver: the inherited one without any identity variable, the child
 * variables, and the identity when given. A process that belongs to no task never inherits another task's identity.
 */
export function piEnvironment(inherited: NodeJS.ProcessEnv, options: PiEnvironmentOptions = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...inherited };
  for (const name of IDENTITY_ENV) delete env[name];
  delete env[RUN_TASK_ENV];
  if (options.runTask !== undefined) env[RUN_TASK_ENV] = options.runTask;
  if (options.childEnv !== false) Object.assign(env, CHILD_ENV);
  if (options.identity !== undefined) Object.assign(env, identityVariables(options.identity));
  return env;
}

/** The variables a child run of a task sets and an attach sets too, so that whoever attaches acts as that agent. */
export function attachAssignments(identity: ChildIdentity): Record<string, string> {
  return { ...CHILD_ENV, ...identityVariables(identity) };
}

/** The names of the variables a child run of a task sets, for its launch spec: names only, never values. */
export function childEnvNames(): string[] {
  return [...Object.keys(CHILD_ENV), ...IDENTITY_ENV, RUN_TASK_ENV];
}

export interface LaunchInputs {
  taskId: string;
  agent: AgentDefinition;
  overlaySkills: string[];
  sessionsFolder: string;
  /** Extension files from the global file, always-on first and then the agent's named ones; each loads with -e. */
  piExtensions?: readonly string[];
}

export interface PiExtensions {
  /** The extension files, absolute, always-on first and then the named ones, without duplicates. */
  files: string[];
  /** Why pi must not start, or undefined: a bad shape, a name no entry defines, or a path that names no file. */
  problem?: string;
}

const WHERE = 'hosts.pi.extensions in the global file';
const NAMED_WHERE = 'hosts.pi.named_extensions in the global file';
const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export function realPathOf(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

/** An absolute path, or one starting with `~/` expanded from the home folder; undefined for anything else. */
function absolutePathOf(entry: string): string | undefined {
  const resolved = entry === '~' ? '' : entry.startsWith('~/') ? path.join(os.homedir(), entry.slice(2)) : entry;
  return resolved === '' || !path.isAbsolute(resolved) ? undefined : path.normalize(resolved);
}

/**
 * The extension files in the child host options for pi: the always-on list `extensions` and the map
 * `named_extensions`, each path absolute or starting with `~/`, and the names an agent lists. pi gives no
 * warning for a missing -e path, so the models of that extension would only show as unknown; a path that names
 * no file, or a name no entry defines, is a problem here, before pi starts. A path that two entries reach loads
 * once, at its first place.
 */
export function piExtensionsOf(options: ChildHostOptions | undefined, names: readonly string[] = [], globalFilePath?: string): PiExtensions {
  const whereIn = (where: string) => (globalFilePath === undefined ? where : `${where} (${globalFilePath})`);
  const fail = (problem: string): PiExtensions => ({ files: [], problem });
  if (options !== undefined) {
    for (const key of Object.keys(options)) {
      if (key !== 'extensions' && key !== 'named_extensions') {
        return fail(`hosts.pi in the global file holds "${key}", but only extensions and named_extensions are known`);
      }
    }
  }
  const files: string[] = [];
  const seen = new Set<string>();
  const add = (file: string): void => {
    const real = realPathOf(file);
    if (seen.has(real)) return;
    seen.add(real);
    files.push(file);
  };

  const always = options?.extensions;
  if (always !== undefined && always !== null) {
    if (!Array.isArray(always)) return fail(`${WHERE} must be a list of paths`);
    for (const [i, entry] of always.entries()) {
      if (typeof entry !== 'string' || entry.trim() === '') return fail(`${WHERE}: item ${i + 1} must be a non-empty path`);
      const file = absolutePathOf(entry);
      if (file === undefined) return fail(`${WHERE}: "${entry}" must be an absolute path or start with ~/`);
      if (!isFile(file)) return fail(`pi extension not found: ${file} (named under ${WHERE})`);
      add(file);
    }
  }

  const map = options?.named_extensions;
  const namedFiles = new Map<string, string>();
  if (map !== undefined && map !== null) {
    if (typeof map !== 'object' || Array.isArray(map)) return fail(`${NAMED_WHERE} must be a map from a name to a path`);
    for (const [name, entry] of Object.entries(map as Record<string, unknown>)) {
      if (!NAME_PATTERN.test(name)) return fail(`${NAMED_WHERE}: "${name}" is not a valid name (lowercase letters, digits, dots, dashes and underscores)`);
      if (typeof entry !== 'string' || entry.trim() === '') return fail(`${NAMED_WHERE}: "${name}" must be a non-empty path`);
      const file = absolutePathOf(entry);
      if (file === undefined) return fail(`${NAMED_WHERE}: "${name}": "${entry}" must be an absolute path or start with ~/`);
      namedFiles.set(name, file);
    }
  }

  for (const name of names) {
    const file = namedFiles.get(name);
    if (file === undefined) {
      const looksLikePath = name.includes('/') || name.startsWith('.') || name.startsWith('~');
      return fail(`pi extension "${name}" is not defined in ${whereIn(NAMED_WHERE)}${looksLikePath ? '; extensions are named, not given as paths' : ''}`);
    }
    if (!isFile(file)) return fail(`pi extension "${name}" names no file: ${file} (${whereIn(NAMED_WHERE)})`);
    add(file);
  }
  return { files };
}

/**
 * The flags every pi run of subzero starts with: RPC mode, offline, and the
 * resource isolation of a child (no project trust, extensions, context files,
 * prompt templates, themes or discovered skills). Child runs, the model listing
 * and the model check all take them from here. -ne keeps every extension out except the
 * files named in the global file, which load with -e right after the isolation flags.
 */
export function childRpcArgs(piExtensions: readonly string[] = []): string[] {
  return [
    '--mode', 'rpc',
    '--offline',
    '-na', '-ne', '-nc', '-np',
    '--no-themes',
    '-ns',
    ...piExtensions.flatMap((file) => ['-e', file]),
  ];
}

/**
 * The exact flag set of a child run. --session is never added: pi exits when it is
 * combined with --session-id.
 */
export function launchArgs({ taskId, agent, overlaySkills, sessionsFolder, piExtensions = [] }: LaunchInputs): string[] {
  return [
    ...childRpcArgs(piExtensions),
    ...overlaySkills.flatMap((folder) => ['--skill', folder]),
    '--model', agent.model,
    '--thinking', agent.thinking,
    '--tools', agent.tools.join(','),
    '--session-dir', sessionsFolder,
    '--session-id', taskId,
    '--name', `subzero:${agent.name}:${taskId}`,
  ];
}

/**
 * Reopen the child session of a task in the pi terminal interface: the launch spec
 * without --mode rpc and without --session. Its --session-dir and --session-id
 * reopen the existing session.
 */
export function attachCommand(spec: LaunchSpec): string[] {
  const out: string[] = [];
  const command = spec.command;
  for (let i = 0; i < command.length; i++) {
    const arg = command[i]!;
    if (arg === '--mode' && command[i + 1] === 'rpc') {
      i++;
      continue;
    }
    if (arg === '--mode=rpc') continue;
    if (arg === '--session') {
      i++;
      continue;
    }
    if (arg.startsWith('--session=')) continue;
    out.push(arg);
  }
  return out;
}
