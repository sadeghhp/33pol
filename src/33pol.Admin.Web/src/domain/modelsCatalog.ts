/**
 * The Models and GPUs page (console redesign, phases 3 and 4): one table of every model the
 * gateway can route to, self-hosted and paid, joined with its backends' health, the GPUs it runs
 * on (from 40sotun), who may call it (the access matrix) and how much it was asked for.
 *
 * Pure functions only; the page and stores/modelsAndGpus.ts feed them.
 */
import type { TenantMatrix } from './accessMatrix';
import type { DriftReport } from './drift';
import type { HostGpus } from './gpuCards';
import {
  formatModelPrice,
  isPaidProvider,
  normalizeModelItem,
  providerName,
  SELF_HOSTED,
  type ModelPricing,
  type ModelRow,
} from './routingModels';

/**
 * What a speech model's "input token" is billed as (SpeechUsageParser): audio seconds for a
 * transcription, characters for synthesis. They have no output side, so "$71.67/$0" under a
 * "per 1M tokens" heading read as a token price 70× the others.
 */
const SPEECH_UNITS: Record<string, string> = {
  'audio-transcription': 'audio sec',
  'speech-synthesis': 'chars',
};

/** The Models table's price cell: `$0.15/$0.6` for tokens, `$71.67 / 1M audio sec` for speech. */
export function catalogPriceText(pricing: ModelPricing | null, modelType: string | null | undefined, paid: boolean): string {
  if (!pricing) return paid ? 'no price' : '—';
  const unit = SPEECH_UNITS[String(modelType ?? '')];
  if (unit) return `$${Number(pricing.inputPricePerMillionTokens)} / 1M ${unit}`;
  return formatModelPrice(pricing);
}

/** One row of `GET /admin/api/backends` (BackendAdminDto), the fields the page shows. */
export interface BackendRow {
  modelId: string;
  backend: string;
  url: string;
  provider: string;
  /** `serving` or `stopped`. */
  state: string;
  priority: 'primary' | 'standby';
  isHealthy: boolean;
  /**
   * Whether the gateway has probed this backend yet (`lastCheckedUtc` is set). Until the first
   * probe the gateway calls it healthy so traffic is not refused; the console says "not checked yet".
   */
  checked: boolean;
  inFlight: number;
  maxContextLength: number;
  error: string;
  upstreamModel: string;
}

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));

export function readBackendRows(data: unknown): BackendRow[] {
  const rows = Array.isArray(data)
    ? data
    : Array.isArray((data as { items?: unknown } | null)?.items)
      ? (data as { items: unknown[] }).items
      : [];
  return rows
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
    .map((r) => ({
      modelId: str(r.modelId),
      backend: str(r.backend) || 'default',
      url: str(r.url),
      provider: str(r.provider) || SELF_HOSTED,
      state: (str(r.state) || 'serving').toLowerCase(),
      priority: str(r.priority).toLowerCase() === 'standby' ? ('standby' as const) : ('primary' as const),
      isHealthy: r.isHealthy === true,
      checked: r.lastCheckedUtc != null && r.lastCheckedUtc !== '',
      inFlight: Number(r.inFlight ?? 0) || 0,
      maxContextLength: Number(r.maxContextLength ?? 0) || 0,
      error: str(r.error),
      upstreamModel: str(r.upstreamModel),
    }))
    .filter((r) => r.modelId);
}

export const isBackendStopped = (b: Pick<BackendRow, 'state'>) => b.state === 'stopped';

export type HealthTone = 'ok' | 'warn' | 'bad' | 'neutral';

export interface ModelHealth {
  tone: HealthTone;
  label: string;
}

/**
 * The model's health from its backends: "healthy", "1 of 2 healthy", "unhealthy", or "stopped".
 * Standby backends are counted apart: they serve only when no primary can.
 */
