import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { unavailableUsage } from '../../src/core/types.js';
import { TaskStore } from '../../src/store/task-store.js';

const dirs: string[] = [];
function tempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'subzero-settles-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('TaskStore settles.jsonl', () => {
  it('appends valid single-line JSONL records preserving meta and host', () => {
    const store = new TaskStore(tempRoot());
    store.appendSettle({
      version: 1,
      taskId: 'sz-aaaaaa',
      turn: 1,
      agent: 'builder',
      host: 'pi',
      status: 'failed',
      failureKind: 'crashed',
      message: 'boom',
      durationMs: 1234,
      usage: unavailableUsage('n/a'),
      settledAt: '2026-12-22T10:00:00.000Z',
      meta: { worker_id: 'w_leaf1', cap_on_fail: 'true' },
    });
    store.appendSettle({
      version: 1,
      sessionId: 'ag-1',
      taskId: 'sz-bbbbbb',
      turn: 1,
      agent: 'critic',
      host: 'antigravity',
      status: 'completed',
      usage: unavailableUsage('n/a'),
      settledAt: '2026-12-22T10:00:01.000Z',
      meta: {},
    });

    const lines = readFileSync(store.settlesPath, 'utf8').trim().split('\n');
    expect(existsSync(path.join(store.storeFolder, '.gitignore'))).toBe(true);
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      taskId: 'sz-aaaaaa',
      host: 'pi',
      status: 'failed',
      failureKind: 'crashed',
      meta: { worker_id: 'w_leaf1', cap_on_fail: 'true' },
    });
    expect(JSON.parse(lines[1]!)).toMatchObject({
      sessionId: 'ag-1',
      taskId: 'sz-bbbbbb',
      host: 'antigravity',
      status: 'completed',
      meta: {},
    });
  });
});
