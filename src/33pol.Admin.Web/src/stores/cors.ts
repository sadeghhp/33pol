import { createSignal } from 'solid-js';
import { checkOrigin, corsDiff, corsDirty, corsEffect } from '../domain/settingsView';
import { apiClient, handleApiError, pushToast } from './auth';
import { stageChange, unstageChange } from './changes';

/** The tray id of the CORS edit: one change, whatever was added or removed. */
export const CORS_CHANGE_ID = 'settings:cors';

/** What the gateway has (null until loaded or when it cannot be read) and the edit on screen. */
const [saved, setSavedRaw] = createSignal<string[] | null>(null);
const [draft, setDraftRaw] = createSignal<string[] | null>(null);
const [loadError, setLoadError] = createSignal('');
const [loading, setLoading] = createSignal(false);

function setSaved(value: string[] | null): void {
  setSavedRaw(value);
  syncCorsChange();
}

function setDraft(value: string[] | null): void {
  setDraftRaw(value);
  syncCorsChange();
}

export function useCorsStore() {
  return {
    saved,
    /** The origins on screen: the gateway's, with the staged edit applied. */
    origins: draft,
    loadError,
    loading,
    dirty: () => {
      const s = saved();
      const d = draft();
      return !!s && !!d && corsDirty(s, d);
    },
    /** Adds an origin to the draft. Returns an error sentence, or '' when it was added. */
    addOrigin(raw: string): string {
      const checked = checkOrigin(raw);
      if ('error' in checked) return checked.error;
      const current = draft() ?? [];
      if (current.includes(checked.origin)) return `${checked.origin} is already allowed.`;
      setDraft([...current, checked.origin]);
      return '';
    },
    removeOrigin(origin: string): void {
      setDraft((draft() ?? []).filter((o) => o !== origin));
    },
    /** Puts back what the gateway has. */
    revert(): void {
      const s = saved();
      setDraft(s ? [...s] : null);
    },
  };
}

function readOrigins(data: { allowedOrigins?: unknown; AllowedOrigins?: unknown } | null): string[] {
  const list = data?.allowedOrigins ?? data?.AllowedOrigins ?? [];
  return Array.isArray(list) ? list.map((o) => String(o ?? '').trim()).filter((o) => o.length > 0) : [];
}

/**
 * Reads the gateway's origins. A staged edit is kept (and re-compared against what was read)
 * unless `resetDraft` is set, so a reload does not throw away what waits in the tray.
 */
export async function loadCors(opts?: { resetDraft?: boolean }): Promise<void> {
  setLoading(true);
  setLoadError('');
  try {
    const list = readOrigins(await apiClient.apiJson('/admin/api/cors'));
    const keepDraft = !opts?.resetDraft && draft() != null && saved() != null && corsDirty(saved()!, draft()!);
    setSavedRaw(list);
    if (!keepDraft) setDraftRaw([...list]);
    syncCorsChange();
  } catch (e) {
    const err = e as { status?: number; title?: string; message?: string };
    setSaved(null);
    setDraft(null);
    if (String(err.title ?? '').startsWith('404') || /not found/i.test(err.message ?? '')) {
      setLoadError('CORS API is not available on this gateway (rebuild/restart the server with the latest image).');
    } else if (err.status === 401 || err.title === 'Authentication failed') {
      setLoadError('Connect with an Admin API key to load CORS settings.');
    } else {
      setLoadError(err.message || 'Could not load CORS settings.');
    }
  } finally {
    setLoading(false);
  }
}

/** Sends the draft as it is when the tray saves. Throws on failure, as the tray expects. */
async function applyCors(): Promise<void> {
  const rows = draft();
  if (rows == null) return;
  try {
    await apiClient.apiJson('/admin/api/cors', {
      method: 'PUT',
      body: JSON.stringify({ allowedOrigins: rows }),
    });
  } catch (e) {
    handleApiError(e, 'settings');
    throw e;
  }
  await loadCors({ resetDraft: true });
  pushToast('CORS origins saved.');
}

/** Keeps the tray in step with the draft: staged while it differs from the gateway, gone when not. */
function syncCorsChange(): void {
  const s = saved();
  const d = draft();
  if (!s || !d || !corsDirty(s, d)) {
    unstageChange(CORS_CHANGE_ID);
    return;
  }
  const { added, removed } = corsDiff(s, d);
  stageChange({
    id: CORS_CHANGE_ID,
    area: 'Settings',
    title: 'CORS allowed origins',
    effect: corsEffect(s, d),
    before: s.length ? s.join(', ') : 'none',
    after: d.length ? d.join(', ') : 'none',
    details: [...added.map((o) => `Add ${o}`), ...removed.map((o) => `Remove ${o}`)],
    apply: applyCors,
    discard: () => setDraftRaw(saved() ? [...saved()!] : null),
  });
}

export function activateCorsPanel(): void {
  if (saved() == null && !loadError() && !loading()) void loadCors();
}

/** Test hook. */
export function resetCors(): void {
  setSavedRaw(null);
  setDraftRaw(null);
  setLoadError('');
  setLoading(false);
  unstageChange(CORS_CHANGE_ID);
}
