import { describe, expect, it } from 'vitest';
import { MAX_META_KEYS, MAX_META_KEY_LENGTH, MAX_META_VALUE_LENGTH, validateMeta } from '../../src/service/task-meta.js';

describe('validateMeta', () => {
  it('passes a map within the bounds through unchanged', () => {
    expect(validateMeta({ goal_id: 'g7', 'lane.1-a': 'critic' })).toEqual({ meta: { goal_id: 'g7', 'lane.1-a': 'critic' } });
  });

  it('preserves a __proto__ key as ordinary metadata', () => {
    const meta = JSON.parse('{"__proto__":"value"}');
    const result = validateMeta(meta);
    expect(JSON.stringify(result)).toBe('{"meta":{"__proto__":"value"}}');
  });

  it('treats an absent or empty map as no metadata', () => {
    expect(validateMeta(undefined)).toEqual({ meta: undefined });
    expect(validateMeta({})).toEqual({ meta: undefined });
  });

  it('accepts exactly the largest allowed shape', () => {
    const meta: Record<string, string> = {};
    for (let i = 0; i < MAX_META_KEYS; i++) meta[`${'k'.repeat(MAX_META_KEY_LENGTH - 1)}${i}`] = 'v'.repeat(MAX_META_VALUE_LENGTH);
    expect(validateMeta(meta)).toEqual({ meta });
  });

  it('refuses one key too many, naming the limit', () => {
    const meta: Record<string, string> = {};
    for (let i = 0; i <= MAX_META_KEYS; i++) meta[`k${i}`] = 'v';
    expect(validateMeta(meta)).toEqual({ error: expect.stringContaining(`at most ${MAX_META_KEYS} keys`) });
  });

  it('refuses a key that is too long, empty or holds a character outside the allowed set', () => {
    for (const key of ['k'.repeat(MAX_META_KEY_LENGTH + 1), '', 'has space', 'a/b']) {
      const parsed = validateMeta({ [key]: 'v' });
      expect(parsed).toHaveProperty('error');
      expect((parsed as { error: string }).error).toMatch(/key/);
    }
  });

  it('refuses a value that is too long, naming the limit', () => {
    expect(validateMeta({ k: 'v'.repeat(MAX_META_VALUE_LENGTH + 1) })).toEqual({ error: expect.stringContaining(`${MAX_META_VALUE_LENGTH} characters`) });
  });

  it('refuses a value that is not text, and a meta that is not a map', () => {
    expect(validateMeta({ k: 7 })).toHaveProperty('error');
    expect(validateMeta({ k: null })).toHaveProperty('error');
    expect(validateMeta('goal_id=g7')).toHaveProperty('error');
    expect(validateMeta(['a'])).toHaveProperty('error');
    expect(validateMeta(null)).toHaveProperty('error');
  });
});
