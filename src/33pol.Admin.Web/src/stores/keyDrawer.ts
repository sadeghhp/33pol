import { createSignal } from 'solid-js';
import type { MatrixCell, MatrixModel, TenantMatrix } from '../domain/accessMatrix';
import { canGrantKey } from '../domain/keyGrants';
import {
  canonicalGrants,
  grantsChangeLines,
  keyDisplayName,
  metaChanges,
  metaEffect,
  metaFromRow,
  type DrawerFocus,
  type GrantsDraft,
  type KeyMeta,
} from '../domain/tenantKeys';
import { loadTenantMatrix, matrixOf } from './accessMatrix';
import { pushToast } from './auth';
import { stageChange, unstageChange } from './changes';
import {
  applyGrants,
  closeDrawer as closeGrantsEditor,
  describeDraft,
  grantsBaseline,
  openKeyAccessDrawer,
  restoreGrants,
  useKeyGrantsStore,
  type GrantsSnapshot,
} from './keyGrants';
import { loadKeys, updateKey, useKeysStore } from './keys';
import { useSession } from './session';

/**
 * The key drawer of the Tenants and keys page: one key's details, model access, provider
 * switches, rotation and lifecycle in one place. Edits to the details and the access are staged in
 * the change tray (`stores/changes.ts`); revoke and delete stay immediate behind a confirmation.
 */

export const KEY_AREA = 'Tenants and keys';

/** Opened from a cell of the access grid: the pair it answers, so the drawer starts at that check. */
export interface CellContext {
  tenant: TenantMatrix;
  model: MatrixModel;
  cell: MatrixCell;
  focus: DrawerFocus;
}

export type KeyDrawerMode = 'key' | 'rotate' | 'revoke' | 'delete';

const [openId, setOpenId] = createSignal<string | null>(null);
// The row as it was handed over, for a key the keys list does not hold (yet).
const [fallbackRow, setFallbackRow] = createSignal<Record<string, unknown> | null>(null);
const [context, setContext] = createSignal<CellContext | null>(null);
const [mode, setMode] = createSignal<KeyDrawerMode>('key');
// While a rotation shows a new secret that has not been acknowledged, the drawer cannot close.
const [locked, setLocked] = createSignal(false);
const [stagedMeta, setStagedMeta] = createSignal<Record<string, KeyMeta>>({});
const [stagedGrants, setStagedGrants] = createSignal<Record<string, GrantsDraft>>({});

export const metaChangeId = (keyId: string) => `key-meta:${keyId}`;
export const grantsChangeId = (keyId: string) => `key-access:${keyId}`;

function without<T>(map: Record<string, T>, id: string): Record<string, T> {
  const next = { ...map };
  delete next[id];
  return next;
}

export function useKeyDrawer() {
  const keys = useKeysStore();
  const row = () => {
    const id = openId();
    if (!id) return null;
    return keys.keyById(id) ?? fallbackRow();
  };
  return {
    openId,
    row,
    context,
    mode,
    setMode,
    locked,
    setLocked,
    /** The details as the form shows them: the staged edit if there is one, else the key's own. */
    meta: (): KeyMeta => {
      const id = openId();
      const r = row();
      return (id && stagedMeta()[id]) || metaFromRow(r);
    },
    hasStagedMeta: (id: string) => !!stagedMeta()[id],
    hasStagedGrants: (id: string) => !!stagedGrants()[id],
  };
}

/** Opens the drawer on a key. From the access grid, `ctx` names the pair and the check to start at. */
export async function openKeyDrawer(row: Record<string, unknown>, ctx?: CellContext | null): Promise<void> {
  const id = String(row.id ?? '');
  if (!id) return;
  setOpenId(id);
  setFallbackRow(row);
  setContext(ctx ?? null);
  setMode('key');
  setLocked(false);
  if (!canGrantKey(row)) {
    closeGrantsEditor();
    return;
  }
  await openKeyAccessDrawer(row);
  // Opened again on a key whose access is waiting in the tray: show that draft, not the saved one.
  const staged = stagedGrants()[id];
  if (staged && useKeyGrantsStore().keyId() === id) restoreGrants(staged);
}

