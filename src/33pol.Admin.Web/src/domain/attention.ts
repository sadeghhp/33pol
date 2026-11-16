export interface AttentionLink {
  tab: string;
  params?: Record<string, string | undefined>;
}

export interface AttentionItem {
  id?: string;
  code?: string;
  modelId?: string;
  tenantId?: string;
  severity?: string;
  title?: string;
  message?: string;
  detail?: string;
  link?: AttentionLink;
}

export function attentionKey(item: AttentionItem): string {
  if (item.id) return item.id;
  return [item.code ?? item.severity ?? 'info', item.modelId ?? '', item.tenantId ?? ''].join('|');
}

export function attentionLinkPath(link: AttentionLink | undefined): string | null {
  if (!link?.tab) return null;
  const tabPaths: Record<string, string> = {
    dashboard: '/dashboard',
    usage: '/usage',
    routing: '/routing',
    keys: '/keys',
    tenants: '/tenants',
    ratelimits: '/ratelimits',
    logs: '/logs',
    errors: '/errors',
    settings: '/settings',
  };
  const base = tabPaths[link.tab];
  if (!base) return null;
  const params = link.params ?? {};
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v != null && v !== '') qs.set(k, v);
  }
  const q = qs.toString();
  return q ? `${base}?${q}` : base;
}

export function hasCriticalAttention(rows: readonly { severity?: string }[]): boolean {
  return rows.some((r) => r.severity === 'critical');
}

/* ------------------------------------------------------------------------------------------------
 * Home (console redesign, phase 6): "N things need you".
 *
 * The gateway's own list (`summary.attention`) is joined by two the console works out itself:
 * drift between 40sotun and the gateway's routing (domain/drift.ts) and paid providers whose
 * credit is under the warning level (domain/providers.ts). Every row carries one primary and one
 * secondary action. An action is data here; the page runs it (navigate, open a new tab, or stage a
 * change in the tray).
 * --------------------------------------------------------------------------------------------- */

export type AttentionAction =
  | { kind: 'go'; label: string; path: string }
  | { kind: 'external'; label: string; href: string }
  | { kind: 'stage-model-start'; label: string; modelId: string }
  | { kind: 'dismiss'; label: string };

export type AttentionSource = 'gateway' | 'drift' | 'balance';

export interface HomeAttentionRow extends AttentionItem {
  key: string;
  cls: string;
  source: AttentionSource;
  primary: AttentionAction;
  secondary: AttentionAction;
}

export const MODELS_PATH = '/models-and-gpus';
export const GPUS_PATH = '/models-and-gpus?tab=gpus';
export const PROVIDERS_PATH = '/models-and-gpus?tab=providers';
export const DEFAULT_SOTUN40_URL = '/admin/40sotun/#gpus';

export const modelPath = (id: string) => `${MODELS_PATH}?model=${encodeURIComponent(id)}`;
export const providerPath = (id: string) => `${PROVIDERS_PATH}&provider=${encodeURIComponent(id)}`;
export const tenantPath = (id: string) => `/tenants/${encodeURIComponent(id)}`;
export const keyPath = (tenantId: string, keyId: string) =>
  `${tenantPath(tenantId)}?key=${encodeURIComponent(keyId)}`;

const go = (label: string, path: string): AttentionAction => ({ kind: 'go', label, path });
const DISMISS: AttentionAction = { kind: 'dismiss', label: 'Dismiss' };

/**
 * The page a gateway item's link opens, on today's pages: the old Routing tab is Models and GPUs
 * (the model's drawer when the item names a model), the old Keys tab is Tenants and keys.
 */
export function homeLinkPath(item: AttentionItem): string | null {
  const link = item.link;
  if (!link?.tab) return null;
  const params = link.params ?? {};
  if (link.tab === 'routing') {
    const model = params.model || item.modelId;
    if (model) return modelPath(model);
    return params.sub === 'models' ? `${MODELS_PATH}?tab=models` : MODELS_PATH;
  }
  if (link.tab === 'keys' || link.tab === 'tenants') {
    const tenant = params.tenant || item.tenantId;
    return tenant ? tenantPath(tenant) : '/tenants';
  }
  return attentionLinkPath(link);
}

