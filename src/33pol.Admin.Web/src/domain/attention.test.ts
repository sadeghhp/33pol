import { describe, expect, it } from 'vitest';
import { attentionKey, attentionLinkPath, backendAttention, hasCriticalAttention, homeAttention } from './attention';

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

describe('backendAttention', () => {
  const down = {
    modelId: 'local-mock',
    backend: 'default',
    url: 'http://localhost:9',
    state: 'serving',
    isHealthy: false,
    error: 'Connection refused (GET /)',
    lastCheckedUtc: '2026-11-16T10:00:00Z',
  };

  it('flagsAServingModelWhoseProbeFailed', () => {
    const [row] = backendAttention([down]);
    expect(row).toMatchObject({
      key: 'backend_unhealthy|local-mock|',
      title: 'local-mock/default is unhealthy',
      detail: 'Connection refused (GET /) (http://localhost:9)',
    });
    // An error that names the host already is not followed by the URL again.
    const [named] = backendAttention([{ ...down, error: 'Connection refused (localhost:9) (GET /)' }]);
    expect(named.detail).toBe('Connection refused (localhost:9) (GET /)');
    expect(row).toMatchObject({
      severity: 'warning',
      primary: { kind: 'go', label: 'Open model' },
    });
  });

  it('leavesOutStoppedHealthyAndNotYetProbedBackends', () => {
    expect(
      backendAttention([
        { ...down, state: 'stopped' },
        { ...down, isHealthy: true },
        { ...down, lastCheckedUtc: null },
      ]),
    ).toEqual([]);
  });

  it('flagsAServingModelWithNoBackend', () => {
    const [row] = backendAttention([{ modelId: 'empty', backend: '', url: '', isHealthy: false, error: 'No backends.' }]);
    expect(row.title).toBe('empty is unhealthy');
  });

  it('givesWayToTheGatewaysOwnItemForTheSameModel', () => {
    const rows = homeAttention({
      items: [{ code: 'backend_unhealthy', modelId: 'local-mock', severity: 'warning', title: 'from gateway' }],
      backends: [down],
      dismissed: [],
      wallboard: false,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe('from gateway');
  });
});