export function closeKeyDrawer(): boolean {
  if (locked()) return false;
  setOpenId(null);
  setFallbackRow(null);
  setContext(null);
  setMode('key');
  closeGrantsEditor();
  return true;
}

/** Stages (or, when it matches the key again, drops) an edit of the key's details. */
export function stageKeyMeta(row: Record<string, unknown>, next: KeyMeta): void {
  const id = String(row.id ?? '');
  if (!id) return;
  const before = metaFromRow(row);
  const lines = metaChanges(before, next);
  const changeId = metaChangeId(id);
  if (!lines.length) {
    setStagedMeta((m) => without(m, id));
    unstageChange(changeId);
    return;
  }
  setStagedMeta((m) => ({ ...m, [id]: { ...next } }));
  const name = keyDisplayName(row);
  stageChange({
    id: changeId,
    area: KEY_AREA,
    title: `Key ${name}: details`,
    effect: metaEffect(name, before, next),
    before: '',
    after: '',
    details: lines,
    apply: async () => {
      // Built at save time from what is staged then.
      const draft = stagedMeta()[id] ?? next;
      await updateKey({ id, keyPrefix: String(row.keyPrefix ?? ''), ...draft });
      setStagedMeta((m) => without(m, id));
    },
    discard: () => setStagedMeta((m) => without(m, id)),
  });
}

/** The tenant id the access grid holds a key's tenant under. */
function matrixTenantId(tenantId: string): string {
  return tenantId || useSession()()?.tenantId || '';
}

/** Reads one tenant's grid again after its access changed, when the page holds it. */
export async function refreshTenantMatrix(tenantId: string): Promise<void> {
  const id = matrixTenantId(tenantId);
  const held = id ? matrixOf(id) : undefined;
  if (held) await loadTenantMatrix({ id: held.tenantId, name: held.tenantName, slug: held.tenantSlug });
}

/**
 * Stages the access editor's draft of the key it holds, or drops the staged change once the
 * draft matches what the gateway holds again. Called by the drawer on every edit.
 */
export function syncGrantsChange(snap: GrantsSnapshot | null): void {
  if (!snap) return;
  const base = grantsBaseline();
  if (!base) return;
  const id = snap.keyId;
  const changeId = grantsChangeId(id);
  if (canonicalGrants(snap.draft) === canonicalGrants(base)) {
    setStagedGrants((m) => without(m, id));
    unstageChange(changeId);
    return;
  }
  setStagedGrants((m) => ({ ...m, [id]: snap.draft }));
  const known = useKeysStore().keyById(id) ?? (openId() === id ? fallbackRow() : null);
  const name = (known ? keyDisplayName(known) : '') || snap.keyLabel || id;
  stageChange({
    id: changeId,
    area: KEY_AREA,
    title: `Key ${name}: model access`,
    effect: describeDraft(snap.draft, snap.providers, name),
    // The effect says what holds after the save, and the details each edit; no before/after line.
    before: '',
    after: '',
    details: grantsChangeLines(base, snap.draft, snap.providers),
    apply: async () => {
      await applyGrants(snap);
      setStagedGrants((m) => without(m, id));
      pushToast(`Access of ${name} updated.`);
      // The editor still on this key reads what was saved, so its next edit starts from there.
      const grants = useKeyGrantsStore();
      if (grants.keyId() === id && openId() === id) {
        const row = useKeysStore().keyById(id) ?? fallbackRow();
        if (row) void openKeyAccessDrawer(row);
      }
      void refreshTenantMatrix(snap.tenantId);
      void loadKeys({ force: true });
    },
    discard: () => {
      setStagedGrants((m) => without(m, id));
      // The drawer still open on the key goes back to what is saved.
      if (useKeyGrantsStore().keyId() === id && base) restoreGrants(base);
    },
  });
}

/** Drops a key's staged edits, for a key that was just revoked or deleted. */
export function dropStagedForKey(id: string): void {
  setStagedMeta((m) => without(m, id));
  setStagedGrants((m) => without(m, id));
  unstageChange(metaChangeId(id));
  unstageChange(grantsChangeId(id));
}

/** Test hook. */
export function resetKeyDrawer(): void {
  setOpenId(null);
  setFallbackRow(null);
  setContext(null);
  setMode('key');
  setLocked(false);
  setStagedMeta({});
  setStagedGrants({});
}
