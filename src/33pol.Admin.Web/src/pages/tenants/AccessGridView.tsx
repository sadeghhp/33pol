import { For, Show, createMemo, onMount } from 'solid-js';
import { A, useSearchParams } from '@solidjs/router';
import { Button, Select } from '../../components/primitives';
import { IconRefresh, IconSearch } from '../../components/icons';
import {
  REASON_MARK,
  allowedCount,
  cellFor,
  cellMark,
  cellVisible,
  filterFromParams,
  filterMatrix,
  filterToParams,
  keyName,
  unionModels,
  type MatrixCell,
  type MatrixFilter,
  type MatrixKey,
  type MatrixModel,
  type TenantMatrix,
} from '../../domain/accessMatrix';
import { formatNum } from '../../domain/format';
import { focusForCell } from '../../domain/tenantKeys';
import { loadAccessMatrix, useAccessMatrixStore } from '../../stores/accessMatrix';
import { openKeyDrawer } from '../../stores/keyDrawer';
import { useKeysStore } from '../../stores/keys';
import '../../styles/access.css';

const OUTCOMES = [
  { value: '', label: 'Allowed and refused' },
  { value: 'allowed', label: 'Allowed only' },
  { value: 'refused', label: 'Refused only' },
];

const cellClass = (cell: MatrixCell) => (cell.allowed ? 'is-allowed' : cell.reason === 'model_stopped' ? 'is-stopped' : 'is-refused');

const cellLabel = (cell: MatrixCell) => (cell.allowed ? 'Allowed' : cell.reason ? REASON_MARK[cell.reason].label : 'Refused');

/**
 * Which key of which tenant may call which model, in one grid: the "Access grid" view of the
 * Tenants and keys page. Each cell is the gateway's own answer; opening one opens the key drawer
 * at the check that refused, with the checks it ran.
 */
