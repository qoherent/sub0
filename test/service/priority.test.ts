import { describe, expect, it } from 'vitest';
import { DEFAULT_PRIORITY, PRIORITIES, parsePriority, priorityRank } from '../../src/service/priority.js';

describe('priority', () => {
  it('parses each of the three levels', () => {
    for (const level of PRIORITIES) expect(parsePriority(level)).toEqual({ priority: level });
  });

  it('takes normal when the value is absent', () => {
    expect(DEFAULT_PRIORITY).toBe('normal');
    expect(parsePriority(undefined)).toEqual({ priority: 'normal' });
  });

  it('refuses anything else with an error that names the three levels', () => {
    for (const bad of ['urgent', 'HIGH', '', 2, null, {}]) {
      const parsed = parsePriority(bad);
      expect(parsed).toHaveProperty('error');
      expect((parsed as { error: string }).error).toMatch(/low.*normal.*high/);
    }
  });

  it('ranks high above normal above low', () => {
    expect(priorityRank('high')).toBeGreaterThan(priorityRank('normal'));
    expect(priorityRank('normal')).toBeGreaterThan(priorityRank('low'));
  });
});
