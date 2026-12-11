import { describe, expect, it } from 'vitest';
import { AGENT_PARAM_DESCRIPTION, DEFAULT_AGENT_SENTENCE, MAX_DESCRIPTION, MAX_LISTED_AGENTS, MAX_NAME, agentListText, listName, type ListedAgent } from '../../src/config/agent-list.js';

const agent = (name: string, description = 'does a thing', workspace?: ListedAgent['workspace']): ListedAgent => ({
  name,
  description,
  ...(workspace !== undefined ? { workspace } : {}),
});

describe('listName and the parameter text', () => {
  it('flattens control characters and cuts a name at the bound', () => {
    expect(listName('a\nb\tc')).toBe('a b c');
    expect(listName('x'.repeat(60))).toBe(`${'x'.repeat(MAX_NAME - 1)}…`);
    expect(listName('short')).toBe('short');
  });

  it('keeps the parameter text neutral and the default-agent sentence apart', () => {
    expect(AGENT_PARAM_DESCRIPTION).toMatch(/listed in the description of this tool/);
    expect(AGENT_PARAM_DESCRIPTION).not.toMatch(/general/);
    expect(DEFAULT_AGENT_SENTENCE).toMatch(/runs the general agent/);
  });
});

describe('agentListText', () => {
  it('covers AE1: lists each agent in order and marks only the worktree one, with the legend', () => {
    const text = agentListText([agent('reviewer', 'Reviews a diff for bugs'), agent('builder', 'Builds a prototype', 'worktree')]);
    const lines = text.split('\n');
    expect(lines[0]).toMatch(/pass as agent/);
    expect(lines).toContain('- reviewer: Reviews a diff for bugs');
    expect(lines).toContain('- builder (worktree): Builds a prototype');
    expect(lines.indexOf('- reviewer: Reviews a diff for bugs')).toBeLessThan(lines.indexOf('- builder (worktree): Builds a prototype'));
    expect(text).toContain('(worktree) means the agent runs in its own git worktree unless the call sets workspace.');
  });

  it('names the pi override parameter when requested', () => {
    const text = agentListText([agent('builder', 'Builds', 'worktree')], 'worktree');
    expect(text).toContain('(worktree) means the agent runs in its own git worktree unless the call sets worktree.');
  });

  it('leaves the legend out when no listed agent is a worktree agent, and treats shared as no marker', () => {
    const text = agentListText([agent('a', 'x', 'shared'), agent('b')]);
    expect(text).not.toMatch(/worktree/);
  });

  it('covers AE2: folds line breaks, tabs and control characters to one space and trims', () => {
    const text = agentListText([agent('a', '  Reviews\n the\tdiff\r\n\u0000 for  bugs   now ')]);
    expect(text).toContain('- a: Reviews the diff for bugs now');
    expect(text.split('\n')).toHaveLength(2);
  });

  it('covers AE2: cuts a long description at the bound and ends it with an ellipsis', () => {
    const long = 'x'.repeat(300);
    const line = agentListText([agent('a', long)]).split('\n')[1]!;
    expect(line).toBe(`- a: ${'x'.repeat(MAX_DESCRIPTION - 1)}…`);
    expect(agentListText([agent('a', 'y'.repeat(MAX_DESCRIPTION))])).toContain(`- a: ${'y'.repeat(MAX_DESCRIPTION)}`);
  });

  it('cuts a name over its bound, and folds whitespace in a name', () => {
    const line = agentListText([agent('n'.repeat(80), 'd')]).split('\n')[1]!;
    expect(line).toBe(`- ${'n'.repeat(MAX_NAME - 1)}…: d`);
    expect(agentListText([agent('a\nb', 'd')])).toContain('- a b: d');
  });

  it('does not split a surrogate pair when it cuts', () => {
    const text = agentListText([agent('a', '😀'.repeat(MAX_DESCRIPTION + 5))]);
    expect(text).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    expect(text).toMatch(/…/);
  });

  it('covers AE3: lists ten of twelve and says two are not shown and any agent can still be named', () => {
    const agents = Array.from({ length: 12 }, (_, i) => agent(`agent${i}`));
    const lines = agentListText(agents).split('\n');
    expect(lines.filter((l) => l.startsWith('- '))).toHaveLength(MAX_LISTED_AGENTS);
    expect(lines.filter((l) => l.startsWith('- ')).at(-1)).toMatch(/agent9/);
    expect(lines.at(-1)).toMatch(/^2 more agents are defined and not shown; any defined agent can still be passed by name\.$/);
  });

  it('says one more agent in the singular, and adds no tail line for exactly ten agents', () => {
    const eleven = agentListText(Array.from({ length: 11 }, (_, i) => agent(`a${i}`))).split('\n');
    expect(eleven.at(-1)).toMatch(/^1 more agent is defined and not shown/);
    const ten = agentListText(Array.from({ length: 10 }, (_, i) => agent(`a${i}`)));
    expect(ten).not.toMatch(/more agent/);
  });

  it('covers AE4: is empty for no agents', () => {
    expect(agentListText([])).toBe('');
  });

  it('lists a name alone when the description folds to nothing', () => {
    expect(agentListText([agent('a', ' \n\t ')])).toContain('\n- a');
  });

  it('is bounded: the worst case for ten agents and the tail stays under 2 KB', () => {
    const worst = Array.from({ length: 30 }, (_, i) => agent(`${String(i).padStart(2, '0')}${'n'.repeat(60)}`, 'd'.repeat(500), 'worktree'));
    expect(agentListText(worst).length).toBeLessThan(2048);
  });
});