const PRIMARY_LABEL: Record<string, string> = {
  error_rate_high: 'Open errors',
  no_healthy_backends: 'Open models',
  backend_unhealthy: 'Open model',
  circuit_open: 'Open model',
  bulkhead_saturated: 'Open settings',
  usage_writer_backlog: 'Open settings',
  usage_events_dropped: 'Open settings',
  usage_parse_failures: 'Open logs',
  reconciliation_discrepancies: 'Open usage',
  reconciliation_stalled: 'Open settings',
  unpriced_models: 'Set prices',
  budget_exceeded: 'Open usage',
  budget_hard_stop: 'Open usage',
  budget_near_limit: 'Open usage',
  quota_near_limit: 'Open usage',
};

/** The two actions of an item from the gateway's own list. */
export function gatewayActions(item: AttentionItem): { primary: AttentionAction; secondary: AttentionAction } {
  const path = homeLinkPath(item);
  const code = item.code ?? '';
  const primary = path ? go(PRIMARY_LABEL[code] ?? 'Open', path) : DISMISS;
  let secondary: AttentionAction = DISMISS;
  switch (code) {
    case 'backend_unhealthy':
    case 'circuit_open':
    case 'bulkhead_saturated':
      if (item.modelId) {
        secondary = go('Errors for this model', `/errors?model=${encodeURIComponent(item.modelId)}`);
      }
      break;
    case 'no_healthy_backends':
      secondary = go('Open GPUs', GPUS_PATH);
      break;
    case 'error_rate_high':
      secondary = go('Open logs', '/logs');
      break;
    case 'unpriced_models':
      secondary = go('Usage and cost', '/usage');
      break;
    case 'reconciliation_discrepancies':
      secondary = go('Open providers', PROVIDERS_PATH);
      break;
    case 'budget_exceeded':
    case 'budget_hard_stop':
    case 'budget_near_limit':
    case 'quota_near_limit':
      if (item.tenantId) secondary = go('Open tenant', tenantPath(item.tenantId));
      break;
    default:
      break;
  }
  if (primary.kind === 'dismiss' && secondary.kind === 'dismiss') {
    // Nothing to open: Dismiss leads, and the errors page is the place to look further.
    return { primary: DISMISS, secondary: go('Open errors', '/errors') };
  }
  return { primary, secondary };
}

/** The drift fields this list reads (domain/drift.ts DriftReport), kept narrow for tests. */
export interface DriftLike {
  rows: Array<{
    model: string;
    gatewayModels: string[];
    status: string;
    summary: string;
    issues: Array<{ kind: string; host: string | null; message: string }>;
  }>;
  unreadable: Array<{ name: string }>;
  unansweredHosts: string[];
}

