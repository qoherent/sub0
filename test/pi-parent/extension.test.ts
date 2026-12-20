import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { validateToolArguments, type ToolCall } from '@earendil-works/pi-ai';
import { describe, expect, it, vi } from 'vitest';
import { registerPiExtension } from '../../src/pi-parent/extension.js';
import { invalidTaskIdText } from '../../src/service/status-text.js';
import { DelegationService } from '../../src/service/delegation-service.js';
import { unavailableUsage, type ChildPort } from '../../src/core/types.js';
import { commitAll, git } from '../workspace/helpers.js';
import { fakePi } from './fake-pi-api.js';
import { FAKE_PI_COMMAND, fakePiEnv, kernelWithPort, GLOBAL_MEDIUM_YAML, makeProject, manualPort, piKernel, tempDir, TIERED_YAML, until, useGlobalConfig } from '../helpers.js';

/** The tiered project plus a `builder` agent whose default workspace is a worktree. */
const WITH_BUILDER = TIERED_YAML.replace(/^agents:\n/m, 'agents:\n  builder:\n    description: builds in a worktree\n    tier: medium\n    tools: [read, write]\n    timeout: 30\n    workspace: worktree\n');

describe('pi extension', () => {
  it('shows session cancellation cleanup warnings to the caller', async () => {
    const root = makeProject(TIERED_YAML);
    const fake = fakePi(root);
    const svc = new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(manualPort().port), warn: () => {} });
    registerPiExtension(fake.api, () => svc);
    await fake.emit('session_start');
    vi.spyOn(svc, 'cancelSession').mockResolvedValue({ kind: 'cancelled', count: 1, taskIds: ['sz-aaaaaa'], warnings: [{ taskId: 'sz-aaaaaa', message: 'cleanup failed: worktree remains' }] });
    const reply = await fake.tools.get('subzero_cancel')!.execute('cancel', {}, undefined, undefined, fake.context as any);
    expect(reply.content[0]).toMatchObject({ text: expect.stringContaining('task sz-aaaaaa: cleanup failed: worktree remains') });
    expect(fake.notifications).toContainEqual(expect.stringContaining('cleanup failed: worktree remains'));
  });

  it('shows a cleanup warning when cancelling one task from the pi command', async () => {
    const root = makeProject(TIERED_YAML);
    let finish!: (value: any) => void;
    const port: ChildPort = { start: () => ({
      outcome: new Promise((resolve) => { finish = resolve; }),
      cancel: () => finish({ lastAssistantText: null, status: 'cancelled', message: 'cleanup failed: worktree remains', usage: unavailableUsage('cancelled') }),
    }) };
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const started = await fake.tools.get('subagent')!.execute('call', { task: 'work' }, undefined, undefined, fake.context as any);
    const id = /sz-[a-z2-7]{6}/.exec((started.content[0] as { text: string }).text)![0];
    await until(() => typeof finish === 'function');
    await fake.command('subzero', `cancel ${id}`);
    expect(fake.notifications).toContainEqual(expect.stringContaining('cleanup failed: worktree remains'));
  });
  it('registers subagent and starts a background child on the requested tier', async () => {
    const root = makeProject(TIERED_YAML);
    const { port, started } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    expect([...fake.tools.keys()].sort()).toEqual(['subagent', 'subzero_await', 'subzero_cancel', 'subzero_continue', 'subzero_discard', 'subzero_tasks']);
    const subagent = fake.tools.get('subagent')!;
    expect(subagent.executionMode).toBe('parallel');
    expect(subagent.prepareLoadout?.({} as any)?.descriptions?.subagent).toMatch(/cheapest capable \(small\).*model: "small"/);
    const fields = (subagent.parameters as any).properties;
    expect(fields.task.description).toMatch(/child cannot see this conversation/);
    expect(fields.async.description).toMatch(/background by default.*false to wait/);
    expect(fields.worktree.description).toMatch(/HEAD without uncommitted changes.*false uses the shared project root/);
    const awaitTool = fake.tools.get('subzero_await')!;
    expect(Object.keys((awaitTool.parameters as any).properties)).toEqual(['tasks', 'wait_for']);
    expect(awaitTool.description).not.toMatch(/\d+ seconds|timeout/);
    expect(awaitTool.description).toMatch(/"all".*"any"/);
    const validateAwait = (args: any) => validateToolArguments(awaitTool, { type: 'toolCall', id: 'await', name: awaitTool.name, arguments: args });
    expect(() => validateAwait({ tasks: ['sz-aaaaaa'] })).not.toThrow();
    expect(() => validateAwait({ tasks: ['sz-aaaaaa'], wait_for: 'any' })).not.toThrow();
    // A parent that still sends the old argument is not refused.
    expect(() => validateAwait({ tasks: ['sz-aaaaaa'], timeout_s: 0 })).not.toThrow();
    expect(() => validateAwait({ tasks: ['sz-aaaaaa'], wait_for: 'sometimes' })).toThrow();
    expect(() => validateAwait({})).toThrow(/tasks/);
    const reply = await subagent.execute('call', { task: 'review', model: 'cheapest capable' }, undefined, undefined, fake.context as any);
    expect(reply.content[0]).toMatchObject({ type: 'text', text: expect.stringMatching(/task: sz-/) });
    expect(started).toHaveLength(1);
    started[0]!.settle();
  });
});

describe('pi extension worktrees', () => {
  const YAML = WITH_BUILDER;

  async function setup() {
    const root = makeProject(YAML);
    commitAll(root);
    const { port, started } = manualPort({ resume: true });
    const fake = fakePi(root);
    const service = new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} });
    registerPiExtension(fake.api, () => service);
    await fake.emit('session_start');
    return { root, started, fake, service };
  }

  /** A worktree task whose child wrote a file, settled, with its id. */
  async function builtTask(h: Awaited<ReturnType<typeof setup>>): Promise<string> {
    const reply = await h.fake.tools.get('subagent')!.execute('call', { task: 'build', agent: 'builder', async: true }, undefined, undefined, h.fake.context as any);
    const taskId = /sz-[a-z2-7]{6}/.exec((reply.content[0] as { text: string }).text)![0];
    await until(() => h.started.length === 1);
    const run = h.started[0]!;
    run.emit({ kind: 'run_started', launchSpec: { command: ['pi'], cwd: run.request.workingDirectory!, envNames: [], version: '1', skillFolders: [], thinkingLevel: 'low' } });
    run.emit({ kind: 'prompt_sent' });
    writeFileSync(path.join(run.request.workingDirectory!, 'out.txt'), 'built\n');
    run.settle();
    await h.service.waitFor(taskId, 5000);
    return taskId;
  }

  it('carries the branch and the commit of a worktree task in its settle event', async () => {
    const h = await setup();
    const taskId = await builtTask(h);
    await until(() => h.fake.events.length === 1);
    expect(h.fake.events[0]!.data).toMatchObject({ taskId, status: 'completed', workspace: { kind: 'worktree', branch: `subzero/${taskId}`, commit: expect.any(String), changed: true } });
  });

  it('AE1: base starts a worktree on a settled task, the brief says where, and a refused base comes back as error text with no task made', async () => {
    const h = await setup();
    const taskId = await builtTask(h);
    const execute = h.fake.tools.get('subagent')!.execute;
    const tip = git(h.root, 'rev-parse', `subzero/${taskId}`);
    await execute('call', { task: 'next', agent: 'builder', base: taskId, async: true }, undefined, undefined, h.fake.context as any);
    await until(() => h.started.length === 2);
    expect(h.started[1]!.request.brief.endsWith(`Workspace starts from subzero/${taskId} at commit ${tip.slice(0, 7)}`)).toBe(true);
    expect(git(h.started[1]!.request.workingDirectory!, 'rev-parse', 'HEAD')).toBe(tip);
    const stackedId = h.started[1]!.taskId;
    const before = (await h.service.list()).length;
    const running = await execute('call', { task: 'third', agent: 'builder', base: stackedId, async: true }, undefined, undefined, h.fake.context as any);
    expect(running).toMatchObject({ isError: true });
    expect((running.content[0] as { text: string }).text).toBe(`base names task ${stackedId}, which has not finished (it is queued or running); wait for it to end, then try again`);
    const shared = await execute('call', { task: 'x', agent: 'builder', base: 'main', worktree: false, async: true }, undefined, undefined, h.fake.context as any);
    expect(shared).toMatchObject({ isError: true });
    expect((await h.service.list()).length).toBe(before);
    h.started[1]!.settle();
    await h.service.shutdown(50);
  });

  it('AE1: the settle event of a stacked task carries the base ref in its worktree facts', async () => {
    const h = await setup();
    const taskId = await builtTask(h);
    const execute = h.fake.tools.get('subagent')!.execute;
    await execute('call', { task: 'next', agent: 'builder', base: taskId, async: true }, undefined, undefined, h.fake.context as any);
    await until(() => h.started.length === 2);
    writeFileSync(path.join(h.started[1]!.request.workingDirectory!, 'more.txt'), 'more\n');
    h.started[1]!.settle();
    await until(() => h.fake.events.length === 2);
    expect(h.fake.events[1]!.data).toMatchObject({ workspace: { kind: 'worktree', base: `subzero/${taskId}` } });
    expect(h.fake.events[0]!.data.workspace).not.toHaveProperty('base');
  });

  it('AE1: the worktree field starts the child in a worktree, and false keeps an agent that defaults to one in the project root', async () => {
    const h = await setup();
    const execute = h.fake.tools.get('subagent')!.execute;
    await execute('call', { task: 'a', agent: 'builder', async: true }, undefined, undefined, h.fake.context as any);
    await until(() => h.started.length === 1);
    expect(h.started[0]!.request.workingDirectory).toBeDefined();
    h.started[0]!.settle();
    await h.service.waitFor(h.started[0]!.taskId, 5000);
    await execute('call', { task: 'b', agent: 'builder', worktree: false, async: true }, undefined, undefined, h.fake.context as any);
    await until(() => h.started.length === 2);
    expect(h.started[1]!.request.workingDirectory).toBeUndefined();
    h.started[1]!.settle();
    await h.service.shutdown(50);
  });

  it('AE8: subzero_discard refuses an unmerged task without force and removes it with force, and never reaches another session', async () => {
    const h = await setup();
    const taskId = await builtTask(h);
    const discard = h.fake.tools.get('subzero_discard')!;
    const refused = await discard.execute('d', { task: taskId }, undefined, undefined, h.fake.context as any);
    expect(refused).toMatchObject({ isError: true });
    expect((refused.content[0] as { text: string }).text).toMatch(/1 commit.*force/);
    const forced = await discard.execute('d', { task: taskId, force: true }, undefined, undefined, h.fake.context as any);
    expect((forced.content[0] as { text: string }).text).toMatch(/discarded/);
    expect(git(h.root, 'branch', '--list', `subzero/${taskId}`)).toBe('');
  });

  it('AE7: /subzero discard refuses unmerged work, takes --force, and is listed in the usage', async () => {
    const h = await setup();
    const taskId = await builtTask(h);
    await h.fake.command('subzero', `discard ${taskId}`);
    expect(h.fake.notifications.at(-1)).toMatch(/not discarded.*1 commit.*force/);
    await h.fake.command('subzero', `discard ${taskId} --force`);
    expect(h.fake.notifications.at(-1)).toMatch(/discarded/);
    await h.fake.command('subzero', 'discard');
    expect(h.fake.notifications.at(-1)).toMatch(/Usage: \/subzero discard <id> \[--force\]/);
    await h.fake.command('subzero', 'nonsense one two');
    expect(h.fake.notifications.at(-1)).toMatch(/discard <id> \[--force\]/);
  });

  it('AE12: /subzero attach for a task whose worktree directory is gone prints the refusal with the path', async () => {
    const h = await setup();
    const taskId = await builtTask(h);
    const dir = path.join(h.root, '.agents', 'subzero', 'worktrees', taskId);
    rmSync(dir, { recursive: true, force: true });
    await h.fake.command('subzero', `attach ${taskId}`);
    expect(h.fake.notifications.at(-1)).toContain(dir);
  });
});

