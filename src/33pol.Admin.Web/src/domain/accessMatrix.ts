/**
 * The Access page: every key of every tenant against every model, as the gateway would answer
 * each pair now. The gateway decides every cell (GET /admin/api/access/matrix); this module only
 * shapes, filters and explains its answers.
 */

export type AccessReason =
  | 'provider_closed_for_tenant'
  | 'provider_closed_for_key'
  | 'model_not_on_tenant_list'
  | 'model_not_on_key_list'
  | 'model_stopped';

export interface MatrixModel {
  id: string;
  provider: string;
  providerDisplayName: string;
  paid: boolean;
  serving: boolean;
}

export interface MatrixCell {
  allowed: boolean;
  reason: AccessReason | null;
  rule: string | null;
}

export interface MatrixKey {
  id: string;
  keyPrefix: string;
  label: string;
  assignee: string;
  /** active, revoked or expired. */
  status: string;
  cells: MatrixCell[];
}

export interface TenantMatrix {
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  models: MatrixModel[];
  keys: MatrixKey[];
  tenantRestricted: boolean;
  tenantOpenProviders: string[];
  /** Set when this tenant's grid could not be read; the others still show. */
  error?: string;
}

const REASONS: readonly AccessReason[] = [
  'provider_closed_for_tenant',
  'provider_closed_for_key',
  'model_not_on_tenant_list',
  'model_not_on_key_list',
  'model_stopped',
];

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** One tenant's answer from the gateway, made safe to render. Cells are matched to the model columns by position. */
export function normalizeTenantMatrix(
  data: unknown,
  tenant: { id: string; name: string; slug: string },
): TenantMatrix {
  const body = (data ?? {}) as Record<string, unknown>;
  const models: MatrixModel[] = (Array.isArray(body.models) ? body.models : [])
    .map((raw) => {
      const m = (raw ?? {}) as Record<string, unknown>;
      const provider = str(m.provider) || 'self-hosted';
      return {
        id: str(m.id),
        provider,
        providerDisplayName: str(m.providerDisplayName) || provider,
        paid: m.paid === true,
        serving: m.serving !== false,
      };
    })
    .filter((m) => m.id);
  const keys: MatrixKey[] = (Array.isArray(body.keys) ? body.keys : []).map((raw) => {
    const k = (raw ?? {}) as Record<string, unknown>;
    const cells = Array.isArray(k.cells) ? k.cells : [];
    return {
      id: str(k.id),
      keyPrefix: str(k.keyPrefix),
      label: str(k.label),
      assignee: str(k.assignee),
      status: str(k.status) || 'active',
      cells: models.map((_, i) => {
        const c = (cells[i] ?? {}) as Record<string, unknown>;
        const reason = REASONS.includes(c.reason as AccessReason) ? (c.reason as AccessReason) : null;
        // A cell the gateway did not send is refused: never show access that was not confirmed.
        const allowed = c.allowed === true;
        return { allowed, reason: allowed ? null : reason, rule: str(c.rule) || null };
      }),
    };
  });
  return {
    tenantId: tenant.id,
    tenantName: tenant.name,
    tenantSlug: tenant.slug,
    models,
    keys,
    tenantRestricted: body.tenantRestricted === true,
    tenantOpenProviders: (Array.isArray(body.tenantOpenProviders) ? body.tenantOpenProviders : []).map(str).filter(Boolean),
  };
}

/** The single letter a refused cell shows, with the legend's words for it. */
export const REASON_MARK: Record<AccessReason, { mark: string; label: string }> = {
  provider_closed_for_tenant: { mark: 'P', label: 'Provider closed' },
  provider_closed_for_key: { mark: 'P', label: 'Provider closed' },
  model_not_on_tenant_list: { mark: 'T', label: "Not on the tenant's list" },
  model_not_on_key_list: { mark: 'K', label: "Not on the key's list" },
  model_stopped: { mark: 'S', label: 'Model stopped' },
};

export function cellMark(cell: MatrixCell): string {
  if (cell.allowed) return '✓';
  return cell.reason ? REASON_MARK[cell.reason].mark : '✕';
}

export function keyName(key: MatrixKey): string {
  return key.label || key.keyPrefix || key.id;
}

/**
 * Every model any tenant's grid holds, once, in id order. The registry is gateway-wide, so the
 * columns normally agree; the union only matters while a model is being added or removed.
 */
