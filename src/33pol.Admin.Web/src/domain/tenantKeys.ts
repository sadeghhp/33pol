/**
 * The Tenants and keys page (console redesign, phase 2): the pure parts. Which keys a tenant's
 * table shows, what a key's models column says, and the plain sentence each staged key edit
 * carries into the change tray.
 */
import { cellFor, type AccessReason, type MatrixCell, type TenantMatrix } from './accessMatrix';
import { parseKeyCap, providerPattern, type ProviderAccessItem } from './keyGrants';

export type KeyStatus = 'active' | 'revoked' | 'archived';

export function keyStatusOf(row: Record<string, unknown>): KeyStatus {
  if (row.isArchived === true) return 'archived';
  if (row.isRevoked === true) return 'revoked';
  return 'active';
}

export function keyDisplayName(row: Record<string, unknown>): string {
  return String(row.label || row.keyPrefix || row.id || '');
}

/** The part of a key's prefix that tells it apart: `sk-33pol-b25b7f1d02c` reads `b25b7f1d`. */
export function shortKeyPrefix(prefix: unknown): string {
  return String(prefix ?? '').replace(/^sk-33pol-/, '').replace(/^sk-/, '').slice(0, 8);
}

export interface KeyPickerOption {
  value: string;
  label: string;
}

/**
 * A key picker's options: name · tenant · prefix, active keys first and then by name, revoked ones
 * at the end and marked. Three keys all labelled "Funds · funds" (and two "SRE · sre") could not be
 * told apart; the prefix is what the Keys table shows beside the name too. Archived keys are left
 * out unless `includeArchived`.
 */
export function keyPickerOptions(
  rows: readonly Record<string, unknown>[],
  opts: { withTenant?: boolean; includeArchived?: boolean } = {},
): KeyPickerOption[] {
  const withTenant = opts.withTenant ?? true;
  return rows
    .filter((r) => opts.includeArchived || keyStatusOf(r) !== 'archived')
    .map((r) => {
      const status = keyStatusOf(r);
      const tenant = withTenant ? String(r.tenantSlug || r.tenantName || '') : '';
      const prefix = r.label ? shortKeyPrefix(r.keyPrefix) : '';
      const parts = [keyDisplayName(r), tenant, prefix].filter(Boolean);
      return {
        value: String(r.id ?? ''),
        label: `${parts.join(' · ')}${status !== 'active' ? ` (${status})` : ''}`,
        rank: status === 'active' ? 0 : 1,
      };
    })
    .sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label))
    .map(({ value, label }) => ({ value, label }));
}

export type KeyTableFilter = 'active' | 'revoked' | 'archived' | 'all';

/**
 * The keys a tenant's table lists: by status, then a text search over label, prefix, assignee,
 * cost center and role. Active keys first, then by name, so the order does not jump on refresh.
 */
export function filterTenantKeys(
  rows: readonly Record<string, unknown>[],
  status: KeyTableFilter,
  query: string,
): Record<string, unknown>[] {
  const q = query.trim().toLowerCase();
  return rows
    .filter((row) => status === 'all' || keyStatusOf(row) === status)
    .filter(
      (row) =>
        !q ||
        [row.label, row.keyPrefix, row.assignee, row.costCenter, row.role, row.description]
          .map((v) => String(v ?? ''))
          .join(' ')
          .toLowerCase()
          .includes(q),
    )
    .sort(
      (a, b) =>
        Number(keyStatusOf(b) === 'active') - Number(keyStatusOf(a) === 'active') ||
        keyDisplayName(a).localeCompare(keyDisplayName(b)),
    );
}

/** A tenant's keys added up for the month so far. */
export function monthToDate(rows: readonly Record<string, unknown>[]): { requests: number; cost: number } {
  let requests = 0;
  let cost = 0;
  for (const row of rows) {
    requests += Number(row.mtdRequests ?? 0) || 0;
    cost += Number(row.mtdCost ?? 0) || 0;
  }
  return { requests, cost };
}

/** How full the shared limit's rate ran in its busiest minute, 0..100; null without a rate. */
export function useShare(peakInOneMinute: number | null | undefined, rpm: number | null | undefined): number | null {
  if (!rpm || rpm <= 0 || peakInOneMinute == null) return null;
  return Math.max(0, Math.min(100, Math.round((peakInOneMinute / rpm) * 100)));
}

