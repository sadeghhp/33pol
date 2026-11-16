import { createSignal } from 'solid-js';
import { createResource, RESOURCE_FRESH_MS } from '../realtime/resources';
import { apiClient, handleApiError, pushToast } from './auth';
import { tenantHeaders } from './keys';

/** Rollup rows the table shows per "Show more"; the chart and the sort use every row. */
export const ROLLUP_PAGE = 100;
/** Ledger rows per page ("Load 50 more"). */
export const EVENTS_PAGE = 50;

export interface UsageSnapshot {
  from: string;
  to: string;
  /** Operator only: one tenant's usage, named with `X-33pol-Tenant`. Empty = every tenant. */
  tenantId?: string;
  costCenter: string;
  apiKeyId: string;
  modelId: string;
  includeAnonymous: boolean;
}

export interface UsageForecast {
  monthToDateCost: number;
  projectedMonthlyCost: number;
  averageDailyCost: number;
  daysRemainingInMonth: number;
  trailingDays: number;
  currency: string;
}

const ANON_KEY = '33pol-usage-anon';

/** The "Include anonymous usage" choice, remembered per browser; on unless turned off. */
export function readAnonymousPreference(): boolean {
  try {
    return localStorage.getItem(ANON_KEY) !== 'false';
  } catch {
    return true;
  }
}

const [from, setFrom] = createSignal('');
const [to, setTo] = createSignal('');
const [tenantId, setTenantId] = createSignal('');
const [costCenter, setCostCenter] = createSignal('');
const [apiKeyId, setApiKeyId] = createSignal('');
const [modelId, setModelId] = createSignal('');
const [includeAnonymous, setIncludeAnonymousSignal] = createSignal(readAnonymousPreference());
const [loadedSnapshot, setLoadedSnapshot] = createSignal<UsageSnapshot | null>(null);
const [eventsCursor, setEventsCursor] = createSignal<string | null>(null);
const [eventsHasMore, setEventsHasMore] = createSignal(false);
const [eventsLoadingMore, setEventsLoadingMore] = createSignal(false);
const [rollup, setRollup] = createSignal<Record<string, unknown>[]>([]);
const [reportModelIds, setReportModelIds] = createSignal<string[]>([]);
const [unpricedModelIds, setUnpricedModelIds] = createSignal<string[]>([]);
const [events, setEvents] = createSignal<Record<string, unknown>[]>([]);
const [keyShares, setKeyShares] = createSignal<Record<string, unknown> | null>(null);
const [summary, setSummary] = createSignal<Record<string, unknown> | null>(null);
const [forecast, setForecast] = createSignal<UsageForecast | null>(null);

export function setIncludeAnonymous(on: boolean): void {
  setIncludeAnonymousSignal(on);
  try {
    localStorage.setItem(ANON_KEY, on ? 'true' : 'false');
  } catch {
    /* private mode: the choice lasts for this page only */
  }
}

/** Inclusive UTC calendar days ending today: 1 = today, 7 = last 7 days, 'mtd' = this month. */
export function usagePresetRange(days: number | 'mtd', now = new Date()): { from: string; to: string } {
  const toDate = new Date(now);
  const fromDate = new Date(toDate);
  if (days === 'mtd') fromDate.setUTCDate(1);
  else fromDate.setUTCDate(fromDate.getUTCDate() - (Number(days) - 1));
  return { from: fromDate.toISOString().slice(0, 10), to: toDate.toISOString().slice(0, 10) };
}

export function usageRangeError(fromVal: string, toVal: string): string {
  if (!fromVal || !toVal) return '';
  if (fromVal > toVal) return '"From" must be on or before "To".';
  const days = (Date.parse(toVal) - Date.parse(fromVal)) / 86400000 + 1;
  if (days > 366) return 'The range may span at most 366 days.';
  return '';
}

export function usageSnapshot(): UsageSnapshot {
  return {
    from: from(),
    to: to(),
    tenantId: tenantId(),
    costCenter: costCenter().trim(),
    apiKeyId: apiKeyId(),
    modelId: modelId().trim(),
    includeAnonymous: includeAnonymous(),
  };
}

