import { createSignal } from 'solid-js';

/**
 * One staged config edit waiting in the change tray. Every page that edits config stages its
 * edits here instead of saving them on the spot; the tray saves them together.
 *
 * `apply()` calls the existing endpoint and throws on failure. It runs at save time, so it should
 * build its request from the state it holds then (the rate-limit change builds one PUT from the
 * whole draft).
 */
export interface StagedChange {
  /** Stable id: staging a change with an id already in the tray replaces it in place. */
  id: string;
  /** Which part of the console it belongs to, e.g. "Rate limits". */
  area: string;
  title: string;
  /** One plain sentence on what saving it does. */
  effect: string;
  /** What is in force now, and what will be after the save. Either may be empty. */
  before: string;
  after: string;
  /** Optional finer lines, e.g. each edit folded into one grouped change. */
  details?: string[];
  apply(): Promise<void>;
  /** Called when the change is discarded from the tray, so its page can drop its draft. */
  discard?(): void;
}

export interface StagedChangeEntry extends StagedChange {
  /** Set when the last save attempt of this change failed. */
  error?: string;
}

export interface SaveAllResult {
  saved: string[];
  failed: { id: string; error: string } | null;
}

const [changes, setChanges] = createSignal<StagedChangeEntry[]>([]);
const [saving, setSaving] = createSignal(false);
const [trayOpen, setTrayOpen] = createSignal(false);

function errorText(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  if (typeof e === 'string' && e) return e;
  const m = (e as { message?: unknown } | null)?.message;
  return typeof m === 'string' && m ? m : 'The save failed.';
}

/** Adds a change, or replaces the one with the same id in place (keeping its position). */
export function stageChange(change: StagedChange): void {
  installLeaveGuard();
  setChanges((list) => {
    const i = list.findIndex((c) => c.id === change.id);
    if (i < 0) return [...list, { ...change }];
    const next = list.slice();
    next[i] = { ...change };
    return next;
  });
}

/** Drops a change from the tray without calling its `discard` hook (its page already reverted). */
export function unstageChange(id: string): void {
  setChanges((list) => (list.some((c) => c.id === id) ? list.filter((c) => c.id !== id) : list));
}

/** Drops a change and tells its page to revert its draft. */
export function discardChange(id: string): void {
  const entry = changes().find((c) => c.id === id);
  if (!entry || saving()) return;
  unstageChange(id);
  entry.discard?.();
}

export function discardAllChanges(): void {
  if (saving()) return;
  const list = changes();
  setChanges([]);
  for (const entry of list) entry.discard?.();
}

/**
 * Saves the staged changes in order and stops at the first failure. There is no transaction
 * across endpoints: the ones saved before the failure leave the tray, the failed one stays with
 * its error, and the ones after it stay untouched.
 */
export async function saveAllChanges(): Promise<SaveAllResult> {
  const result: SaveAllResult = { saved: [], failed: null };
  if (saving()) return result;
  setSaving(true);
  try {
    // Clear old errors: this attempt reports its own.
    setChanges((list) => list.map(({ error: _e, ...c }) => c));
    for (const entry of changes().slice()) {
      try {
        await entry.apply();
      } catch (e) {
        const error = errorText(e);
        result.failed = { id: entry.id, error };
        setChanges((list) => list.map((c) => (c.id === entry.id ? { ...c, error } : c)));
        break;
      }
      result.saved.push(entry.id);
      unstageChange(entry.id);
    }
  } finally {
    setSaving(false);
  }
  return result;
}

export function hasStagedChanges(): boolean {
  return changes().length > 0;
}

let guardInstalled = false;

function onBeforeUnload(e: BeforeUnloadEvent): void {
  if (!hasStagedChanges()) return;
  e.preventDefault();
  e.returnValue = 'Staged changes have not been saved yet.';
}

/** Asks the browser to confirm leaving the page while anything is staged. Idempotent. */
export function installLeaveGuard(): void {
  if (guardInstalled || typeof window === 'undefined') return;
  guardInstalled = true;
  window.addEventListener('beforeunload', onBeforeUnload);
}

/** Test hook: empties the tray and closes it. */
export function resetChanges(): void {
  setChanges([]);
  setSaving(false);
  setTrayOpen(false);
}

export function useChangesStore() {
  return {
    changes,
    count: () => changes().length,
    hasChanges: hasStagedChanges,
    saving,
    trayOpen,
    openTray: () => setTrayOpen(true),
    closeTray: () => setTrayOpen(false),
    stage: stageChange,
    unstage: unstageChange,
    discard: discardChange,
    discardAll: discardAllChanges,
    saveAll: saveAllChanges,
  };
}
