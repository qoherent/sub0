// @sigil implements design/antigravity-driver.sigil AntigravityDriver (launch spec)
//
// Argument construction, hosts.antigravity global option validation, and environment helpers
// for launching headless `agy` CLI child turns.
import type { AgentDefinition, ThinkingLevel } from '../config/agent-config.js';
import { childEnvironment, IDENTITY_ENV, RUN_TASK_ENV, type ChildIdentity } from '../core/identity.js';
import type { ChildHostOptions } from '../core/types.js';

export type AgyMode = 'plan' | 'accept-edits' | 'auto';
const AGY_MODES: readonly AgyMode[] = ['plan', 'accept-edits', 'auto'];
const ALLOWED_HOST_KEYS = new Set(['sandbox', 'mode', 'dangerously_skip_permissions', 'agent', 'settings']);
const READ_ONLY_TOOLS = new Set(['read', 'grep', 'find', 'ls']);

export interface AgyHostConfig {
  sandbox?: boolean;
  mode?: AgyMode;
  dangerouslySkipPermissions?: boolean;
  agent?: string;
  settings?: string;
}

export function parseAgyHostOptions(
  options: ChildHostOptions | undefined,
): { config: AgyHostConfig } | { error: string } {
  if (options === undefined) return { config: {} };
  for (const key of Object.keys(options)) {
    if (!ALLOWED_HOST_KEYS.has(key)) {
      return {
        error: `hosts.antigravity holds "${key}", but only sandbox, mode, dangerously_skip_permissions, agent and settings are known`,
      };
    }
  }
  const config: AgyHostConfig = {};
  if (options.sandbox !== undefined) {
    if (typeof options.sandbox !== 'boolean') return { error: 'hosts.antigravity.sandbox must be a boolean' };
    config.sandbox = options.sandbox;
  }
  if (options.mode !== undefined) {
    if (typeof options.mode !== 'string' || !(AGY_MODES as readonly string[]).includes(options.mode)) {
      return { error: 'hosts.antigravity.mode must be "plan", "accept-edits" or "auto"' };
    }
    config.mode = options.mode as AgyMode;
  }
  if (options.dangerously_skip_permissions !== undefined) {
    if (typeof options.dangerously_skip_permissions !== 'boolean') {
      return { error: 'hosts.antigravity.dangerously_skip_permissions must be a boolean' };
    }
    config.dangerouslySkipPermissions = options.dangerously_skip_permissions;
  }
  if (options.agent !== undefined) {
    if (typeof options.agent !== 'string' || options.agent.trim() === '') {
      return { error: 'hosts.antigravity.agent must be a non-empty string' };
    }
    config.agent = options.agent;
  }
  if (options.settings !== undefined) {
    if (typeof options.settings !== 'string' || options.settings.trim() === '') {
      return { error: 'hosts.antigravity.settings must be a non-empty string' };
    }
    config.settings = options.settings;
  }
  return { config };
}

export function isReadOnlyTools(tools: readonly string[]): boolean {
  return tools.length > 0 && tools.every((tool) => READ_ONLY_TOOLS.has(tool));
}

export function effortForThinking(thinking: ThinkingLevel): string {
  if (thinking === 'off') return 'none';
  if (thinking === 'minimal') return 'low';
  return thinking;
}

export function agyEnvironment(
  inherited: NodeJS.ProcessEnv,
  options: { identity?: ChildIdentity; runTask?: string } = {},
): NodeJS.ProcessEnv {
  return childEnvironment(inherited, options);
}

export function agyEnvNames(): string[] {
  return [...IDENTITY_ENV, RUN_TASK_ENV];
}

export interface AgyLaunchInputs {
  agent: Pick<AgentDefinition, 'model' | 'thinking' | 'tools'>;
  prompt: string;
  workingDirectory: string;
  hostConfig: AgyHostConfig;
  conversationId?: string;
}

/**
 * Build CLI arguments for a single headless `agy` turn.
 * Verified on `agy 1.5.32`:
 *  - `--print=<prompt>` MUST attach the prompt directly to `--print` and follow `--output-format stream-json`.
 *  - `--disable-slash-commands` disables `--mode plan` in `agy`, so omit it when mode is `plan`.
 */
export function agyArgs(inputs: AgyLaunchInputs): string[] {
  const readOnly = isReadOnlyTools(inputs.agent.tools);
  const mode: AgyMode = readOnly ? 'plan' : (inputs.hostConfig.mode ?? 'auto');
  const args: string[] = [
    '--output-format', 'stream-json',
    '--model', inputs.agent.model,
    '--effort', effortForThinking(inputs.agent.thinking),
    '--mode', mode,
    '--add-dir', inputs.workingDirectory,
  ];
  if (mode !== 'plan') args.push('--disable-slash-commands');
  if (inputs.hostConfig.sandbox === true) args.push('--sandbox');
  if (!readOnly && inputs.hostConfig.dangerouslySkipPermissions === true) {
    args.push('--dangerously-skip-permissions');
  }
  if (inputs.hostConfig.agent !== undefined) args.push('--agent', inputs.hostConfig.agent);
  if (inputs.hostConfig.settings !== undefined) args.push('--settings', inputs.hostConfig.settings);
  if (inputs.conversationId !== undefined) args.push(`--resume=${inputs.conversationId}`);
  args.push(`--print=${inputs.prompt}`);
  return args;
}
