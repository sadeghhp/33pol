import { describe, expect, it } from 'vitest';
import { EMPTY_TARGET_DRAFT, draftFromTarget, targetBody } from './keyRotation';

describe('key rotation target drafts', () => {
  it('sends blanks as null so the gateway defaults apply', () => {
    expect(targetBody({ projectId: ' ', environment: '', secretPath: '', secretName: ' GATEWAY_API_KEY ' })).toEqual({
      projectId: null,
      environment: null,
      secretPath: '/',
      secretName: 'GATEWAY_API_KEY',
    });
  });

  it('keeps explicit values', () => {
    expect(targetBody({ projectId: 'p1', environment: 'staging', secretPath: '/easy', secretName: 'K' })).toEqual({
      projectId: 'p1',
      environment: 'staging',
      secretPath: '/easy',
      secretName: 'K',
    });
  });

  it('fills the form from a stored target, and starts empty without one', () => {
    expect(draftFromTarget(null)).toEqual(EMPTY_TARGET_DRAFT);
    expect(
      draftFromTarget({
        apiKeyId: 'k',
        projectId: null,
        environment: 'prod',
        secretPath: '/easy',
        secretName: 'K',
        updatedAt: '2026-10-31T00:00:00Z',
      }),
    ).toEqual({ projectId: '', environment: 'prod', secretPath: '/easy', secretName: 'K' });
  });
});
