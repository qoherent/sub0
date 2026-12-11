// @sigil implements design/pi-extension.sigil PiExtension (settle event)
//
// The structured event the pi extension publishes on pi's event bus when a turn of one of its tasks ends. It is
// small on purpose: the child's own text is the completion notice's business, so none of it is carried here.
import { unavailableUsage, type Result, type SessionUsage, type TaskMeta, type WorkspaceFacts } from '../core/types.js';
import type { SettleReport } from '../service/delegation-service.js';

export const SETTLE_CHANNEL = 'subzero:turn-settled';

export interface SettleEvent {
  version: 1;
  /** The pi session that started the task. */
  sessionId: string;
  taskId: string;
  turn: number;
  agent: string;
  status: Result['status'];
  failureKind?: NonNullable<Result['failureKind']>;
  message?: string;
  durationMs?: number;
  /** Always present: a measure that could not be reported is unavailable, never absent or zero. */
  usage: SessionUsage;
  workspace?: WorkspaceFacts;
  /** The caller metadata of the task; empty when it has none. */
  meta: TaskMeta;
}

export function settleEvent(report: SettleReport): SettleEvent {
  const { result } = report;
  return {
    version: 1,
    sessionId: report.parentSessionId,
    taskId: report.taskId,
    turn: report.turn,
    agent: report.agent,
    status: result.status,
    ...(result.failureKind !== undefined ? { failureKind: result.failureKind } : {}),
    ...(result.message !== undefined ? { message: result.message } : {}),
    ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
    usage: result.usage ?? unavailableUsage('the turn ended before a child run started'),
    ...(result.workspace !== undefined ? { workspace: result.workspace } : {}),
    meta: report.meta ?? {},
  };
}