export function modelHealth(stopped: boolean, backends: BackendRow[]): ModelHealth {
  if (stopped) return { tone: 'neutral', label: 'Stopped' };
  const serving = backends.filter((b) => !isBackendStopped(b) && b.priority === 'primary');
  const fallback = serving.length === 0 ? backends.filter((b) => !isBackendStopped(b)) : serving;
  if (backends.length === 0) return { tone: 'neutral', label: 'No backend' };
  if (fallback.length === 0) return { tone: 'bad', label: 'Every backend stopped' };
  // A backend the gateway has not probed yet says nothing about health either way.
  const probed = fallback.filter((b) => b.checked);
  if (probed.length === 0) return { tone: 'neutral', label: 'Not checked yet' };
  const healthy = probed.filter((b) => b.isHealthy).length;
  const unchecked = fallback.length - probed.length;
  if (healthy === probed.length) {
    if (unchecked > 0) return { tone: 'neutral', label: `${healthy} healthy, ${unchecked} not checked yet` };
    return { tone: 'ok', label: fallback.length === 1 ? 'Healthy' : `${healthy} of ${fallback.length} healthy` };
  }
  if (healthy === 0 && unchecked === 0) {
    return { tone: 'bad', label: fallback.length === 1 ? 'Unhealthy' : `0 of ${fallback.length} healthy` };
  }
  return { tone: healthy === 0 ? 'bad' : 'warn', label: `${healthy} of ${fallback.length} healthy` };
}

/** A self-hosted backend on a 40sotun host: the host and its GPU indexes (may be empty). */
export interface BackendPlacement {
  host: string;
  gpus: number[];
}

/**
 * Where a gateway backend runs, from 40sotun: the drift report places each self-hosted backend on
 * a model server (by host and port); its GPUs come from the inventory file, else from the cards
 * whose processes belong to that server.
 */
export function placeBackend(
  modelId: string,
  backend: string,
  drift: DriftReport | null,
  gpuHosts: HostGpus[] = [],
): BackendPlacement | null {
  const label = `${modelId}/${backend}`;
  for (const row of drift?.rows ?? []) {
    const placement = row.placements.find((p) => p.routedBy.includes(label));
    if (!placement?.host) continue;
    let gpus = [...placement.gpus];
    if (gpus.length === 0) {
      const host = gpuHosts.find((h) => h.host === placement.host);
      gpus = (host?.cards ?? []).filter((c) => c.servers.some((s) => s.servedName === row.model)).map((c) => c.index);
    }
    return { host: placement.host, gpus: [...new Set(gpus)].sort((a, b) => a - b) };
  }
  return null;
}

export function formatPlacement(p: BackendPlacement): string {
  if (p.gpus.length === 0) return p.host;
  return `${p.host} · GPU ${p.gpus.join('+')}`;
}

