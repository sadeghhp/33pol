import { describe, expect, it } from 'vitest';
import {
  attentionHeadline,
  driftAttention,
  gatewayActions,
  homeAttention,
  homeLinkPath,
  lowBalanceAttention,
} from './attention';

describe('home attention', () => {
  it('homeLinkPath_pointsOldTabsAtTodaysPages', () => {
    expect(
      homeLinkPath({ code: 'backend_unhealthy', modelId: 'qwen3', link: { tab: 'routing', params: { sub: 'backends', model: 'qwen3' } } }),
    ).toBe('/models-and-gpus?model=qwen3');
    expect(homeLinkPath({ code: 'unpriced_models', link: { tab: 'routing', params: { sub: 'models' } } })).toBe(
      '/models-and-gpus?tab=models',
    );
    expect(homeLinkPath({ code: 'no_healthy_backends', link: { tab: 'routing', params: { sub: 'backends' } } })).toBe(
      '/models-and-gpus',
    );
    expect(homeLinkPath({ link: { tab: 'keys' }, tenantId: 't1' })).toBe('/tenants/t1');
    expect(homeLinkPath({ link: { tab: 'errors', params: { range: '1h' } } })).toBe('/errors?range=1h');
    expect(homeLinkPath({ code: 'x' })).toBeNull();
  });

  it('gatewayActions_givesEveryItemTwoActions', () => {
    const unhealthy = gatewayActions({
      code: 'backend_unhealthy',
      modelId: 'qwen3',
      link: { tab: 'routing', params: { model: 'qwen3' } },
    });
    expect(unhealthy.primary).toEqual({ kind: 'go', label: 'Open model', path: '/models-and-gpus?model=qwen3' });
    expect(unhealthy.secondary).toEqual({ kind: 'go', label: 'Errors for this model', path: '/errors?model=qwen3' });

    const budget = gatewayActions({ code: 'budget_near_limit', tenantId: 't1', link: { tab: 'usage' } });
    expect(budget.primary).toEqual({ kind: 'go', label: 'Open usage', path: '/usage' });
    expect(budget.secondary).toEqual({ kind: 'go', label: 'Open tenant', path: '/tenants/t1' });

    const unknownWithLink = gatewayActions({ code: 'new_thing', link: { tab: 'settings' } });
    expect(unknownWithLink.primary).toEqual({ kind: 'go', label: 'Open', path: '/settings' });
    expect(unknownWithLink.secondary.kind).toBe('dismiss');

    const bare = gatewayActions({ code: 'new_thing' });
    expect(bare.primary.kind).toBe('dismiss');
    expect(bare.secondary).toEqual({ kind: 'go', label: 'Open errors', path: '/errors' });
  });

  const drift = {
    rows: [
      {
        model: 'qwen3-32b',
        gatewayModels: ['qwen3'],
        status: 'drift',
        summary: 'inventory wants 1, 1 answers, the gateway routes to 0',
        issues: [{ kind: 'route-stopped', host: 'gpu1', message: 'The gateway backend qwen3/gpu1 is stopped.' }],
      },
      {
        model: 'bge-m3',
        gatewayModels: [],
        status: 'drift',
        summary: 'inventory wants 1, 1 answers, the gateway routes to 0',
        issues: [
          { kind: 'not-routed', host: 'gpu2', message: 'bge-m3 answers on gpu2 and the gateway has no backend for it.' },
          { kind: 'not-in-inventory', host: 'gpu2', message: 'No inventory file.' },
        ],
      },
      {
        model: 'gone',
        gatewayModels: ['gone'],
        status: 'drift',
        summary: 'inventory wants 0, 0 answer, the gateway routes to 1',
        issues: [{ kind: 'routes-to-nothing', host: 'gpu1', message: 'Nothing answers that port.' }],
      },
      { model: 'fine', gatewayModels: ['fine'], status: 'ok', summary: 's', issues: [] },
      {
        model: 'elsewhere',
        gatewayModels: ['elsewhere'],
        status: 'drift',
        summary: 's',
        issues: [{ kind: 'routes-elsewhere', host: null, message: 'm' }],
      },
    ],
    unreadable: [{ name: 'broken.yaml' }],
    unansweredHosts: ['gpu3'],
  };

  it('driftAttention_turnsDriftIntoItems', () => {
    const rows = driftAttention(drift, '/admin/40sotun/#gpus');
    expect(rows.map((r) => r.key)).toEqual([
      'drift:qwen3-32b',
      'drift:bge-m3',
      'drift:gone',
      'drift-host:gpu3',
      'drift-unreadable',
    ]);

    const stopped = rows[0];
    expect(stopped.primary).toEqual({ kind: 'go', label: 'Open model', path: '/models-and-gpus?model=qwen3' });
    expect(stopped.secondary).toEqual({ kind: 'stage-model-start', label: 'Stage start', modelId: 'qwen3' });
    expect(stopped.severity).toBe('warning');
    expect(stopped.source).toBe('drift');

    const unrouted = rows[1];
    expect(unrouted.primary).toEqual({ kind: 'go', label: 'Open GPUs', path: '/models-and-gpus?tab=gpus' });
    expect(unrouted.secondary).toEqual({ kind: 'external', label: 'Open 40sotun', href: '/admin/40sotun/#gpus' });
    expect(unrouted.message).toContain('(and 1 more)');

    expect(rows[2].severity).toBe('critical');
    expect(rows[2].secondary).toEqual({ kind: 'go', label: 'Open GPUs', path: '/models-and-gpus?tab=gpus' });
    expect(rows[4].title).toBe('One inventory file could not be read');
    expect(driftAttention(null)).toEqual([]);
  });

  it('lowBalanceAttention_flagsCreditUnderTheWarningLevel', () => {
    const rows = lowBalanceAttention([
      {
        provider: 'openrouter',
        displayName: 'OpenRouter',
        lowBalanceUsd: 20,
        openTenantCount: 2,
        balance: { remaining: 12.5, currency: 'USD' },
      },
      { provider: 'deepseek', displayName: 'DeepSeek', lowBalanceUsd: 10, balance: { remaining: 0 } },
      { provider: 'fine', displayName: 'Fine', lowBalanceUsd: 10, balance: { remaining: 50 } },
      { provider: 'noalert', displayName: 'No alert', lowBalanceUsd: null, balance: { remaining: 1 } },
      { provider: 'unread', displayName: 'Unread', lowBalanceUsd: 10, balance: null },
    ]);
    expect(rows.map((r) => r.key)).toEqual(['low-balance:openrouter', 'low-balance:deepseek']);
    expect(rows[0].severity).toBe('warning');
    expect(rows[0].message).toBe('$12.50 left; the warning level is $20.00. 2 tenants are open for it.');
    expect(rows[0].primary).toEqual({
      kind: 'go',
      label: 'Open provider',
      path: '/models-and-gpus?tab=providers&provider=openrouter',
    });
    expect(rows[1].severity).toBe('critical');
    expect(rows[1].title).toBe('DeepSeek has no credit left');
  });

  it('homeAttention_joinsSortsAndDismisses', () => {
    const items = [
      { id: 'w', code: 'unpriced_models', severity: 'warning', title: 'Unpriced' },
      { id: 'c', code: 'no_healthy_backends', severity: 'critical', title: 'Down' },
    ];
    const providers = [{ provider: 'p', displayName: 'P', lowBalanceUsd: 10, balance: { remaining: 0 } }];
    const rows = homeAttention({ items, drift, providers, dismissed: ['w', 'drift-unreadable'], wallboard: false });
    expect(rows[0].key).toBe('c');
    expect(rows.filter((r) => r.severity === 'critical').map((r) => r.key)).toEqual(['c', 'drift:gone', 'low-balance:p']);
    expect(rows.some((r) => r.key === 'w' || r.key === 'drift-unreadable')).toBe(false);
    expect(homeAttention({ items, dismissed: ['w'], wallboard: true }).map((r) => r.key)).toEqual(['c', 'w']);
    expect(homeAttention({ items: null, dismissed: [], wallboard: false })).toEqual([]);
  });

  it('attentionHeadline_countsThings', () => {
    expect(attentionHeadline(0)).toBe('Nothing needs you');
    expect(attentionHeadline(1)).toBe('1 thing needs you');
    expect(attentionHeadline(4)).toBe('4 things need you');
  });
});
