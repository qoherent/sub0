import { describe, expect, it } from 'vitest';
import { childEnvironment, identityOf, IDENTITY_ENV, RUN_TASK_ENV } from '../../src/core/identity.js';

describe('shared child identity', () => {
  it('strips inherited SUBZERO_* variables when no identity is passed', () => {
    const env = childEnvironment({
      PATH: '/usr/bin',
      SUBZERO_AGENT_NAME: 'stale',
      SUBZERO_TASK_ID: 'sz-old',
      SUBZERO_PROJECT_ROOT: '/old',
      SUBZERO_RUN_TASK: 'sz-old',
    });
    for (const key of IDENTITY_ENV) expect(env[key]).toBeUndefined();
    expect(env[RUN_TASK_ENV]).toBeUndefined();
    expect(env.PATH).toBe('/usr/bin');
  });

  it('injects identity, run tag, and host env without mutating inherited env', () => {
    const base = { PATH: '/usr/bin' };
    const env = childEnvironment(base, {
      identity: identityOf({ name: 'critic:large', entryName: 'critic' }, 'sz-123456', '/repo'),
      runTask: 'sz-123456',
      hostEnv: { EXTRA: '1' },
    });
    expect(env.SUBZERO_AGENT_NAME).toBe('critic');
    expect(env.SUBZERO_TASK_ID).toBe('sz-123456');
    expect(env.SUBZERO_PROJECT_ROOT).toBe('/repo');
    expect(env.SUBZERO_RUN_TASK).toBe('sz-123456');
    expect(env.EXTRA).toBe('1');
    expect(base).toEqual({ PATH: '/usr/bin' });
  });
});
