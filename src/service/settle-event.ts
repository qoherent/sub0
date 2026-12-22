// @sigil implements design/delegation-service.sigil DelegationService (settle event)
//
// Shared builder for the structured settle event emitted when a task turn ends.
// Used by both TaskStore's persistent settles.jsonl log and parent adapters (such as pi's event bus).
import { unavailableUsage, type Result, type SettleEvent, type TaskMeta } from '../core/types.js';

export const SETTLE_CHANNEL = 'subzero:turn-settled';

export type { SettleEvent };

export interface SettleEventInput {
  taskId: string;
  turn: number;
  agent: string;
  host: string;
  parentSessionId?: string;
  settledAt: string;
  meta?: TaskMeta;
  result: Result;
}

export function settleEvent(report: SettleEventInput): SettleEvent {
  const { result } = report;
  return {
    version: 1,
    ...(report.parentSessionId !== undefined ? { sessionId: report.parentSessionId } : {}),
    taskId: report.taskId,
    turn: report.turn,
    agent: report.agent,
    host: report.host,
    status: result.status,
    ...(result.failureKind !== undefined ? { failureKind: result.failureKind } : {}),
    ...(result.message !== undefined ? { message: result.message } : {}),
    ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
    usage: result.usage ?? unavailableUsage('the turn ended before a child run started'),
    ...(result.workspace !== undefined ? { workspace: result.workspace } : {}),
    settledAt: report.settledAt,
    meta: report.meta ?? {},
  };
}