describe('pi extension with a global file', () => {
  const STARTER = () => ({ general: ['read'], fallback: ['read'] });

  it('describes the tiers and runs subagent on the global medium for a project with no file', async () => {
    useGlobalConfig(GLOBAL_MEDIUM_YAML);
    const root = tempDir('subzero-project-');
    const { port, started } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port, STARTER), warn: () => {} }));
    await fake.emit('session_start');
    const subagent = fake.tools.get('subagent')!;
    expect(subagent.prepareLoadout?.({} as any)?.descriptions?.subagent).toMatch(/\(medium\): pass model: "medium"/);
    const reply = await subagent.execute('call', { task: 'review', model: 'sonnet' }, undefined, undefined, fake.context as any);
    expect(reply.content[0]).toMatchObject({ type: 'text', text: expect.stringMatching(/task: sz-/) });
    expect(started).toHaveLength(1);
    started[0]!.settle();
  });

  it('keeps the base description and refuses naming enabled: false when the project is switched off', async () => {
    useGlobalConfig(GLOBAL_MEDIUM_YAML);
    const root = makeProject('enabled: false\n');
    const { port, started } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port, STARTER), warn: () => {} }));
    await fake.emit('session_start');
    const subagent = fake.tools.get('subagent')!;
    expect(subagent.prepareLoadout?.({} as any)?.descriptions?.subagent).toMatch(/^Delegate a task to a child agent\. Await background tasks with subzero_await before using their results\. When the user gives information/);
    expect(await subagent.execute('call', { task: 'x' }, undefined, undefined, fake.context as any)).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/enabled: false/) }] });
    expect(started).toHaveLength(0);
  });
});

describe('pi extension requests', () => {
  it('runs the scripted child on small and makes its task available to await', async () => {
    const root = makeProject(TIERED_YAML);
    const child = fakePiEnv();
    const fake = fakePi(root);
    const kernel = piKernel({ piCommand: FAKE_PI_COMMAND, env: child.env, piAgentDir: tempDir() }).kernel;
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel, warn: () => {} }));
    await fake.emit('session_start');
    const reply = await fake.tools.get('subagent')!.execute('call', { task: 'review', model: 'cheapest capable' }, undefined, undefined, fake.context as any);
    const content = reply.content[0];
    if (!content || content.type !== 'text') throw new Error('expected text');
    const taskId = /sz-[a-z2-7]{6}/.exec(content.text)?.[0];
    expect(taskId).toBeDefined();
    const collected = await fake.tools.get('subzero_await')!.execute('await', { tasks: [taskId] }, undefined, undefined, fake.context as any);
    expect(collected.content[0]).toMatchObject({ text: expect.stringMatching(/status: completed/) });
    const argv = child.log()[0].argv as string[];
    expect(argv[argv.indexOf('--model') + 1]).toBe('local/qwen');
    const listed = await fake.tools.get('subzero_tasks')!.execute('tasks', { status: 'all' }, undefined, undefined, fake.context as any);
    expect(listed.content[0]).toMatchObject({ text: expect.stringContaining(taskId!) });
  });
  it('refuses isolation and management fields without starting a child', async () => {
    const root = makeProject(TIERED_YAML);
    const { port, started } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const execute = fake.tools.get('subagent')!.execute;
    for (const args of [{ task: 'x', isolation: 'worktree' }, { task: 'x', context: 'fork' }, { task: 'x', action: 'status' }]) {
      expect(await execute('call', args, undefined, undefined, fake.context as any)).toMatchObject({ isError: true });
    }
    expect(started).toHaveLength(0);
  });

  it('reports missing or malformed configuration and an unconfigured phrase tier', async () => {
    const root = makeProject(TIERED_YAML);
    const { port, started } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const execute = fake.tools.get('subagent')!.execute;
    const file = path.join(root, '.agents', 'subzero.yaml');
    writeFileSync(file, TIERED_YAML.replace('    large: { host: pi, model: cloud/large, thinking: high }\n', '').replace('    tiers:\n      large: { model: cloud/reviewer-large }\n', ''));
    expect(await execute('call', { task: 'x', model: 'session model' }, undefined, undefined, fake.context as any)).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/unknown tier "large"/) }] });
    writeFileSync(file, 'agents: [');
    expect(await execute('call', { task: 'x' }, undefined, undefined, fake.context as any)).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/malformed/) }] });
    rmSync(file);
    expect(await execute('call', { task: 'x' }, undefined, undefined, fake.context as any)).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/missing.*subzero init/) }] });
    expect(started).toHaveLength(0);
  });

  it('runs unknown model values on the default tier and reports they were unused', async () => {
    const root = makeProject(TIERED_YAML);
    const { port, started } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const reply = await fake.tools.get('subagent')!.execute('call', { task: 'x', model: 'other/model', agent: 'delegate' }, undefined, undefined, fake.context as any);
    expect(reply.content[0]).toMatchObject({ text: expect.stringMatching(/model "other\/model" was not used/) });
    expect(started).toHaveLength(1);
    started[0]!.settle();
  });

  it('honors an agent tier when no model is requested', async () => {
    const root = makeProject(TIERED_YAML.replace('  reviewer:\n    description: A reviewer', '  reviewer:\n    tier: small\n    description: A reviewer'));
    const { port, started } = manualPort();
    const models: string[] = [];
    const kernel = kernelWithPort({ start: (request, onEvent) => { models.push(request.agent.model); return port.start(request, onEvent); } });
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel, warn: () => {} }));
    await fake.emit('session_start');
    await fake.tools.get('subagent')!.execute('call', { task: 'x', agent: 'reviewer' }, undefined, undefined, fake.context as any);
    expect(models).toEqual(['local/qwen']);
    started[0]!.settle();
  });

  it('waits in print mode and returns the whole result', async () => {
    const root = makeProject(TIERED_YAML);
    const { port, started } = manualPort();
    const fake = fakePi(root, 'print');
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const pending = fake.tools.get('subagent')!.execute('call', { task: 'x', async: true }, undefined, undefined, fake.context as any);
    while (!started.length) await new Promise((resolve) => setTimeout(resolve, 1));
    started[0]!.settle({ lastAssistantText: 'whole result' });
    const reply = await pending;
    expect(reply.content[0]).toMatchObject({ text: expect.stringMatching(/whole result[\s\S]*this mode waits/) });
  });

  it('cancels a foreground child when the tool signal is aborted', async () => {
    const root = makeProject(TIERED_YAML);
    const { port, started } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const controller = new AbortController();
    const pending = fake.tools.get('subagent')!.execute('call', { task: 'x', async: false }, controller.signal, undefined, fake.context as any);
    while (!started.length) await new Promise((resolve) => setTimeout(resolve, 1));
    controller.abort();
    expect((await pending).content[0]).toMatchObject({ text: expect.stringMatching(/status: cancelled/) });
  });

  it('cancels a foreground call aborted before its task is registered', async () => {
    const root = makeProject(TIERED_YAML);
    const { port } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const controller = new AbortController();
    const pending = fake.tools.get('subagent')!.execute('call', { task: 'x', async: false }, controller.signal, undefined, fake.context as any);
    controller.abort();
    expect((await pending).content[0]).toMatchObject({ text: expect.stringMatching(/status: cancelled/) });
  });

  it('cancels a background task by id', async () => {
    const root = makeProject(TIERED_YAML);
    const { port } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const started = await fake.tools.get('subagent')!.execute('call', { task: 'x' }, undefined, undefined, fake.context as any);
    const content = started.content[0];
    if (!content || content.type !== 'text') throw new Error('expected text');
    const task = /sz-[a-z2-7]{6}/.exec(content.text)?.[0];
    expect(task).toBeDefined();
    const reply = await fake.tools.get('subzero_cancel')!.execute('cancel', { task }, undefined, undefined, fake.context as any);
    expect(reply.content[0]).toMatchObject({ text: expect.stringMatching(/status: cancelled/) });
  });

  it('rejects malformed cancellation scopes through the Pi validator without cancelling the session', async () => {
    const root = makeProject(TIERED_YAML);
    const { port, started } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    await fake.tools.get('subagent')!.execute('call', { task: 'keep running' }, undefined, undefined, fake.context as any);
    await until(() => started.length === 1);
    const cancel = fake.tools.get('subzero_cancel')!;
    const validate = (args: ToolCall['arguments']) => validateToolArguments(cancel, {
      type: 'toolCall', id: 'cancel', name: cancel.name, arguments: args,
    });
    for (const task of ['', null]) {
      const reply = await cancel.execute('cancel', validate({ task }), undefined, undefined, fake.context as any);
      expect(reply).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/task id/i) }] });
    }
    expect(() => validate({ task_id: 'sz-aaaaaa' })).toThrow(/task_id/);
    const listing = await fake.tools.get('subzero_tasks')!.execute('tasks', {}, undefined, undefined, fake.context as any);
    expect(listing.content[0]).toMatchObject({ text: expect.stringMatching(/running|starting/i) });
    const cancelled = await cancel.execute('cancel', validate({}), undefined, undefined, fake.context as any);
    expect(cancelled.content[0]).toMatchObject({ text: '1 tasks cancelled' });
  });

  it('queues simultaneous calls at the model limit', async () => {
    const root = makeProject(TIERED_YAML.replace('  parallel:\n', '  parallel:\n    r9700/Qwen3.8: 2\n'));
    const { port, started } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const execute = fake.tools.get('subagent')!.execute;
    const replies = await Promise.all(['one', 'two', 'three'].map((task) => execute(task, { task }, undefined, undefined, fake.context as any)));
    expect(started).toHaveLength(2);
    expect(replies[2]!.content[0]).toMatchObject({ text: expect.stringMatching(/queued, not launched yet/) });
    started[0]!.settle();
    while (started.length < 3) await new Promise((resolve) => setTimeout(resolve, 1));
    started[1]!.settle(); started[2]!.settle();
  });

  it('awaits both background results', async () => {
    const root = makeProject(TIERED_YAML);
    const { port, started } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const execute = fake.tools.get('subagent')!.execute;
    const replies = await Promise.all(['one', 'two'].map((task) => execute(task, { task }, undefined, undefined, fake.context as any)));
    const tasks = replies.map((reply) => {
      const content = reply.content[0];
      if (!content || content.type !== 'text') throw new Error('expected text');
      return /sz-[a-z2-7]{6}/.exec(content.text)![0];
    });
    const awaited = fake.tools.get('subzero_await')!.execute('await', { tasks }, undefined, undefined, fake.context as any);
    started[0]!.settle({ lastAssistantText: 'first result' });
    started[1]!.settle({ lastAssistantText: 'second result' });
    const reply = await awaited;
    expect(reply.content[0]).toMatchObject({ text: expect.stringMatching(/first result[\s\S]*second result/) });
  });
});

describe('pi await of a collected turn', () => {
  it('names subzero_tasks, not subzero_await, as the tool that reads a turn that already reached the parent', async () => {
    const root = makeProject(TIERED_YAML);
    const { port, started } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const reply = await fake.tools.get('subagent')!.execute('call', { task: 'one' }, undefined, undefined, fake.context as any);
    const taskId = /sz-[a-z2-7]{6}/.exec(JSON.stringify(reply))![0];
    started[0]!.settle({ lastAssistantText: 'first result' });
    const first = await fake.tools.get('subzero_await')!.execute('await', { tasks: [taskId] }, undefined, undefined, fake.context as any);
    expect(first.content[0]).toMatchObject({ text: expect.stringContaining('first result') });
    const again = await fake.tools.get('subzero_await')!.execute('await', { tasks: [taskId] }, undefined, undefined, fake.context as any);
    expect(again.content[0]).toMatchObject({ text: expect.stringMatching(/already reached you.*read it again with subzero_tasks/) });
  });
});