/** `http://gpu1:8011/v1` → `gpu1:8011`; anything unparsable as it is. */
export function urlHost(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/**
 * "Where it runs" for the table: per serving backend, its 40sotun placement or its URL's host;
 * a paid model runs at its provider. Repeated places are said once.
 */
export function whereItRuns(
  row: Pick<ModelRow, 'id' | 'provider' | 'url'>,
  backends: BackendRow[],
  drift: DriftReport | null,
  gpuHosts: HostGpus[] = [],
): string {
  const list = backends.length ? backends : [];
  const places: string[] = [];
  for (const b of list) {
    if (isPaidProvider(b.provider)) {
      places.push(b.priority === 'standby' ? `${providerName(b.provider)} (standby)` : providerName(b.provider));
      continue;
    }
    const placed = placeBackend(row.id, b.backend, drift, gpuHosts);
    places.push(placed ? formatPlacement(placed) : urlHost(b.url));
  }
  if (places.length === 0) return isPaidProvider(row.provider) ? providerName(row.provider) : row.url ? urlHost(row.url) : '—';
  return [...new Set(places)].join(', ');
}

/** Tenants with at least one active key that may call the model, by the gateway's own answer. */
export function tenantsAllowed(modelId: string, matrix: TenantMatrix[]): string[] {
  const out: string[] = [];
  for (const t of matrix) {
    const col = t.models.findIndex((m) => m.id === modelId);
    if (col < 0) continue;
    if (t.keys.some((k) => k.status === 'active' && k.cells[col]?.allowed)) out.push(t.tenantSlug || t.tenantName);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

/** Per model id, requests in the summary's 24 h window (`windows[].perModel`). */
export function requestsByModel(summary: unknown, window = '24h'): Map<string, number> {
  const out = new Map<string, number>();
  const windows = (summary as { windows?: unknown } | null)?.windows;
  if (!Array.isArray(windows)) return out;
  const match = windows.find((w) => (w as { window?: unknown })?.window === window) as { perModel?: unknown } | undefined;
  if (!Array.isArray(match?.perModel)) return out;
  for (const m of match.perModel as Array<Record<string, unknown>>) {
    const id = str(m.modelId);
    if (id) out.set(id, (out.get(id) ?? 0) + (Number(m.requests) || 0));
  }
  return out;
}

export interface CatalogRow {
  id: string;
  model: ModelRow;
  raw: Record<string, unknown>;
  provider: string;
  paid: boolean;
  /** "Self-hosted", or "OpenRouter · paid". */
  sourceLabel: string;
  kind: string;
  stopped: boolean;
  backends: BackendRow[];
  health: ModelHealth;
  where: string;
  price: string;
  /** null while the access matrix is not loaded. */
  tenants: string[] | null;
  /** null when the summary had no per-model figures. */
  requests24h: number | null;
}

export interface CatalogInput {
  models: Record<string, unknown>[];
  backends: BackendRow[];
  matrix?: TenantMatrix[] | null;
  requests?: Map<string, number> | null;
  drift?: DriftReport | null;
  gpuHosts?: HostGpus[];
  /** model type value → label */
  kindLabels?: Map<string, string>;
}

export function buildCatalog(input: CatalogInput): CatalogRow[] {
  return input.models
    .map((raw) => {
      const model = normalizeModelItem(raw);
      const backends = input.backends.filter((b) => b.modelId === model.id);
      const stopped = model.state.toLowerCase() === 'stopped';
      const paid = isPaidProvider(model.provider);
      const kindValue = model.modelType ?? 'text-generation';
      return {
        id: model.id,
        model,
        raw,
        provider: model.provider,
        paid,
        sourceLabel: paid ? `${providerName(model.provider)} · paid` : 'Self-hosted',
        kind: input.kindLabels?.get(kindValue) ?? kindValue,
        stopped,
        backends,
        health: modelHealth(stopped, backends),
        where: whereItRuns(model, backends, input.drift ?? null, input.gpuHosts ?? []),
        price: catalogPriceText(model.pricing, kindValue, paid),
        tenants: input.matrix ? tenantsAllowed(model.id, input.matrix) : null,
        requests24h: input.requests && input.requests.size > 0 ? (input.requests.get(model.id) ?? 0) : null,
      };
    })
    .filter((r) => r.id)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export type SourceFilter = 'all' | 'self-hosted' | 'paid';
export type StateFilter = 'all' | 'serving' | 'stopped' | 'unhealthy';

export interface CatalogFilter {
  query: string;
  source: SourceFilter;
  state: StateFilter;
}

export function filterCatalog(rows: CatalogRow[], filter: CatalogFilter): CatalogRow[] {
  const q = filter.query.trim().toLowerCase();
  return rows.filter((r) => {
    if (filter.source === 'self-hosted' && r.paid) return false;
    if (filter.source === 'paid' && !r.paid) return false;
    if (filter.state === 'serving' && r.stopped) return false;
    if (filter.state === 'stopped' && !r.stopped) return false;
    if (filter.state === 'unhealthy' && (r.stopped || (r.health.tone !== 'bad' && r.health.tone !== 'warn'))) return false;
    if (!q) return true;
    const text = [r.id, r.sourceLabel, r.kind, r.where, r.model.url, ...r.model.aliases, ...r.backends.map((b) => `${b.backend} ${b.url}`)]
      .join(' ')
      .toLowerCase();
    return text.includes(q);
  });
}

/**
 * The GPUs tab's drift banners: the models that drift, the first few, each with its summary and
 * its issues as sentences. A backend on a host 40sotun does not know is information, not drift.
 */
export function driftBanner(report: DriftReport | null, max = 5): { rows: Array<{ model: string; summary: string; issues: string[] }>; more: number } {
  const drifting = (report?.rows ?? []).filter((r) => r.status === 'drift');
  return {
    rows: drifting.slice(0, max).map((r) => ({
      model: r.model,
      summary: r.summary,
      issues: r.issues.filter((i) => i.kind !== 'routes-elsewhere').map((i) => i.message),
    })),
    more: Math.max(0, drifting.length - max),
  };
}

export type PageTab = 'models' | 'providers' | 'gpus';

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? (v[0] ?? '') : (v ?? ''));

export function tabFromParams(params: Record<string, string | string[] | undefined>): PageTab {
  const tab = one(params.tab);
  return tab === 'providers' || tab === 'gpus' ? tab : 'models';
}

export function catalogFilterFromParams(params: Record<string, string | string[] | undefined>): CatalogFilter {
  const source = one(params.source);
  const state = one(params.state);
  return {
    query: one(params.q),
    source: source === 'self-hosted' || source === 'paid' ? source : 'all',
    state: state === 'serving' || state === 'stopped' || state === 'unhealthy' ? state : 'all',
  };
}

export function catalogFilterToParams(filter: CatalogFilter): Record<string, string | undefined> {
  return {
    q: filter.query.trim() || undefined,
    source: filter.source === 'all' ? undefined : filter.source,
    state: filter.state === 'all' ? undefined : filter.state,
  };
}

// ---------- Staged change sentences ----------

/** What stopping or starting a whole model does, in one sentence. */
export function describeModelState(id: string, action: 'stop' | 'start'): string {
  return action === 'stop'
    ? `"${id}" stops serving: it leaves /v1/models and its requests are refused. Its aliases, credential, price and grants are kept.`
    : `"${id}" serves again: it is back in /v1/models and its callers' requests are answered.`;
}

/** What stopping or starting one backend does, given the model's other backends. */
export function describeBackendState(b: BackendRow, all: BackendRow[], action: 'stop' | 'start'): string {
  const name = `${b.modelId}/${b.backend}`;
  if (action === 'start') {
    return b.priority === 'standby'
      ? `${name} takes requests again when no primary backend of ${b.modelId} can.`
      : `The gateway sends new requests to ${name} again.`;
  }
  const othersServing = all.filter(
    (o) => o.modelId === b.modelId && o.backend !== b.backend && !isBackendStopped(o),
  );
  const tail =
    othersServing.length === 0
      ? ` ${b.modelId} has no other serving backend, so its requests are refused until one is started.`
      : ` ${b.modelId} keeps ${othersServing.length} other ${othersServing.length === 1 ? 'backend' : 'backends'}.`;
  return `The gateway sends no new requests to ${name}; the ${b.inFlight} in flight finish.${tail}`;
}

const priceText = (input: string | number, output: string | number) =>
  input === '' || input == null || output === '' || output == null ? 'no price' : `$${Number(input)}/$${Number(output)} per 1M`;

/**
 * What an edit of an existing model changes, field by field, and one sentence for the tray.
 * Empty `details` means the edit changes nothing.
 */
export function describeModelEdit(
  before: ModelRow,
  draft: {
    id: string;
    url: string;
    maxContextLength: number;
    aliasesText: string;
    publicAccess: boolean;
    modelType: string;
    inputPricePerMillion: string | number;
    outputPricePerMillion: string | number;
    apiKey: string;
    clearApiKey: boolean;
  },
): { effect: string; before: string; after: string; details: string[] } {
  const details: string[] = [];
  const aliases = draft.aliasesText.split(',').map((s) => s.trim()).filter(Boolean);
  const priceBefore = before.pricing
    ? priceText(before.pricing.inputPricePerMillionTokens, before.pricing.outputPricePerMillionTokens)
    : 'no price';
  const priceAfter = priceText(draft.inputPricePerMillion, draft.outputPricePerMillion);
  if (priceBefore !== priceAfter) details.push(`Price: ${priceBefore} → ${priceAfter}`);
  if (draft.url.trim() && draft.url.trim() !== before.url) details.push(`Upstream URL: ${before.url || '—'} → ${draft.url.trim()}`);
  if (aliases.join(', ') !== before.aliases.join(', ')) {
    details.push(`Aliases: ${before.aliases.join(', ') || 'none'} → ${aliases.join(', ') || 'none'}`);
  }
  if (Number(draft.maxContextLength) !== before.maxContextLength && before.backends.length <= 1) {
    details.push(`Context: ${before.maxContextLength} → ${Number(draft.maxContextLength)} tokens`);
  }
  if (draft.publicAccess !== before.publicAccess) {
    details.push(draft.publicAccess ? 'Listed in /v1/models for every caller' : 'No longer public: a key is required');
  }
  if ((before.modelType ?? 'text-generation') !== draft.modelType) {
    details.push(`Type: ${before.modelType ?? 'text-generation'} → ${draft.modelType}`);
  }
  if (draft.apiKey.trim()) details.push('Upstream credential replaced');
  else if (draft.clearApiKey) details.push('Stored upstream credential removed');

  const priced = details.find((d) => d.startsWith('Price:'));
  const effect = priced
    ? `Requests to "${before.id}" are charged ${priceAfter === 'no price' ? 'nothing (no price)' : `at ${priceAfter}`} from the save on; past usage keeps its price.`
    : details.length === 1
      ? `Saving changes "${before.id}": ${details[0].toLowerCase()}.`
      : `Saving changes ${details.length} settings of "${before.id}".`;
  return { effect, before: priced ? priceBefore : '', after: priced ? priceAfter : '', details };
}