export function unionModels(tenants: TenantMatrix[]): MatrixModel[] {
  const seen = new Map<string, MatrixModel>();
  for (const t of tenants) {
    for (const m of t.models) {
      if (!seen.has(m.id.toLowerCase())) seen.set(m.id.toLowerCase(), m);
    }
  }
  return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** The cell for one key and one model, by id; null when this tenant's grid has no such column. */
export function cellFor(tenant: TenantMatrix, key: MatrixKey, modelId: string): MatrixCell | null {
  const i = tenant.models.findIndex((m) => m.id.toLowerCase() === modelId.toLowerCase());
  return i < 0 ? null : (key.cells[i] ?? null);
}

export type Outcome = '' | 'allowed' | 'refused';

export interface MatrixFilter {
  query: string;
  provider: string;
  outcome: Outcome;
  showInactive: boolean;
}

export const EMPTY_FILTER: MatrixFilter = { query: '', provider: '', outcome: '', showInactive: false };

export interface MatrixView {
  models: MatrixModel[];
  tenants: Array<{ tenant: TenantMatrix; keys: MatrixKey[] }>;
}

const matchesCell = (cell: MatrixCell | null, outcome: Outcome) =>
  !!cell && (outcome === '' || (outcome === 'allowed') === cell.allowed);

/**
 * What the grid shows. A query that names a model narrows the columns to the matching models and
 * keeps every key; otherwise it narrows the rows to matching tenants and keys. An outcome filter
 * keeps only the keys with at least one cell of that outcome in the columns shown.
 */
export function filterMatrix(tenants: TenantMatrix[], filter: MatrixFilter): MatrixView {
  const q = filter.query.trim().toLowerCase();
  let models = unionModels(tenants).filter((m) => !filter.provider || m.provider === filter.provider);
  const modelHits = q ? models.filter((m) => m.id.toLowerCase().includes(q)) : [];
  if (modelHits.length) models = modelHits;
  const rowQuery = modelHits.length ? '' : q;

  const out: MatrixView['tenants'] = [];
  for (const tenant of tenants) {
    const tenantHit =
      !rowQuery || tenant.tenantName.toLowerCase().includes(rowQuery) || tenant.tenantSlug.toLowerCase().includes(rowQuery);
    const keys = tenant.keys.filter((key) => {
      if (!filter.showInactive && key.status !== 'active') return false;
      if (!tenantHit) {
        const text = `${key.label} ${key.keyPrefix} ${key.assignee}`.toLowerCase();
        if (!text.includes(rowQuery)) return false;
      }
      if (filter.outcome) return models.some((m) => matchesCell(cellFor(tenant, key, m.id), filter.outcome));
      return true;
    });
    // A tenant that failed to load stays on screen so its error is seen.
    if (keys.length || tenant.error || (tenantHit && !filter.outcome && rowQuery)) out.push({ tenant, keys });
  }
  return { models, tenants: out };
}

/** Whether a cell is drawn under the outcome filter; a hidden cell leaves its place empty. */
export function cellVisible(cell: MatrixCell | null, outcome: Outcome): boolean {
  return matchesCell(cell, outcome);
}

/** How many of the tenant's shown keys may call the model. */
export function allowedCount(tenant: TenantMatrix, keys: MatrixKey[], modelId: string): number {
  return keys.filter((k) => cellFor(tenant, k, modelId)?.allowed).length;
}

export type StepState = 'pass' | 'fail' | 'skipped';

export interface DecisionStep {
  label: string;
  state: StepState;
}

/**
 * The checks the gateway ran for one cell, in its order, and where it stopped. The provider
 * switches exist only for a paid model, and checks after a refusal were never reached.
 */
export function explainCell(cell: MatrixCell, model: MatrixModel, tenant: TenantMatrix): DecisionStep[] {
  const steps: Array<{ label: string; reason: AccessReason }> = [];
  if (model.paid) {
    steps.push({ label: `${model.providerDisplayName} is open for the tenant`, reason: 'provider_closed_for_tenant' });
    steps.push({ label: `${model.providerDisplayName} is open for the key`, reason: 'provider_closed_for_key' });
  }
  steps.push({
    label: tenant.tenantRestricted ? "On the tenant's model list" : 'The tenant has no model list of its own',
    reason: 'model_not_on_tenant_list',
  });
  steps.push({ label: "On the key's model list", reason: 'model_not_on_key_list' });
  steps.push({ label: 'The model is serving', reason: 'model_stopped' });

  let stopped = false;
  return steps.map((s) => {
    if (stopped) return { label: s.label, state: 'skipped' as const };
    if (!cell.allowed && cell.reason === s.reason) {
      stopped = true;
      return { label: s.label, state: 'fail' as const };
    }
    return { label: s.label, state: 'pass' as const };
  });
}

/** Where a refused cell is fixed: who can change it, and on which screen. */
export type FixTarget = 'tenant-provider' | 'key' | 'tenant-models' | 'routing';

export function fixFor(cell: MatrixCell): FixTarget | null {
  switch (cell.reason) {
    case 'provider_closed_for_tenant':
      return 'tenant-provider';
    case 'provider_closed_for_key':
    case 'model_not_on_key_list':
      return 'key';
    case 'model_not_on_tenant_list':
      return 'tenant-models';
    case 'model_stopped':
      return 'routing';
    default:
      return null;
  }
}

/** The filter, read from and written to the page's address so a view can be shared. */
export function filterFromParams(params: Record<string, string | string[] | undefined>): MatrixFilter {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? (v[0] ?? '') : (v ?? ''));
  const only = one(params.only);
  return {
    query: one(params.q),
    provider: one(params.provider),
    outcome: only === 'allowed' || only === 'refused' ? only : '',
    showInactive: one(params.inactive) === '1',
  };
}

export function filterToParams(filter: MatrixFilter): Record<string, string | undefined> {
  return {
    q: filter.query.trim() || undefined,
    provider: filter.provider || undefined,
    only: filter.outcome || undefined,
    inactive: filter.showInactive ? '1' : undefined,
  };
}
