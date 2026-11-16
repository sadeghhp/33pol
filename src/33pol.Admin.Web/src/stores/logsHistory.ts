import { createSignal } from 'solid-js';
import {
  NOT_CONFIGURED,
  historyQuery,
  historyWindow,
  parseHistoryResult,
  parseLogsHistoryStatus,
  type HistoryFilters,
  type HistoryLevel,
  type HistoryResult,
  type LogsHistoryStatus,
  type RangeKey,
} from '../domain/logsHistory';
import { apiClient } from './auth';

/**
 * History (Loki) for the Logs and errors page, the request trace and the "Recent requests" blocks
 * of the key and model drawers. Whether Loki is there at all comes from `GET /admin/api/panels`,
 * read by stores/panels.ts on every key change.
 */
const [status, setStatus] = createSignal<LogsHistoryStatus>(NOT_CONFIGURED);
const [known, setKnown] = createSignal(false);

/** Called by stores/panels.ts with the panels answer (or null when the key may not read it). */
export function setLogsHistoryStatusFrom(body: unknown): void {
  setStatus(parseLogsHistoryStatus(body));
  setKnown(body != null);
}

export function useLogsHistoryStatus() {
  return status;
}

/** Whether the panels answer has come in since the key changed, so "not configured" is settled. */
export function logsHistoryStatusKnown(): boolean {
  return known();
}

/** Plain text for an error from the History route, so a pane can show it in place. */
export function historyErrorText(e: unknown): string {
  const err = e as { status?: number; message?: string } | null;
  if (err?.status === 404) return 'History is not configured on this gateway.';
  if (err?.status === 504) return 'Loki took too long to answer. Narrow the range or the filters.';
  if (err?.status === 502) return `Loki could not run the search: ${err.message || 'no answer'}.`;
  return err?.message || 'The search failed.';
}

/** One search. Throws the API error; the caller decides how to show it. */
export async function searchHistory(filters: HistoryFilters, signal?: AbortSignal): Promise<HistoryResult> {
  const data = await apiClient.apiJson(`${status().path}?${historyQuery(filters)}`, { signal });
  return parseHistoryResult(data);
}

/** The range the page shows, as from/to for Loki (cut to what Loki keeps). */
export function windowFor(range: RangeKey, now = Date.now()) {
  return historyWindow(range, now, status().maxRangeDays);
}

// ---- The History source of the page --------------------------------------------------------

const [level, setLevel] = createSignal<HistoryLevel>('all');
const [result, setResult] = createSignal<HistoryResult | null>(null);
const [loading, setLoading] = createSignal(false);
const [error, setError] = createSignal('');
let controller: AbortController | null = null;

export function useHistorySource() {
  return { level, setLevel, result, loading, error };
}

export interface HistorySourceQuery {
  search: string;
  range: RangeKey;
  tenant?: string;
  key?: string;
  model?: string;
  limit?: number;
}

export async function loadHistorySource(q: HistorySourceQuery): Promise<void> {
  controller?.abort();
  const mine = new AbortController();
  controller = mine;
  setLoading(true);
  setError('');
  try {
    const next = await searchHistory(
      {
        ...windowFor(q.range),
        search: q.search,
        tenant: q.tenant,
        key: q.key,
        model: q.model,
        level: level(),
        limit: q.limit ?? 200,
      },
      mine.signal,
    );
    if (controller === mine) setResult(next);
  } catch (e) {
    if ((e as { name?: string })?.name === 'AbortError' || mine.signal.aborted) return;
    setResult(null);
    setError(historyErrorText(e));
  } finally {
    if (controller === mine) setLoading(false);
  }
}

export function disposeHistorySource(): void {
  controller?.abort();
  controller = null;
  setLoading(false);
}
