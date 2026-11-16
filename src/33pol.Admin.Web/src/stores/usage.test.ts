import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./auth', () => ({
  apiClient: { apiJson: vi.fn() },
  handleApiError: vi.fn(),
  pushToast: vi.fn(),
}));

import { apiClient } from './auth';
import {
  EVENTS_PAGE,
  applyHashUsageParams,
  forecastParamsFrom,
  loadMoreEvents,
  loadReport,
  normalizeForecast,
  readAnonymousPreference,
  usageParamsFrom,
  usagePresetRange,
  usageRangeError,
  usageSnapshot,
  useUsageStore,
} from './usage';

describe('usage store', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(apiClient.apiJson).mockReset();
    const store = useUsageStore();
    store.setModelId('');
    store.setApiKeyId('');
    store.setCostCenter('');
    store.setTenantId('');
    store.setFrom('2026-10-01');
    store.setTo('2026-10-19');
  });

  it('usagePresetRange_today_and_month', () => {
    const now = new Date('2026-11-16T23:30:00Z');
    expect(usagePresetRange(1, now)).toEqual({ from: '2026-11-16', to: '2026-11-16' });
    expect(usagePresetRange('mtd', now)).toEqual({ from: '2026-11-01', to: '2026-11-16' });
  });

  it('remembers the anonymous toggle per browser, on by default', () => {
    expect(readAnonymousPreference()).toBe(true);
    useUsageStore().setIncludeAnonymous(false);
    expect(localStorage.getItem('33pol-usage-anon')).toBe('false');
    expect(readAnonymousPreference()).toBe(false);
    useUsageStore().setIncludeAnonymous(true);
  });

  it('names the chosen tenant in X-33pol-Tenant on every report call', async () => {
    vi.mocked(apiClient.apiJson).mockResolvedValue({});
    applyHashUsageParams({ tenant: 't-easy' });
    await loadReport();
    const calls = vi.mocked(apiClient.apiJson).mock.calls;
    const paths = calls.map(([p]) => String(p).split('?')[0]);
    expect(paths).toEqual(
      expect.arrayContaining(['/admin/api/usage', '/admin/api/usage/keys', '/admin/api/usage/events', '/admin/api/usage/forecast']),
    );
    for (const [, init] of calls) {
      expect((init as RequestInit).headers).toEqual({ 'X-33pol-Tenant': 't-easy' });
    }
  });

  it('sends no tenant header for every tenant', async () => {
    vi.mocked(apiClient.apiJson).mockResolvedValue({});
    await loadReport();
    for (const [, init] of vi.mocked(apiClient.apiJson).mock.calls) {
      expect((init as RequestInit).headers).toEqual({});
    }
  });

  it('keeps the forecast out of the report range and reads its answer', () => {
    const q = new URLSearchParams(forecastParamsFrom({ ...usageSnapshot(), modelId: 'm1' }));
    expect(q.has('from')).toBe(false);
    expect(q.has('to')).toBe(false);
    expect(q.get('modelId')).toBe('m1');
    expect(normalizeForecast({ projectedMonthlyCost: 12.5, monthToDateCost: 4, trailingDays: 7, currency: 'USD' })).toMatchObject({
      projectedMonthlyCost: 12.5,
      monthToDateCost: 4,
    });
    expect(normalizeForecast({})).toBeNull();
    expect(normalizeForecast(null)).toBeNull();
  });

  it('keeps the unpriced models and pages the ledger 50 at a time', async () => {
    vi.mocked(apiClient.apiJson).mockImplementation(async (path) => {
      const p = String(path);
      if (p.startsWith('/admin/api/usage?')) return { rollups: [], unpricedModelIds: ['whisper'] };
      if (p.startsWith('/admin/api/usage/events?') && !p.includes('cursor=')) {
        return { events: Array.from({ length: EVENTS_PAGE }, (_, i) => ({ id: i })), hasMore: true, nextCursor: 'c1' };
      }
      if (p.includes('cursor=c1')) return { events: [{ id: 'last' }], hasMore: false };
      return {};
    });
    await loadReport();
    const store = useUsageStore();
    expect(store.unpricedModelIds()).toEqual(['whisper']);
    expect(store.events()).toHaveLength(EVENTS_PAGE);
    expect(store.eventsHasMore()).toBe(true);
    const first = vi.mocked(apiClient.apiJson).mock.calls.find(([p]) => String(p).startsWith('/admin/api/usage/events?'));
    expect(new URLSearchParams(String(first?.[0]).split('?')[1]).get('limit')).toBe(String(EVENTS_PAGE));
    await loadMoreEvents();
    expect(store.events()).toHaveLength(EVENTS_PAGE + 1);
    expect(store.eventsHasMore()).toBe(false);
  });

  it('usagePresetRange_lastSevenDays', () => {
    const { from, to } = usagePresetRange(7);
    expect(from <= to).toBe(true);
    const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
    expect(days).toBe(7);
  });

  it('usageRangeError_rejectsInvertedRange', () => {
    expect(usageRangeError('2026-01-10', '2026-01-01')).toContain('From');
  });

  it('applyHashUsageParams_setsKeyFilter', async () => {
    const { useUsageStore } = await import('./usage');
    applyHashUsageParams({ apiKeyId: 'key-123', costCenter: 'eng' });
    const store = useUsageStore();
    expect(store.apiKeyId()).toBe('key-123');
    expect(store.costCenter()).toBe('eng');
    expect(usageSnapshot().apiKeyId).toBe('key-123');
  });

  it('usageParamsFrom_asksForEveryTenant', () => {
    const q = new URLSearchParams(
      usageParamsFrom({ from: '2026-10-01', to: '2026-10-11', costCenter: '', apiKeyId: 'k1', modelId: '', includeAnonymous: false }),
    );
    expect(q.get('allTenants')).toBe('true');
    expect(q.get('apiKeyId')).toBe('k1');
    expect(q.has('includeAnonymous')).toBe(false);
  });

  it('keeps every rollup row for the chart and the models in them for the filter', async () => {
    const rows = [
      ...Array.from({ length: 100 }, () => ({ modelId: 'older-model' })),
      { modelId: 'DeepSeek-V4.1-Flash' },
    ];
    vi.mocked(apiClient.apiJson).mockImplementation(async (path) =>
      String(path).startsWith('/admin/api/usage?') ? { rollups: rows } : {},
    );
    await loadReport();
    const store = useUsageStore();
    expect(store.rollup()).toHaveLength(101);
    expect(store.reportModelIds()).toEqual(['DeepSeek-V4.1-Flash', 'older-model']);

    store.setModelId('DeepSeek-V4.1-Flash');
    vi.mocked(apiClient.apiJson).mockImplementation(async (path) =>
      String(path).startsWith('/admin/api/usage?') ? { rollups: [{ modelId: 'DeepSeek-V4.1-Flash' }] } : {},
    );
    await loadReport();
    expect(store.reportModelIds()).toContain('older-model');

    store.setModelId('');
    await loadReport();
    expect(store.reportModelIds()).toEqual(['DeepSeek-V4.1-Flash']);
  });
});
