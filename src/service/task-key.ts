// @sigil implements design/delegation-service.sigil DelegationService (task key)
//
// The key a caller gives a task so that a repeat call, while that task is queued or running, returns the task
// and does not start another. It is kept in memory with the task and is never written to the task record.

export const MAX_KEY_LENGTH = 64;

const KEY = /^[A-Za-z0-9_.:-]+$/;

/** The key (none for an absent one), or the error text that names the limit; the value is never echoed. */
export function validateKey(value: unknown): { key: string | undefined } | { error: string } {
  if (value === undefined) return { key: undefined };
  if (typeof value !== 'string' || value.length < 1 || value.length > MAX_KEY_LENGTH || !KEY.test(value)) {
    return { error: `key is 1 to ${MAX_KEY_LENGTH} characters of letters, digits, _, ., - and :` };
  }
  return { key: value };
}
