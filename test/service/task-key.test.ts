import { describe, expect, it } from 'vitest';
import { MAX_KEY_LENGTH, validateKey } from '../../src/service/task-key.js';

describe('validateKey', () => {
  it('passes a key of the allowed characters and the largest length, and treats an absent key as none', () => {
    expect(validateKey('a4')).toEqual({ key: 'a4' });
    expect(validateKey('leaf-2.a:1_x')).toEqual({ key: 'leaf-2.a:1_x' });
    expect(validateKey('k'.repeat(MAX_KEY_LENGTH))).toEqual({ key: 'k'.repeat(MAX_KEY_LENGTH) });
    expect(validateKey(undefined)).toEqual({ key: undefined });
  });

  it('covers AE13: refuses an empty key, a key of 65 characters, a space, a newline and a non-string, naming the limit and never the value', () => {
    for (const bad of ['', 'k'.repeat(MAX_KEY_LENGTH + 1), 'a b', 'a\nb', 'a/b', 7, null, true, ['a'], {}]) {
      const result = validateKey(bad);
      expect(result, JSON.stringify(bad)).toEqual({ error: expect.stringContaining(`1 to ${MAX_KEY_LENGTH} characters`) });
      if (typeof bad === 'string' && bad.length > 0) expect((result as { error: string }).error).not.toContain(bad);
    }
  });
});
