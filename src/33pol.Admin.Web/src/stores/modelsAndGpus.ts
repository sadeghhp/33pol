import { createSignal } from 'solid-js';
import {
  describeBackendState,
  describeModelEdit,
  describeModelState,
  requestsByModel,
  type BackendRow,
} from '../domain/modelsCatalog';
import { describeStandbyChange, type ProviderOverview, type ProviderTenantRow, type StandbyBackend } from '../domain/providers';
import { buildModelWriteBody, normalizeModelItem, type ModelEditDraft } from '../domain/routingModels';
import { apiClient, pushToast } from './auth';
import { stageChange, useChangesStore } from './changes';
import { reloadRouting } from './routing';

/**
 * The Models and GPUs page's own data and its staged writes. Models and backends come from
 * stores/routing.ts, providers from stores/providers.ts, the access matrix from
 * stores/accessMatrix.ts and the GPUs from stores/sotun40Feed.ts; this adds the 24 h request
 * counts, each provider's tenant caps, and the change-tray entries for model, backend and
 * standby edits.
 */

const [requests, setRequests] = createSignal<Map<string, number> | null>(null);
/** The gateway's uptime when the counts were read: the 24 h window is in memory and restarts with it. */
const [requestsUptimeSeconds, setRequestsUptimeSeconds] = createSignal<number | null>(null);
const [providerAccess, setProviderAccess] = createSignal<Record<string, ProviderTenantRow[]>>({});

export function useModelsAndGpusStore() {
  return { requests, requestsUptimeSeconds, providerAccess };
}

/** Requests per model over the last 24 h, from the gateway's summary. Absent figures leave the column empty. */
export async function loadModelRequests(): Promise<void> {
  try {
    const summary = await apiClient.apiJson<Record<string, unknown>>('/admin/api/summary');
    setRequests(requestsByModel(summary));
    const up = Number(summary?.uptimeSeconds);
    setRequestsUptimeSeconds(Number.isFinite(up) && up > 0 ? up : null);
  } catch {
    setRequests(null);
    setRequestsUptimeSeconds(null);
  }
}

/** Each provider's tenants, for the cap bar on its card. A failure leaves that card without a bar. */
export async function loadProviderCaps(providers: ProviderOverview[]): Promise<void> {
  const entries = await Promise.all(
    providers.map(async (p) => {
      try {
        const body = await apiClient.apiJson<{ tenants?: ProviderTenantRow[] }>(
          `/admin/api/providers/${encodeURIComponent(p.provider)}/access`,
        );
        return [p.provider, Array.isArray(body?.tenants) ? body.tenants : []] as const;
      } catch {
        return null;
      }
    }),
  );
  const next: Record<string, ProviderTenantRow[]> = {};
  for (const e of entries) if (e) next[e[0]] = e[1];
  setProviderAccess(next);
}

/** Whether a change with this id waits in the tray. */
export function isStaged(id: string): boolean {
  return useChangesStore().changes().some((c) => c.id === id);
}

export const modelStateChangeId = (id: string) => `model-state:${id}`;
export const backendStateChangeId = (id: string, backend: string) => `backend-state:${id}/${backend}`;
export const modelEditChangeId = (id: string) => `model-edit:${id}`;
export const standbyChangeId = (provider: string) => `provider-standby:${provider}`;

async function post(url: string, failed: string, body?: unknown): Promise<void> {
  const result = await apiClient.apiJson<{ success?: boolean; message?: string }>(url, {
    method: 'POST',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (result?.success === false) throw new Error(result.message || failed);
}

const AREA = 'Models';

function staged(title: string): void {
  pushToast(`Staged: ${title}. Save it from the change tray.`);
}

/** Stages stopping or starting a whole model (after the page's confirmation). */
export function stageModelState(id: string, action: 'stop' | 'start'): void {
  const title = `${action === 'stop' ? 'Stop' : 'Start'} model ${id}`;
  stageChange({
    id: modelStateChangeId(id),
    area: AREA,
    title,
    effect: describeModelState(id, action),
    before: action === 'stop' ? 'serving' : 'stopped',
    after: action === 'stop' ? 'stopped' : 'serving',
    apply: async () => {
      await post(`/admin/api/models/${encodeURIComponent(id)}/${action}`, `Could not ${action} ${id}.`);
      await reloadRouting();
    },
  });
  staged(title);
}

/** Stages taking one backend of a model out of the choice for new requests, or putting it back. */
export function stageBackendState(b: BackendRow, all: BackendRow[], action: 'stop' | 'start'): void {
  const title = `${action === 'stop' ? 'Stop' : 'Start'} backend ${b.modelId}/${b.backend}`;
  stageChange({
    id: backendStateChangeId(b.modelId, b.backend),
    area: AREA,
    title,
    effect: describeBackendState(b, all, action),
    before: action === 'stop' ? 'in service' : 'stopped',
    after: action === 'stop' ? 'stopped' : 'in service',
    apply: async () => {
      await post(
        `/admin/api/models/${encodeURIComponent(b.modelId)}/backends/${encodeURIComponent(b.backend)}/${action}`,
        `Could not ${action} ${b.modelId}/${b.backend}.`,
      );
      await reloadRouting();
    },
  });
  staged(title);
}

/**
 * Stages an edit of an existing model from its drawer. The request is the draft as it is now;
 * a draft that changes nothing is not staged.
 */
export function stageModelEdit(draft: ModelEditDraft, raw: Record<string, unknown> | undefined): void {
  const before = normalizeModelItem(raw ?? { id: draft._originalId || draft.id });
  const described = describeModelEdit(before, draft);
  if (described.details.length === 0) {
    pushToast('Nothing changed.');
    return;
  }
  const id = draft._originalId || draft.id;
  const title = `Edit model ${id}`;
  const body = buildModelWriteBody(draft);
  stageChange({
    id: modelEditChangeId(id),
    area: AREA,
    title,
    effect: described.effect,
    before: described.before,
    after: described.after,
    details: described.details,
    apply: async () => {
      const result = await apiClient.apiJson<{ success?: boolean; message?: string }>(
        `/admin/api/models/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: JSON.stringify(body) },
      );
      if (result?.success === false) throw new Error(result.message || `Could not save ${id}.`);
      await reloadRouting();
    },
  });
  staged(title);
}

/**
 * Stages the provider's standby switch: starts or stops each of its standby backends. Those
 * already in the wanted state are left alone.
 */
export function stageStandby(p: ProviderOverview, list: StandbyBackend[], on: boolean): void {
  const targets = list.filter((b) => b.stopped === on);
  if (targets.length === 0) return;
  const title = `${on ? 'Turn on' : 'Turn off'} ${p.displayName} standby`;
  const action = on ? 'start' : 'stop';
  stageChange({
    id: standbyChangeId(p.provider),
    area: 'Paid providers',
    title,
    effect: describeStandbyChange(p.displayName, list, on),
    before: on ? 'off' : 'on',
    after: on ? 'on' : 'off',
    details: targets.map((b) => `${on ? 'Start' : 'Stop'} standby backend ${b.modelId}/${b.backend}`),
    apply: async () => {
      for (const b of targets) {
        await post(
          `/admin/api/models/${encodeURIComponent(b.modelId)}/backends/${encodeURIComponent(b.backend)}/${action}`,
          `Could not ${action} ${b.modelId}/${b.backend}.`,
        );
      }
      await reloadRouting();
    },
  });
  staged(title);
}
