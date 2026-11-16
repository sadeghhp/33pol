import { createSignal } from 'solid-js';
import { isPaidProvider } from '../domain/routingModels';
import { apiClient } from './auth';

const [modelIds, setModelIds] = createSignal<string[]>([]);
/** Models a paid provider serves: their cost is money paid out, the rest is an internal rate. */
const [paidModelIds, setPaidModelIds] = createSignal<ReadonlySet<string>>(new Set());
let inFlight: Promise<void> | null = null;

type ModelItem = { model?: { id?: unknown; provider?: unknown }; id?: unknown; provider?: unknown };

export function normalizeModelIds(data: unknown): string[] {
  if (!Array.isArray(data)) return [];
  const ids = data
    .map((item) => {
      const row = (item ?? {}) as ModelItem;
      return String(row.model?.id ?? row.id ?? '');
    })
    .filter(Boolean);
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

/** The ids of the models whose provider is not self-hosted. */
export function normalizePaidModelIds(data: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(data)) return out;
  for (const item of data) {
    const row = (item ?? {}) as ModelItem;
    const id = String(row.model?.id ?? row.id ?? '');
    const provider = row.provider ?? row.model?.provider;
    if (id && isPaidProvider(provider == null ? null : String(provider))) out.add(id);
  }
  return out;
}

/**
 * The registry's model ids, for pickers. A failure leaves the list empty and the picker falls back
 * to free text, so it is not reported: the page it sits on has its own errors to show.
 */
export function loadModelOptions(opts?: { force?: boolean }): Promise<void> {
  if (inFlight) return inFlight;
  if (modelIds().length && !opts?.force) return Promise.resolve();
  inFlight = apiClient
    .apiJson<unknown>('/admin/api/models')
    .then((data) => {
      setModelIds(normalizeModelIds(data));
      setPaidModelIds(normalizePaidModelIds(data));
    })
    .catch(() => {})
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

export function useModelOptions() {
  return { modelIds, paidModelIds, load: loadModelOptions };
}
