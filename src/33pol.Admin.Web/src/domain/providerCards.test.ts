import { describe, expect, it } from 'vitest';
import { formatCost } from './format';
import {
  capTone,
  creditText,
  describeStandbyChange,
  providerCap,
  providerStandby,
  type ProviderOverview,
  type ProviderTenantRow,
} from './providers';

const provider = (over: Partial<ProviderOverview> = {}): ProviderOverview => ({
  provider: 'deepseek',
  displayName: 'DeepSeek',
  upstreamBaseUrl: 'https://api.deepseek.com',
  envVar: 'DEEPSEEK_API_KEY',
  keyConfigured: true,
  keySource: 'environment',
  forwardable: true,
  supportsCatalog: true,
  reportsCost: false,
  supportsBalance: true,
  balance: { remaining: 4.7, limit: null, used: null, currency: 'USD', readAtUtc: '2026-11-16T08:00:00Z', error: null },
  lowBalanceUsd: 10,
  newModelsStartStopped: false,
  modelCount: 2,
  openTenantCount: 1,
  openKeyCount: 1,
  spentThisMonthUsd: 45,
  requestsThisMonth: 100,
  ...over,
});

const tenant = (over: Partial<ProviderTenantRow> = {}): ProviderTenantRow => ({
  tenantId: 't',
  tenantSlug: 'easy',
  tenantName: 'Easy',
  open: true,
  monthlyCapUsd: 50,
  spentThisMonthUsd: 0,
  openKeyCount: 1,
  ...over,
});

describe('creditText', () => {
  it('showsTheRemainingCredit', () => {
    expect(creditText(provider())).toBe(formatCost(4.7, 'USD'));
  });

  it('saysNotReadableWhenTheKeyWorksButMayNotSeeBilling', () => {
    // The 403 case: calls go through, the balance cannot be read. A warning, not a dead key.
    const p = provider({ balance: { remaining: null, limit: null, used: null, currency: 'USD', readAtUtc: null, error: 'forbidden', keyWorks: true } });
    expect(creditText(p)).toBe('Not readable');
  });

  it('saysWhyThereIsNoFigure', () => {
    expect(creditText(provider({ supportsBalance: false }))).toBe('Not reported');
    expect(creditText(provider({ keyConfigured: false }))).toBe('—');
  });
});

describe('providerCap', () => {
  it('addsUpTheOpenTenantsCaps', () => {
    const cap = providerCap([tenant(), tenant({ tenantSlug: 'bv', monthlyCapUsd: 25.5 }), tenant({ tenantSlug: 'off', open: false, monthlyCapUsd: null })], 45);
    expect(cap).toEqual({ kind: 'capped', totalUsd: 75.5, ratio: 45 / 75.5, openTenants: 2 });
  });

  it('isUncappedWhenOneOpenTenantHasNoCap', () => {
    expect(providerCap([tenant(), tenant({ monthlyCapUsd: null })], 0)).toEqual({ kind: 'uncapped', openTenants: 2, uncappedTenants: 1 });
  });

  it('isClosedWithNoOpenTenant', () => {
    expect(providerCap([tenant({ open: false })], 0)).toEqual({ kind: 'closed' });
    expect(providerCap(null, 0)).toBeNull();
  });

  it('colorsTheBar', () => {
    expect(capTone(0.2)).toBe('ok');
    expect(capTone(0.91)).toBe('warn');
    expect(capTone(1.2)).toBe('bad');
  });
});

describe('providerStandby', () => {
  const backends = [
    { modelId: 'gemma', backend: 'or', provider: 'openrouter', priority: 'standby', state: 'serving' },
    { modelId: 'qwen', backend: 'or', provider: 'openrouter', priority: 'standby', state: 'stopped' },
    { modelId: 'or/gpt', backend: 'default', provider: 'openrouter', priority: 'primary', state: 'serving' },
    { modelId: 'gemma', backend: 'ds', provider: 'deepseek', priority: 'standby', state: 'stopped' },
  ];

  it('listsTheProvidersStandbyBackends', () => {
    const s = providerStandby('openrouter', backends);
    expect(s.backends.map((b) => `${b.modelId}/${b.backend}`)).toEqual(['gemma/or', 'qwen/or']);
    expect(s.on).toBe(true);
    expect(providerStandby('deepseek', backends).on).toBe(false);
    expect(providerStandby('openai', backends).backends).toEqual([]);
  });

  it('saysWhatTheSwitchDoes', () => {
    const list = providerStandby('openrouter', backends).backends;
    expect(describeStandbyChange('OpenRouter', list, false)).toBe(
      'OpenRouter no longer stands in for gemma, qwen: when their self-hosted backends cannot answer, those requests fail.',
    );
    expect(describeStandbyChange('OpenRouter', list, true)).toContain('billed to the company key');
  });
});
