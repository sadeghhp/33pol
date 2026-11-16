/**
 * The search palette (Ctrl K, console redesign phase 7): an index built in the browser from what
 * the stores already hold, and the ranking over it. Pure: the palette component feeds it plain
 * rows and opens the `path` of what was chosen.
 *
 * What a key is offered follows the menu's rule (`app/sections.ts`): a tenant's own admin key sees
 * its own tenant's keys, the pages it may open and the actions that work there, nothing else.
 */
import { visibleSections } from '../app/sections';
import { LOGS_PAGE } from './logsHistory';

export type SearchKind = 'request' | 'action' | 'tenant' | 'key' | 'model' | 'provider' | 'gpu' | 'page';

export const KIND_LABELS: Record<SearchKind, string> = {
  request: 'Request',
  action: 'Action',
  tenant: 'Tenant',
  key: 'Key',
  model: 'Model',
  provider: 'Provider',
  gpu: 'GPU',
  page: 'Page',
};

/** Breaks a tie between two equal scores: the order kinds are listed in. */
const KIND_ORDER: SearchKind[] = ['request', 'action', 'tenant', 'key', 'model', 'provider', 'gpu', 'page'];

export interface SearchEntry {
  /** Unique within the index, e.g. `key:<id>`. */
  id: string;
  kind: SearchKind;
  title: string;
  subtitle?: string;
  /** Other words it is found by (prefix, assignee, aliases…). Weighed lower than the title. */
  keywords?: string[];
  /** The console address it opens (without the `#`), query included. */
  path: string;
  /** Added to every match's score; an action that is often wanted floats up. */
  boost?: number;
  /** Shown when the query is empty. */
  suggested?: boolean;
}

export interface SearchResult {
  entry: SearchEntry;
  score: number;
}

export interface SearchTenant {
  id: string;
  slug: string;
  name: string;
  planSlug?: string;
  costCenter?: string;
}

export interface SearchGpuHost {
  host: string;
  cards: Array<{ index: number; name: string; servers: Array<{ servedName: string }> }>;
}

export interface SearchSources {
  tenantAdmin: boolean;
  /** The key's own tenant, for a tenant's admin key: its keys are the only ones indexed. */
  ownTenantId?: string;
  tenants?: SearchTenant[];
  keys?: Record<string, unknown>[];
  models?: Record<string, unknown>[];
  providers?: Array<{ provider: string; displayName?: string; modelCount?: number }>;
  gpuHosts?: SearchGpuHost[];
}

const str = (v: unknown) => (v == null ? '' : String(v));
const q = (params: Record<string, string>) => {
  const s = new URLSearchParams(params).toString();
  return s ? `?${s}` : '';
};

/**
 * The Settings page's cards, as found by name; `/settings?sub=<tab>` scrolls to the card.
 * Operator only, as the Settings page is.
 */
const SETTINGS_SECTIONS: Array<{ tab: string; title: string; keywords: string[] }> = [
  { tab: 'runtime', title: 'Configuration', keywords: ['runtime', 'config', 'reload', 'appsettings', 'disk'] },
  { tab: 'cors', title: 'Browser origins allowed (CORS)', keywords: ['cors', 'origins', 'browser'] },
  { tab: 'observability', title: 'Connected tools', keywords: ['observability', 'grafana', 'prometheus', 'loki', '40sotun', 'metrics', 'health'] },
  { tab: 'gateway', title: 'Gateway health', keywords: ['control plane', 'uptime', 'backup', 'database', 'memory', 'secrets'] },
  { tab: 'activity', title: 'Recent admin activity', keywords: ['audit', 'activity', 'who changed', 'history'] },
];

