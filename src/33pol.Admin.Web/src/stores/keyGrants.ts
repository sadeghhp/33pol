import { createMemo, createSignal } from 'solid-js';
import {
  buildGrantChoices,
  buildReplaceGrantsPayload,
  normalizeGrantModels,
  type GrantModel,
  type ModelGrantsResponse,
} from '../domain/keyGrants';
import { apiClient, handleApiError, pushToast } from './auth';
import { tenantHeaders } from './keys';

const [drawerOpen, setDrawerOpen] = createSignal(false);
const [keyId, setKeyId] = createSignal('');
const [keyLabel, setKeyLabel] = createSignal('');
const [keyTenantId, setKeyTenantId] = createSignal('');
const [selected, setSelected] = createSignal<string[]>([]);
// Null when the registry could not be read: it is the operator's, and a tenant's own admin may
// still set its keys' access.
const [registryModels, setRegistryModels] = createSignal<GrantModel[] | null>(null);
// Null when the tenant may call every model.
const [tenantAllowed, setTenantAllowed] = createSignal<string[] | null>(null);
const [loading, setLoading] = createSignal(false);
const [saving, setSaving] = createSignal(false);
let loadSeq = 0;

const choices = createMemo(() => buildGrantChoices(registryModels(), selected(), tenantAllowed()));

export function useKeyGrantsStore() {
  return {
    drawerOpen,
    keyId,
    keyLabel,
    selected,
    setSelected,
    registryModels,
    choices,
    loading,
    saving,
    closeDrawer,
    toggleModel,
    saveGrants,
  };
}

/** What is registered and serving now. Read on every open, so the picker follows the registry. */
async function loadRegistryModels(): Promise<GrantModel[] | null> {
  try {
    const [models, backends] = await Promise.all([
      apiClient.apiJson<unknown>('/admin/api/models'),
      // Health only adds a note to a row; the picker works without it.
      apiClient.apiJson<unknown>('/admin/api/backends').catch(() => null),
    ]);
    return Array.isArray(models) ? normalizeGrantModels(models, backends) : null;
  } catch (e) {
    handleApiError(e, 'keys');
    return null;
  }
}

/** The models the key's tenant may call, or null for all of them. A key cannot be given more. */
async function loadTenantAllowed(tenantId: string): Promise<string[] | null> {
  try {
    const body = await apiClient.apiJson<ModelGrantsResponse>(
      '/admin/api/tenant/model-grants',
      { headers: tenantHeaders(tenantId) },
    );
    const ids = body?.modelIds ?? [];
    return body?.usesDefaultAccess || ids.length === 0 ? null : [...ids];
  } catch {
    // Not known: the gateway still refuses a grant outside the tenant's models.
    return null;
  }
}

export async function openKeyAccessDrawer(key: Record<string, unknown>): Promise<void> {
  const id = String(key.id ?? '');
  if (!id) return;
  const seq = ++loadSeq;
  const tenantId = typeof key.tenantId === 'string' ? key.tenantId : '';
  setKeyId(id);
  setKeyLabel(String(key.label ?? key.keyPrefix ?? id));
  setKeyTenantId(tenantId);
  setSelected([]);
  setTenantAllowed(null);
  setDrawerOpen(true);
  setLoading(true);
  try {
    const [registry, allowed, body] = await Promise.all([
      loadRegistryModels(),
      loadTenantAllowed(tenantId),
      apiClient.apiJson<ModelGrantsResponse>(
        `/admin/api/keys/${encodeURIComponent(id)}/model-grants`,
        { headers: tenantHeaders(tenantId) },
      ),
    ]);
    if (seq !== loadSeq) return;
    setRegistryModels(registry);
    setTenantAllowed(allowed);
    setSelected([...(body?.modelIds ?? [])]);
  } catch (e) {
    if (seq === loadSeq) handleApiError(e, 'keys');
  } finally {
    if (seq === loadSeq) setLoading(false);
  }
}

export function closeDrawer(): void {
  loadSeq++;
  setDrawerOpen(false);
  setKeyId('');
  setKeyLabel('');
  setKeyTenantId('');
  setSelected([]);
  setTenantAllowed(null);
  setLoading(false);
}

export function toggleModel(modelId: string): void {
  const set = new Set(selected());
  if (set.has(modelId)) set.delete(modelId);
  else set.add(modelId);
  setSelected([...set]);
}

export async function saveGrants(): Promise<boolean> {
  const id = keyId();
  if (!id) return false;
  setSaving(true);
  try {
    await apiClient.apiJson(`/admin/api/keys/${encodeURIComponent(id)}/model-grants`, {
      method: 'PUT',
      headers: tenantHeaders(keyTenantId()),
      body: JSON.stringify(buildReplaceGrantsPayload(selected(), registryModels())),
    });
    pushToast('Model access updated.');
    closeDrawer();
    return true;
  } catch (e) {
    handleApiError(e, 'keys');
    return false;
  } finally {
    setSaving(false);
  }
}