/** Drift that needs a person, as attention items. `routes-elsewhere` is information, not drift. */
export function driftAttention(
  report: DriftLike | null | undefined,
  sotun40Url = DEFAULT_SOTUN40_URL,
): HomeAttentionRow[] {
  if (!report) return [];
  const out: HomeAttentionRow[] = [];
  for (const row of report.rows ?? []) {
    if (row.status !== 'drift') continue;
    const issues = (row.issues ?? []).filter((i) => i.kind !== 'routes-elsewhere' && i.kind !== 'host-unanswered');
    if (!issues.length) continue;
    const gm = row.gatewayModels?.[0];
    const critical = issues.some((i) => i.kind === 'routes-to-nothing');
    const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : '';
    const primary = gm ? go('Open model', modelPath(gm)) : go('Open GPUs', GPUS_PATH);
    let secondary: AttentionAction;
    if (gm && issues.some((i) => i.kind === 'route-stopped')) {
      secondary = { kind: 'stage-model-start', label: 'Stage start', modelId: gm };
    } else if (gm) {
      secondary = go('Open GPUs', GPUS_PATH);
    } else {
      secondary = { kind: 'external', label: 'Open 40sotun', href: sotun40Url };
    }
    const severity = critical ? 'critical' : 'warning';
    out.push({
      id: `drift:${row.model}`,
      key: `drift:${row.model}`,
      code: 'gpu_drift',
      modelId: gm,
      severity,
      title: `${row.model}: GPUs and routing disagree`,
      message: `${row.summary}. ${issues[0].message}${more}`,
      cls: `attention-item is-${severity}`,
      source: 'drift',
      primary,
      secondary,
    });
  }
  for (const host of report.unansweredHosts ?? []) {
    out.push({
      id: `drift-host:${host}`,
      key: `drift-host:${host}`,
      code: 'gpu_host_unanswered',
      severity: 'warning',
      title: `${host} did not answer 40sotun`,
      message: 'What it runs is unknown, so drift for its models cannot be judged.',
      cls: 'attention-item is-warning',
      source: 'drift',
      primary: go('Open GPUs', GPUS_PATH),
      secondary: { kind: 'external', label: 'Open 40sotun', href: sotun40Url },
    });
  }
  const unreadable = report.unreadable ?? [];
  if (unreadable.length) {
    out.push({
      id: 'drift-unreadable',
      key: 'drift-unreadable',
      code: 'gpu_inventory_unreadable',
      severity: 'warning',
      title:
        unreadable.length === 1
          ? 'One inventory file could not be read'
          : `${unreadable.length} inventory files could not be read`,
      message: `${unreadable.map((u) => u.name).join(', ')}: what should run there is unknown.`,
      cls: 'attention-item is-warning',
      source: 'drift',
      primary: { kind: 'external', label: 'Open 40sotun', href: sotun40Url },
      secondary: go('Open GPUs', GPUS_PATH),
    });
  }
  return out;
}

/** The provider fields this list reads (domain/providers.ts ProviderOverview). */
export interface BalanceLike {
  provider: string;
  displayName: string;
  lowBalanceUsd: number | null;
  openTenantCount?: number;
  balance: { remaining: number | null; currency?: string } | null;
}

function money(n: number, currency = 'USD'): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD' }).format(n);
  } catch {
    return `$${n.toFixed(2)}`;
  }
}

/** Paid providers whose remaining credit is under the level the operator asked to be warned at. */
export function lowBalanceAttention(providers: readonly BalanceLike[] | null | undefined): HomeAttentionRow[] {
  if (!providers) return [];
  return providers
    .filter((p) => p.balance?.remaining != null && p.lowBalanceUsd != null && p.balance.remaining < p.lowBalanceUsd)
    .map((p) => {
      const remaining = p.balance!.remaining!;
      const severity = remaining <= 0 ? 'critical' : 'warning';
      const n = p.openTenantCount ?? 0;
      const tenants = n ? ` ${n} tenant${n === 1 ? ' is' : 's are'} open for it.` : '';
      return {
        id: `low-balance:${p.provider}`,
        key: `low-balance:${p.provider}`,
        code: 'provider_low_balance',
        severity,
        title: remaining <= 0 ? `${p.displayName} has no credit left` : `${p.displayName} credit is low`,
        message:
          `${money(remaining, p.balance?.currency)} left; the warning level is ` +
          `${money(p.lowBalanceUsd!, p.balance?.currency)}.${tenants}`,
        cls: `attention-item is-${severity}`,
        source: 'balance' as const,
        primary: go('Open provider', providerPath(p.provider)),
        secondary: go('Usage and cost', '/usage'),
      };
    });
}

/** The fields of `summary.backends` (BackendOverview) this list reads. */
export interface BackendLike {
  modelId?: string;
  backend?: string;
  url?: string;
  state?: string | null;
  isHealthy?: boolean;
  error?: string | null;
  lastCheckedUtc?: string | null;
}

/** Whether an error already names the backend's host and port ("Connection refused (gpu1:8011)"). */
function mentionsHost(error: string, url: string): boolean {
  try {
    return error.includes(new URL(url).host);
  } catch {
    return error.includes(url);
  }
}

