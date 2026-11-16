import { createSignal, onCleanup } from 'solid-js';
import { createStore } from 'solid-js/store';
import { apiClient, handleApiError } from './auth';

type SectionBody = Record<string, unknown> | null;

/**
 * The slow gateway-wide cards of the old Overview (`/admin/api/overview/*`), now shown on the page
 * that owns each subject: FinOps and top consumers on Usage and cost, policy pressure on Logs and
 * errors, rate limits and quotas on Rate limits, key hygiene on Tenants and keys, the control
 * plane and recent activity on Settings, and policy plus rate limits on Home's wallboard.
 *
 * `summary` is `GET /admin/api/summary` read on the same 30 s beat, for the pages other than Home
 * whose cards also need a figure from it (the live summary is pushed only while Home is open).
 *
 * A page names the sections it shows with `watchOverviewSections`; only watched sections are
 * fetched, each with `?refresh=true`, every 30 s while at least one page watches it.
 */
export type OverviewSectionKey =
  | 'finops'
  | 'policy'
  | 'controlPlane'
  | 'activity'
  | 'tenants'
  | 'rateLimits'
  | 'summary';

const PATHS: Record<OverviewSectionKey, string> = {
  finops: '/admin/api/overview/finops',
  policy: '/admin/api/overview/policy',
  controlPlane: '/admin/api/overview/control-plane',
  activity: '/admin/api/overview/activity?limit=20',
  tenants: '/admin/api/overview/tenants',
  rateLimits: '/admin/api/overview/rate-limits',
  summary: '/admin/api/summary',
};

const POLL_MS = 30_000;

const [finops, setFinops] = createSignal<SectionBody>(null);
const [policy, setPolicy] = createSignal<SectionBody>(null);
const [controlPlane, setControlPlane] = createSignal<SectionBody>(null);
const [activity, setActivity] = createSignal<SectionBody>(null);
const [tenants, setTenants] = createSignal<SectionBody>(null);
const [rateLimits, setRateLimits] = createSignal<SectionBody>(null);
const [summary, setSummary] = createSignal<SectionBody>(null);
const [loading, setLoading] = createSignal(false);
const [sectionErrors, setSectionErrors] = createStore<Record<OverviewSectionKey, string>>({
  finops: '',
  policy: '',
  controlPlane: '',
  activity: '',
  tenants: '',
  rateLimits: '',
  summary: '',
});

const assigners: Record<OverviewSectionKey, (v: SectionBody) => void> = {
  finops: setFinops,
  policy: setPolicy,
  controlPlane: setControlPlane,
  activity: setActivity,
  tenants: setTenants,
  rateLimits: setRateLimits,
  summary: setSummary,
};

/** How many mounted pages watch each section. */
const watchers = new Map<OverviewSectionKey, number>();
let pollTimer: ReturnType<typeof setInterval> | null = null;

function sectionErrorMessage(e: unknown): string {
  const err = e as { message?: string; title?: string };
  return err.message || err.title || 'Could not load this section.';
}

async function loadSection(key: OverviewSectionKey): Promise<void> {
  const path = PATHS[key];
  // The summary has no server memo to bypass.
  const url = key === 'summary' ? path : `${path}${path.includes('?') ? '&' : '?'}refresh=true`;
  try {
    const body = await apiClient.apiJson<Record<string, unknown>>(url);
    assigners[key](body);
    setSectionErrors(key, '');
  } catch (e) {
    assigners[key](null);
    setSectionErrors(key, sectionErrorMessage(e));
    handleApiError(e, 'overview');
  }
}

function watched(): OverviewSectionKey[] {
  return [...watchers.entries()].filter(([, n]) => n > 0).map(([k]) => k);
}

/** Fetch the given sections now (every watched one by default). */
export async function loadOverviewSections(keys: OverviewSectionKey[] = watched(), quiet = false): Promise<void> {
  if (keys.length === 0) return;
  if (!quiet) setLoading(true);
  try {
    await Promise.all(keys.map((k) => loadSection(k)));
  } finally {
    if (!quiet) setLoading(false);
  }
}

function ensureTimer(): void {
  if (watched().length === 0) {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    return;
  }
  if (pollTimer) return;
  pollTimer = setInterval(() => void loadOverviewSections(watched(), true), POLL_MS);
}

/**
 * Watch these sections until the returned function is called: they are fetched now (those not
 * already watched) and then every 30 s. Inside a component, prefer `useOverviewSectionWatch`.
 */
export function watchOverviewSections(keys: OverviewSectionKey[]): () => void {
  const fresh = keys.filter((k) => (watchers.get(k) ?? 0) === 0);
  for (const k of keys) watchers.set(k, (watchers.get(k) ?? 0) + 1);
  void loadOverviewSections(fresh);
  ensureTimer();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    for (const k of keys) watchers.set(k, Math.max(0, (watchers.get(k) ?? 0) - 1));
    ensureTimer();
  };
}

/** Watch these sections while the calling component is mounted. */
export function useOverviewSectionWatch(keys: OverviewSectionKey[]): void {
  onCleanup(watchOverviewSections(keys));
}

export function useOverviewSections() {
  return { finops, policy, controlPlane, activity, tenants, rateLimits, summary, loading, sectionErrors };
}
