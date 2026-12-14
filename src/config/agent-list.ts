// @sigil implements design/agent-config.sigil AgentConfig (agent list text)
import type { Workspace } from './agent-config.js';

/** One agent as a parent sees it in the delegate tool description. */
export interface ListedAgent {
  name: string;
  description: string;
  /** Absent means shared. */
  workspace?: Workspace;
}

/** The most agents the list names; the always-loaded Claude description stays about 1.8 KB at most. */
export const MAX_LISTED_AGENTS = 10;
export const MAX_DESCRIPTION = 100;
export const MAX_NAME = 40;

/** What the `agent` input of each parent's delegate tool says; the list it points at is in the tool description. */
export const AGENT_PARAM_DESCRIPTION = 'Name of an agent in .agents/subzero.yaml, listed in the description of this tool';

/** Said in a tool description only for a project that does not set `require_agent`. */
export const DEFAULT_AGENT_SENTENCE = 'With no agent it runs the general agent.';

const HEADER = 'Agents you can pass as agent:';

/** One line of plain text: every run of whitespace and control characters becomes one space. */
function flatten(text: string): string {
  return text.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim();
}

/** A name as the lists and the refusals show it: one line, at most `MAX_NAME` characters. */
export function listName(name: string): string {
  return cut(flatten(name), MAX_NAME);
}

/** Keep at most `max` characters, ending in an ellipsis when it cuts; code points, so a pair is never split. */
function cut(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

/**
 * The block each parent appends to its delegate tool description, or an empty string for no agents.
 * It reads no file and no environment.
 */
export function agentListText(agents: readonly ListedAgent[], overrideParameter: 'workspace' | 'worktree' = 'workspace'): string {
  if (agents.length === 0) return '';
  const shown = agents.slice(0, MAX_LISTED_AGENTS);
  const lines = shown.map((agent) => {
    const name = listName(agent.name);
    const description = cut(flatten(agent.description), MAX_DESCRIPTION);
    const marker = agent.workspace === 'worktree' ? ' (worktree)' : '';
    return description === '' ? `- ${name}${marker}` : `- ${name}${marker}: ${description}`;
  });
  const out = [HEADER, ...lines];
  if (shown.some((agent) => agent.workspace === 'worktree')) {
    out.push(`(worktree) means the agent runs in its own git worktree unless the call sets ${overrideParameter}.`);
  }
  const hidden = agents.length - shown.length;
  if (hidden > 0) {
    out.push(`${hidden} more ${hidden === 1 ? 'agent is' : 'agents are'} defined and not shown; any defined agent can still be passed by name.`);
  }
  return out.join('\n');
}
