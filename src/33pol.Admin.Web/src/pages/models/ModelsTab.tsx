import { For, Show } from 'solid-js';
import { Button, Chip, Segmented } from '../../components/primitives';
import { IconCpu, IconExternalLink, IconPlus, IconSearch } from '../../components/icons';
import { formatNum } from '../../domain/format';
import { filterCatalog, type CatalogFilter, type CatalogRow, type SourceFilter, type StateFilter } from '../../domain/modelsCatalog';
import { isStaged, modelEditChangeId, modelStateChangeId, useModelsAndGpusStore } from '../../stores/modelsAndGpus';

const store = useModelsAndGpusStore();

/** "12m", "3h 20m": how long ago the gateway restarted. */
function uptimeText(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${Math.max(1, m)}m`;
}
import type { ModelActions } from './ModelsAndGpusPage';

const SOURCES: Array<{ value: SourceFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'self-hosted', label: 'Self-hosted' },
  { value: 'paid', label: 'Paid' },
];

const STATES: Array<{ value: StateFilter; label: string }> = [
  { value: 'all', label: 'Any state' },
  { value: 'serving', label: 'Serving' },
  { value: 'unhealthy', label: 'Unhealthy' },
  { value: 'stopped', label: 'Stopped' },
];

/** Who may call the model, short: "easy, bourseview", "4 tenants", "nobody". */
export function tenantsText(tenants: string[] | null): string {
  if (tenants === null) return '—';
  if (tenants.length === 0) return 'nobody';
  if (tenants.length <= 3) return tenants.join(', ');
  return `${tenants.slice(0, 2).join(', ')} +${tenants.length - 2}`;
}

export function ModelsTab(props: {
  rows: CatalogRow[];
  filter: CatalogFilter;
  setFilter: (f: CatalogFilter) => void;
  actions: ModelActions;
  loading: boolean;
}) {
  const shown = () => filterCatalog(props.rows, props.filter);
  const anyRequests = () => props.rows.some((r) => r.requests24h !== null);
  // The 24 h counts live in memory and restart with the gateway: after a restart ten minutes ago,
  // "Requests, 24 h" showed 756 for a model taking over a request a second.
  const sinceRestart = () => {
    const up = store.requestsUptimeSeconds();
    return up !== null && up < 86_400 ? up : null;
  };
  const requestsHeading = () => (sinceRestart() !== null ? 'Requests since restart' : 'Requests, 24 h');
  const requestsTitle = () => {
    const up = sinceRestart();
    return up === null
      ? "Requests in the last 24 hours, from the gateway's summary"
      : `Requests since the gateway restarted ${uptimeText(up)} ago: the 24-hour counts are kept in memory. Usage and cost has the full history.`;
  };

  return (
    <>
      <div class="toolbar">
        <label class="filter-field narrow">
          <span class="icon"><IconSearch /></span>
          <input
            value={props.filter.query}
            onInput={(e) => props.setFilter({ ...props.filter, query: e.currentTarget.value })}
            placeholder="id, host, alias…"
            aria-label="Search models"
          />
        </label>
        <Segmented
          label="Source"
          options={SOURCES}
          value={props.filter.source}
          onChange={(source) => props.setFilter({ ...props.filter, source })}
        />
        <Segmented
          label="State"
          options={STATES}
          value={props.filter.state}
          onChange={(state) => props.setFilter({ ...props.filter, state })}
        />
        <span class="spacer" />
        <a class="action secondary" href="/v1/models" target="_blank" rel="noopener">
          <span class="icon"><IconExternalLink /></span> /v1/models
        </a>
        <Button variant="primary" onClick={() => props.actions.add()}>
          <span class="icon"><IconPlus /></span> Add a model
        </Button>
      </div>

      <Show when={shown().length > 0}>
        <div class="table-wrap">
          <table class="data-table t-catalog">
            {/* Without a colgroup each of the nine columns got an equal 11%, and the model id, the
                one thing a row is about, was cut to "bge-reranker-v2…". */}
            <colgroup>
              <col class="mg-c-model" /><col class="mg-c-source" /><col class="mg-c-kind" /><col class="mg-c-where" />
              <col class="mg-c-health" /><col class="mg-c-price" /><col class="mg-c-tenants" />
              <Show when={anyRequests()}><col class="mg-c-requests" /></Show>
              <col class="mg-c-actions" />
            </colgroup>
            <thead>
              <tr>
                <th>Model</th>
                <th>Source</th>
                <th>Kind</th>
                <th>Where it runs</th>
                <th>Health</th>
                <th
                  class="num"
                  title="Price per million: input/output tokens, or audio seconds (transcription) and characters (speech)"
                >
                  Price per 1M
                </th>
                <th>Tenants allowed</th>
                <Show when={anyRequests()}>
                  <th class="num" title={requestsTitle()}>{requestsHeading()}</th>
                </Show>
                <th class="cell-actions"><span class="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              <For each={shown()}>
                {(row) => (
                  <tr class="click-row" onClick={() => props.actions.openModel(row.id)}>
                    <td class="cell-code">
                      <span class="cell-code-inner">
                        <button
                          type="button"
                          class="link-btn mg-model-link"
                          onClick={(e) => {
                            e.stopPropagation();
                            props.actions.openModel(row.id);
                          }}
                        >
                          <code title={row.id}>{row.id}</code>
                        </button>
                      </span>
                      <Show when={isStaged(modelStateChangeId(row.id)) || isStaged(modelEditChangeId(row.id))}>
                        {' '}
                        <Chip tone="accent" title="A change to this model waits in the change tray">staged</Chip>
                      </Show>
                    </td>
                    <td>
                      <Show when={row.paid} fallback={<span>Self-hosted</span>}>
                        <Chip tone="warn" title="Each request is billed to the company key">{row.sourceLabel}</Chip>
                      </Show>
                    </td>
                    <td><Chip>{row.kind}</Chip></td>
                    <td class="col-truncate" title={row.where}>{row.where}</td>
                    <td>
                      <Chip tone={row.health.tone} dot>{row.health.label}</Chip>
                    </td>
                    <td class="num">{row.price}</td>
                    <td class="col-truncate" title={row.tenants?.join(', ') ?? 'The access grid is not loaded'}>
                      {tenantsText(row.tenants)}
                    </td>
                    <Show when={anyRequests()}>
                      <td class="num">{row.requests24h === null ? '—' : formatNum(row.requests24h)}</td>
                    </Show>
                    <td class="cell-actions" onClick={(e) => e.stopPropagation()}>
                      <span class="row-actions">
                        <Show
                          when={row.stopped}
                          fallback={
                            <Button
                              variant="ghost"
                              size="sm"
                              title={row.paid ? 'Stop offering this paid model: staged in the change tray' : 'Stop serving this model: staged in the change tray'}
                              aria-label="Stop model"
                              onClick={() => props.actions.stageState(row.id, 'stop')}
                            >
                              {/* Nothing runs on our GPUs for a paid model, so "Stop" read as if it would. */}
                              {row.paid ? 'Disable' : 'Stop'}
                            </Button>
                          }
                        >
                          <Button
                            variant="ghost"
                            size="sm"
                            title={row.paid ? 'Offer this paid model again: staged in the change tray' : 'Start serving this model: staged in the change tray'}
                            aria-label="Start model"
                            onClick={() => props.actions.stageState(row.id, 'start')}
                          >
                            {row.paid ? 'Enable' : 'Start'}
                          </Button>
                        </Show>
                      </span>
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
      </Show>

      <Show when={shown().length === 0 && !props.loading}>
        <div class="empty-state">
          <span class="empty-state-icon icon"><IconCpu /></span>
          <p>
            {props.rows.length > 0
              ? 'No models match these filters.'
              : 'No models registered. Add one to start routing inference traffic.'}
          </p>
          <Show when={props.rows.length === 0}>
            <Button onClick={() => props.actions.add()}><span class="icon"><IconPlus /></span> Add your first model</Button>
          </Show>
        </div>
      </Show>
      <p class="hint">
        Paid models are added from their provider's catalogue, with the price filled in: open the provider under Paid providers.
      </p>
    </>
  );
}