/** The fixed actions. `operatorOnly` ones are left out for a tenant's own admin key. */
const ACTIONS: Array<SearchEntry & { operatorOnly?: boolean }> = [
  {
    id: 'action:new-key',
    kind: 'action',
    title: 'New key',
    subtitle: 'Tenants and keys › Create an API key',
    keywords: ['create key', 'api key', 'add key', 'issue'],
    path: '/tenants?new=key',
    boost: 6,
    suggested: true,
  },
  {
    id: 'action:new-tenant',
    kind: 'action',
    title: 'New tenant',
    subtitle: 'Tenants and keys › Create a tenant',
    keywords: ['create tenant', 'add tenant', 'customer'],
    path: '/tenants?new=tenant',
    boost: 4,
    operatorOnly: true,
    suggested: true,
  },
  {
    id: 'action:add-model',
    kind: 'action',
    title: 'Add a model',
    subtitle: 'Models and GPUs › Register a model or route',
    keywords: ['new model', 'register', 'route', 'backend'],
    path: '/models-and-gpus?new=model',
    boost: 6,
    operatorOnly: true,
    suggested: true,
  },
  {
    id: 'action:reload-config',
    kind: 'action',
    title: 'Reload configuration',
    subtitle: 'Settings › Configuration › Reload config from disk',
    keywords: ['reload config', 'refresh config', 'appsettings', 'disk'],
    path: '/settings?sub=runtime',
    boost: 4,
    operatorOnly: true,
    suggested: true,
  },
  {
    id: 'action:raise-limit',
    kind: 'action',
    title: "Raise a tenant's limit",
    subtitle: 'Tenants and keys › Limits (type a tenant name to pick one)',
    keywords: ['rate limit', 'rpm', 'tpm', 'quota', 'increase', 'throttle'],
    path: '/tenants?tab=limits',
    boost: 4,
    suggested: true,
  },
  {
    id: 'action:search-logs',
    kind: 'action',
    title: 'Search logs',
    subtitle: 'Logs and errors',
    keywords: ['logs', 'errors', 'loki', 'history', 'request id'],
    path: '/logs',
    boost: 2,
    operatorOnly: true,
  },
];

