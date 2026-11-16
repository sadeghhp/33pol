import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from 'solid-js';
import { useSearchParams } from '@solidjs/router';
import { ModelDrawer } from '../../components/ModelDrawer';
import { Button, Chip, Dialog } from '../../components/primitives';
import { IconRefresh } from '../../components/icons';
import {
  buildCatalog,
  catalogFilterFromParams,
  catalogFilterToParams,
  readBackendRows,
  tabFromParams,
  type BackendRow,
  type CatalogFilter,
  type CatalogRow,
  type PageTab,
} from '../../domain/modelsCatalog';
import { isPaidProvider, providerName } from '../../domain/routingModels';
import { loadAccessMatrix, useAccessMatrixStore } from '../../stores/accessMatrix';
import { loadModelOptions } from '../../stores/modelOptions';
import { loadModelRequests, stageModelEdit, stageModelState, useModelsAndGpusStore } from '../../stores/modelsAndGpus';
import { loadProviders } from '../../stores/providers';
import { disposeRoutingPage, reloadRouting, useRoutingStore } from '../../stores/routing';
import {
  closeTestDialog,
  loadModelTypes,
  openEditModelDrawer,
  openNewModelDrawer,
  removeModel,
  rerunModelTest,
  testBackend,
  testModel,
  useRoutingModelsStore,
} from '../../stores/routingModels';
import { useSotun40 } from '../../stores/sotun40Feed';
import { GpusTab } from './GpusTab';
import { ModelDetailDrawer } from './ModelDetailDrawer';
import { ModelsTab } from './ModelsTab';
import { ProviderDrawer } from './ProviderDrawer';
import { ProvidersTab } from './ProvidersTab';
import '../../styles/providers.css';
import '../../styles/gpus.css';
import '../../styles/models.css';

/** What the tabs and drawers ask the page to do; the page holds the confirmations. */
export interface ModelActions {
  openModel: (id: string) => void;
  openProvider: (id: string) => void;
  askState: (id: string, action: 'stop' | 'start') => void;
  askRemove: (id: string) => void;
  test: (id: string, provider: string) => void;
  testBackend: (b: BackendRow) => void;
  edit: (row: CatalogRow) => void;
  add: () => void;
}

const TABS: Array<{ id: PageTab; label: string }> = [
  { id: 'models', label: 'Models' },
  { id: 'providers', label: 'Paid providers' },
  { id: 'gpus', label: 'GPUs' },
];

/**
 * Models and GPUs: one page for what callers can ask for, where it runs and who pays for it.
 * Replaces the Routing and Providers pages; the GPUs tab reads 40sotun and writes nothing.
 */