export interface TenantListItem {
  id: string;
  slug: string;
  name: string;
  planSlug: string;
  costCenter: string;
  isActive: boolean;
  isOperatorTenant: boolean;
}

/** The tenant list on the left: searched by name, slug, plan and cost center; the operator tenant first, then by name. */
export function tenantListRows<T extends TenantListItem>(tenants: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  return tenants
    .filter((t) => !q || [t.name, t.slug, t.planSlug, t.costCenter].join(' ').toLowerCase().includes(q))
    .sort(
      (a, b) =>
        Number(b.isOperatorTenant) - Number(a.isOperatorTenant) ||
        Number(b.isActive) - Number(a.isActive) ||
        (a.name || a.slug).localeCompare(b.name || b.slug),
    );
}

/** What the keys table says about a key's models, from the tenant's access grid. */
export function modelsSummary(
  matrix: TenantMatrix | null | undefined,
  keyId: string,
): { text: string; title: string; allowed: number; total: number } | null {
  if (!matrix || matrix.error) return null;
  const key = matrix.keys.find((k) => k.id.toLowerCase() === keyId.toLowerCase());
  if (!key) return null;
  const allowed = matrix.models.filter((m) => cellFor(matrix, key, m.id)?.allowed).map((m) => m.id);
  const total = matrix.models.length;
  const text =
    total === 0 ? 'no models registered' : allowed.length === 0 ? 'none' : allowed.length === total ? `all ${total}` : `${allowed.length} of ${total}`;
  return { text, title: allowed.join(', '), allowed: allowed.length, total };
}

// --- The key drawer -------------------------------------------------------------------------

/** The part of the drawer a refused grid cell opens at: the check that refused it. */
export type DrawerFocus = 'providers' | 'models' | 'tenant-providers' | 'tenant-models' | 'routing' | null;

export function focusForReason(reason: AccessReason | null | undefined): DrawerFocus {
  switch (reason) {
    case 'provider_closed_for_key':
      return 'providers';
    case 'model_not_on_key_list':
      return 'models';
    case 'provider_closed_for_tenant':
      return 'tenant-providers';
    case 'model_not_on_tenant_list':
      return 'tenant-models';
    case 'model_stopped':
      return 'routing';
    default:
      return null;
  }
}

export function focusForCell(cell: MatrixCell | null | undefined): DrawerFocus {
  return cell && !cell.allowed ? focusForReason(cell.reason) : null;
}

export interface KeyMeta {
  label: string;
  assignee: string;
  costCenter: string;
  description: string;
}

export const META_FIELDS: Array<{ field: keyof KeyMeta; name: string }> = [
  { field: 'label', name: 'Label' },
  { field: 'assignee', name: 'Assignee' },
  { field: 'costCenter', name: 'Cost center' },
  { field: 'description', name: 'Description' },
];

export function metaFromRow(row: Record<string, unknown> | null | undefined): KeyMeta {
  const s = (v: unknown) => (v == null ? '' : String(v));
  return { label: s(row?.label), assignee: s(row?.assignee), costCenter: s(row?.costCenter), description: s(row?.description) };
}

const shown = (v: string) => (v.trim() ? `“${v.trim()}”` : 'empty');

/** One line per field that changed, e.g. `Label: “bot” → “bv-analytics”`. */
export function metaChanges(before: KeyMeta, after: KeyMeta): string[] {
  return META_FIELDS.filter(({ field }) => before[field].trim() !== after[field].trim()).map(
    ({ field, name }) => `${name}: ${shown(before[field])} → ${shown(after[field])}`,
  );
}