export function usageParamsFrom(snap: UsageSnapshot, extra?: Record<string, string | number | boolean>): string {
  const q = new URLSearchParams();
  // Usage is recorded under the tenant a key was in at the time, so after keys moved into team
  // tenants an operator's own-tenant report showed almost nothing. This asks for every tenant; the
  // gateway honours it for an operator only, a gateway that predates it ignores it, and a tenant
  // named in X-33pol-Tenant wins over it.
  q.set('allTenants', 'true');
  if (snap.from) q.set('from', snap.from);
  if (snap.to) q.set('to', snap.to);
  if (snap.costCenter) q.set('costCenter', snap.costCenter);
  if (snap.apiKeyId) q.set('apiKeyId', snap.apiKeyId);
  if (snap.modelId) q.set('modelId', snap.modelId);
  if (snap.includeAnonymous) q.set('includeAnonymous', 'true');
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
    }
  }
  return q.toString();
}

/** The forecast keeps its own window (month to date plus trailing days), so no from/to. */
export function forecastParamsFrom(snap: UsageSnapshot): string {
  return usageParamsFrom({ ...snap, from: '', to: '' });
}

/** The request headers for a snapshot: the tenant an operator narrowed the report to. */
export function usageHeaders(snap: UsageSnapshot): Record<string, string> {
  return tenantHeaders(snap.tenantId);
}

export function normalizeForecast(data: unknown): UsageForecast | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const projected = Number(d.projectedMonthlyCost);
  if (d.projectedMonthlyCost == null || !Number.isFinite(projected)) return null;
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    monthToDateCost: n(d.monthToDateCost),
    projectedMonthlyCost: projected,
    averageDailyCost: n(d.averageDailyCost),
    daysRemainingInMonth: n(d.daysRemainingInMonth),
    trailingDays: n(d.trailingDays) || 7,
    currency: typeof d.currency === 'string' && d.currency ? d.currency : 'USD',
  };
}

const resource = createResource<Record<string, unknown>>({
  freshMs: RESOURCE_FRESH_MS.usage,
  fetch: async (signal) => {
    const snap = loadedSnapshot();
    if (!snap) return {};
    const data = await apiClient.apiJson<Record<string, unknown>>(`/admin/api/usage?${usageParamsFrom(snap)}`, {
      signal,
      headers: usageHeaders(snap),
    });
    return data ?? {};
  },
});

export function initUsageDates(): void {
  const { from: f, to: t } = usagePresetRange(30);
  setFrom(f);
  setTo(t);
}

/** Filters from the address (`#/usage?apiKeyId=…`), as the key drawer's "View usage" link sends them. */
export function applyHashUsageParams(params: Record<string, string | string[] | undefined>): void {
  const pick = (key: string) => {
    const v = params[key];
    return typeof v === 'string' ? v : undefined;
  };
  const cc = pick('costCenter');
  const key = pick('apiKeyId');
  const model = pick('modelId');
  const tenant = pick('tenant');
  if (cc != null) setCostCenter(cc);
  if (key != null) setApiKeyId(key);
  if (model != null) setModelId(model);
  if (tenant != null) setTenantId(tenant);
}

export function useUsageStore() {
  return {
    from,
    to,
    setFrom,
    setTo,
    tenantId,
    setTenantId,
    costCenter,
    setCostCenter,
    apiKeyId,
    setApiKeyId,
    modelId,
    setModelId,
    includeAnonymous,
    setIncludeAnonymous,
    loadedSnapshot,
    /** Every rollup row of the loaded report (the table pages through them). */
    rollup,
    reportModelIds,
    unpricedModelIds,
    events,
    keyShares,
    summary,
    forecast,
    eventsHasMore,
    eventsLoadingMore,
    phase: () => resource.snapshot().phase,
    loadReport,
    loadMoreEvents,
    setPreset,
    exportDataset,
    rangeError: () => usageRangeError(from(), to()),
  };
}

export async function setPreset(days: number | 'mtd'): Promise<void> {
  const { from: f, to: t } = usagePresetRange(days);
  setFrom(f);
  setTo(t);
  await loadReport();
}

type EventsPage = { events?: Record<string, unknown>[]; hasMore?: boolean; nextCursor?: string };

