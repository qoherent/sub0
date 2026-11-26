// @sigil implements design/delegation-service.sigil DelegationService (task meta)
//
// The bounds of the metadata a caller attaches to a task. The value is kept in the task record, echoed in
// every settle report of the task, and never given to the child.
import { isRecord } from '../config/agent-config.js';
import type { TaskMeta } from '../core/types.js';

export const MAX_META_KEYS = 8;
export const MAX_META_KEY_LENGTH = 40;
export const MAX_META_VALUE_LENGTH = 200;

const KEY = /^[A-Za-z0-9_.-]+$/;

/** The cleaned map (none for an absent or empty one), or the error text that names the limit that failed. */
export function validateMeta(value: unknown): { meta: TaskMeta | undefined } | { error: string } {
  if (value === undefined) return { meta: undefined };
  if (!isRecord(value)) return { error: 'meta must be a map of text values' };
  const entries = Object.entries(value);
  if (entries.length === 0) return { meta: undefined };
  if (entries.length > MAX_META_KEYS) return { error: `meta holds at most ${MAX_META_KEYS} keys` };
  const meta: Record<string, string> = {};
  for (const [key, entry] of entries) {
    if (key.length < 1 || key.length > MAX_META_KEY_LENGTH || !KEY.test(key)) {
      return { error: `a meta key is 1 to ${MAX_META_KEY_LENGTH} characters of letters, digits, _, . and -` };
    }
    if (typeof entry !== 'string') return { error: `the meta value of ${key} must be text` };
    if (entry.length > MAX_META_VALUE_LENGTH) return { error: `a meta value is at most ${MAX_META_VALUE_LENGTH} characters` };
    Object.defineProperty(meta, key, { value: entry, enumerable: true, writable: true, configurable: true });
  }
  return { meta };
}
