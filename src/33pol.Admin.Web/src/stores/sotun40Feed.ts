import { createMemo, createRoot, onCleanup } from 'solid-js';
import { computeDrift, readBackends, type DriftReport } from '../domain/drift';
import { gpuCardTotals, selectGpuCards, type HostGpus } from '../domain/gpuCards';
import { apiClient, getApiKey } from './auth';
import { usePanels } from './panels';
import { useSession } from './session';
import { createSotun40Client, type Sotun40Client, type WatchOptions } from './sotun40';

/**
 * The console's one 40sotun client, wired to the key it holds, the gateway's word on that key,
 * and the hub's health probe (stores/panels.ts). Kept apart from stores/sotun40.ts so that file
 * does not import stores/auth.ts, which imports it to sign the hub out on key change.
 */
const session = useSession();
const { sotun40: available } = usePanels();

export const sotun40Client: Sotun40Client = createSotun40Client({
  apiKey: getApiKey,
  isOperator: () => {
    const s = session();
    return s ? s.operator : null;
  },
  available,
  loadBackends: async (signal) => readBackends(await apiClient.apiJson('/admin/api/backends', { signal })),
});

const derived = createRoot(() => {
  const gpuHosts = createMemo<HostGpus[]>(() =>
    selectGpuCards(sotun40Client.nodes(), sotun40Client.serving(), sotun40Client.inventory()),
  );
  const gpuTotals = createMemo(() => gpuCardTotals(gpuHosts()));
  const drift = createMemo<DriftReport>(() =>
    computeDrift({
      inventory: sotun40Client.inventory(),
      serving: sotun40Client.serving(),
      backends: sotun40Client.backends(),
      nodes: sotun40Client.nodes(),
    }),
  );
  return { gpuHosts, gpuTotals, drift };
});

/**
 * For a component that shows 40sotun data: starts polling while it is mounted (and the page is
 * visible) and stops when it unmounts. Pass `{ drift: true }` where drift rows are shown.
 */
export function useSotun40(options?: WatchOptions) {
  const release = sotun40Client.watch(options);
  onCleanup(release);
  return {
    shown: sotun40Client.shown,
    access: sotun40Client.access,
    lastError: sotun40Client.lastError,
    feedError: sotun40Client.feedError,
    fetchedAt: sotun40Client.fetchedAt,
    nodes: sotun40Client.nodes,
    serving: sotun40Client.serving,
    inventory: sotun40Client.inventory,
    gpuHosts: derived.gpuHosts,
    gpuTotals: derived.gpuTotals,
    drift: derived.drift,
    refresh: () => sotun40Client.refresh(options),
  };
}

/**
 * A 40sotun page, for the buttons that write there in a new tab. Its pages are the hash after
 * the path (khaju `web/src/App.tsx`, PAGES); "models" is its model store.
 */
export function sotun40PageUrl(page: '' | 'gpus' | 'models' | 'downloads' | 'sandboxes' | 'activity' = ''): string {
  return page ? `/admin/40sotun/#${page}` : '/admin/40sotun/';
}