/**
 * A serving model whose probe failed, as soon as Models shows it Unhealthy. The gateway lists the
 * same condition only after it has held for two minutes (`BackendUnhealthyForSeconds`), so a model
 * that just went down would otherwise read as fine on Home. The key is the gateway item's own
 * (`backend_unhealthy|<model>|`), so when the gateway's item arrives it takes this row's place and a
 * dismissal carries over. One row per model; a stopped backend is the operator's choice, not trouble.
 */
export function backendAttention(backends: unknown): HomeAttentionRow[] {
  if (!Array.isArray(backends)) return [];
  const byModel = new Map<string, BackendLike[]>();
  for (const raw of backends) {
    const b = raw as BackendLike | null;
    if (!b?.modelId || b.isHealthy !== false) continue;
    if ((b.state ?? 'serving').toLowerCase() === 'stopped') continue;
    // No probe yet and a backend to probe: nothing is known. A serving model with no backend at
    // all (empty url) is down for certain.
    if (!b.lastCheckedUtc && b.url) continue;
    const list = byModel.get(b.modelId) ?? [];
    list.push(b);
    byModel.set(b.modelId, list);
  }
  const out: HomeAttentionRow[] = [];
  for (const [modelId, down] of byModel) {
    const item: AttentionItem = { code: 'backend_unhealthy', modelId };
    const first = down[0];
    const where = down.length === 1
      ? first.backend ? `${modelId}/${first.backend}` : modelId
      : `${modelId} (${down.length} backends)`;
    const detail = first.error
      ? first.url && !mentionsHost(first.error, first.url) ? `${first.error} (${first.url})` : first.error
      : first.url ? `Last probe of ${first.url} failed.` : 'No backend to probe.';
    out.push({
      ...item,
      severity: 'warning',
      title: `${where} is unhealthy`,
      detail,
      key: attentionKey(item),
      cls: 'attention-item is-warning',
      source: 'gateway',
      ...gatewayActions({ ...item, link: { tab: 'routing', params: { model: modelId } } }),
    });
  }
  return out;
}

const SEVERITY_ORDER: Record<string, number> = { critical: 0, warning: 1, warn: 1 };

/**
 * Home's list: the gateway's items, then models down that the gateway has not listed yet, then
 * drift, then low credit, critical first (stable within a
 * severity). Dismissed rows are left out, except on the wallboard, which has no Dismiss.
 */
export function homeAttention(input: {
  items: unknown;
  /** `summary.backends`, for a model that went down before the gateway's own item fires. */
  backends?: unknown;
  drift?: DriftLike | null;
  providers?: readonly BalanceLike[] | null;
  dismissed: readonly string[];
  wallboard: boolean;
  sotun40Url?: string;
}): HomeAttentionRow[] {
  const gateway: HomeAttentionRow[] = (Array.isArray(input.items) ? input.items : []).map((raw) => {
    const item = raw as AttentionItem;
    return {
      ...item,
      key: attentionKey(item),
      cls: `attention-item is-${item.severity ?? 'info'}`,
      source: 'gateway' as const,
      ...gatewayActions(item),
    };
  });
  const seen = new Set<string>();
  return [
    ...gateway,
    ...backendAttention(input.backends),
    ...driftAttention(input.drift, input.sotun40Url),
    ...lowBalanceAttention(input.providers),
  ]
    .filter((row) => {
      if (seen.has(row.key)) return false;
      seen.add(row.key);
      return input.wallboard || !input.dismissed.includes(row.key);
    })
    .map((row, i) => ({ row, i }))
    .sort(
      (a, b) =>
        (SEVERITY_ORDER[a.row.severity ?? ''] ?? 2) - (SEVERITY_ORDER[b.row.severity ?? ''] ?? 2) || a.i - b.i,
    )
    .map(({ row }) => row);
}

/** "3 things need you", "1 thing needs you", "Nothing needs you". */
export function attentionHeadline(count: number): string {
  if (count <= 0) return 'Nothing needs you';
  return count === 1 ? '1 thing needs you' : `${count} things need you`;
}
