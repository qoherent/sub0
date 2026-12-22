import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSubzeroServer } from '../../src/mcp/server.js';
import { Kernel } from '../../src/kernel/kernel.js';
import { DelegationService } from '../../src/service/delegation-service.js';
import { unavailableUsage, type ChildOutcome, type ChildPort } from '../../src/core/types.js';

const dirs: string[] = [];
function tempProject(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'subzero-ag-mcp-'));
  dirs.push(dir);
  mkdirSync(path.join(dir, '.agents'), { recursive: true });
  writeFileSync(
    path.join(dir, '.agents', 'subzero.yaml'),
    [
      'models:',
      '  tiers:',
      '    medium: { host: pi, model: local/mock, thinking: low }',
      'agents:',
      '  general:',
      '    tier: medium',
      '    tools: [read, edit, bash]',
      '  fallback:',
      '    tier: medium',
      '    tools: [read]',
      '  builder:',
      '    description: build worker',
      '    tier: medium',
      '    tools: [read, edit]',
      '    workspace: shared',
    ].join('\n'),
  );
  return dir;
}

function makeMockPort(delayMs = 20): ChildPort {
  return {
    start(spec, onEvent) {
      let resolveOutcome!: (outcome: ChildOutcome) => void;
      const outcome = new Promise<ChildOutcome>((resolve) => {
        resolveOutcome = resolve;
      });
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        onEvent({ kind: 'prompt_sent' });
        resolveOutcome({
          status: 'completed',
          lastAssistantText: `done ${spec.taskId}`,
          usage: unavailableUsage('n/a'),
        });
      }, delayMs);
      return {
        outcome,
        cancel() {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolveOutcome({ status: 'cancelled', lastAssistantText: null, usage: unavailableUsage('n/a') });
        },
      };
    },
  };
}

