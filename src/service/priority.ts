// @sigil implements design/delegation-service.sigil DelegationService (priority)
//
// The three priorities of a turn that waits for a free slot of its model. A priority only orders the
// waiting turns of one model in one process; it never stops or pauses a running child.

export type Priority = 'low' | 'normal' | 'high';
export const PRIORITIES: readonly Priority[] = ['low', 'normal', 'high'];
export const DEFAULT_PRIORITY: Priority = 'normal';

const RANK: Readonly<Record<Priority, number>> = { low: 0, normal: 1, high: 2 };

/** Higher ranks start first. */
export function priorityRank(priority: Priority): number {
  return RANK[priority];
}

/** The level a front end passed, `normal` when none, or the error text that names the three levels. */
export function parsePriority(value: unknown): { priority: Priority } | { error: string } {
  if (value === undefined) return { priority: DEFAULT_PRIORITY };
  if (typeof value === 'string' && (PRIORITIES as readonly string[]).includes(value)) return { priority: value as Priority };
  return { error: `priority must be one of ${PRIORITIES.join(', ')}` };
}
