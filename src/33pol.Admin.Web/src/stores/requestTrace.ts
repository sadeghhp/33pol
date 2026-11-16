import { createSignal } from 'solid-js';
import type { HistoryLine, RangeKey } from '../domain/logsHistory';
import { apiClient } from './auth';
import { historyErrorText, searchHistory, useLogsHistoryStatus, windowFor } from './logsHistory';

/**
 * The request trace drawer: one request ID, the error recorded for it (if any) and every Loki
 * line with that ID. Opened from the search box, a History line or an error occurrence.
 */
export type ErrorOccurrence = Record<string, unknown>;

const [traceId, setTraceId] = createSignal<string | null>(null);
const [occurrences, setOccurrences] = createSignal<ErrorOccurrence[]>([]);
const [lines, setLines] = createSignal<HistoryLine[]>([]);
const [loadingErrors, setLoadingErrors] = createSignal(false);
const [loadingLines, setLoadingLines] = createSignal(false);
const [linesError, setLinesError] = createSignal('');
const [range, setRange] = createSignal<RangeKey>('7d');
let generation = 0;

export function useRequestTrace() {
  return { traceId, occurrences, lines, loadingErrors, loadingLines, linesError, range };
}

async function loadOccurrences(id: string, gen: number): Promise<void> {
  setLoadingErrors(true);
  try {
    const params = new URLSearchParams({ requestId: id, limit: '20', offset: '0' });
    const data = await apiClient.apiJson<{ occurrences?: ErrorOccurrence[] }>(`/admin/api/errors?${params}`);
    if (gen === generation) setOccurrences(data?.occurrences ?? []);
  } catch {
    if (gen === generation) setOccurrences([]);
  } finally {
    if (gen === generation) setLoadingErrors(false);
  }
}

async function loadLines(id: string, gen: number): Promise<void> {
  if (!useLogsHistoryStatus()().configured) {
    setLines([]);
    return;
  }
  setLoadingLines(true);
  setLinesError('');
  try {
    // Every service: the edge and the gateway both write the id.
    const res = await searchHistory({ ...windowFor(range()), requestId: id, service: '*', limit: 200 });
    // Oldest first, so the lines read as the request went.
    if (gen === generation) setLines([...res.lines].reverse());
  } catch (e) {
    if (gen === generation) {
      setLines([]);
      setLinesError(historyErrorText(e));
    }
  } finally {
    if (gen === generation) setLoadingLines(false);
  }
}

export function openRequestTrace(id: string, opts?: { range?: RangeKey }): void {
  const trimmed = id.trim();
  if (!trimmed) return;
  generation += 1;
  setTraceId(trimmed);
  setRange(opts?.range ?? '7d');
  setOccurrences([]);
  setLines([]);
  const gen = generation;
  void loadOccurrences(trimmed, gen);
  void loadLines(trimmed, gen);
}

/** Searches Loki again over everything it keeps, for a request older than the first window. */
export function widenRequestTrace(): void {
  const id = traceId();
  if (!id) return;
  setRange('all');
  void loadLines(id, generation);
}

export function closeRequestTrace(): void {
  generation += 1;
  setTraceId(null);
  setOccurrences([]);
  setLines([]);
  setLinesError('');
  setLoadingErrors(false);
  setLoadingLines(false);
}