describe('pi subzero_continue and early end of a wait', () => {
  const STEER = { type: 'input', text: 'x', source: 'interactive', streamingBehavior: 'steer' };
  const textOf = (reply: { content: { type: string; text?: string }[] }) => {
    const content = reply.content[0];
    if (!content || content.type !== 'text') throw new Error('expected text');
    return content.text!;
  };
  const idOf = (text: string) => /sz-[a-z2-7]{6}/.exec(text)![0];
  const completions = (fake: ReturnType<typeof fakePi>) =>
    (fake.messages as [{ customType: string; content: string }, unknown][]).filter(([message]) => message.customType === 'subzero-completion').map(([message]) => message.content);

  async function session(mode: 'tui' | 'print' = 'tui', yaml = TIERED_YAML) {
    const root = makeProject(yaml);
    const { port, runs } = manualPort({ steers: true, resume: true });
    const fake = fakePi(root, mode);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const run = (name: string, args: Record<string, unknown>, signal?: AbortSignal) =>
      fake.tools.get(name)!.execute('call', args, signal, undefined, fake.context as any);
    /** A background task, answered and settled, with nobody left to collect its notice. */
    const settledTask = async () => {
      const pending = run('subagent', { task: 'first', async: false });
      await until(() => runs.length === 1);
      runs[0]!.emit({ kind: 'prompt_sent' });
      runs[0]!.settle({ lastAssistantText: 'turn one answer' });
      return idOf(textOf(await pending));
    };
    return { root, runs, fake, run, settledTask };
  }

  it('covers R13: a subagent call with async false ends when a steering message is typed, and the child keeps running', async () => {
    const { runs, fake, run } = await session();
    const pending = run('subagent', { task: 'long job', async: false });
    await until(() => runs.length === 1);
    runs[0]!.emit({ kind: 'prompt_sent' });
    await fake.emit('input', STEER);
    const text = textOf(await pending);
    expect(text).toMatch(/task: sz-[a-z2-7]{6}/);
    expect(text).toMatch(/running/);
    expect(text).toMatch(/you sent a message, so this call stopped waiting/);
    expect(runs[0]!.cancelled).toBe(false);
    runs[0]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers R13: a subzero_continue call with async false on a settled task ends when a steering message is typed, and the new turn keeps running', async () => {
    const { runs, fake, run, settledTask } = await session();
    const id = await settledTask();
    const pending = run('subzero_continue', { task: id, message: 'more please', async: false });
    await until(() => runs.length === 2);
    runs[1]!.emit({ kind: 'prompt_sent' });
    await fake.emit('input', STEER);
    const text = textOf(await pending);
    expect(text).toContain(id);
    expect(text).toMatch(/new turn: turn 2/);
    expect(text).toMatch(/you sent a message, so this call stopped waiting/);
    expect(runs[1]).toMatchObject({ kind: 'resume', prompt: 'more please', cancelled: false });
    runs[1]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers R13: a subzero_await over two running tasks ends when a steering message is typed, and both keep running', async () => {
    const { runs, fake, run } = await session();
    const ids = (await Promise.all(['one', 'two'].map((task) => run('subagent', { task })))).map((reply) => idOf(textOf(reply)));
    await until(() => runs.length === 2);
    const pending = run('subzero_await', { tasks: ids });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await fake.emit('input', STEER);
    const text = textOf(await pending);
    for (const id of ids) expect(text).toContain(id);
    expect(text).toMatch(/running/);
    expect(text).toMatch(/you sent a message, so this call stopped waiting/);
    expect(runs.map((r) => r.cancelled)).toEqual([false, false]);
    for (const r of runs) r.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers R13: a wait ended early later yields exactly one completion notice for its turn', async () => {
    const { runs, fake, run } = await session();
    const pending = run('subagent', { task: 'long job', async: false });
    await until(() => runs.length === 1);
    runs[0]!.emit({ kind: 'prompt_sent' });
    await fake.emit('input', STEER);
    const id = idOf(textOf(await pending));
    expect(completions(fake)).toEqual([]);
    runs[0]!.settle({ lastAssistantText: 'finished late' });
    await until(() => completions(fake).length === 1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(completions(fake)).toHaveLength(1);
    expect(completions(fake)[0]).toContain(id);
    expect(fake.messages[0]).toMatchObject([{ customType: 'subzero-completion' }, { triggerTurn: true, deliverAs: 'steer' }]);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers R13: a subzero_await ended early yields exactly one completion notice for each task it left running', async () => {
    const { runs, fake, run } = await session();
    const ids = (await Promise.all(['one', 'two'].map((task) => run('subagent', { task })))).map((reply) => idOf(textOf(reply)));
    await until(() => runs.length === 2);
    const pending = run('subzero_await', { tasks: ids });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await fake.emit('input', STEER);
    await pending;
    for (const r of runs) r.settle();
    await until(() => completions(fake).length >= 2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    // A task started in the background already reports itself; ending the await early must not add a second notice.
    for (const id of ids) expect(completions(fake).filter((notice) => notice.startsWith(`task ${id} `))).toHaveLength(1);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('sends no completion notice for a turn that a later subzero_await returned, after an earlier await ended early', async () => {
    const { runs, fake, run } = await session();
    const id = idOf(textOf(await run('subagent', { task: 'long job' })));
    await until(() => runs.length === 1);
    const first = run('subzero_await', { tasks: [id] });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await fake.emit('input', STEER);
    expect(textOf(await first)).toMatch(/running/);
    const second = run('subzero_await', { tasks: [id] });
    await new Promise((resolve) => setTimeout(resolve, 50));
    runs[0]!.settle({ lastAssistantText: 'the answer' });
    expect(textOf(await second)).toContain('the answer');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(completions(fake)).toEqual([]);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE1: a subzero_await waits for the result with no time limit, and ignores a stale timeout_s', async () => {
    const { runs, fake, run } = await session();
    const id = idOf(textOf(await run('subagent', { task: 'long job' })));
    await until(() => runs.length === 1);
    let returned = false;
    // timeout_s: 0 ended the wait at once before; now it is not read.
    const pending = run('subzero_await', { tasks: [id] }).then((reply) => { returned = true; return reply; });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(returned).toBe(false);
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle({ lastAssistantText: 'late result' });
    const text = textOf(await pending);
    expect(text).toMatch(/status: completed/);
    expect(text).toMatch(/late result/);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  async function three() {
    const { runs, fake, run } = await session();
    const ids = (await Promise.all(['one', 'two', 'three'].map((task) => run('subagent', { task })))).map((reply) => idOf(textOf(reply)));
    await until(() => runs.length === 3);
    for (const r of runs) r.emit({ kind: 'prompt_sent' });
    return { runs, fake, run, ids };
  }

  it('covers AE1: wait_for any returns the first result at once, lists the others by status and cancels nothing', async () => {
    const { runs, fake, run, ids } = await three();
    let returned = false;
    const pending = run('subzero_await', { tasks: ids, wait_for: 'any' }).then((reply) => { returned = true; return reply; });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(returned).toBe(false);
    runs[1]!.settle({ lastAssistantText: 'quick one' });
    const text = textOf(await pending);
    expect(text).toMatch(/^any: 1 of 3 named tasks have a result; 2 still running: call subzero_await again if you need their results before finishing this turn/);
    expect(text).toContain('quick one');
    expect(text.match(/status: running|running/g)!.length).toBeGreaterThanOrEqual(2);
    expect(runs.map((r) => r.cancelled)).toEqual([false, false, false]);
    for (const r of runs) r.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE2: wait_for any returns every settled uncollected result at once', async () => {
    const { runs, fake, run, ids } = await three();
    runs[0]!.settle({ lastAssistantText: 'zero done' });
    runs[2]!.settle({ lastAssistantText: 'two done' });
    await until(() => completions(fake).length === 2);
    const text = textOf(await run('subzero_await', { tasks: ids, wait_for: 'any' }));
    expect(text).toMatch(/^any: 2 of 3 named tasks have a result/);
    expect(text).toContain('zero done');
    expect(text).toContain('two done');
    runs[1]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE3: wait_for any over tasks that were all collected returns their status lines at once, not as an error', async () => {
    const { runs, fake, run, ids } = await three();
    for (const r of runs) r.settle({ lastAssistantText: 'finished' });
    const first = await run('subzero_await', { tasks: ids });
    expect(textOf(first)).toContain('finished');
    const reply = await run('subzero_await', { tasks: ids, wait_for: 'any' });
    expect(reply).not.toHaveProperty('isError');
    expect(textOf(reply)).toMatch(/^note: no named task can produce a new result/);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE10: wait_for all, and no wait_for, wait until every task settles', async () => {
    for (const extra of [{ wait_for: 'all' }, {}]) {
      const { runs, fake, run, ids } = await three();
      let returned = false;
      const pending = run('subzero_await', { tasks: ids, ...extra }).then((reply) => { returned = true; return reply; });
      runs[0]!.settle({ lastAssistantText: 'a' });
      runs[1]!.settle({ lastAssistantText: 'b' });
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(returned).toBe(false);
      runs[2]!.settle({ lastAssistantText: 'c' });
      const text = textOf(await pending);
      expect(text).not.toMatch(/^any:/);
      expect(text).toMatch(/a[\s\S]*b[\s\S]*c/);
      await fake.emit('session_shutdown', { reason: 'quit' });
    }
  });

  it('covers AE5: a typed message ends a wait_for any wait, cancels nothing, and each loser later sends one notice', async () => {
    const { runs, fake, run, ids } = await three();
    const pending = run('subzero_await', { tasks: ids, wait_for: 'any' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await fake.emit('input', STEER);
    const text = textOf(await pending);
    expect(text).toMatch(/running/);
    expect(text).toMatch(/you sent a message, so this call stopped waiting/);
    expect(runs.map((r) => r.cancelled)).toEqual([false, false, false]);
    for (const r of runs) r.settle();
    await until(() => completions(fake).length >= 3);
    await new Promise((resolve) => setTimeout(resolve, 200));
    for (const id of ids) expect(completions(fake).filter((notice) => notice.startsWith(`task ${id} `))).toHaveLength(1);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE4: a loser of a wait_for any wait sends one notice when it settles, and a later await returns its result once', async () => {
    const { runs, fake, run, ids } = await three();
    const pending = run('subzero_await', { tasks: ids, wait_for: 'any' });
    await new Promise((resolve) => setTimeout(resolve, 30));
    runs[0]!.settle({ lastAssistantText: 'winner' });
    await pending;
    runs[1]!.settle({ lastAssistantText: 'loser' });
    await until(() => completions(fake).length === 1);
    expect(completions(fake)[0]).toContain(ids[1]);
    const later = textOf(await run('subzero_await', { tasks: [ids[1]!] }));
    expect(later).toContain('loser');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(completions(fake).filter((notice) => notice.startsWith(`task ${ids[1]} `))).toHaveLength(1);
    runs[2]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('rejects a wait_for that is neither all nor any, and waits for nothing', async () => {
    const { runs, fake, run, ids } = await three();
    expect(await run('subzero_await', { tasks: ids, wait_for: 'sometimes' })).toMatchObject({ isError: true });
    for (const r of runs) r.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE6 and AE7: a malformed id fails the whole call, names its position, repeats nothing and leaves tasks uncollected', async () => {
    const { runs, fake, run, ids } = await three();
    const garbage = 'Status: timeout while waiting for the child. '.repeat(6);
    const alone = await run('subzero_await', { tasks: [garbage] });
    expect(alone).toMatchObject({ isError: true });
    expect(textOf(alone)).toContain('invalid task id at tasks[0]');
    expect(textOf(alone)).not.toContain('Status');
    for (const id of ids) expect(textOf(alone)).toContain(id);
    const mixed = await run('subzero_await', { tasks: [ids[0], 'garbage'], wait_for: 'any' });
    expect(mixed).toMatchObject({ isError: true });
    expect(textOf(mixed)).toContain('invalid task id at tasks[1]');
    expect(textOf(mixed)).not.toContain('garbage');
    runs[0]!.settle({ lastAssistantText: 'zero' });
    await until(() => completions(fake).length === 1);
    expect(await run('subzero_await', { tasks: [ids[0]] })).toMatchObject({ content: [{ text: expect.stringContaining('zero') }] });
    runs[1]!.settle(); runs[2]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE8: an id that no task has fails with the session list, and a task of another session is still returned', async () => {
    const root = makeProject(TIERED_YAML);
    const { port, runs } = manualPort({ steers: true, resume: true });
    const fake = fakePi(root);
    const svc = new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} });
    registerPiExtension(fake.api, () => svc);
    await fake.emit('session_start');
    const run = (name: string, args: Record<string, unknown>) => fake.tools.get(name)!.execute('call', args, undefined, undefined, fake.context as any);
    const mine = idOf(textOf(await run('subagent', { task: 'mine' })));
    const theirs = await svc.delegate({ briefText: 'theirs', parentSessionId: 'an-earlier-session' }, { wait: false });
    if (theirs.kind === 'result') throw new Error('expected live task');
    await until(() => runs.length === 2);
    const unknown = await run('subzero_await', { tasks: ['sz-aaaaaa'] });
    expect(unknown).toMatchObject({ isError: true });
    expect(textOf(unknown)).toContain('unknown task id at tasks[0]; no task has that id');
    expect(textOf(unknown)).toContain(mine);
    expect(textOf(unknown)).not.toContain(theirs.taskId);
    runs[1]!.settle({ lastAssistantText: 'from before' });
    expect(textOf(await run('subzero_await', { tasks: [theirs.taskId] }))).toContain('from before');
    runs[0]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('subzero_continue, subzero_discard and subzero_tasks check the id before they act, and an empty task still lists', async () => {
    const { runs, fake, run, ids } = await three();
    for (const name of ['subzero_continue', 'subzero_discard', 'subzero_tasks']) {
      for (const [bad, expected] of [['nonsense value', /invalid task id at task;/], ['sz-aaaaaa', /unknown task id at task;/]] as const) {
        const reply = await run(name, { task: bad, message: 'more' });
        expect(reply).toMatchObject({ isError: true });
        expect(textOf(reply)).toMatch(expected);
        expect(textOf(reply)).not.toContain(bad);
        expect(textOf(reply)).toContain(ids[0]!);
      }
    }
    expect(runs).toHaveLength(3);
    expect(runs.every((r) => r.steers.length === 0)).toBe(true);
    const listing = await run('subzero_tasks', { task: '' });
    expect(listing).not.toHaveProperty('isError');
    for (const id of ids) expect(textOf(listing)).toContain(id);
    for (const r of runs) r.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('subzero_cancel reports a malformed id in the shared words, without the value and without a list', async () => {
    const { runs, fake, run } = await three();
    for (const bad of ['', null, 'x']) {
      const reply = await run('subzero_cancel', { task: bad });
      expect(reply).toMatchObject({ isError: true });
      expect(textOf(reply)).toBe(invalidTaskIdText('task'));
    }
    for (const r of runs) r.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('shows at most 20 session ids in an id error and counts the rest', async () => {
    const { runs, fake, run } = await session(undefined, TIERED_YAML.replace(/^  parallel:\n(?:    .*\n)+/m, ''));
    for (let i = 0; i < 22; i++) await run('subagent', { task: `t${i}` });
    await until(() => runs.length === 22);
    const reply = await run('subzero_await', { tasks: ['sz-aaaaaa'] });
    expect(textOf(reply)).toMatch(/, and 2 more$/);
    for (const r of runs) r.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers R1: subzero_continue on a running background task replies steered with the task id', async () => {
    const { runs, fake, run } = await session();
    const id = idOf(textOf(await run('subagent', { task: 'long job' })));
    await until(() => runs.length === 1);
    runs[0]!.emit({ kind: 'prompt_sent' });
    const text = textOf(await run('subzero_continue', { task: id, message: 'one more thing' }));
    expect(text).toContain(id);
    expect(text).toMatch(/steered/);
    expect(runs[0]!.steers).toEqual(['one more thing']);
    runs[0]!.settle();
    await until(() => completions(fake).length === 1);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers R1: subzero_continue on a settled task with async true replies new turn 2, and turn 2 settles with one completion notice naming turn 2', async () => {
    const { runs, fake, run, settledTask } = await session();
    const id = await settledTask();
    const text = textOf(await run('subzero_continue', { task: id, message: 'again', async: true }));
    expect(text).toContain(id);
    expect(text).toMatch(/new turn: turn 2/);
    await until(() => runs.length === 2);
    runs[1]!.emit({ kind: 'prompt_sent' });
    runs[1]!.settle({ lastAssistantText: 'turn two answer' });
    await until(() => completions(fake).length === 1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(completions(fake)).toHaveLength(1);
    expect(completions(fake)[0]).toContain(id);
    expect(completions(fake)[0]).toMatch(/turn 2/);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it.each([
    ['no streaming behavior', undefined],
    ['followUp', 'followUp'],
  ])('covers R13: an input event with %s ends nothing', async (_name, streamingBehavior) => {
    const { runs, fake, run } = await session();
    let settled = false;
    const pending = run('subagent', { task: 'long job', async: false }).then((reply) => { settled = true; return reply; });
    await until(() => runs.length === 1);
    runs[0]!.emit({ kind: 'prompt_sent' });
    expect(await fake.emit('input', { type: 'input', text: 'x', source: 'interactive', ...(streamingBehavior !== undefined ? { streamingBehavior } : {}) })).toEqual({ action: 'continue' });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(settled).toBe(false);
    runs[0]!.settle({ lastAssistantText: 'the real result' });
    const text = textOf(await pending);
    expect(text).toMatch(/the real result/);
    expect(text).not.toMatch(/stopped waiting/);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers R8: a turn opened by a message held for a task that settles first reports one completion notice through the sink', async () => {
    const { runs, fake, run } = await session();
    const id = idOf(textOf(await run('subagent', { task: 'long job' })));
    await until(() => runs.length === 1);
    expect(textOf(await run('subzero_continue', { task: id, message: 'late word' }))).toMatch(/queued/);
    runs[0]!.steerAnswer = 'settled';
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle({ lastAssistantText: 'turn one answer' });
    await until(() => runs.length === 2);
    expect(runs[1]).toMatchObject({ kind: 'resume', prompt: 'late word' });
    await until(() => completions(fake).length === 1);
    runs[1]!.emit({ kind: 'prompt_sent' });
    runs[1]!.settle({ lastAssistantText: 'turn two answer' });
    await until(() => completions(fake).length === 2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const notices = completions(fake);
    expect(notices).toHaveLength(2);
    expect(notices.filter((notice) => /turn 2/.test(notice))).toHaveLength(1);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers R1: in print mode subzero_continue forces a wait and returns the result of turn 2', async () => {
    const { runs, fake, run, settledTask } = await session('print');
    const id = await settledTask();
    const pending = run('subzero_continue', { task: id, message: 'go on' });
    await until(() => runs.length === 2);
    runs[1]!.emit({ kind: 'prompt_sent' });
    runs[1]!.settle({ lastAssistantText: 'turn two answer' });
    const text = textOf(await pending);
    expect(text).toMatch(/new turn: turn 2/);
    expect(text).toMatch(/turn two answer/);
    expect(text).not.toMatch(/this mode waits/);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers R1: in print mode a subzero_continue that sets async and opens a new turn says that this mode waits', async () => {
    const { runs, fake, run, settledTask } = await session('print');
    const id = await settledTask();
    const pending = run('subzero_continue', { task: id, message: 'go on', async: true });
    await until(() => runs.length === 2);
    runs[1]!.emit({ kind: 'prompt_sent' });
    runs[1]!.settle({ lastAssistantText: 'turn two answer' });
    const text = textOf(await pending);
    expect(text).toMatch(/turn two answer/);
    expect(text).toMatch(/notice: this mode waits for the result/);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers R1: the subagent description tells the parent model when subzero_continue sends a follow-up message', async () => {
    const { fake } = await session();
    const description = fake.tools.get('subagent')!.prepareLoadout?.({} as any)?.descriptions?.subagent ?? '';
    expect(description).toMatch(/subzero_await/);
    expect(description).toMatch(/when the user gives information that a running or finished task needs, subzero_continue sends that task a follow-up message, written self-contained/i);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });
});

describe('pi discard list', () => {
  const textOf = (reply: { content: { type: string; text?: string }[] }) => reply.content[0]!.text!;
  const idOf = (text: string) => /sz-[a-z2-7]{6}/.exec(text)![0];

  async function setup() {
    const root = makeProject(WITH_BUILDER);
    commitAll(root);
    const { port, started } = manualPort({ resume: true });
    const fake = fakePi(root);
    const service = new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} });
    registerPiExtension(fake.api, () => service);
    await fake.emit('session_start');
    const run = (name: string, args: Record<string, unknown>) => fake.tools.get(name)!.execute('call', args, undefined, undefined, fake.context as any);
    /** A worktree task whose child wrote a file; settled unless `settle` is false. */
    const built = async (settle = true): Promise<string> => {
      const index = started.length;
      const taskId = idOf(textOf(await run('subagent', { task: `build ${index}`, agent: 'builder', async: true })));
      await until(() => started.length === index + 1);
      const child = started[index]!;
      child.emit({ kind: 'run_started', launchSpec: { command: ['pi'], cwd: child.request.workingDirectory!, envNames: [], version: '1', skillFolders: [], thinkingLevel: 'low' } });
      child.emit({ kind: 'prompt_sent' });
      writeFileSync(path.join(child.request.workingDirectory!, `out${index}.txt`), 'built\n');
      if (settle) {
        child.settle();
        await service.waitFor(taskId, 5000);
      }
      return taskId;
    };
    const branches = (id: string) => git(root, 'branch', '--list', `subzero/${id}`);
    return { root, started, fake, service, run, built, branches };
  }

  it('covers the stop condition: pi validator accepts a string and a list of strings for task, and rejects a map and a list with a map', async () => {
    const h = await setup();
    const tool = h.fake.tools.get('subzero_discard')!;
    const validate = (task: unknown) => validateToolArguments(tool, { type: 'toolCall', id: 'd', name: tool.name, arguments: { task } as ToolCall['arguments'] });
    expect(validate('sz-aaaaaa')).toEqual({ task: 'sz-aaaaaa' });
    expect(validate(['sz-aaaaaa', 'sz-bbbbbb'])).toEqual({ task: ['sz-aaaaaa', 'sz-bbbbbb'] });
    expect(validate([])).toEqual({ task: [] });
    // pi turns a number into text, which the id check then refuses; a map or a list that holds one never passes.
    expect(() => validate({ id: 'sz-aaaaaa' })).toThrow();
    expect(() => validate(['sz-aaaaaa', { id: 'sz-bbbbbb' }])).toThrow();
  });

  it('covers AE4: eleven ids with one still running discard ten, refuse one, are not an error, and keep going past the refusal', async () => {
    const h = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) ids.push(await h.built());
    const running = await h.built(false);
    const order = [...ids.slice(0, 5), running, ...ids.slice(5)];
    const reply = await h.run('subzero_discard', { task: order, force: true });
    expect(reply).not.toHaveProperty('isError');
    const lines = textOf(reply).split('\n');
    expect(lines[0]).toBe('discard: 10 discarded, 1 not discarded');
    expect(lines.slice(1).map((line) => /sz-[a-z2-7]{6}/.exec(line)![0])).toEqual(order);
    expect(lines[6]).toMatch(/not discarded/);
    expect(lines.filter((line) => /· discarded/.test(line))).toHaveLength(10);
    for (const id of ids) expect(h.branches(id)).toBe('');
    expect(h.branches(running)).not.toBe('');
    h.started[10]!.settle();
    await h.service.shutdown(50);
  });

  it('applies force to every id of the call: both unmerged tasks are refused without it and discarded with it', async () => {
    const h = await setup();
    const ids = [await h.built(), await h.built()];
    const refused = await h.run('subzero_discard', { task: ids });
    expect(refused).toMatchObject({ isError: true });
    expect(textOf(refused).split('\n')[0]).toBe('discard: 0 discarded, 2 not discarded');
    for (const id of ids) expect(h.branches(id)).not.toBe('');
    const forced = await h.run('subzero_discard', { task: ids, force: true });
    expect(textOf(forced).split('\n')[0]).toBe('discard: 2 discarded, 0 not discarded');
    for (const id of ids) expect(h.branches(id)).toBe('');
  });

  it('fails the whole call at the position of a malformed or unknown id, repeats no value and discards nothing', async () => {
    const h = await setup();
    const id = await h.built();
    const malformed = await h.run('subzero_discard', { task: [id, 'garbage value', id], force: true });
    expect(malformed).toMatchObject({ isError: true });
    expect(textOf(malformed)).toContain('invalid task id at task[1]');
    expect(textOf(malformed)).not.toContain('garbage');
    const unknown = await h.run('subzero_discard', { task: [id, 'sz-aaaaaa'], force: true });
    expect(unknown).toMatchObject({ isError: true });
    expect(textOf(unknown)).toContain('unknown task id at task[1]');
    expect(h.branches(id)).not.toBe('');
  });

  it('fails an empty list, discards a repeated id once, and gives the list reply for a list of one', async () => {
    const h = await setup();
    const empty = await h.run('subzero_discard', { task: [] });
    expect(empty).toMatchObject({ isError: true });
    expect(textOf(empty)).toMatch(/at least one task id/);
    const id = await h.built();
    const twice = textOf(await h.run('subzero_discard', { task: [id, id], force: true }));
    expect(twice.split('\n')).toHaveLength(2);
    expect(twice.split('\n')[0]).toBe('discard: 1 discarded, 0 not discarded');
    const other = await h.built();
    expect(textOf(await h.run('subzero_discard', { task: [other], force: true })).split('\n')[0]).toBe('discard: 1 discarded, 0 not discarded');
  });

  it('keeps the reply of a single string id, with a refusal as an error', async () => {
    const h = await setup();
    const id = await h.built();
    const refused = await h.run('subzero_discard', { task: id });
    expect(refused).toMatchObject({ isError: true });
    expect(textOf(refused)).toMatch(/^task: sz-[a-z2-7]{6} · not discarded: /);
    expect(textOf(await h.run('subzero_discard', { task: id, force: true }))).toMatch(/^task: sz-[a-z2-7]{6} · discarded/);
  });

  it('turns an exception from one discard into its own line and still runs the rest', async () => {
    const h = await setup();
    const ids = [await h.built(), await h.built(), await h.built()];
    const real = h.service.discard.bind(h.service);
    vi.spyOn(h.service, 'discard').mockImplementation(async (options) => {
      if (options.taskId === ids[1]) throw new Error('git exploded');
      return real(options);
    });
    const reply = await h.run('subzero_discard', { task: ids, force: true });
    const lines = textOf(reply).split('\n');
    expect(lines[0]).toBe('discard: 2 discarded, 1 not discarded');
    expect(lines[2]).toBe(`task: ${ids[1]} · not discarded: git exploded`);
    expect(h.branches(ids[0]!)).toBe('');
    expect(h.branches(ids[2]!)).toBe('');
  });

  it('refuses a task of another session on its own line while the others proceed', async () => {
    const h = await setup();
    const mine = await h.built();
    const theirs = await h.service.delegate({ briefText: 'theirs', parentSessionId: 'an-earlier-session', agent: 'builder' }, { wait: false });
    if (theirs.kind === 'result') throw new Error('expected live task');
    await until(() => h.started.length === 2);
    writeFileSync(path.join(h.started[1]!.request.workingDirectory!, 'theirs.txt'), 'x\n');
    h.started[1]!.settle();
    await h.service.waitFor(theirs.taskId, 5000);
    const reply = textOf(await h.run('subzero_discard', { task: [theirs.taskId, mine], force: true }));
    const lines = reply.split('\n');
    expect(lines[0]).toBe('discard: 1 discarded, 1 not discarded');
    expect(lines[1]).toBe(`task: ${theirs.taskId} · not discarded: this task belongs to another conversation`);
    expect(h.branches(mine)).toBe('');
    expect(h.branches(theirs.taskId)).not.toBe('');
  });
});

describe('pi live status line', () => {
  const textOf = (reply: { content: { type: string; text?: string }[] }) => reply.content[0]!.text!;
  const idOf = (text: string) => /sz-[a-z2-7]{6}/.exec(text)![0];

  it('covers AE7: subzero_tasks and a subzero_await snapshot show the live part, none-yet before a report', async () => {
    const root = makeProject(`${TIERED_YAML}await:\n  heartbeat: 0.3\n`);
    const { port, runs } = manualPort({ steers: true, resume: true });
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const run = (name: string, args: Record<string, unknown>) => fake.tools.get(name)!.execute('call', args, undefined, undefined, fake.context as any);
    const id = idOf(textOf(await run('subagent', { task: 'long job' })));
    await until(() => runs.length === 1);
    runs[0]!.emit({ kind: 'prompt_sent' });
    expect(textOf(await run('subzero_tasks', { task: id }))).toMatch(/; no live status reported yet/);
    const now = new Date().toISOString();
    runs[0]!.emit({ kind: 'live_status', status: { piTurns: 2, activeTool: { tool: 'read', startedAt: now }, lastEventAt: now, tokens: 99, contextPercent: 5, updatedAt: now } });
    const part = /; read for \d+s, pi turn 2, last event \d+s ago, tokens 99, context 5%/;
    expect(textOf(await run('subzero_tasks', { task: id }))).toMatch(part);
    expect(textOf(await run('subzero_tasks', {}))).toMatch(part);
    expect(textOf(await run('subzero_await', { tasks: [id] }))).toMatch(part);
    runs[0]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('returns the result of a turn that a limit stopped whole through subzero_await, with its failure line', async () => {
    const root = makeProject(TIERED_YAML);
    const { port, runs } = manualPort({ steers: true, resume: true });
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const run = (name: string, args: Record<string, unknown>) => fake.tools.get(name)!.execute('call', args, undefined, undefined, fake.context as any);
    const id = idOf(textOf(await run('subagent', { task: 'long job' })));
    await until(() => runs.length === 1);
    runs[0]!.emit({ kind: 'prompt_sent' });
    runs[0]!.settle({ status: 'failed', failureKind: 'max_turns', message: 'stopped after 5 turns', lastAssistantText: 'partial work' });
    const text = textOf(await run('subzero_await', { tasks: [id] }));
    expect(text).toMatch(/failure: max_turns/);
    expect(text).toContain('partial work');
    await fake.emit('session_shutdown', { reason: 'quit' });
  });
});

describe('pi task listing', () => {
  const textOf = (reply: { content: { type: string; text?: string }[] }) => reply.content[0]!.text!;
  const idOf = (text: string) => /sz-[a-z2-7]{6}/.exec(text)![0];

  /** A session with `settled` finished tasks and `running` ones still going, the settled ones made oldest first. */
  async function session(settled: number, running: number, registered: unknown[] = []) {
    const root = makeProject(TIERED_YAML);
    const { port, runs } = manualPort({ steers: true, resume: true });
    const fake = fakePi(root);
    fake.registeredTools.push(...registered);
    const svc = new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} });
    registerPiExtension(fake.api, () => svc);
    await fake.emit('session_start');
    const run = (name: string, args: Record<string, unknown>) => fake.tools.get(name)!.execute('call', args, undefined, undefined, fake.context as any);
    const done: string[] = [];
    for (let i = 0; i < settled; i++) {
      done.push(idOf(textOf(await run('subagent', { task: `old ${i}` }))));
      await until(() => runs.length === i + 1);
      runs[i]!.emit({ kind: 'prompt_sent' });
      runs[i]!.settle();
      await svc.waitFor(done[i]!, 5000);
      // Spread the creation times, so newest first has an answer.
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    const going = (await Promise.all(Array.from({ length: running }, (_, i) => run('subagent', { task: `now ${i}` })))).map((reply) => idOf(textOf(reply)));
    await until(() => runs.length === settled + running);
    for (const child of runs.slice(settled)) child.emit({ kind: 'prompt_sent' });
    return { fake, svc, run, runs, done, going };
  }
  const rowIds = (text: string) => text.split('\n').flatMap((line) => /^(sz-[a-z2-7]{6}) · /.exec(line)?.[1] ?? []);

  it('covers AE3: 43 tasks, 3 of them running: the default view lists the 3 and counts 40, and each other view lists what it names', async () => {
    const { fake, run, runs, done, going } = await session(40, 3);
    const first = textOf(await run('subzero_tasks', {}));
    expect(rowIds(first).sort()).toEqual([...going].sort());
    expect(first).toMatch(/running, started [^;\n]*; no live status reported yet/);
    expect(first.split('\n').at(-1)).toBe('40 settled tasks not listed (40 completed); list them with subzero_tasks status "settled" or "all", or read one with subzero_tasks task <id>');
    const all = rowIds(textOf(await run('subzero_tasks', { status: 'all' })));
    expect(all).toHaveLength(43);
    expect(all.slice(0, 3).sort()).toEqual([...going].sort());
    expect(all.slice(3)).toEqual([...done].reverse());
    expect(rowIds(textOf(await run('subzero_tasks', { status: 'settled' })))).toEqual([...done].reverse());
    const onlyRunning = textOf(await run('subzero_tasks', { status: 'running' }));
    expect(rowIds(onlyRunning)).toHaveLength(3);
    expect(onlyRunning).not.toMatch(/settled/);
    for (const child of runs.slice(40)) child.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('refuses a status that is not one of the three, and a task with a status, before reading anything', async () => {
    const { fake, svc, run, runs } = await session(0, 1);
    const list = vi.spyOn(svc, 'list');
    const collect = vi.spyOn(svc, 'collect');
    for (const status of ['Running', 'done', '']) {
      const reply = await run('subzero_tasks', { status });
      expect(reply).toMatchObject({ isError: true });
      expect(textOf(reply)).toBe('status must be "running", "settled" or "all"');
    }
    const both = await run('subzero_tasks', { task: 'sz-aaaaaa', status: 'all' });
    expect(both).toMatchObject({ isError: true });
    expect(textOf(both)).toMatch(/not both/);
    expect(list).not.toHaveBeenCalled();
    expect(collect).not.toHaveBeenCalled();
    runs[0]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('says what an empty session and a session with only settled tasks list', async () => {
    const empty = await session(0, 0);
    expect(textOf(await empty.run('subzero_tasks', {}))).toBe('no tasks');
    await empty.fake.emit('session_shutdown', { reason: 'quit' });
    const settled = await session(1, 0);
    const lines = textOf(await settled.run('subzero_tasks', {})).split('\n');
    expect(lines[0]).toBe('no running or queued tasks');
    expect(lines[1]).toMatch(/^1 settled task not listed \(1 completed\)/);
    await settled.fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('passes pi\'s argument validator for no arguments, a status and a task', async () => {
    const { fake, runs } = await session(0, 1);
    const tool = fake.tools.get('subzero_tasks')!;
    const validate = (args: Record<string, unknown>) => validateToolArguments(tool, { type: 'toolCall', id: 't', name: tool.name, arguments: args as ToolCall['arguments'] });
    expect(validate({})).toEqual({});
    expect(validate({ status: 'all' })).toEqual({ status: 'all' });
    expect(validate({ task: 'sz-aaaaaa' })).toEqual({ task: 'sz-aaaaaa' });
    expect(() => validate({ status: 'sometimes' })).toThrow();
    runs[0]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('prints the all view with its live lines for /subzero, and the clash warning line when there is one', async () => {
    const clash = [{ name: 'subagent', sourceInfo: { path: '/somewhere/pi-subagents/index.js' } }];
    const { fake, runs, done, going } = await session(1, 1, clash);
    await fake.command('subzero', '');
    const listing = fake.notifications.at(-1)!;
    expect(rowIds(listing)).toEqual([going[0], done[0]]);
    expect(listing).toMatch(/running, started [^;\n]*; no live status reported yet/);
    expect(listing.split('\n').at(-1)).toMatch(/pi-subagents or another extension conflicts with subzero/);
    runs[1]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });
});

describe('pi quiet cancel', () => {
  const textOf = (reply: { content: { type: string; text?: string }[] }) => reply.content[0]!.text!;
  const idOf = (text: string) => /sz-[a-z2-7]{6}/.exec(text)![0];
  const stopNotices = (fake: ReturnType<typeof fakePi>) =>
    (fake.messages as [{ customType: string; content: string }, unknown][]).filter(([message]) => message.customType === 'subzero-stopped').map(([message]) => message.content);

  async function session(count = 3) {
    const root = makeProject(TIERED_YAML);
    const { port, runs } = manualPort({ steers: true, resume: true });
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const run = (name: string, args: Record<string, unknown>, signal?: AbortSignal) =>
      fake.tools.get(name)!.execute('call', args, signal, undefined, fake.context as any);
    const ids = (await Promise.all(Array.from({ length: count }, (_, i) => run('subagent', { task: `job ${i}` })))).map((reply) => idOf(textOf(reply)));
    await until(() => runs.length === count);
    return { runs, fake, run, ids };
  }

  it('covers AE6: the coordinator own subzero_cancel of one task sends no stopped notice, and /subzero cancel <id> sends one', async () => {
    const { fake, run, ids } = await session(2);
    expect(textOf(await run('subzero_cancel', { task: ids[0] }))).toMatch(/status: cancelled/);
    expect(stopNotices(fake)).toEqual([]);
    await fake.command('subzero', `cancel ${ids[1]}`);
    expect(stopNotices(fake)).toHaveLength(1);
    expect(stopNotices(fake)[0]).toContain(ids[1]);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('cancels every task for a subzero_cancel with no id, with no notices, and still reports the count and tells the user', async () => {
    const { runs, fake, run } = await session(3);
    expect(textOf(await run('subzero_cancel', {}))).toBe('3 tasks cancelled');
    expect(runs.map((r) => r.cancelled)).toEqual([true, true, true]);
    expect(stopNotices(fake)).toEqual([]);
    expect(fake.notifications).toContainEqual(expect.stringContaining('3 subzero tasks cancelled'));
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('still sends one notice for each task when Escape aborts the turn', async () => {
    const { fake, ids } = await session(3);
    await fake.emit('agent_settled', { aborted: true });
    expect(stopNotices(fake)).toHaveLength(3);
    for (const id of ids) expect(stopNotices(fake).filter((notice) => notice.includes(id))).toHaveLength(1);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('leaves the notices of an Escape stop in place when a subzero_cancel joins it', async () => {
    const { fake, run, ids } = await session(2);
    const escape = fake.emit('agent_settled', { aborted: true });
    const reply = await run('subzero_cancel', {});
    await escape;
    expect(textOf(reply)).toBe('2 tasks cancelled');
    expect(stopNotices(fake)).toHaveLength(2);
    for (const id of ids) expect(stopNotices(fake).filter((notice) => notice.includes(id))).toHaveLength(1);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('cancels nothing and sends no notice for a task that already settled', async () => {
    const { runs, fake, run, ids } = await session(1);
    runs[0]!.settle({ lastAssistantText: 'done' });
    await until(() => fake.messages.length === 1);
    const before = fake.messages.length;
    await run('subzero_cancel', { task: ids[0] });
    expect(runs[0]!.cancelled).toBe(false);
    expect(stopNotices(fake)).toEqual([]);
    expect(fake.messages).toHaveLength(before);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('shows a cleanup warning of a cancelled worktree task in the tool result, which carries no notice', async () => {
    const root = makeProject(TIERED_YAML);
    let finish!: (value: any) => void;
    const port: ChildPort = { start: () => ({
      outcome: new Promise((resolve) => { finish = resolve; }),
      cancel: () => finish({ lastAssistantText: null, status: 'cancelled', message: 'cleanup failed: worktree remains', usage: unavailableUsage('cancelled') }),
    }) };
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const id = idOf(textOf(await fake.tools.get('subagent')!.execute('call', { task: 'x' }, undefined, undefined, fake.context as any)));
    await until(() => typeof finish === 'function');
    const reply = await fake.tools.get('subzero_cancel')!.execute('call', { task: id }, undefined, undefined, fake.context as any);
    expect(textOf(reply)).toContain('cleanup failed: worktree remains');
    expect(stopNotices(fake)).toEqual([]);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers R11: a management field on subagent gets an error that names every tool, and starts no task', async () => {
    const root = makeProject(TIERED_YAML);
    const { port, started } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    for (const extra of [{ action: 'continue' }, { action: 'status' }, { workflow: 'x' }]) {
      const reply = await fake.tools.get('subagent')!.execute('call', { task: 'x', ...extra }, undefined, undefined, fake.context as any);
      expect(reply).toMatchObject({ isError: true });
      for (const tool of ['subzero_continue', 'subzero_tasks', 'subzero_await', 'subzero_cancel', 'subzero_discard']) expect(textOf(reply)).toContain(tool);
    }
    expect(started).toHaveLength(0);
  });
});

describe('pi await heartbeat', () => {
  const STEER = { type: 'input', text: 'x', source: 'interactive', streamingBehavior: 'steer' };
  const textOf = (reply: { content: { type: string; text?: string }[] }) => {
    const content = reply.content[0];
    if (!content || content.type !== 'text') throw new Error('expected text');
    return content.text!;
  };
  const idOf = (text: string) => /sz-[a-z2-7]{6}/.exec(text)![0];
  const completions = (fake: ReturnType<typeof fakePi>) =>
    (fake.messages as [{ customType: string; content: string }, unknown][]).filter(([message]) => message.customType === 'subzero-completion').map(([message]) => message.content);
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  async function session(heartbeat: number | null, options: { maxHeartbeat?: number; yaml?: string } = {}) {
    const base = options.yaml ?? TIERED_YAML;
    const block = heartbeat === null && options.maxHeartbeat === undefined
      ? ''
      : `await:\n${heartbeat !== null ? `  heartbeat: ${heartbeat}\n` : ''}${options.maxHeartbeat !== undefined ? `  max_heartbeat: ${options.maxHeartbeat}\n` : ''}`;
    const root = makeProject(`${base}${block}`);
    const { port, runs } = manualPort({ steers: true, resume: true });
    const fake = fakePi(root);
    const svc = new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} });
    registerPiExtension(fake.api, () => svc);
    await fake.emit('session_start');
    const run = (name: string, args: Record<string, unknown>, signal?: AbortSignal) =>
      fake.tools.get(name)!.execute('call', args, signal, undefined, fake.context as any);
    const start = async (...tasks: string[]) => {
      const ids = (await Promise.all(tasks.map((task) => run('subagent', { task })))).map((reply) => idOf(textOf(reply)));
      await until(() => runs.length === tasks.length);
      for (const r of runs) r.emit({ kind: 'prompt_sent' });
      return ids;
    };
    return { root, runs, fake, run, start, svc };
  }

  /** A live status whose last event is `ageSeconds` old. */
  const liveAt = (ageSeconds: number) => {
    const at = new Date(Date.now() - ageSeconds * 1000).toISOString();
    return { kind: 'live_status', status: { piTurns: 1, lastEventAt: at, tokens: 1, contextPercent: 1, updatedAt: at } } as const;
  };
  /** How long a call took to settle, in seconds, with its reply text. */
  async function timed(call: Promise<{ content: { type: string; text?: string }[] }>) {
    const began = Date.now();
    const reply = await call;
    return { seconds: (Date.now() - began) / 1000, text: textOf(reply) };
  }

  it('peeks a running task without marking it and reads its live status (the stop condition of the activity check)', async () => {
    const { runs, fake, svc, start } = await session(null);
    const [id] = await start('long job');
    runs[0]!.emit(liveAt(2));
    const peek = await svc.collect(id!, { onlyNew: true, mark: false });
    expect(peek).toMatchObject({ kind: 'running', live: { lastEventAt: expect.any(String) } });
    // A second peek still sees it: a non-marking peek takes nothing.
    expect((await svc.collect(id!, { onlyNew: true, mark: false })).kind).toBe('running');
    runs[0]!.settle({ lastAssistantText: 'done' });
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE1: keeps waiting while the task streams, returns at the ceiling saying what it waited, and a new await starts a new cycle', async () => {
    const { runs, fake, run, start } = await session(0.3);
    const [id] = await start('long job');
    runs[0]!.emit(liveAt(0));
    let returned = false;
    const first = timed(run('subzero_await', { tasks: [id] }).then((reply) => { returned = true; return reply; }));
    await sleep(500);
    expect(returned).toBe(false);
    const { seconds, text } = await first;
    expect(seconds).toBeGreaterThanOrEqual(0.85);
    expect(seconds).toBeLessThan(1.3);
    expect(text).toMatch(/^heartbeat: this call waited 0\.9 seconds and returns a status snapshot/);
    expect(runs[0]!.cancelled).toBe(false);
    runs[0]!.emit(liveAt(0));
    returned = false;
    const second = run('subzero_await', { tasks: [id] }).then((reply) => { returned = true; return reply; });
    await sleep(500);
    expect(returned).toBe(false);
    expect(textOf(await second)).toMatch(/^heartbeat: this call waited 0\.9 seconds/);
    runs[0]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE2: returns at the first interval when one running task is quiet', async () => {
    const { runs, fake, run, start } = await session(0.3);
    const ids = await start('streaming', 'in a long command');
    runs[0]!.emit(liveAt(0));
    runs[1]!.emit(liveAt(300));
    const { seconds, text } = await timed(run('subzero_await', { tasks: ids }));
    expect(seconds).toBeLessThan(0.6);
    expect(text).toMatch(/^heartbeat: this call waited 0\.3 seconds/);
    for (const r of runs) r.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE4: returns at the first interval for a running task that has no live status yet', async () => {
    const { runs, fake, run, start } = await session(0.3);
    const [id] = await start('just started');
    const { seconds, text } = await timed(run('subzero_await', { tasks: [id] }));
    expect(seconds).toBeLessThan(0.6);
    expect(text).toMatch(/^heartbeat: this call waited 0\.3 seconds/);
    runs[0]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE5: defers at the first check and returns at the second when the task went quiet in between', async () => {
    const { runs, fake, run, start } = await session(0.3);
    const [id] = await start('long job');
    runs[0]!.emit(liveAt(0));
    setTimeout(() => runs[0]!.emit(liveAt(61)), 400);
    const { seconds, text } = await timed(run('subzero_await', { tasks: [id] }));
    expect(seconds).toBeGreaterThanOrEqual(0.55);
    expect(seconds).toBeLessThan(0.85);
    expect(text).toMatch(/^heartbeat: this call waited 0\.6 seconds/);
    runs[0]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('turns a peek that rejects into a heartbeat return, with no unhandled rejection and no timer left', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const realSet = globalThis.setTimeout;
    const armed: unknown[] = [];
    const cleared = new Set<unknown>();
    const realClear = globalThis.clearTimeout;
    const set = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      const handle = realSet(fn, ms, ...rest);
      if (ms === 300) armed.push(handle);
      return handle;
    }) as typeof setTimeout);
    const clear = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((handle: Parameters<typeof clearTimeout>[0]) => {
      cleared.add(handle);
      return realClear(handle);
    }) as typeof clearTimeout);
    try {
      const { runs, fake, run, start, svc } = await session(0.3);
      const [id] = await start('long job');
      runs[0]!.emit(liveAt(0));
      const pending = timed(run('subzero_await', { tasks: [id] }));
      await sleep(100);
      vi.spyOn(svc, 'collect').mockRejectedValueOnce(new Error('store unreadable'));
      const { seconds, text } = await pending;
      expect(seconds).toBeLessThan(0.6);
      expect(text).toMatch(/^heartbeat: this call waited 0\.3 seconds/);
      await sleep(50);
      expect(unhandled).toEqual([]);
      expect(armed).toHaveLength(1);
      expect(armed.every((handle) => cleared.has(handle))).toBe(true);
      runs[0]!.settle();
      await fake.emit('session_shutdown', { reason: 'quit' });
    } finally {
      set.mockRestore();
      clear.mockRestore();
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('covers AE6: returns at max_heartbeat, shortening the last wait', async () => {
    const { runs, fake, run, start } = await session(0.3, { maxHeartbeat: 0.5 });
    const [id] = await start('long job');
    runs[0]!.emit(liveAt(0));
    const { seconds, text } = await timed(run('subzero_await', { tasks: [id] }));
    expect(seconds).toBeGreaterThanOrEqual(0.45);
    expect(seconds).toBeLessThan(0.8);
    expect(text).toMatch(/^heartbeat: this call waited 0\.5 seconds/);
    runs[0]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE7: a max_heartbeat equal to the heartbeat never waits past the first interval', async () => {
    const { runs, fake, run, start } = await session(0.3, { maxHeartbeat: 0.3 });
    const [id] = await start('long job');
    runs[0]!.emit(liveAt(0));
    const { seconds, text } = await timed(run('subzero_await', { tasks: [id] }));
    expect(seconds).toBeLessThan(0.6);
    expect(text).toMatch(/^heartbeat: this call waited 0\.3 seconds/);
    runs[0]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE8: a typed message after a deferral gives the typed-message reply, with no heartbeat text', async () => {
    const { runs, fake, run, start } = await session(0.3);
    const [id] = await start('long job');
    runs[0]!.emit(liveAt(0));
    const pending = run('subzero_await', { tasks: [id] });
    await sleep(450);
    await fake.emit('input', STEER);
    const text = textOf(await pending);
    expect(text).toMatch(/you sent a message, so this call stopped waiting/);
    expect(text).not.toMatch(/heartbeat/);
    runs[0]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE8: a task that settles after a deferral gives its plain result, with no heartbeat text', async () => {
    const { runs, fake, run, start } = await session(0.3);
    const [id] = await start('long job');
    runs[0]!.emit(liveAt(0));
    const pending = run('subzero_await', { tasks: [id] });
    await sleep(450);
    runs[0]!.settle({ lastAssistantText: 'finished after a deferral' });
    const text = textOf(await pending);
    expect(text).toContain('finished after a deferral');
    expect(text).not.toMatch(/heartbeat/);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE3: a running task that streams and a queued task behind it defer past the first interval', async () => {
    const limited = TIERED_YAML.replace('  parallel:\n', '  parallel:\n    r9700/Qwen3.8: 1\n');
    const { runs, fake, run } = await session(0.3, { yaml: limited });
    const first = idOf(textOf(await run('subagent', { task: 'runs first' })));
    await until(() => runs.length === 1);
    runs[0]!.emit({ kind: 'prompt_sent' });
    const second = idOf(textOf(await run('subagent', { task: 'queued behind' })));
    runs[0]!.emit(liveAt(0));
    const { seconds, text } = await timed(run('subzero_await', { tasks: [first, second] }));
    expect(seconds).toBeGreaterThanOrEqual(0.85);
    expect(text).toMatch(/^heartbeat: this call waited 0\.9 seconds/);
    runs[0]!.settle();
    await until(() => runs.length === 2);
    runs[1]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('does not mark a result delivered early: a task that settles during a deferral is whole in the reply at the ceiling', async () => {
    const { runs, fake, run, start } = await session(0.3);
    const ids = await start('one', 'two');
    runs[0]!.emit(liveAt(0));
    runs[1]!.emit(liveAt(0));
    const pending = timed(run('subzero_await', { tasks: ids }));
    await sleep(450);
    runs[0]!.settle({ lastAssistantText: 'the result that settled in between' });
    runs[1]!.emit(liveAt(0));
    const { text } = await pending;
    expect(text).toMatch(/^heartbeat: this call waited/);
    expect(text).toContain('1 result is given below');
    expect(text).toContain('the result that settled in between');
    expect(text).not.toMatch(/already delivered|delivered earlier/);
    runs[1]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('leaves no heartbeat timer pending after a call that deferred twice and then returned', async () => {
    const realSet = globalThis.setTimeout;
    const realClear = globalThis.clearTimeout;
    const armed: unknown[] = [];
    const cleared = new Set<unknown>();
    const set = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      const handle = realSet(fn, ms, ...rest);
      if (ms === 300) armed.push(handle);
      return handle;
    }) as typeof setTimeout);
    const clear = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((handle: Parameters<typeof clearTimeout>[0]) => {
      cleared.add(handle);
      return realClear(handle);
    }) as typeof clearTimeout);
    try {
      const { runs, fake, run, start } = await session(0.3);
      const [id] = await start('long job');
      runs[0]!.emit(liveAt(0));
      expect(textOf(await run('subzero_await', { tasks: [id] }))).toMatch(/^heartbeat: this call waited 0\.9 seconds/);
      expect(armed).toHaveLength(3);
      expect(cleared.has(armed[armed.length - 1])).toBe(true);
      runs[0]!.settle();
      await fake.emit('session_shutdown', { reason: 'quit' });
    } finally {
      set.mockRestore();
      clear.mockRestore();
    }
  });

  it('covers a broken config: the reader falls back to the 600 s heartbeat and its 1800 s ceiling', async () => {
    const { root, runs, fake, run, start } = await session(0.3);
    const [id] = await start('long job');
    writeFileSync(path.join(root, '.agents', 'subzero.yaml'), 'await: { heartbeat: 5, max_heartbeat: 1 }\n');
    let returned = false;
    const pending = run('subzero_await', { tasks: [id] }).then((reply) => { returned = true; return reply; });
    await sleep(500);
    expect(returned).toBe(false);
    runs[0]!.settle({ lastAssistantText: 'late' });
    expect(textOf(await pending)).toContain('late');
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE1: returns a snapshot after the interval, stops nothing, and a second await waits another interval', async () => {
    const { runs, fake, run, start } = await session(0.3);
    const [id] = await start('long job');
    let returned = false;
    const first = run('subzero_await', { tasks: [id] }).then((reply) => { returned = true; return reply; });
    await sleep(100);
    expect(returned).toBe(false);
    const text = textOf(await first);
    expect(text).toMatch(/^heartbeat:/);
    expect(text).toMatch(/routine/);
    for (const tool of ['subzero_await', 'subzero_continue', 'subzero_cancel']) expect(text).toContain(tool);
    expect(text).toContain(`task: ${id}`);
    expect(text).toMatch(/running, started/);
    expect(runs[0]!.cancelled).toBe(false);
    returned = false;
    const second = run('subzero_await', { tasks: [id] }).then((reply) => { returned = true; return reply; });
    await sleep(100);
    expect(returned).toBe(false);
    expect(textOf(await second)).toMatch(/^heartbeat:/);
    runs[0]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE2: returns a finished task whole next to the status line of one still running, and collects it', async () => {
    const { runs, fake, run, start } = await session(0.5);
    const ids = await start('one', 'two');
    const pending = run('subzero_await', { tasks: ids });
    await sleep(100);
    runs[0]!.settle({ lastAssistantText: 'the finished answer' });
    const text = textOf(await pending);
    expect(text).toMatch(/^heartbeat:/);
    expect(text).toContain('1 result is given below');
    expect(text).toContain('the finished answer');
    expect(text).toContain(`task: ${ids[1]}`);
    expect(text).toMatch(/running, started/);
    expect(textOf(await run('subzero_await', { tasks: [ids[0]!], wait_for: 'any' }))).toMatch(/note: no named task can produce a new result/);
    expect(textOf(await run('subzero_tasks', { task: ids[0] }))).toContain('completed');
    await sleep(100);
    expect(completions(fake).filter((notice) => notice.startsWith(`task ${ids[0]} `))).toEqual([]);
    runs[1]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers R4: a task that settles after the heartbeat sends one completion notice, and none while a second await runs', async () => {
    const { runs, fake, run, start } = await session(0.3);
    const [first, second] = await start('one', 'two');
    expect(textOf(await run('subzero_await', { tasks: [first, second] }))).toMatch(/^heartbeat:/);
    expect(completions(fake)).toEqual([]);
    runs[0]!.settle({ lastAssistantText: 'one is done' });
    await until(() => completions(fake).length === 1);
    await sleep(150);
    expect(completions(fake)).toHaveLength(1);
    expect(completions(fake)[0]).toContain(first);
    const waiting = run('subzero_await', { tasks: [second!] });
    await sleep(50);
    runs[1]!.settle({ lastAssistantText: 'two is done' });
    expect(textOf(await waiting)).toContain('two is done');
    await sleep(200);
    expect(completions(fake).filter((notice) => notice.startsWith(`task ${second} `))).toEqual([]);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('returns the heartbeat text, not the any headline, when a wait_for any wait has no result at the interval', async () => {
    const { runs, fake, run, start } = await session(0.3);
    const ids = await start('one', 'two');
    const text = textOf(await run('subzero_await', { tasks: ids, wait_for: 'any' }));
    expect(text).toMatch(/^heartbeat:/);
    expect(text).not.toMatch(/^any:/);
    for (const r of runs) r.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('lets a typed message win over the heartbeat, with no heartbeat text', async () => {
    const { runs, fake, run, start } = await session(0.5);
    const [id] = await start('long job');
    const pending = run('subzero_await', { tasks: [id] });
    await sleep(50);
    await fake.emit('input', STEER);
    const text = textOf(await pending);
    expect(text).toMatch(/you sent a message, so this call stopped waiting/);
    expect(text).not.toMatch(/heartbeat/);
    runs[0]!.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('returns plainly, with no heartbeat text, when every task settles before the interval', async () => {
    const { runs, fake, run, start } = await session(0.4);
    const ids = await start('one', 'two');
    const pending = run('subzero_await', { tasks: ids });
    await sleep(50);
    runs[0]!.settle({ lastAssistantText: 'a' });
    runs[1]!.settle({ lastAssistantText: 'b' });
    const text = textOf(await pending);
    expect(text).not.toMatch(/heartbeat/);
    expect(text).toMatch(/a[\s\S]*b/);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('covers AE5: an any wait that returns early says how many are still running and to await again, never not to', async () => {
    const { runs, fake, run, start } = await session(null);
    const ids = await start('one', 'two', 'three');
    const pending = run('subzero_await', { tasks: ids, wait_for: 'any' });
    await sleep(30);
    runs[1]!.settle({ lastAssistantText: 'quick one' });
    const text = textOf(await pending);
    expect(text).toContain('2 still running: call subzero_await again if you need their results before finishing this turn');
    expect(text).not.toMatch(/do not await/);
    for (const tool of fake.tools.values()) expect(tool.description).not.toMatch(/do not await/);
    for (const r of runs) r.settle();
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  const awaitText = (fake: ReturnType<typeof fakePi>) => fake.tools.get('subzero_await')!.prepareLoadout?.({} as any)?.descriptions?.subzero_await as string;

  it('covers R2 and R13: the await tool has no interval parameter, and the description names the default interval and the ceiling', async () => {
    const { fake } = await session(null);
    const tool = fake.tools.get('subzero_await')!;
    expect(Object.keys((tool.parameters as { properties: object }).properties)).toEqual(['tasks', 'wait_for']);
    for (const text of [tool.description, awaitText(fake)]) {
      expect(text).toMatch(/after an interval of 10 minutes, and up to 30 minutes while every running task is still active/);
      expect(text).not.toMatch(/fixed interval/);
    }
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('states the project\'s own interval and ceiling in the description the model sees', async () => {
    const heartbeat = await session(120);
    expect(awaitText(heartbeat.fake)).toMatch(/after an interval of 2 minutes, and up to 6 minutes while every running task is still active/);
    await heartbeat.fake.emit('session_shutdown', { reason: 'quit' });
    const maximum = await session(120, { maxHeartbeat: 1800 });
    expect(awaitText(maximum.fake)).toMatch(/after an interval of 2 minutes, and up to 30 minutes while/);
    await maximum.fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('drops the ceiling clause when max_heartbeat equals the heartbeat', async () => {
    const { fake } = await session(120, { maxHeartbeat: 120 });
    expect(awaitText(fake)).toMatch(/The wait also returns after an interval of 2 minutes, with the results/);
    expect(awaitText(fake)).not.toMatch(/up to/);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('falls back to the default figures in the description when the agent file does not load', async () => {
    const { root, fake } = await session(120);
    writeFileSync(path.join(root, '.agents', 'subzero.yaml'), 'await: 5\n');
    expect(awaitText(fake)).toMatch(/after an interval of 10 minutes, and up to 30 minutes while/);
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('waits past a short test with no await block, so no heartbeat comes before 600 seconds', async () => {
    const { runs, fake, run, start } = await session(null);
    const [id] = await start('long job');
    let returned = false;
    const pending = run('subzero_await', { tasks: [id] }).then((reply) => { returned = true; return reply; });
    await sleep(400);
    expect(returned).toBe(false);
    runs[0]!.settle({ lastAssistantText: 'late' });
    expect(textOf(await pending)).toContain('late');
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('keeps waiting with the default interval when the agent file stops loading after the session started', async () => {
    const { root, runs, fake, run, start } = await session(0.3);
    const [id] = await start('long job');
    writeFileSync(path.join(root, '.agents', 'subzero.yaml'), 'await: 5\n');
    let returned = false;
    const pending = run('subzero_await', { tasks: [id] }).then((reply) => { returned = true; return reply; });
    await sleep(500);
    expect(returned).toBe(false);
    runs[0]!.settle({ lastAssistantText: 'late' });
    expect(textOf(await pending)).toContain('late');
    await fake.emit('session_shutdown', { reason: 'quit' });
  });

  it('leaves no timer behind after a call ends by result, by typed message, by heartbeat or by an abort', async () => {
    const realSet = globalThis.setTimeout;
    const realClear = globalThis.clearTimeout;
    const beats = new Set<unknown>();
    const cleared = new Set<unknown>();
    const set = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      const handle = realSet(fn, ms, ...rest);
      if (ms === 777_000 || ms === 300) beats.add(handle);
      return handle;
    }) as typeof setTimeout);
    const clear = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((handle: Parameters<typeof clearTimeout>[0]) => {
      cleared.add(handle);
      return realClear(handle);
    }) as typeof clearTimeout);
    try {
      const long = await session(777);
      let [id] = await long.start('long job');
      const byResult = long.run('subzero_await', { tasks: [id] });
      await sleep(30);
      long.runs[0]!.settle({ lastAssistantText: 'done' });
      await byResult;
      expect(beats.size).toBe(1);
      expect([...beats].every((h) => cleared.has(h))).toBe(true);
      await long.fake.emit('session_shutdown', { reason: 'quit' });

      beats.clear(); cleared.clear();
      const typed = await session(777);
      [id] = await typed.start('long job');
      const byTyping = typed.run('subzero_await', { tasks: [id] });
      await sleep(30);
      await typed.fake.emit('input', STEER);
      await byTyping;
      expect(beats.size).toBe(1);
      expect([...beats].every((h) => cleared.has(h))).toBe(true);
      typed.runs[0]!.settle();
      await typed.fake.emit('session_shutdown', { reason: 'quit' });

      beats.clear(); cleared.clear();
      const aborted = await session(777);
      [id] = await aborted.start('long job');
      const controller = new AbortController();
      const byAbort = aborted.run('subzero_await', { tasks: [id] }, controller.signal);
      await sleep(30);
      controller.abort();
      await byAbort;
      expect(beats.size).toBe(1);
      expect([...beats].every((h) => cleared.has(h))).toBe(true);
      await aborted.fake.emit('session_shutdown', { reason: 'quit' });

      beats.clear(); cleared.clear();
      const beat = await session(0.3);
      [id] = await beat.start('long job');
      expect(textOf(await beat.run('subzero_await', { tasks: [id] }))).toMatch(/^heartbeat:/);
      expect(beats.size).toBe(1);
      expect([...beats].every((h) => cleared.has(h))).toBe(true);
      beat.runs[0]!.settle();
      await beat.fake.emit('session_shutdown', { reason: 'quit' });
    } finally {
      set.mockRestore();
      clear.mockRestore();
    }
  });
});

describe('pi extension agent list', () => {

  async function start(yaml: string) {
    const root = makeProject(yaml);
    const { port } = manualPort();
    const fake = fakePi(root);
    registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} }));
    await fake.emit('session_start');
    const subagent = fake.tools.get('subagent')!;
    return { root, fake, subagent, text: () => subagent.prepareLoadout?.({} as any)?.descriptions?.subagent as string };
  }

  it('covers AE1: lists each defined agent after the tier phrases, marks the worktree one and leaves out general and fallback', async () => {
    const { text } = await start(WITH_BUILDER);
    const description = text();
    expect(description).toMatch(/cheapest capable \(small\).*model: "small"/);
    expect(description).toContain('Agents you can pass as agent:');
    expect(description).toContain('- builder (worktree): builds in a worktree');
    expect(description).toContain('- reviewer: A reviewer with its own model for large');
    expect(description).toContain('(worktree) means the agent runs in its own git worktree unless the call sets worktree.');
    expect(description).not.toMatch(/^- (general|fallback)\b/m);
    expect(description.indexOf('model: "small"')).toBeLessThan(description.indexOf('Agents you can pass as agent:'));
  });

  it('covers AE4: lists no agents for a file with only the starter entries, and keeps the base text for a switched-off project', async () => {
    const starterOnly = TIERED_YAML.slice(0, TIERED_YAML.indexOf('  helper:\n'));
    expect((await start(starterOnly)).text()).not.toMatch(/Agents you can pass/);
    const off = (await start('enabled: false\n')).text();
    expect(off).toMatch(/^Delegate a task to a child agent\./);
    expect(off).not.toMatch(/Agents you can pass|model: "/);
  });

  it('covers AE5: shows an agent added to the file from the next session start', async () => {
    const { root, fake, text } = await start(WITH_BUILDER);
    expect(text()).not.toContain('- scout:');
    writeFileSync(path.join(root, '.agents', 'subzero.yaml'), WITH_BUILDER.replace(/^agents:\n/m, 'agents:\n  scout:\n    description: Scouts the repository\n    tools: [read]\n    timeout: 30\n'));
    // A hand edit shows in the description when the session starts again, as the tiers do.
    expect(text()).not.toContain('- scout:');
    await fake.emit('session_start');
    expect(text()).toContain('- scout: Scouts the repository');
  });

  it('covers AE6: under require_agent the description leaves out the default agent, and without it says so', async () => {
    const required = (await start(`require_agent: true\n${WITH_BUILDER}`)).text();
    expect(required).not.toMatch(/general agent/);
    expect(required).toContain('- builder (worktree): builds in a worktree');
    expect((await start(WITH_BUILDER)).text()).toContain('With no agent it runs the general agent.');
  });

  it('covers AE1 and AE2: under require_agent a subagent call with no agent, delegate or a typo is an error result that lists the named agents', async () => {
    const { subagent, fake } = await start(`require_agent: true\n${WITH_BUILDER}`);
    for (const args of [{ task: 'go' }, { task: 'go', agent: 'delegate' }, { task: 'go', agent: 'buidler' }]) {
      const reply = await subagent.execute('call', args, undefined, undefined, fake.context as any);
      expect(reply, JSON.stringify(args)).toMatchObject({ isError: true });
      expect((reply.content[0] as { text: string }).text).toMatch(/requires a named agent.*builder/);
    }
  });

  it('points the agent field at the list', async () => {
    const { subagent } = await start(WITH_BUILDER);
    const agent = (subagent.parameters as any).properties.agent;
    expect(agent.description).toMatch(/listed in the description of this tool/);
  });
});

describe('pi extension settle event and priority', () => {
  const textOf = (reply: { content: { type: string; text?: string }[] }) => reply.content[0]!.text!;
  const idOf = (text: string) => /sz-[a-z2-7]{6}/.exec(text)![0];
  const LIMITED = TIERED_YAML.replace('  parallel:\n', '  parallel:\n    r9700/Qwen3.8: 1\n');
  const completions = (fake: ReturnType<typeof fakePi>) =>
    (fake.messages as [{ customType: string }, unknown][]).filter(([message]) => message.customType === 'subzero-completion');

  async function setup(yaml = TIERED_YAML) {
    const root = makeProject(yaml);
    const { port, started } = manualPort({ steers: true, resume: true });
    const fake = fakePi(root);
    const service = new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel: kernelWithPort(port), warn: () => {} });
    registerPiExtension(fake.api, () => service);
    await fake.emit('session_start');
    const run = (name: string, args: Record<string, unknown>) => fake.tools.get(name)!.execute('call', args, undefined, undefined, fake.context as any);
    const settled = (run_: (typeof started)[number], extra: Record<string, unknown> = {}) => {
      run_.emit({ kind: 'prompt_sent' });
      run_.settle(extra);
    };
    return { root, started, fake, service, run, settled };
  }

  it('covers AE1: publishes one event for a timed-out turn, with its metadata, and still sends the completion notice', async () => {
    const h = await setup();
    const id = idOf(textOf(await h.run('subagent', { task: 'build', async: true, meta: { goal_id: 'g7' } })));
    await until(() => h.started.length === 1);
    h.settled(h.started[0]!, { status: 'failed', failureKind: 'timeout', message: 'timed out after 30s' });
    await until(() => h.fake.events.length === 1);
    expect(h.fake.events[0]).toMatchObject({
      channel: 'subzero:turn-settled',
      data: { version: 1, sessionId: 'pi-session', taskId: id, turn: 1, agent: 'general', status: 'failed', failureKind: 'timeout', meta: { goal_id: 'g7' } },
    });
    expect(h.fake.events[0]!.data.usage).toBeDefined();
    await until(() => completions(h.fake).length === 1);
  });

  it('covers AE2: publishes the event for a turn a subzero_await call collected, which gets no completion notice', async () => {
    const h = await setup();
    const id = idOf(textOf(await h.run('subagent', { task: 'build', async: true })));
    await until(() => h.started.length === 1);
    const awaiting = h.run('subzero_await', { tasks: [id] });
    h.settled(h.started[0]!);
    await awaiting;
    await until(() => h.fake.events.length === 1);
    await new Promise((r) => setTimeout(r, 30));
    expect(h.fake.events).toHaveLength(1);
    expect(completions(h.fake)).toHaveLength(0);
  });

  it('covers AE3: publishes a cancelled event for a task the parent cancelled', async () => {
    const h = await setup();
    const id = idOf(textOf(await h.run('subagent', { task: 'build', async: true })));
    await until(() => h.started.length === 1);
    await h.run('subzero_cancel', { task: id });
    await until(() => h.fake.events.length === 1);
    expect(h.fake.events[0]!.data).toMatchObject({ taskId: id, status: 'cancelled' });
  });

  it('gives a task cancelled while it waited an all-unavailable usage and no duration', async () => {
    const h = await setup(LIMITED);
    await h.run('subagent', { task: 'one', async: true });
    const waiting = idOf(textOf(await h.run('subagent', { task: 'two', async: true })));
    await h.run('subzero_cancel', { task: waiting });
    await until(() => h.fake.events.length === 1);
    const data = h.fake.events[0]!.data;
    expect(data).toMatchObject({ taskId: waiting, status: 'cancelled' });
    expect(data).not.toHaveProperty('durationMs');
    expect(Object.values(data.usage).every((m: any) => typeof m === 'object' && 'unavailable' in m)).toBe(true);
  });

  it('publishes turn 2 of a continued task with the same metadata', async () => {
    const h = await setup();
    const id = idOf(textOf(await h.run('subagent', { task: 'build', async: true, meta: { goal_id: 'g7' } })));
    await until(() => h.started.length === 1);
    h.settled(h.started[0]!);
    await until(() => h.fake.events.length === 1);
    await h.run('subzero_continue', { task: id, message: 'again' });
    await until(() => h.started.length === 2);
    h.settled(h.started[1]!);
    await until(() => h.fake.events.length === 2);
    expect(h.fake.events[1]!.data).toMatchObject({ taskId: id, turn: 2, meta: { goal_id: 'g7' } });
  });

  it('publishes nothing for a task of another parent session id', async () => {
    const h = await setup();
    await h.service.delegate({ briefText: 'other', parentSessionId: 'someone-else' }, { wait: false });
    await until(() => h.started.length === 1);
    h.settled(h.started[0]!);
    await new Promise((r) => setTimeout(r, 50));
    expect(h.fake.events).toEqual([]);
  });

  it('publishes nothing for a turn that ends after the session closed', async () => {
    const h = await setup();
    await h.run('subagent', { task: 'mine', async: true });
    await until(() => h.started.length === 1);
    await h.fake.emit('session_shutdown', { reason: 'quit' });
    h.started[0]!.settle();
    await new Promise((r) => setTimeout(r, 50));
    expect(h.fake.events).toEqual([]);
  });

  it('keeps the session and the completion notice going when a subscriber throws', async () => {
    const h = await setup();
    h.fake.bus.failing = true;
    await h.run('subagent', { task: 'build', async: true });
    await until(() => h.started.length === 1);
    h.settled(h.started[0]!);
    await until(() => completions(h.fake).length === 1);
    expect(h.fake.events).toEqual([]);
  });

  it('covers AE7: refuses a priority outside the three levels and metadata over a bound, and starts no task', async () => {
    const h = await setup();
    const bad = await h.run('subagent', { task: 'x', async: true, priority: 'urgent' });
    expect(textOf(bad)).toMatch(/low, normal, high/);
    expect((bad as { isError?: boolean }).isError).toBe(true);
    const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, 'v']));
    const tooMany = await h.run('subagent', { task: 'x', async: true, meta: nine });
    expect(textOf(tooMany)).toMatch(/at most 8 keys/);
    expect(h.started).toHaveLength(0);
  });

  it('covers AE8 and AE13: a second call with the same key while the first runs returns the first task with the notice, and a bad key starts no task', async () => {
    const h = await setup();
    const first = textOf(await h.run('subagent', { task: 'build a4', async: true, key: 'a4' }));
    const second = textOf(await h.run('subagent', { task: 'build a4 final', async: true, key: 'a4' }));
    expect(idOf(second)).toBe(idOf(first));
    expect(second).toMatch(/no new task started: sz-[a-z2-7]{6} is already running \(matched on key "a4"\)/);
    await until(() => h.started.length === 1);
    expect(h.started).toHaveLength(1);
    const bad = await h.run('subagent', { task: 'x', async: true, key: 'has space' });
    expect((bad as { isError?: boolean }).isError).toBe(true);
    expect(textOf(bad)).toMatch(/1 to 64 characters/);
    expect(h.started).toHaveLength(1);
    // Distinct keys start distinct tasks.
    expect(idOf(textOf(await h.run('subagent', { task: 'build a4', async: true, key: 'a5' })))).not.toBe(idOf(first));
  });

  it('holds key as an optional string in the subagent schema', async () => {
    const h = await setup();
    const properties = (h.fake.tools.get('subagent')!.parameters as any).properties;
    expect(properties.key).toMatchObject({ type: 'string', description: expect.stringMatching(/same key/) });
    expect((h.fake.tools.get('subagent')!.parameters as any).required ?? []).not.toContain('key');
  });

  it('queues a high subagent task ahead of a waiting normal task', async () => {
    const h = await setup(LIMITED);
    await h.run('subagent', { task: 'running', async: true });
    const normal = idOf(textOf(await h.run('subagent', { task: 'normal', async: true })));
    const high = textOf(await h.run('subagent', { task: 'high', async: true, priority: 'high' }));
    expect(high).toMatch(/place 1/);
    expect(textOf(await h.run('subzero_tasks', {}))).toMatch(new RegExp(`${normal}[^\\n]*place 2`));
    const badContinue = await h.run('subzero_continue', { task: normal, message: 'm', priority: 'soon' });
    expect(textOf(badContinue)).toMatch(/low, normal, high/);
  });

  it('queues a high-priority continuation ahead of a waiting normal task', async () => {
    const h = await setup(LIMITED);
    const completed = idOf(textOf(await h.run('subagent', { task: 'completed', async: true })));
    await until(() => h.started.length === 1);
    h.settled(h.started[0]!);
    await until(() => h.fake.events.length === 1);
    await h.run('subagent', { task: 'running', async: true });
    const normal = idOf(textOf(await h.run('subagent', { task: 'normal', async: true })));
    const reply = textOf(await h.run('subzero_continue', { task: completed, message: 'again', priority: 'high' }));
    expect(reply).toMatch(/place 1/);
    expect(textOf(await h.run('subzero_tasks', {}))).toMatch(new RegExp(`${normal}[^\\n]*place 2`));
  });
});
