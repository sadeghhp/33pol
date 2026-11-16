import { describe, expect, it, vi } from 'vitest';
import { SECTION_REDIRECTS, migrateLegacyHash, sectionRedirectTarget } from './hashRedirect';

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
    expect(sectionRedirectTarget('/tenants-and-keys', '', true)).toBe('/keys');
    expect(sectionRedirectTarget('/all-limits', '', true)).toBe('/limits');
  });

  it('leavesEveryOldHashToItsOwnRoute', () => {
    for (const old of ['/dashboard', '/routing', '/keys', '/access', '/errors', '/providers', '/tenants', '/ratelimits', '/limits', '/logs', '/settings', '/usage', '/models', '/backends']) {
      expect(sectionRedirectTarget(old, '', false)).toBeUndefined();
    }
  });

  it('coversEverySectionWithoutAPageOfItsOwn', () => {
    expect(SECTION_REDIRECTS.map((s) => s.hash).sort()).toEqual(
      ['/all-limits', '/home', '/logs-and-errors', '/models-and-gpus', '/tenants-and-keys'],
    );
  });
});
