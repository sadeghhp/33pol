import { describe, expect, it, vi } from 'vitest';
import { SECTION_REDIRECTS, accessRedirectTarget, keysRedirectTarget, migrateLegacyHash, sectionRedirectTarget } from './hashRedirect';

describe('migrateLegacyHash', () => {
  it('redirectsLegacyDashboardHash', () => {
    const replace = vi.fn();
    Object.defineProperty(window, 'location', {
      value: { hash: '#dashboard?window=5m&wall=1', replace },
      configurable: true,
    });
    migrateLegacyHash();
    expect(replace).toHaveBeenCalledWith('#/dashboard?window=5m&wall=1');
  });

  it('skipsModernHash', () => {
    const replace = vi.fn();
    Object.defineProperty(window, 'location', {
      value: { hash: '#/settings?sub=cors', replace },
      configurable: true,
    });
    migrateLegacyHash();
    expect(replace).not.toHaveBeenCalled();
  });
});

describe('sectionRedirectTarget', () => {
  it('sendsEachNewSectionHashToItsCurrentPage', () => {
    expect(sectionRedirectTarget('/home', '', false)).toBe('/dashboard');
    expect(sectionRedirectTarget('/logs-and-errors', '', false)).toBe('/errors');
    expect(sectionRedirectTarget('/models-and-gpus', '', false)).toBe('/routing');
    expect(sectionRedirectTarget('/tenants-and-keys', '', false)).toBe('/tenants');
    expect(sectionRedirectTarget('/all-limits', '', false)).toBe('/ratelimits');
  });

  it('keepsTheQuerySoFiltersSurvive', () => {
    expect(sectionRedirectTarget('/logs-and-errors', '?model=qwen&window=1h', false)).toBe('/errors?model=qwen&window=1h');
    expect(sectionRedirectTarget('/home', 'wall=1', false)).toBe('/dashboard?wall=1');
    expect(sectionRedirectTarget('/home', '?', false)).toBe('/dashboard');
  });

  it('sendsATenantAdminKeyToThePagesItMayOpen', () => {
    expect(sectionRedirectTarget('/tenants-and-keys', '', true)).toBe('/tenants');
    expect(sectionRedirectTarget('/all-limits', '', true)).toBe('/limits');
  });

  it('leavesEveryOldHashToItsOwnRoute', () => {
    for (const old of ['/dashboard', '/routing', '/keys', '/access', '/errors', '/providers', '/tenants', '/ratelimits', '/limits', '/logs', '/settings', '/usage', '/models', '/backends', '/models-and-gpus']) {
      expect(sectionRedirectTarget(old, '', false)).toBeUndefined();
    }
  });

  it('coversEverySectionWithoutAPageOfItsOwn', () => {
    expect(SECTION_REDIRECTS.map((s) => s.hash).sort()).toEqual(
      ['/all-limits', '/home', '/logs-and-errors', '/tenants-and-keys'],
    );
  });
});

describe('old keys and access addresses (phase 2)', () => {
  it('sendsTheKeysPageToTenantsAndKeys_onTheTenantItWasFilteredTo', () => {
    expect(keysRedirectTarget('')).toBe('/tenants');
    expect(keysRedirectTarget('?tenant=t-1')).toBe('/tenants/t-1');
    expect(keysRedirectTarget('tenant=a%2Fb&key=k1')).toBe('/tenants/a%2Fb?key=k1');
  });

  it('sendsTheAccessGridToTheGridView_withItsFiltersKept', () => {
    expect(accessRedirectTarget('')).toBe('/tenants?view=grid');
    expect(accessRedirectTarget('?q=gpt&only=refused&provider=openrouter&inactive=1')).toBe(
      '/tenants?view=grid&q=gpt&only=refused&provider=openrouter&inactive=1',
    );
    expect(accessRedirectTarget('?view=tenants&q=a')).toBe('/tenants?view=grid&q=a');
  });
});
