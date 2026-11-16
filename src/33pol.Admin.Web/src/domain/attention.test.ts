import { describe, expect, it } from 'vitest';
import { attentionKey, attentionLinkPath, hasCriticalAttention } from './attention';

describe('attention', () => {
  it('attentionKey_isStable', () => {
    expect(attentionKey({ id: 'x', title: 't' })).toBe('x');
    expect(attentionKey({ code: 'disk_full', modelId: 'm1', tenantId: 't1' })).toBe('disk_full|m1|t1');
  });

  it('attentionLinkPath_buildsRouteWithParams', () => {
    expect(
      attentionLinkPath({ tab: 'errors', params: { code: 'model_not_found', range: '1h' } }),
    ).toBe('/errors?code=model_not_found&range=1h');
  });

  it('hasCriticalAttention_detectsCritical', () => {
    expect(hasCriticalAttention([{ severity: 'info' }, { severity: 'critical' }])).toBe(true);
    expect(hasCriticalAttention([{ severity: 'warn' }])).toBe(false);
  });
});
