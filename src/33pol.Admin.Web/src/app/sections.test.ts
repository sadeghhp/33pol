import { describe, expect, it } from 'vitest';
import { SECTIONS, sectionOfTab, visibleSections } from './sections';
import { tabFromPath } from './router';

const labels = (tenantAdmin: boolean) => visibleSections(tenantAdmin).map((s) => s.label);
const pages = (tenantAdmin: boolean) => visibleSections(tenantAdmin).flatMap((s) => s.visible.map((p) => p.label));

describe('sections', () => {
  it('operatorSeesAllSevenSectionsInRailOrder', () => {
    expect(labels(false)).toEqual(['Home', 'Logs and errors', 'Models and GPUs', 'Tenants and keys', 'Limits', 'Usage and cost', 'Settings']);
  });

  it('operatorKeepsEveryPageOfTheOldMenu', () => {
    expect(pages(false).sort()).toEqual(
      ['Logs and errors', 'Models and GPUs', 'Overview', 'Rate limits', 'Settings', 'Tenants and keys', 'Usage & cost'].sort(),
    );
  });

  it('tenantAdminKeySeesOnlyItsOldPages', () => {
    // Usage, Limits and Tenants and keys (its own tenant: keys and the access grid), as before the redesign.
    expect(labels(true)).toEqual(['Tenants and keys', 'Limits', 'Usage and cost']);
    expect(pages(true)).toEqual(['Tenants and keys', 'Limits', 'Usage & cost']);
  });

  it('everyRoutedPageBelongsToOneSection', () => {
    for (const path of ['/dashboard', '/errors', '/logs', '/logs-and-errors', '/models-and-gpus', '/routing', '/models', '/backends', '/providers', '/providers/abc', '/tenants/t1', '/keys', '/access', '/ratelimits', '/limits', '/usage', '/settings']) {
      expect(sectionOfTab(tabFromPath(path)), path).toBeDefined();
    }
    const keys = SECTIONS.flatMap((s) => s.pages.map((p) => p.key));
    expect(new Set(keys).size).toBe(keys.length);
  });
});
