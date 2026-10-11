import { describe, expect, it } from 'vitest';
import { buildGrantChoices, buildReplaceGrantsPayload, canGrantKey, normalizeGrantModels, toggleGrantSelection } from './keyGrants';

describe('keyGrants', () => {
  it('canGrantKey_rejectsAdminAndRevoked', () => {
    expect(canGrantKey({ role: 'Admin' })).toBe(false);
    expect(canGrantKey({ role: 'Inference', isRevoked: true })).toBe(false);
    expect(canGrantKey({ role: 'Inference', active: true })).toBe(true);
  });

  it('toggleGrantSelection_addsAndRemoves', () => {
    expect(toggleGrantSelection(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleGrantSelection(['a', 'b'], 'a')).toEqual(['b']);
  });

  it('buildReplaceGrantsPayload_copiesIds', () => {
    expect(buildReplaceGrantsPayload(['m1'])).toEqual({ modelIds: ['m1'] });
  });
});

describe('buildReplaceGrantsPayload', () => {
  it('leavesOutAModelTheRegistryNoLongerHas', () => {
    const registry = [{ id: 'M1', serving: true, healthy: null }];
    expect(buildReplaceGrantsPayload(['m1', 'gone'], registry)).toEqual({ modelIds: ['m1'] });
  });

  it('sendsEverythingWhenTheRegistryIsNotKnown', () => {
    expect(buildReplaceGrantsPayload(['m1', 'gone'], null)).toEqual({ modelIds: ['m1', 'gone'] });
  });
});

describe('normalizeGrantModels', () => {
  it('readsStateAndHealthAndSortsById', () => {
    expect(
      normalizeGrantModels(
        [{ model: { id: 'b', state: 'Stopped' } }, { id: 'a' }, { model: { id: 'A' } }, null],
        [{ modelId: 'A', isHealthy: false }],
      ),
    ).toEqual([
      { id: 'a', serving: true, healthy: false },
      { id: 'b', serving: false, healthy: null },
    ]);
  });

  it('returnsNothingForAnUnexpectedShape', () => {
    expect(normalizeGrantModels({ error: 'forbidden' })).toEqual([]);
  });
});

describe('buildGrantChoices', () => {
  const registry = [
    { id: 'serving', serving: true, healthy: true },
    { id: 'stopped', serving: false, healthy: null },
  ];

  it('offersAStoppedModelOnlyWhileTheKeyHoldsIt', () => {
    expect(buildGrantChoices(registry, [], null).map((c) => c.id)).toEqual(['serving']);
    expect(buildGrantChoices(registry, ['stopped'], null)).toContainEqual({ id: 'stopped', note: 'stopped', disabled: false });
  });

  it('doesNotLetAModelOutsideTheTenantBeTickedButLetsItBeUnticked', () => {
    expect(buildGrantChoices(registry, [], ['other'])).toEqual([
      { id: 'serving', note: 'not allowed for the tenant', disabled: true },
    ]);
    expect(buildGrantChoices(registry, ['serving'], ['other'])[0].disabled).toBe(false);
  });
});