/** The tray's sentence for a metadata edit. */
export function metaEffect(keyName: string, before: KeyMeta, after: KeyMeta): string {
  const parts: string[] = [];
  if (before.label.trim() !== after.label.trim()) {
    parts.push(after.label.trim() ? `is listed as “${after.label.trim()}”` : 'is listed by its prefix');
  }
  if (before.assignee.trim() !== after.assignee.trim()) {
    parts.push(after.assignee.trim() ? `belongs to ${after.assignee.trim()}` : 'has no assignee');
  }
  if (before.costCenter.trim() !== after.costCenter.trim()) {
    parts.push(
      after.costCenter.trim()
        ? `bills new requests to cost center ${after.costCenter.trim()}`
        : "bills new requests to its tenant's cost center",
    );
  }
  if (before.description.trim() !== after.description.trim()) parts.push('carries the new description');
  if (!parts.length) return `Nothing changes for ${keyName}.`;
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return `After saving, ${keyName} ${list}. Callers are not affected.`;
}

/** A key's model access as the editor holds it. */
export interface GrantsDraft {
  selected: string[];
  patterns: string[];
  denied: string[];
  /** provider → open, for the paid providers. */
  providerOpen: Record<string, boolean>;
  /** provider → the cap as typed; blank is no cap of the key's own. */
  providerCap: Record<string, string>;
}

const sorted = (list: readonly string[]) => [...list].map((s) => s.toLowerCase()).sort();

/** Two drafts with the same text are the same access: order and case of ids do not matter. */
export function canonicalGrants(draft: GrantsDraft): string {
  const caps = Object.fromEntries(
    Object.entries(draft.providerCap)
      .map(([p, v]) => [p, v.trim()] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  const open = Object.fromEntries(Object.entries(draft.providerOpen).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify({ s: sorted(draft.selected), p: sorted(draft.patterns), d: sorted(draft.denied), open, caps });
}

const capText = (text: string) => {
  const t = text.trim();
  return t ? `$${Number(t).toFixed(2)}` : 'no cap of its own';
};

/** What a staged access edit changes, one line each, for the tray's details. */
export function grantsChangeLines(
  before: GrantsDraft,
  after: GrantsDraft,
  providers: readonly Pick<ProviderAccessItem, 'provider' | 'displayName'>[] | null,
): string[] {
  const lines: string[] = [];
  const name = (provider: string) => providers?.find((p) => p.provider === provider)?.displayName ?? provider;
  for (const p of providers ?? []) {
    const was = before.providerOpen[p.provider] ?? false;
    const now = after.providerOpen[p.provider] ?? false;
    if (was !== now) lines.push(`${now ? 'Opens' : 'Closes'} ${p.displayName} for the key`);
    const capBefore = (before.providerCap[p.provider] ?? '').trim();
    const capAfter = (after.providerCap[p.provider] ?? '').trim();
    if (now && capBefore !== capAfter) lines.push(`${p.displayName} monthly cap: ${capText(capBefore)} → ${capText(capAfter)}`);
  }
  const diff = (a: readonly string[], b: readonly string[]) => {
    const bs = new Set(b.map((x) => x.toLowerCase()));
    return a.filter((x) => !bs.has(x.toLowerCase()));
  };
  const entry = (pattern: string) => {
    const provider = providers?.find((p) => providerPattern(p.provider) === pattern.toLowerCase());
    return provider ? `every ${name(provider.provider)} model` : `models starting with ${pattern.replace(/\*$/, '')}`;
  };
  for (const id of diff(after.selected, before.selected)) lines.push(`Adds ${id}`);
  for (const id of diff(before.selected, after.selected)) lines.push(`Removes ${id}`);
  for (const p of diff(after.patterns, before.patterns)) lines.push(`Adds ${entry(p)}`);
  for (const p of diff(before.patterns, after.patterns)) lines.push(`Removes ${entry(p)}`);
  for (const id of diff(after.denied, before.denied)) lines.push(`Holds back ${id}`);
  for (const id of diff(before.denied, after.denied)) lines.push(`Stops holding back ${id}`);
  return lines;
}

/** The first cap that the gateway would refuse, as a sentence; empty when every cap is fine. */
export function grantsCapError(draft: GrantsDraft, providers: readonly ProviderAccessItem[] | null): string {
  for (const p of providers ?? []) {
    if (!(draft.providerOpen[p.provider] ?? false)) continue;
    const { error } = parseKeyCap(draft.providerCap[p.provider] ?? '', p.tenantMonthlyCapUsd);
    if (error) return `${p.displayName}: ${error}`;
  }
  return '';
}
