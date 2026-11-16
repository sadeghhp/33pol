import { For, Show } from 'solid-js';
import { Button, Chip, Segmented } from '../../components/primitives';
import { IconCpu, IconExternalLink, IconPlus, IconSearch } from '../../components/icons';
import { formatNum } from '../../domain/format';
import { filterCatalog, type CatalogFilter, type CatalogRow, type SourceFilter, type StateFilter } from '../../domain/modelsCatalog';
import { isStaged, modelEditChangeId, modelStateChangeId } from '../../stores/modelsAndGpus';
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
            <thead>
              <tr>
                <th>Model</th>
                <th>Source</th>
                <th>Kind</th>
                <th>Where it runs</th>
                <th>Health</th>
                <th class="num">Price in/out (1M)</th>
                <th>Tenants allowed</th>
                <Show when={anyRequests()}>
                  <th class="num" title="Requests in the last 24 hours, from the gateway's summary">Requests, 24 h</th>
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
                    <td><span class="tag">{row.kind}</span></td>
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
                            <Button variant="ghost" size="sm" title="Stop model" aria-label="Stop model" onClick={() => props.actions.askState(row.id, 'stop')}>
                              Stop
                            </Button>
                          }
                        >
                          <Button variant="ghost" size="sm" title="Start model" aria-label="Start model" onClick={() => props.actions.askState(row.id, 'start')}>
                            Start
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