export async function loadReport(): Promise<void> {
  const err = usageRangeError(from(), to());
  if (err) {
    pushToast(err, 'error');
    return;
  }
  const snap = usageSnapshot();
  const headers = usageHeaders(snap);
  setLoadedSnapshot(snap);
  setEventsCursor(null);
  try {
    const [usageData, keysData, eventsData, forecastData] = await Promise.all([
      resource.load({ force: true }),
      apiClient.apiJson<Record<string, unknown>>(`/admin/api/usage/keys?${usageParamsFrom(snap)}`, { headers }),
      apiClient.apiJson<EventsPage>(`/admin/api/usage/events?${usageParamsFrom(snap, { limit: EVENTS_PAGE })}`, {
        headers,
      }),
      // The projection is a nice-to-have: a gateway without billing forecasts still shows the rest.
      Promise.resolve(
        apiClient.apiJson<unknown>(`/admin/api/usage/forecast?${forecastParamsFrom(snap)}`, { headers }),
      ).catch(() => null),
    ]);
    if (usageData) {
      // The gateway sends `rollups`; `rollup` is kept for older builds.
      const rows = usageData.rollups ?? usageData.rollup;
      const allRows = (Array.isArray(rows) ? rows : []) as Record<string, unknown>[];
      // Keep the other choices when applying a model filter, including retired models.
      const models = new Set<string>(snap.modelId ? reportModelIds() : []);
      for (const row of allRows) {
        const id = String(row.modelId ?? row.model ?? '');
        if (id) models.add(id);
      }
      setReportModelIds([...models].sort((a, b) => a.localeCompare(b)));
      setRollup(allRows);
      const unpriced = usageData.unpricedModelIds;
      setUnpricedModelIds(Array.isArray(unpriced) ? unpriced.map(String) : []);
      setSummary(usageData);
    }
    setKeyShares(keysData);
    setForecast(normalizeForecast(forecastData));
    const ev = eventsData?.events ?? [];
    setEvents(ev);
    setEventsHasMore(!!eventsData?.hasMore && !!eventsData?.nextCursor);
    setEventsCursor(eventsData?.nextCursor ?? null);
  } catch (e) {
    handleApiError(e, 'usage');
  }
}

export async function loadMoreEvents(): Promise<void> {
  const cursor = eventsCursor();
  const snap = loadedSnapshot();
  if (!cursor || !snap || eventsLoadingMore()) return;
  setEventsLoadingMore(true);
  try {
    const params = usageParamsFrom(snap, { cursor, limit: EVENTS_PAGE });
    const data = await apiClient.apiJson<EventsPage>(`/admin/api/usage/events?${params}`, {
      headers: usageHeaders(snap),
    });
    const next = data?.events ?? [];
    setEvents((prev) => [...prev, ...next]);
    setEventsHasMore(!!data?.hasMore && !!data?.nextCursor);
    setEventsCursor(data?.nextCursor ?? null);
  } catch (e) {
    handleApiError(e, 'usage');
  } finally {
    setEventsLoadingMore(false);
  }
}

export async function exportDataset(dataset: 'rollups' | 'events', format: 'json' | 'csv'): Promise<void> {
  const snap = loadedSnapshot() ?? usageSnapshot();
  const err = usageRangeError(snap.from, snap.to);
  if (err) {
    pushToast(err, 'error');
    return;
  }
  try {
    const res = await apiClient.downloadBlob(
      `/admin/api/usage/export?${usageParamsFrom(snap, { dataset, format })}`,
      `usage-${dataset}.${format}`,
      undefined,
      usageHeaders(snap),
    );
    const truncated = res.headers?.get?.('X-Export-Truncated') === 'true';
    pushToast(
      truncated
        ? 'Export downloaded — capped at 5,000 events; narrow the range for the rest.'
        : 'Export downloaded.',
      truncated ? 'error' : 'success',
    );
  } catch (e) {
    handleApiError(e, 'usage');
  }
}

export function activateUsagePage(): void {
  if (!from()) initUsageDates();
  const snap = resource.snapshot();
  if (snap.phase === 'idle' || snap.phase === 'stale') void loadReport();
}

export function disposeUsagePage(): void {
  resource.abort();
}
