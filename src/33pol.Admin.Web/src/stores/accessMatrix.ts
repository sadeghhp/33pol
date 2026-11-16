import { createSignal } from 'solid-js';
import { normalizeTenantMatrix, type TenantMatrix } from '../domain/accessMatrix';
import { apiClient, handleApiError } from './auth';
import { tenantHeaders } from './keys';
import { isTenantAdmin, useSession } from './session';
import { loadTenants, useTenantsStore } from './tenants';

export const MATRIX_URL = '/admin/api/access/matrix';

const [tenants, setTenants] = createSignal<TenantMatrix[]>([]);
const [loading, setLoading] = createSignal(false);
const [loaded, setLoaded] = createSignal(false);
// Set when the list of tenants itself could not be read, so there is no grid to draw.
const [loadError, setLoadError] = createSignal('');
let loadSeq = 0;

export function useAccessMatrixStore() {
  return { tenants, loading, loaded, loadError };
}

async function fetchTenant(t: { id: string; name: string; slug: string }, headers: Record<string, string>): Promise<TenantMatrix> {
  try {
    const data = await apiClient.apiJson<unknown>(MATRIX_URL, { headers });
    return normalizeTenantMatrix(data, t);
  } catch (e) {
    const err = e as { global?: boolean; message?: string };
    if (err.global) handleApiError(e);
    return { ...normalizeTenantMatrix(null, t), error: err.message || 'Could not load this tenant.' };
  }
}

/**
 * Loads the grid. An operator gets one request per tenant, each naming the tenant in the header,
 * as the API keys page does; a tenant's own admin gets its own tenant only.
 */
export async function loadAccessMatrix(): Promise<void> {
  const seq = ++loadSeq;
  setLoading(true);
  try {
    let next: TenantMatrix[];
    if (isTenantAdmin()) {
      const s = useSession()();
      next = [await fetchTenant({ id: s?.tenantId ?? '', name: s?.tenantName ?? '', slug: s?.tenantSlug ?? '' }, {})];
    } else {
      await loadTenants({ force: true });
      const tenantError = useTenantsStore().loadError();
      if (tenantError) {
        if (seq === loadSeq) setLoadError(tenantError);
        return;
      }
      const list = useTenantsStore().tenants().filter((t) => t.isActive);
      next = await Promise.all(
        list.map((t) => fetchTenant({ id: t.id, name: t.name || t.slug, slug: t.slug }, tenantHeaders(t.id))),
      );
    }
    if (seq !== loadSeq) return;
    setTenants(next.sort((a, b) => a.tenantName.localeCompare(b.tenantName)));
    setLoadError('');
    setLoaded(true);
  } finally {
    if (seq === loadSeq) setLoading(false);
  }
}

/** Reloads one tenant's grid after its access was changed, leaving the others as they are. */
export async function reloadTenant(tenantId: string): Promise<void> {
  const current = tenants().find((t) => t.tenantId === tenantId);
  if (!current) return;
  const headers = isTenantAdmin() ? {} : tenantHeaders(tenantId);
  const fresh = await fetchTenant({ id: current.tenantId, name: current.tenantName, slug: current.tenantSlug }, headers);
  setTenants((all) => all.map((t) => (t.tenantId === tenantId ? fresh : t)));
}

/**
 * Loads one tenant's grid and puts it in place of the one held, or beside the others. The
 * Tenants and keys page reads it for the models column of the tenant it shows, without loading
 * every tenant's grid. A tenant's own admin key reads its own, with no header.
 */
export async function loadTenantMatrix(t: { id: string; name: string; slug: string }): Promise<void> {
  const headers = isTenantAdmin() ? {} : tenantHeaders(t.id);
  const fresh = await fetchTenant(t, headers);
  setTenants((all) =>
    all.some((x) => x.tenantId === t.id)
      ? all.map((x) => (x.tenantId === t.id ? fresh : x))
      : [...all, fresh].sort((a, b) => a.tenantName.localeCompare(b.tenantName)),
  );
}

/** The grid held for one tenant, if it was loaded. */
export function matrixOf(tenantId: string): TenantMatrix | undefined {
  return tenants().find((t) => t.tenantId === tenantId);
}