async function connectTestServer(adapter: 'claude-code' | 'antigravity', projectRoot: string, sessionId = 'ag-session-1', delayMs = 20) {
  const kernel = new Kernel();
  kernel.registerChildDriver('pi', { port: makeMockPort(delayMs) });
  kernel.registerParentAdapter(adapter);
  const service = new DelegationService({
    env: { SUBZERO_PROJECT_DIR: projectRoot },
    kernel,
    roots: async () => [],
  });
  const server = createSubzeroServer({
    service,
    parentAdapter: adapter,
    parentSessionId: () => sessionId,
    nonInteractive: false,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.1' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    service,
    close: async () => {
      await service.shutdown(1000);
      await client.close();
      await server.close();
    },
  };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('MCP antigravity parent parity', () => {
  it('exposes key, meta, status, wait_for, and batch discard only in antigravity mode', async () => {
    const root = tempProject();
    const claude = await connectTestServer('claude-code', root);
    const ag = await connectTestServer('antigravity', root);
    try {
      const cTools = (await claude.client.listTools()).tools;
      const cDelegate = cTools.find((t) => t.name === 'delegate')!;
      expect(cDelegate.inputSchema.properties).not.toHaveProperty('key');
      expect(cDelegate.inputSchema.properties).not.toHaveProperty('meta');
      expect(cTools.find((t) => t.name === 'await')!.inputSchema.properties).not.toHaveProperty('wait_for');
      expect(cTools.find((t) => t.name === 'tasks')!.inputSchema.properties).not.toHaveProperty('status');

      const aTools = (await ag.client.listTools()).tools;
      const aDelegate = aTools.find((t) => t.name === 'delegate')!;
      expect(aDelegate.inputSchema.properties).toHaveProperty('key');
      expect(aDelegate.inputSchema.properties).toHaveProperty('meta');
      expect(aTools.find((t) => t.name === 'await')!.inputSchema.properties).toHaveProperty('wait_for');
      expect(aTools.find((t) => t.name === 'tasks')!.inputSchema.properties).toHaveProperty('status');
      expect(aTools.find((t) => t.name === 'discard')!.inputSchema.properties).toHaveProperty('tasks');
      expect(aTools.find((t) => t.name === 'discard')!.inputSchema).not.toHaveProperty('required');
    } finally {
      await claude.close();
      await ag.close();
    }
  });

  it('validates meta and persists it to .agents/subzero/settles.jsonl', async () => {
    const root = tempProject();
    const ag = await connectTestServer('antigravity', root, 'ag-session-meta', 10);
    try {
      const bad = await ag.client.callTool({
        name: 'delegate',
        arguments: { agent: 'builder', brief: 'bad meta', meta: { count: 123 } },
      });
      expect(bad.isError).toBe(true);

      const started = await ag.client.callTool({
        name: 'delegate',
        arguments: {
          agent: 'builder',
          brief: 'write feature',
          meta: { worker_id: 'w_leaf1', cap_on_fail: 'true' },
          wait: true,
        },
      });
      expect(started.isError, JSON.stringify(started.content)).toBeFalsy();

      // Wait briefly for the async settle-log append microtask.
      await new Promise((r) => setTimeout(r, 30));
      const settlesPath = path.join(root, '.agents', 'subzero', 'settles.jsonl');
      const lines = readFileSync(settlesPath, 'utf8').trim().split('\n');
      expect(lines.length).toBeGreaterThanOrEqual(1);
      const record = JSON.parse(lines.at(-1)!);
      expect(record).toMatchObject({
        version: 1,
        sessionId: 'ag-session-meta',
        agent: 'builder',
        host: 'pi',
        status: 'completed',
        meta: { worker_id: 'w_leaf1', cap_on_fail: 'true' },
      });
      expect(typeof record.settledAt).toBe('string');
    } finally {
      await ag.close();
    }
  });

  it('supports key deduplication, status filter, mutual-exclusion validation, and neutral PASS_BACK', async () => {
    const root = tempProject();
    const ag = await connectTestServer('antigravity', root, 'ag-session-key', 150);
    try {
      const first = await ag.client.callTool({
        name: 'delegate',
        arguments: { agent: 'builder', brief: 'first run', key: 'leaf:auth' },
      });
      const second = await ag.client.callTool({
        name: 'delegate',
        arguments: { agent: 'builder', brief: 'dup run', key: 'leaf:auth' },
      });
      const firstText = (first.content as Array<{ text: string }>)[0]!.text;
      const secondText = (second.content as Array<{ text: string }>)[0]!.text;
      const id = firstText.match(/sz-[a-z0-9]+/)?.[0];
      expect(id, firstText).toBeTruthy();
      expect(secondText).toContain(id!);

      const conflict = await ag.client.callTool({
        name: 'tasks',
        arguments: { task: id, status: 'running' },
      });
      expect(conflict.isError).toBe(true);

      const discardBoth = await ag.client.callTool({
        name: 'discard',
        arguments: { task: id, tasks: [id] },
      });
      expect(discardBoth.isError).toBe(true);

      const badTier = await ag.client.callTool({
        name: 'delegate',
        arguments: { agent: 'builder', tier: 'nonexistent', brief: 'oops' },
      });
      expect(badTier.isError).toBe(true);
      const errText = (badTier.content as Array<{ text: string }>)[0]!.text;
      expect(errText).not.toContain("Claude's own Agent tool");

      const running = await ag.client.callTool({
        name: 'tasks',
        arguments: { status: 'running' },
      });
      expect((running.content as Array<{ text: string }>)[0]!.text).toContain(id!);

      const cancelled = await ag.client.callTool({ name: 'cancel', arguments: {} });
      expect((cancelled.content as Array<{ text: string }>)[0]!.text).toContain('1 tasks cancelled');

      const settled = await ag.client.callTool({ name: 'tasks', arguments: { status: 'settled' } });
      expect((settled.content as Array<{ text: string }>)[0]!.text).toContain(id!);
    } finally {
      await ag.close();
    }
  });

  it('bounds await wait_for "any" with explicit timeout_s', async () => {
    const root = tempProject();
    const ag = await connectTestServer('antigravity', root, 'ag-session-any', 5000);
    try {
      const started = await ag.client.callTool({
        name: 'delegate',
        arguments: { agent: 'builder', brief: 'slow task' },
      });
      const id = (started.content as Array<{ text: string }>)[0]!.text.match(/sz-[a-z0-9]+/)?.[0]!;
      const t0 = Date.now();
      const waited = await ag.client.callTool({
        name: 'await',
        arguments: { tasks: [id], wait_for: 'any', timeout_s: 0.08 },
      });
      const elapsed = Date.now() - t0;
      expect(waited.isError).toBeFalsy();
      expect(elapsed).toBeLessThan(1000);
      expect((waited.content as Array<{ text: string }>)[0]!.text).toContain('0 of 1 named tasks have a result');
    } finally {
      await ag.close();
    }
  });
});
