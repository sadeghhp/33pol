import { createSignal } from 'solid-js';
import type { ProviderAccessItem } from '../domain/keyGrants';
import { apiClient, handleApiError, pushToast } from './auth';
import { tenantHeaders } from './keys';
import { stageChange, unstageChange } from './changes';
import { plural } from '../domain/format';

const [restricted, setRestricted] = createSignal(false);
const [selected, setSelected] = createSignal<string[]>([]);
const [registryModels, setRegistryModels] = createSignal<Array<{ id: string }>>([]);
// The paid providers and whether this tenant is opened for each. Empty when the gateway has none.
const [providers, setProviders] = createSignal<ProviderAccessItem[]>([]);
const [loading, setLoading] = createSignal(false);
const [saving, setSaving] = createSignal(false);
// The tenant the grants on screen belong to. Empty is the caller's own tenant.
let currentTenantId = '';
let loadSeq = 0;

export function useTenantGrantsStore() {
  return { restricted, selected, registryModels, providers, loading, saving, toggleRestricted, toggleModel, saveGrants: saveTenantGrants };
}

async function loadRegistryModels(): Promise<void> {
  const data = await apiClient.apiJson<Array<{ model?: { id?: string }; id?: string }>>('/admin/api/models');
  const list = Array.isArray(data) ? data : [];
  setRegistryModels(
    list
      .map((item) => {
        const m = (item.model as { id?: string } | undefined) ?? item;
        return { id: String(m.id ?? '') };
      })
      .filter((m) => m.id),
  );
}

/** Loads one tenant's model access. Without a tenant id it is the caller's own tenant. */
export async function loadTenantGrants(tenantId = '', tenantName = ''): Promise<void> {
  currentTenantId = tenantId;
  currentTenantName = tenantName;
  // Until this tenant's list is read, nothing on screen is its own: no edit may be staged from it.
  baseline = null;
  const seq = ++loadSeq;
  setLoading(true);
  try {
    if (!registryModels().length) await loadRegistryModels();
    const body = await apiClient.apiJson<{ modelIds?: string[]; usesDefaultAccess?: boolean }>(
      '/admin/api/tenant/model-grants',
      { headers: tenantHeaders(tenantId) },
    );
    // Not part of the card's own load: a gateway without provider switches shows no block.
    const access = await apiClient
      .apiJson<{ providers?: ProviderAccessItem[] }>('/admin/api/tenant/provider-access', { headers: tenantHeaders(tenantId) })
      .catch(() => null);
    if (seq !== loadSeq) return;
    const ids = body?.modelIds ?? [];
    baseline = { restricted: !(body?.usesDefaultAccess ?? ids.length === 0), selected: [...ids] };
    // An edit of this tenant still waiting in the tray is shown, not what is saved.
    const draft = stagedDrafts.get(tenantId) ?? baseline;
    setRestricted(draft.restricted);
    setSelected([...draft.selected]);
    setProviders(Array.isArray(access?.providers) ? access.providers.filter((p) => p.paid) : []);
  } catch (e) {
    if (seq === loadSeq) {
      // Do not leave the previous tenant's choices under this tenant's name.
      setRestricted(false);
      setSelected([]);
      handleApiError(e, 'settings');
    }
  } finally {
    if (seq === loadSeq) setLoading(false);
  }
}

/** Opens or closes a paid provider for the tenant on screen. The gateway lets only an operator. */
export async function setTenantProviderOpen(provider: string, open: boolean): Promise<void> {
  setSaving(true);
  try {
    const body = await apiClient.apiJson<{ providers?: ProviderAccessItem[] }>(
      `/admin/api/tenant/provider-access/${encodeURIComponent(provider)}`,
      { method: 'PUT', headers: tenantHeaders(currentTenantId), body: JSON.stringify({ open }) },
    );
    setProviders((body?.providers ?? []).filter((p) => p.paid));
    pushToast(open ? 'Provider opened for the tenant.' : 'Provider closed for the tenant.');
  } catch (e) {
    handleApiError(e, 'settings');
  } finally {
    setSaving(false);
  }
}

export function toggleRestricted(on: boolean): void {
  setRestricted(on);
  if (!on) setSelected([]);
  syncTenantGrantsChange();
}

export function toggleModel(modelId: string): void {
  const set = new Set(selected());
  if (set.has(modelId)) set.delete(modelId);
  else set.add(modelId);
  setSelected([...set]);
  syncTenantGrantsChange();
}

