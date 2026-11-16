import { describe, expect, it } from 'vitest';
import { modelsRedirectTarget } from './modelsRedirect';
import { tabFromPath } from './router';

describe('modelsRedirectTarget', () => {
  it('sendsRoutingAndItsOldSubTabsToTheModelsTab', () => {
    expect(modelsRedirectTarget('/routing', '')).toBe('/models-and-gpus');
    expect(modelsRedirectTarget('/routing', '?sub=backends')).toBe('/models-and-gpus');
    expect(modelsRedirectTarget('/models', '')).toBe('/models-and-gpus');
    expect(modelsRedirectTarget('/backends', '')).toBe('/models-and-gpus');
  });

  it('keepsFiltersOnTheWay', () => {
    expect(modelsRedirectTarget('/routing', '?sub=models&q=gemma&state=stopped')).toBe('/models-and-gpus?q=gemma&state=stopped');
    expect(modelsRedirectTarget('/backends', 'source=paid')).toBe('/models-and-gpus?source=paid');
  });

  it('opensPaidProvidersAndAProvidersDrawer', () => {
    expect(modelsRedirectTarget('/providers', '')).toBe('/models-and-gpus?tab=providers');
    expect(modelsRedirectTarget('/providers/deepseek', '')).toBe('/models-and-gpus?tab=providers&provider=deepseek');
    expect(modelsRedirectTarget('/providers/open%20router', '')).toBe('/models-and-gpus?tab=providers&provider=open+router');
  });

  it('leavesOtherAddressesAlone', () => {
    expect(modelsRedirectTarget('/tenants', '')).toBeUndefined();
    expect(modelsRedirectTarget('/models-and-gpus', '')).toBeUndefined();
  });

  it('marksTheSectionActiveWhileAnOldAddressRedirects', () => {
    for (const p of ['/routing', '/models', '/backends', '/providers', '/providers/x', '/models-and-gpus']) {
      expect(tabFromPath(p), p).toBe('models-and-gpus');
    }
  });
});
