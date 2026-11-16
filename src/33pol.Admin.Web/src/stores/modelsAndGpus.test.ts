import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./auth', () => ({
  apiClient: { apiJson: vi.fn() },
  handleApiError: vi.fn(),
  pushToast: vi.fn(),
}));
vi.mock('./routing', () => ({ reloadRouting: vi.fn(async () => {}) }));

import type { BackendRow } from '../domain/modelsCatalog';
import type { ProviderOverview } from '../domain/providers';
import { draftFromModel, normalizeModelItem } from '../domain/routingModels';
import { apiClient, pushToast } from './auth';
import { resetChanges, saveAllChanges, useChangesStore } from './changes';
import {
  isStaged,
  loadModelRequests,
  loadProviderCaps,
  modelStateChangeId,
  stageBackendState,
  stageModelEdit,
  stageModelState,
  stageStandby,
  useModelsAndGpusStore,
} from './modelsAndGpus';
import { reloadRouting } from './routing';

const backend = (over: Partial<BackendRow> = {}): BackendRow => ({
  modelId: 'gemma',
  backend: 'gpu0',
  url: 'http://gpu1:8011/v1',
  provider: 'self-hosted',
  state: 'serving',
  priority: 'primary',
  isHealthy: true,
  checked: true,
  inFlight: 0,
  maxContextLength: 0,
  error: '',
  upstreamModel: '',
  ...over,
});

describe('modelsAndGpus store', () => {
  beforeEach(() => {
    resetChanges();
    vi.mocked(apiClient.apiJson).mockReset();
    vi.mocked(pushToast).mockReset();
    vi.mocked(reloadRouting).mockClear();
  });

  it('stagesAModelStopAndCallsTheEndpointOnlyOnSave', async () => {
    stageModelState('gemma', 'stop');
    expect(apiClient.apiJson).not.toHaveBeenCalled();
    expect(isStaged(modelStateChangeId('gemma'))).toBe(true);
    const entry = useChangesStore().changes()[0];
    expect(entry.effect).toContain('stops serving');

    vi.mocked(apiClient.apiJson).mockResolvedValue({ success: true });
    const result = await saveAllChanges();
    expect(result.failed).toBeNull();
    expect(apiClient.apiJson).toHaveBeenCalledWith('/admin/api/models/gemma/stop', expect.objectContaining({ method: 'POST' }));
    expect(reloadRouting).toHaveBeenCalled();
  });

  it('keepsAChangeTheGatewayRefused', async () => {
    stageBackendState(backend(), [backend()], 'stop');
    vi.mocked(apiClient.apiJson).mockResolvedValue({ success: false, message: 'Last backend.' });
    const result = await saveAllChanges();
    expect(result.failed?.error).toBe('Last backend.');
    expect(apiClient.apiJson).toHaveBeenCalledWith('/admin/api/models/gemma/backends/gpu0/stop', expect.anything());
    expect(useChangesStore().changes()).toHaveLength(1);
  });

  it('restagingTheSameModelReplacesTheChange', () => {
    stageModelState('gemma', 'stop');
    stageModelState('gemma', 'start');
    const list = useChangesStore().changes();
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe('Start model gemma');
  });

  it('stagesAModelEditAsOnePatch', async () => {
    const raw = { model: { id: 'gemma', url: 'http://u' }, pricing: { inputPricePerMillionTokens: 1, outputPricePerMillionTokens: 2 } };
    const draft = { ...draftFromModel(normalizeModelItem(raw), []), outputPricePerMillion: 4 };
    stageModelEdit(draft, raw);
    const entry = useChangesStore().changes()[0];
    expect(entry.details).toEqual(['Price: $1/$2 per 1M → $1/$4 per 1M']);

    vi.mocked(apiClient.apiJson).mockResolvedValue({ success: true });
    await saveAllChanges();
    const [url, init] = vi.mocked(apiClient.apiJson).mock.calls[0];
    expect(url).toBe('/admin/api/models/gemma');
    expect((init as { method: string }).method).toBe('PATCH');
    expect(JSON.parse((init as { body: string }).body).pricing).toEqual({ inputPricePerMillionTokens: 1, outputPricePerMillionTokens: 4 });
  });

  it('doesNotStageAnEditThatChangesNothing', () => {
    const raw = { model: { id: 'gemma', url: 'http://u' } };
    stageModelEdit(draftFromModel(normalizeModelItem(raw), []), raw);
    expect(useChangesStore().changes()).toHaveLength(0);
    expect(pushToast).toHaveBeenCalledWith('Nothing changed.');
  });

  it('turnsAProvidersStandbyOffByStoppingOnlyTheServingStandbys', async () => {
    const p = { provider: 'openrouter', displayName: 'OpenRouter' } as ProviderOverview;
    stageStandby(p, [
      { modelId: 'gemma', backend: 'or', stopped: false },
      { modelId: 'qwen', backend: 'or', stopped: true },
    ], false);
    vi.mocked(apiClient.apiJson).mockResolvedValue({ success: true });
    await saveAllChanges();
    expect(vi.mocked(apiClient.apiJson).mock.calls.map((c) => c[0])).toEqual(['/admin/api/models/gemma/backends/or/stop']);
  });

  it('readsRequestCountsAndTenantCaps', async () => {
    vi.mocked(apiClient.apiJson).mockResolvedValueOnce({ windows: [{ window: '24h', perModel: [{ modelId: 'gemma', requests: 9 }] }] });
    await loadModelRequests();
    expect(useModelsAndGpusStore().requests()?.get('gemma')).toBe(9);

    vi.mocked(apiClient.apiJson)
      .mockResolvedValueOnce({ tenants: [{ tenantId: 't', open: true, monthlyCapUsd: 5 }] })
      .mockRejectedValueOnce(new Error('down'));
    await loadProviderCaps([{ provider: 'deepseek' }, { provider: 'openai' }] as ProviderOverview[]);
    const caps = useModelsAndGpusStore().providerAccess();
    expect(caps.deepseek).toHaveLength(1);
    expect(caps.openai).toBeUndefined();
  });
});