async function putTenantGrants(tenantId: string, payload: ReturnType<typeof payloadOf>): Promise<void> {
  await apiClient.apiJson('/admin/api/tenant/model-grants', {
    method: 'PUT',
    headers: tenantHeaders(tenantId),
    body: JSON.stringify(payload),
  });
}

/** Saves the edit on screen at once. The page stages it in the tray instead (syncTenantGrantsChange). */
export async function saveTenantGrants(): Promise<boolean> {
  setSaving(true);
  try {
    await putTenantGrants(currentTenantId, payloadOf({ restricted: restricted(), selected: selected() }));
    pushToast('Tenant model access updated.');
    return true;
  } catch (e) {
    handleApiError(e, 'settings');
    return false;
  } finally {
    setSaving(false);
  }
}

/* ------------------------------------------------------------------------------------------------
 * Staging (console redesign follow-up): an edit of the tenant's model list waits in the change
 * tray like every other config edit, instead of having a Save button of its own. One change per
 * tenant, replaced as the operator edits; editing back to what is saved drops it.
 * --------------------------------------------------------------------------------------------- */

interface GrantsDraft {
  restricted: boolean;
  selected: string[];
}

const AREA = 'Tenants and keys';
// What the gateway holds for the tenant on screen, as loaded.
let baseline: GrantsDraft | null = null;
let currentTenantName = '';
// Drafts still in the tray, by tenant id, so coming back to a tenant shows its staged edit.
const stagedDrafts = new Map<string, GrantsDraft>();

export const tenantGrantsChangeId = (tenantId: string) => `tenant-grants:${tenantId || 'own'}`;

const canonical = (d: GrantsDraft) => (d.restricted ? [...d.selected].sort().join('\n') : '*');

function payloadOf(d: GrantsDraft) {
  return d.restricted ? { modelIds: [...d.selected] } : { modelIds: [], allowAllModels: true };
}

/** Plain sentence of what saving the draft does, and the models it adds and removes. */
export function describeTenantGrants(
  before: GrantsDraft,
  after: GrantsDraft,
  name: string,
): { effect: string; details: string[] } {
  const who = name || 'This tenant';
  if (!after.restricted) {
    return { effect: `After saving, ${who} can call every self-hosted model, including ones added later.`, details: [] };
  }
  const n = after.selected.length;
  const effect = `After saving, ${who} can call ${n === 1 ? '1 chosen model' : `${n} chosen models`}; a model added later stays closed to it.`;
  if (!before.restricted) return { effect, details: [`Only: ${[...after.selected].sort().join(', ')}`] };
  const was = new Set(before.selected);
  const now = new Set(after.selected);
  const added = after.selected.filter((m) => !was.has(m)).sort();
  const removed = before.selected.filter((m) => !now.has(m)).sort();
  const details: string[] = [];
  if (added.length) details.push(`Adds ${added.join(', ')}`);
  if (removed.length) details.push(`Removes ${removed.join(', ')}`);
  return { effect, details };
}

/** Stages (or drops) the edit on screen. A chosen list with nothing ticked is not staged. */
export function syncTenantGrantsChange(): void {
  const base = baseline;
  if (!base) return;
  const tenantId = currentTenantId;
  const id = tenantGrantsChangeId(tenantId);
  const draft: GrantsDraft = { restricted: restricted(), selected: [...selected()] };
  if (canonical(draft) === canonical(base) || (draft.restricted && draft.selected.length === 0)) {
    stagedDrafts.delete(tenantId);
    unstageChange(id);
    return;
  }
  stagedDrafts.set(tenantId, draft);
  const name = currentTenantName;
  const { effect, details } = describeTenantGrants(base, draft, name);
  stageChange({
    id,
    area: AREA,
    title: name ? `Model access of ${name}` : 'Model access of the tenant',
    effect,
    before: base.restricted ? plural(base.selected.length, 'chosen model') : 'all self-hosted models',
    after: draft.restricted ? plural(draft.selected.length, 'chosen model') : 'all self-hosted models',
    details,
    apply: async () => {
      await putTenantGrants(tenantId, payloadOf(draft));
      stagedDrafts.delete(tenantId);
      if (currentTenantId === tenantId) baseline = { restricted: draft.restricted, selected: [...draft.selected] };
      pushToast(`Model access of ${name || 'the tenant'} updated.`);
    },
    discard: () => {
      stagedDrafts.delete(tenantId);
      // The card still showing the tenant goes back to what is saved.
      if (currentTenantId === tenantId && baseline) {
        setRestricted(baseline.restricted);
        setSelected([...baseline.selected]);
      }
    },
  });
}