export default function ModelsAndGpusPage() {
  const routing = useRoutingStore();
  const models = useRoutingModelsStore();
  const matrix = useAccessMatrixStore();
  const page = useModelsAndGpusStore();
  const sotun40 = useSotun40({ drift: true });
  const [params, setParams] = useSearchParams();

  const gpusShown = () => sotun40.shown();
  const tab = createMemo<PageTab>(() => {
    const t = tabFromParams(params);
    return t === 'gpus' && !gpusShown() ? 'models' : t;
  });
  const filter = createMemo(() => catalogFilterFromParams(params));
  const setFilter = (next: CatalogFilter) => setParams(catalogFilterToParams(next), { replace: true });
  const selectTab = (id: PageTab) => setParams({ tab: id === 'models' ? undefined : id });

  const backends = createMemo(() => readBackendRows(routing.allBackends()));
  const kindLabels = createMemo(() => new Map(models.modelTypes().map((t) => [t.value, t.label])));
  const catalog = createMemo(() =>
    buildCatalog({
      models: routing.allModels(),
      backends: backends(),
      matrix: matrix.loaded() ? matrix.tenants() : null,
      requests: page.requests(),
      drift: sotun40.drift(),
      gpuHosts: sotun40.gpuHosts(),
      kindLabels: kindLabels(),
    }),
  );
  const openRow = createMemo(() => catalog().find((r) => r.id === params.model) ?? null);

  const [confirmAction, setConfirmAction] = createSignal<{ id: string; action: 'stop' | 'start' } | null>(null);
  const [removeTarget, setRemoveTarget] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  // A test sends a real request. For a paid model that is money, so it is said before it is sent.
  const [paidTest, setPaidTest] = createSignal<{ id: string; backend?: string; provider: string } | null>(null);

  const refresh = () => {
    void reloadRouting();
    void loadModelRequests();
    void loadProviders();
    void loadAccessMatrix();
    void sotun40.refresh();
  };

  onMount(() => {
    void routing.loadModels({ force: true });
    void routing.loadBackends({ force: true });
    void loadModelTypes();
    void loadModelRequests();
    void loadProviders();
    if (!matrix.loaded() && !matrix.loading()) void loadAccessMatrix();
  });
  onCleanup(() => disposeRoutingPage());

  // A model id in the address that is not (or no longer) registered closes its drawer.
  createEffect(() => {
    const phase = routing.modelsPhase();
    if (params.model && (phase === 'ready' || phase === 'stale') && !openRow()) setParams({ model: undefined }, { replace: true });
  });

  const actions: ModelActions = {
    openModel: (id) => setParams({ model: id }),
    openProvider: (id) => setParams({ provider: id }),
    askState: (id, action) => setConfirmAction({ id, action }),
    askRemove: (id) => setRemoveTarget(id),
    test: (id, provider) => (isPaidProvider(provider) ? setPaidTest({ id, provider }) : void testModel(id)),
    testBackend: (b) =>
      isPaidProvider(b.provider)
        ? setPaidTest({ id: b.modelId, backend: b.backend, provider: b.provider })
        : void testBackend(b.modelId, b.backend),
    edit: (row) => {
      setParams({ model: undefined });
      openEditModelDrawer(row.raw);
    },
    add: () => openNewModelDrawer(),
  };

  // `?new=model` (the search palette's "Add a model") opens the new model drawer once.
  createEffect(() => {
    if (params.new !== 'model') return;
    setParams({ new: undefined }, { replace: true });
    untrack(openNewModelDrawer);
  });

  const runRemove = async () => {
    const id = removeTarget();
    if (!id) return;
    setBusy(true);
    try {
      const ok = await removeModel(id, () => void reloadRouting());
      if (ok) {
        setRemoveTarget(null);
        if (params.model === id) setParams({ model: undefined });
        void loadModelOptions({ force: true });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section class="page" id="panel-models-and-gpus">
      <header class="page-header">
        <div class="titles">
          <p class="eyebrow">Configure</p>
          <h1>Models and GPUs</h1>
          <p class="page-sub">What callers can ask for, where it runs, and who pays for it.</p>
        </div>
        <div class="page-actions">
          <Button variant="secondary" onClick={refresh}>
            <span class="icon"><IconRefresh /></span> Refresh
          </Button>
        </div>
      </header>

      <div class="sub-nav" role="tablist" aria-label="Models and GPUs">
        <For each={TABS.filter((t) => t.id !== 'gpus' || gpusShown())}>
          {(t) => (
            <button
              type="button"
              role="tab"
              id={`mg-tab-${t.id}`}
              aria-selected={tab() === t.id}
              aria-controls={`mg-panel-${t.id}`}
              class={tab() === t.id ? 'tab active' : 'tab'}
              onClick={() => selectTab(t.id)}
            >
              <span>{t.label}</span>
              <Show when={t.id === 'gpus'}>
                {' '}
                <Chip tone="info">40sotun</Chip>
              </Show>
            </button>
          )}
        </For>
      </div>

      <Show when={tab() === 'models'}>
        <div role="tabpanel" id="mg-panel-models" aria-labelledby="mg-tab-models">
          <ModelsTab rows={catalog()} filter={filter()} setFilter={setFilter} actions={actions} loading={routing.modelsPhase() === 'loading'} />
        </div>
      </Show>
      <Show when={tab() === 'providers'}>
        <div role="tabpanel" id="mg-panel-providers" aria-labelledby="mg-tab-providers">
          <ProvidersTab catalog={catalog()} backends={backends()} actions={actions} />
        </div>
      </Show>
      <Show when={tab() === 'gpus'}>
        <div role="tabpanel" id="mg-panel-gpus" aria-labelledby="mg-tab-gpus">
          <GpusTab feed={sotun40} />
        </div>
      </Show>

      <ModelDetailDrawer
        row={openRow()}
        allBackends={backends()}
        feed={sotun40}
        actions={actions}
        onClose={() => setParams({ model: undefined })}
      />
      <ProviderDrawer
        providerId={typeof params.provider === 'string' ? params.provider : ''}
        onClose={() => setParams({ provider: undefined })}
        onOpenModel={(id) => setParams({ provider: undefined, model: id, tab: undefined })}
      />
      <ModelDrawer
        onSaved={() => {
          void reloadRouting();
          void loadModelOptions({ force: true });
        }}
        stageEdit={(draft) => stageModelEdit(draft, routing.allModels().find((m) => {
          const nested = (m.model as Record<string, unknown> | undefined) ?? m;
          return String(nested.id ?? '') === (draft._originalId || draft.id);
        }))}
      />

      <Dialog
        open={!!confirmAction()}
        title={confirmAction()?.action === 'stop' ? 'Stop model?' : 'Start model?'}
        onClose={() => setConfirmAction(null)}
      >
        <Show when={confirmAction()?.action === 'stop'}>
          <p>
            “{confirmAction()?.id}” stops serving: it disappears from /v1/models and requests for it are rejected.
            Its aliases, credential, pricing and grants are kept, so you can start it again.
          </p>
        </Show>
        <Show when={confirmAction()?.action === 'start'}>
          <p>Start “{confirmAction()?.id}” and resume serving inference traffic.</p>
        </Show>
        <p class="hint">The change waits in the change tray until you save it there.</p>
        <div class="modal-actions">
          <Button variant="secondary" onClick={() => setConfirmAction(null)}>Cancel</Button>
          <Button
            variant={confirmAction()?.action === 'stop' ? 'danger' : 'primary'}
            onClick={() => {
              const a = confirmAction();
              setConfirmAction(null);
              if (a) stageModelState(a.id, a.action);
            }}
          >
            {confirmAction()?.action === 'stop' ? 'Stop' : 'Start'}
          </Button>
        </div>
      </Dialog>

      <Dialog open={!!removeTarget()} title="Remove model?" onClose={() => setRemoveTarget(null)}>
        <p>Remove “{removeTarget()}” from the registry? This cannot be undone.</p>
        <div class="modal-actions">
          <Button variant="secondary" onClick={() => setRemoveTarget(null)}>Cancel</Button>
          <Button variant="danger" onClick={runRemove} disabled={busy()}>Remove</Button>
        </div>
      </Dialog>

      <Dialog open={!!paidTest()} title="Send a paid test request?" onClose={() => setPaidTest(null)}>
        <p>
          “{paidTest()?.id}{paidTest()?.backend ? `/${paidTest()?.backend}` : ''}” is served by{' '}
          {providerName(paidTest()?.provider ?? '')}. The test sends one real request with the company key, and{' '}
          {providerName(paidTest()?.provider ?? '')} charges for it.
        </p>
        <div class="modal-actions">
          <Button variant="secondary" onClick={() => setPaidTest(null)}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              const target = paidTest();
              setPaidTest(null);
              if (!target) return;
              if (target.backend) void testBackend(target.id, target.backend);
              else void testModel(target.id);
            }}
          >
            Send the test
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={!!models.testDialog()}
        title={models.testDialog()?.backend ? 'Backend test' : 'Model test'}
        onClose={() => closeTestDialog()}
      >
        <p class="hint">
          <code>{models.testDialog()?.modelId}{models.testDialog()?.backend ? `/${models.testDialog()?.backend}` : ''}</code>
        </p>
        <Show when={models.testDialog()?.loading}>
          <p class="loading-hint">Testing…</p>
        </Show>
        <Show when={!models.testDialog()?.loading && models.testDialog()?.error}>
          <p class="hint error-text">{models.testDialog()?.error}</p>
        </Show>
        <Show when={models.testDialog()?.result}>
          {(result) => (
            <div>
              <Show when={result().supported === false}>
                <p>No automated health check exists for this model type.</p>
              </Show>
              <Show when={result().supported !== false}>
                <p class={result().ok ? 'hint' : 'hint error-text'}>
                  {result().ok ? 'Test succeeded.' : result().detail || 'Test failed.'}
                </p>
                <Show when={result().endpoint}><p>Endpoint: {result().endpoint}</p></Show>
                <Show when={result().latencyMs != null}><p>Latency: {result().latencyMs} ms</p></Show>
                <Show when={result().statusCode != null}><p>Status: {result().statusCode}</p></Show>
                <Show when={result().hint}><p class="hint">{result().hint}</p></Show>
              </Show>
            </div>
          )}
        </Show>
        <div class="modal-actions">
          <Button variant="secondary" onClick={() => closeTestDialog()}>Close</Button>
          <Button variant="primary" onClick={() => rerunModelTest()} disabled={models.testDialog()?.loading}>
            Rerun
          </Button>
        </div>
      </Dialog>
    </section>
  );
}