export function AccessGridView(props: { operator: boolean }) {
  const store = useAccessMatrixStore();
  const keys = useKeysStore();
  const [params, setParams] = useSearchParams();
  const filter = createMemo(() => filterFromParams(params));
  const setFilter = (patch: Partial<MatrixFilter>) => setParams(filterToParams({ ...filter(), ...patch }), { replace: true });
  const view = createMemo(() => filterMatrix(store.tenants(), filter()));

  const providerOptions = createMemo(() => {
    const seen = new Map<string, string>();
    for (const m of unionModels(store.tenants())) seen.set(m.provider, m.providerDisplayName);
    return [{ value: '', label: 'All providers' }, ...[...seen].map(([value, label]) => ({ value, label }))];
  });

  const keyCount = createMemo(() => view().tenants.reduce((n, t) => n + t.keys.length, 0));

  onMount(() => void loadAccessMatrix());

  const openCell = (tenant: TenantMatrix, key: MatrixKey, model: MatrixModel, cell: MatrixCell) => {
    const row = keys.keyById(key.id) ?? {
      id: key.id,
      label: key.label,
      keyPrefix: key.keyPrefix,
      assignee: key.assignee,
      role: 'Inference',
      isRevoked: key.status !== 'active',
      // A tenant's own admin acts on its own tenant; naming it would be refused.
      tenantId: props.operator ? tenant.tenantId : '',
      tenantName: tenant.tenantName,
    };
    void openKeyDrawer(row, { tenant, model, cell, focus: focusForCell(cell) });
  };

  return (
    <div id="panel-access" class="tk-grid">
      <p class="page-sub">
        Which key may call which model, as the gateway would answer right now. Open a cell to see why, in the key's drawer.
      </p>
      <div class="toolbar">
        <label class="filter-field">
          <span class="icon"><IconSearch /></span>
          <input
            placeholder="tenant, key, assignee or model…"
            aria-label="Find a tenant, key or model"
            value={filter().query}
            onInput={(e) => setFilter({ query: e.currentTarget.value })}
          />
        </label>
        <Select
          id="access-provider"
          aria-label="Provider"
          class="inline-select"
          options={providerOptions()}
          value={filter().provider}
          onChange={(v) => setFilter({ provider: v })}
        />
        <Select
          id="access-outcome"
          aria-label="Outcome"
          class="inline-select"
          options={OUTCOMES}
          value={filter().outcome}
          onChange={(v) => setFilter({ outcome: v as MatrixFilter['outcome'] })}
        />
        <label class="checkbox-row am-inactive">
          <input
            type="checkbox"
            checked={filter().showInactive}
            onChange={(e) => setFilter({ showInactive: e.currentTarget.checked })}
          />
          <span>Revoked and expired keys</span>
        </label>
        <span class="spacer" />
        <Button variant="secondary" onClick={() => void loadAccessMatrix()} disabled={store.loading()}>
          <span class="icon"><IconRefresh /></span> Refresh grid
        </Button>
      </div>

      <ul class="am-legend" aria-label="Legend">
        <li><span class="am-cell is-allowed">✓</span> Allowed</li>
        <li><span class="am-cell is-refused">P</span> Provider closed</li>
        <li><span class="am-cell is-refused">T</span> Not on the tenant's list</li>
        <li><span class="am-cell is-refused">K</span> Not on the key's list</li>
        <li><span class="am-cell is-stopped">S</span> Model stopped</li>
      </ul>

      <Show when={store.loadError()}>
        <p class="notice error" role="alert">
          {store.loadError()}{' '}
          <button type="button" class="rl-link" onClick={() => void loadAccessMatrix()}>Retry</button>
        </p>
      </Show>

      <Show when={store.loading() && !store.loaded()}>
        <p class="loading-hint">Loading access…</p>
      </Show>

      <Show when={store.loaded() && !store.loadError()}>
        <Show
          when={view().models.length && view().tenants.length}
          fallback={
            <p class="hint am-empty">
              {unionModels(store.tenants()).length === 0
                ? 'No models are registered yet. Add one on the Routing page and its access shows here.'
                : 'Nothing matches. Clear the search or the filters to see every key.'}
            </p>
          }
        >
          <p class="hint flush am-count">
            {formatNum(keyCount())} {keyCount() === 1 ? 'key' : 'keys'} · {formatNum(view().models.length)}{' '}
            {view().models.length === 1 ? 'model' : 'models'}
          </p>
          <div class="table-wrap am-wrap">
            <table class="data-table am-table" style={{ 'min-width': `${14 + view().models.length * 6.5}rem` }}>
              <colgroup>
                <col class="am-col-name" />
                <For each={view().models}>{() => <col class="am-col-model" />}</For>
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" class="am-name">Tenant / key</th>
                  <For each={view().models}>
                    {(m) => (
                      <th scope="col" class="am-model" title={m.id}>
                        <span class="am-model-id">{m.id}</span>
                        <span class="am-model-provider">
                          {m.providerDisplayName}
                          <Show when={!m.serving}> · stopped</Show>
                        </span>
                      </th>
                    )}
                  </For>
                </tr>
              </thead>
              <For each={view().tenants}>
                {(row) => (
                  <tbody class="am-group">
                    <tr class="am-tenant">
                      <th scope="rowgroup" class="am-name">
                        <Show when={props.operator} fallback={<span>{row.tenant.tenantName}</span>}>
                          <A href={`/tenants/${encodeURIComponent(row.tenant.tenantId)}`}>{row.tenant.tenantName}</A>
                        </Show>
                        <Show when={!row.tenant.tenantRestricted}>
                          <span class="tag muted" title="The tenant has no model list of its own: every self-hosted model is open to it.">
                            all self-hosted
                          </span>
                        </Show>
                      </th>
                      <Show
                        when={!row.tenant.error}
                        fallback={
                          <td colSpan={view().models.length} class="am-error">
                            {row.tenant.error}
                          </td>
                        }
                      >
                        <For each={view().models}>
                          {(m) => (
                            <td class="am-summary">
                              {allowedCount(row.tenant, row.keys, m.id)}/{row.keys.length}
                            </td>
                          )}
                        </For>
                      </Show>
                    </tr>
                    <Show when={!row.tenant.error && row.keys.length === 0}>
                      <tr>
                        <td class="am-name am-key hint">No inference keys</td>
                        <td colSpan={view().models.length} />
                      </tr>
                    </Show>
                    <For each={row.keys}>
                      {(key) => (
                        <tr class="am-key-row" classList={{ off: key.status !== 'active' }}>
                          <th scope="row" class="am-name am-key" title={key.assignee || undefined}>
                            <span class="am-key-label">{keyName(key)}</span>
                            <Show when={key.label}>
                              <code class="am-prefix">{key.keyPrefix}</code>
                            </Show>
                            <Show when={key.status !== 'active'}>
                              <span class="tag muted">{key.status}</span>
                            </Show>
                          </th>
                          <For each={view().models}>
                            {(m) => {
                              const cell = () => cellFor(row.tenant, key, m.id);
                              return (
                                <td class="am-td">
                                  <Show when={cellVisible(cell(), filter().outcome) ? cell() : null}>
                                    {(c) => (
                                      <button
                                        type="button"
                                        class={`am-cell ${cellClass(c())}`}
                                        aria-label={`${keyName(key)}, ${m.id}: ${cellLabel(c())}`}
                                        title={cellLabel(c())}
                                        onClick={() => openCell(row.tenant, key, m, c())}
                                      >
                                        {cellMark(c())}
                                      </button>
                                    )}
                                  </Show>
                                </td>
                              );
                            }}
                          </For>
                        </tr>
                      )}
                    </For>
                  </tbody>
                )}
              </For>
            </table>
          </div>
        </Show>
      </Show>
    </div>
  );
}