/** Every entry this key may be offered, from what the stores hold now. */
export function buildSearchIndex(src: SearchSources): SearchEntry[] {
  const operator = !src.tenantAdmin;
  const out: SearchEntry[] = [];

  for (const section of visibleSections(src.tenantAdmin)) {
    for (const page of section.visible) {
      out.push({
        id: `page:${page.key}`,
        kind: 'page',
        title: page.label === section.label ? section.label : `${section.label} › ${page.label}`,
        keywords: [section.label, page.label, page.key],
        path: page.path,
      });
    }
  }
  if (operator) {
    for (const s of SETTINGS_SECTIONS) {
      out.push({
        id: `settings:${s.tab}`,
        kind: 'page',
        title: s.title,
        subtitle: 'Settings',
        keywords: s.keywords,
        path: `/settings?sub=${s.tab}`,
      });
    }
  }

  for (const a of ACTIONS) {
    if (a.operatorOnly && !operator) continue;
    const { operatorOnly: _drop, ...entry } = a;
    out.push(entry);
  }

  if (operator) {
    for (const t of src.tenants ?? []) {
      if (!t.id) continue;
      const name = t.name || t.slug;
      const path = `/tenants/${encodeURIComponent(t.id)}`;
      out.push({
        id: `tenant:${t.id}`,
        kind: 'tenant',
        title: name,
        subtitle: [t.slug !== name ? t.slug : '', t.planSlug ? `plan ${t.planSlug}` : '', t.costCenter ? `cost center ${t.costCenter}` : '']
          .filter(Boolean)
          .join(' · '),
        keywords: [t.slug, t.planSlug ?? '', t.costCenter ?? ''].filter(Boolean),
        path,
      });
      out.push({
        id: `limit:${t.id}`,
        kind: 'action',
        title: `Raise ${name}'s limit`,
        subtitle: 'Tenants and keys › Limits',
        keywords: [t.slug, 'limit', 'raise', 'rate limit'],
        path: `${path}${q({ tab: 'limits' })}`,
        // Below the tenant itself when only the name is typed.
        boost: -8,
      });
    }
  }

  for (const row of src.keys ?? []) {
    const id = str(row.id);
    if (!id) continue;
    const tenantId = str(row.tenantId);
    // The gateway already answers a tenant's key with its own keys; this is the console's own check.
    if (src.tenantAdmin && tenantId && src.ownTenantId && tenantId !== src.ownTenantId) continue;
    const prefix = str(row.keyPrefix);
    const label = str(row.label);
    const revoked = row.isRevoked === true || row.active === false;
    const archived = row.isArchived === true;
    const details = [
      label && prefix ? prefix : '',
      str(row.assignee),
      str(row.costCenter) ? `cost center ${str(row.costCenter)}` : '',
      operator ? str(row.tenantName || row.tenantSlug) : '',
      archived ? 'archived' : revoked ? 'inactive' : '',
    ].filter(Boolean);
    out.push({
      id: `key:${id}`,
      kind: 'key',
      title: label || prefix || id,
      subtitle: details.join(' · '),
      keywords: [prefix, str(row.assignee), str(row.costCenter), str(row.description), str(row.tenantSlug), str(row.tenantName)].filter(Boolean),
      path: operator && tenantId ? `/tenants/${encodeURIComponent(tenantId)}${q({ key: id })}` : `/tenants${q({ key: id })}`,
      boost: archived || revoked ? -5 : 0,
    });
  }

  if (operator) {
    for (const raw of src.models ?? []) {
      const m = ((raw.model as Record<string, unknown> | undefined) ?? raw) as Record<string, unknown>;
      const id = str(m.id);
      if (!id) continue;
      const aliases = Array.isArray(m.aliases) ? m.aliases.map(str) : [];
      const state = str(m.state ?? raw.state);
      out.push({
        id: `model:${id}`,
        kind: 'model',
        title: id,
        subtitle: [str(m.modelType), state && state !== 'serving' ? state : '', aliases.length ? `aka ${aliases.join(', ')}` : '']
          .filter(Boolean)
          .join(' · '),
        keywords: [...aliases, str(m.displayName), str(m.provider)].filter(Boolean),
        path: `/models-and-gpus${q({ model: id })}`,
      });
    }

    for (const p of src.providers ?? []) {
      if (!p.provider) continue;
      out.push({
        id: `provider:${p.provider}`,
        kind: 'provider',
        title: p.displayName || p.provider,
        subtitle: p.modelCount != null ? `${p.modelCount} model${p.modelCount === 1 ? '' : 's'}` : undefined,
        keywords: [p.provider],
        path: `/models-and-gpus${q({ tab: 'providers', provider: p.provider })}`,
      });
    }

    for (const h of src.gpuHosts ?? []) {
      for (const card of h.cards) {
        const served = card.servers.map((s) => s.servedName).filter(Boolean);
        out.push({
          id: `gpu:${h.host}:${card.index}`,
          kind: 'gpu',
          title: `${h.host} GPU ${card.index}`,
          subtitle: [card.name, served.length ? `serves ${served.join(', ')}` : 'idle'].filter(Boolean).join(' · '),
          keywords: [h.host, card.name, ...served],
          path: `/models-and-gpus${q({ tab: 'gpus' })}`,
        });
      }
    }
  }

  return out;
}

const REQUEST_ID_STRICT = [
  /^req_[0-9a-f]{32}$/i, // the gateway's own (RequestIdMiddleware)
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, // a GUID a caller sent
  /^[0-9a-f]{32}$/i, // a GUID without dashes, or a trace id
];

/**
 * How sure the text is a request ID: `strong` for the gateway's own shape or a GUID, `weak` for any
 * one word long enough with letters and digits (a caller may send its own `X-Request-Id`), else null.
 */
export function requestIdShape(text: string): 'strong' | 'weak' | null {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  if (REQUEST_ID_STRICT.some((re) => re.test(t))) return 'strong';
  if (t.length >= 16 && t.length <= 128 && /^[\w.:-]+$/.test(t) && /\d/.test(t) && /[a-z]/i.test(t)) return 'weak';
  return null;
}

/**
 * The address that opens one request's trace on the Logs and errors page (`trace=<id>` is what the
 * page reads; the old `#/logs` address leads to the in-memory tail and would drop the id).
 */
export function requestLogsPath(id: string): string {
  return `${LOGS_PAGE}${q({ source: 'everything', trace: id })}`;
}

function normalize(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
}

export function tokenize(query: string): string[] {
  return normalize(query).split(/\s+/).filter(Boolean);
}

/** Every character of `token` in `text`, in order (a loose match: "gpt4m" in "gpt-4o-mini"). */
function isSubsequence(token: string, text: string): boolean {
  let i = 0;
  for (let j = 0; j < text.length && i < token.length; j++) if (text[j] === token[i]) i++;
  return i === token.length;
}

