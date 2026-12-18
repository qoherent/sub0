// @sigil implements design/pi-extension.sigil PiExtension (subagent request)
import { mapRequest } from '../config/tier-words.js';
import type { Delegation } from '../service/delegation-service.js';
import { parsePriority } from '../service/priority.js';
import { validateKey } from '../service/task-key.js';
import { validateMeta } from '../service/task-meta.js';

export interface PiRequest {
  task: string;
  agent?: string;
  model?: string;
  async?: boolean;
  files?: string[];
  expected_output?: string;
  worktree?: boolean;
  base?: string;
  priority?: string;
  meta?: unknown;
  key?: unknown;
  isolation?: string;
  context?: string;
  action?: string;
  [key: string]: unknown;
}

export type PiRequestResult = { delegation: Delegation; notice?: string } | { error: string };

export function mapPiRequest(request: PiRequest, tiers: readonly string[] | (() => readonly string[]), sessionId: string): PiRequestResult {
  if (request.isolation || request.context === 'fork') {
    return { error: 'subzero isolation is not supported yet; isolation and fork requests cannot run. The worktree field chooses a worktree workspace instead.' };
  }
  if (request.action !== undefined || Object.keys(request).some((key) => key.startsWith('workflow'))) {
    return { error: 'To manage tasks use subzero_tasks (list or inspect), subzero_await (collect results), subzero_continue (send a follow-up message to a task), subzero_cancel or subzero_discard; subagent only starts a task' };
  }
  if (request.base !== undefined && typeof request.base !== 'string') return { error: 'base must be text' };
  if (request.base !== undefined && request.worktree === false) {
    return { error: 'base needs a worktree, but worktree is false; omit base or omit worktree' };
  }
  const priority = parsePriority(request.priority);
  if ('error' in priority) return { error: priority.error };
  const meta = validateMeta(request.meta);
  if ('error' in meta) return { error: meta.error };
  const key = validateKey(request.key);
  if ('error' in key) return { error: key.error };
  const mapped = mapRequest(request.agent, request.model, typeof tiers === 'function' ? tiers() : tiers);
  const delegation: Delegation = {
    briefText: request.task,
    parentSessionId: sessionId,
    ...(mapped.agent !== undefined ? { agent: mapped.agent } : {}),
    ...(mapped.tier.kind === 'tier' ? { tier: mapped.tier.name } : {}),
    ...(request.files !== undefined ? { files: request.files } : {}),
    ...(request.expected_output !== undefined ? { expectedOutput: request.expected_output } : {}),
    ...(request.worktree !== undefined ? { workspace: request.worktree ? ('worktree' as const) : ('shared' as const) } : {}),
    ...(request.base !== undefined ? { base: request.base } : {}),
    ...(request.priority !== undefined ? { priority: priority.priority } : {}),
    ...(meta.meta !== undefined ? { meta: meta.meta } : {}),
    ...(key.key !== undefined ? { key: key.key } : {}),
  };
  return mapped.tier.kind === 'unmatched'
    ? { delegation, notice: `model "${mapped.tier.value}" was not used` }
    : { delegation };
}