/**
 * How well one typed word matches one field: the whole field 100, its start 80, the start of one of
 * its words 60, anywhere 40, its letters in order 15 (titles only, three letters or more), else 0.
 */
export function fieldScore(token: string, field: string, allowLoose = false): number {
  if (!token || !field) return 0;
  const f = normalize(field);
  if (f === token) return 100;
  if (f.startsWith(token)) return 80;
  const at = f.indexOf(token);
  if (at > 0) {
    // A word starts here when the character before is not a letter or digit ("gpt-4o", "bv analytics").
    const wordStart = /[^a-z0-9]/.test(f[at - 1]) || f.split(/[^a-z0-9]+/).some((w) => w.startsWith(token));
    return wordStart ? 60 : 40;
  }
  if (allowLoose && token.length >= 3 && isSubsequence(token, f)) return 15;
  return 0;
}

/** An entry's score for the query, or 0 when some word of the query matches nothing in it. */
export function scoreEntry(tokens: string[], entry: SearchEntry): number {
  if (tokens.length === 0) return 0;
  const others = [entry.subtitle ?? '', ...(entry.keywords ?? [])];
  let total = 0;
  for (const token of tokens) {
    let best = fieldScore(token, entry.title, true);
    for (const other of others) best = Math.max(best, Math.round(fieldScore(token, other) * 0.7));
    if (best === 0) return 0;
    total += best;
  }
  // The whole query as typed, at the start of the title, beats the same words spread over fields.
  const phrase = tokens.join(' ');
  if (tokens.length > 1 && normalize(entry.title).startsWith(phrase)) total += 30;
  return total + (entry.boost ?? 0);
}

const byRank = (a: SearchResult, b: SearchResult) =>
  b.score - a.score ||
  KIND_ORDER.indexOf(a.entry.kind) - KIND_ORDER.indexOf(b.entry.kind) ||
  a.entry.title.localeCompare(b.entry.title);

/**
 * The palette's list for a query: the best matches first, at most `limit`. An empty query lists the
 * suggested actions and the pages. Text shaped like a request ID offers a logs search for it (when
 * this key may open the logs), first when the shape is the gateway's own, last otherwise.
 */
export function searchIndex(
  index: SearchEntry[],
  query: string,
  opts: { limit?: number; canSearchLogs?: boolean } = {},
): SearchResult[] {
  const limit = opts.limit ?? 30;
  const tokens = tokenize(query);
  if (tokens.length === 0) {
    return index
      .filter((e) => e.suggested || e.kind === 'page')
      .map((entry) => ({ entry, score: entry.suggested ? 1 : 0 }))
      .sort(byRank)
      .slice(0, limit);
  }

  const results = index
    .map((entry) => ({ entry, score: scoreEntry(tokens, entry) }))
    .filter((r) => r.score > 0)
    .sort(byRank);

  const shape = opts.canSearchLogs ? requestIdShape(query) : null;
  if (shape) {
    const id = query.trim();
    const request: SearchResult = {
      entry: {
        id: `request:${id}`,
        kind: 'request',
        title: `Search logs for ${id}`,
        subtitle: 'Logs and errors › request ID',
        path: requestLogsPath(id),
      },
      score: shape === 'strong' ? Number.MAX_SAFE_INTEGER : 0,
    };
    if (shape === 'strong') return [request, ...results].slice(0, limit);
    return [...results.slice(0, limit - 1), request];
  }
  return results.slice(0, limit);
}

/** The next highlighted row after an arrow key, wrapping at both ends. */
export function moveActive(current: number, delta: number, count: number): number {
  if (count <= 0) return -1;
  if (current < 0) return delta > 0 ? 0 : count - 1;
  return (((current + delta) % count) + count) % count;
}

/** Whether a key press anywhere on the page opens the palette: Ctrl K / ⌘K, or `/` outside a text field. */
export function isPaletteShortcut(
  e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean },
  target: { tagName?: string; isContentEditable?: boolean } | null,
): boolean {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') return true;
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return false;
  const tag = (target?.tagName ?? '').toUpperCase();
  return !(tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable === true);
}
