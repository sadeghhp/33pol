import { For, Show, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { A, useNavigate, useSearchParams } from '@solidjs/router';
import { GatewaySpend } from '../../components/overview/OverviewCards';
import { Button, Chip, Field, Segmented, Select, StatTile, Switch } from '../../components/primitives';
import { IconBarChart, IconClock, IconDownload, IconKey } from '../../components/icons';
import { formatCost, formatNum, formatSharePct, plural } from '../../domain/format';
import {
  DEFAULT_ROLLUP_SORT,
  axisLabelIndexes,
  compactNumber,
  costCenterSuggestions,
  costSplit,
  dailyUsageSeries,
  formatLocalTime,
  formatUtcTime,
  nextRollupSort,
  niceAxis,
  rangeDaysLabel,
  shortDayLabel,
  sortRollups,
  type ChartMetric,
  type RollupSort,
  type RollupSortKey,
} from '../../domain/usageReport';
import { keyPickerOptions } from '../../domain/tenantKeys';
import { fetchAllKeys, type TenantOption } from '../../stores/keys';
import { useModelOptions } from '../../stores/modelOptions';
import { loadProviders, useProvidersStore } from '../../stores/providers';
import { isTenantAdmin } from '../../stores/session';
import {
  EVENTS_PAGE,
  ROLLUP_PAGE,
  activateUsagePage,
  applyHashUsageParams,
  disposeUsagePage,
  usagePresetRange,
  useUsageStore,
} from '../../stores/usage';
import '../../styles/usage.css';

type Preset = '1' | '7' | '30' | 'mtd' | 'custom';

const PRESETS: { value: Preset; label: string }[] = [
  { value: '1', label: 'Today' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: 'mtd', label: 'This month' },
  { value: 'custom', label: 'Custom' },
];

const ROLLUP_COLUMNS: { key: RollupSortKey; label: string; num?: boolean; operatorOnly?: boolean }[] = [
  { key: 'date', label: 'Date (UTC)' },
  { key: 'model', label: 'Model' },
  { key: 'tenant', label: 'Tenant', operatorOnly: true },
  { key: 'costCenter', label: 'Cost center' },
  { key: 'prompt', label: 'Prompt', num: true },
  { key: 'completion', label: 'Completion', num: true },
  { key: 'cost', label: 'Cost', num: true },
  { key: 'requests', label: 'Requests', num: true },
];

/**
 * Usage and cost: the billing ledger by UTC day. Every part of the page (tiles, chart, keys,
 * rollups, ledger, exports) honours the same filters, which take effect on Apply or a preset.
 */
export default function UsagePage() {
  const store = useUsageStore();
  const [params] = useSearchParams();
  const [keys, setKeys] = createSignal<Record<string, unknown>[]>([]);
  const [tenants, setTenants] = createSignal<TenantOption[]>([]);
  const [customRange, setCustomRange] = createSignal(false);
  const [metric, setMetric] = createSignal<ChartMetric>('cost');
  const [sort, setSort] = createSignal<RollupSort>(DEFAULT_ROLLUP_SORT);
  const [rollupShown, setRollupShown] = createSignal(ROLLUP_PAGE);
  const registryModels = useModelOptions();
  const operator = () => !isTenantAdmin();
  const navigate = useNavigate();

  onMount(async () => {
    applyHashUsageParams(params);
    activateUsagePage();
    void registryModels.load({ force: true });
    if (operator()) void loadProviders();
    try {
      // Every tenant's keys for an operator: the report spans all tenants, so its filter must too.
      const all = await fetchAllKeys();
      setKeys(all.items);
      setTenants(all.tenants);
    } catch {
      /* keys optional for filters */
    }
  });
  onCleanup(() => disposeUsagePage());

  // ---- filters ----
  const tenantLabel = (id: unknown) => {
    if (id == null || id === '') return 'anonymous';
    const t = tenants().find((x) => x.id === String(id));
    return t ? t.name || t.slug : `${String(id).slice(0, 8)}…`;
  };
  const showTenantFilter = () => operator() && tenants().length > 1;
  const tenantOptions = createMemo(() => [
    { value: '', label: 'All tenants' },
    ...tenants().map((t) => ({ value: t.id, label: t.name || t.slug })),
  ]);
  const keyOptions = createMemo(() => {
    const tenant = store.tenantId();
    // Archived and revoked keys stay pickable here: their past usage is still in the report.
    const rows = keyPickerOptions(
      keys().filter((k) => !tenant || String(k.tenantId ?? '') === tenant),
      { withTenant: !tenant, includeArchived: true },
    );
    return [{ value: '', label: 'All keys' }, ...rows];
  });
  const modelOptions = createMemo(() => {
    const ids = new Set([...registryModels.modelIds(), ...store.reportModelIds()]);
    if (store.modelId()) ids.add(store.modelId());
    return [{ value: '', label: 'All models' }, ...[...ids].sort((a, b) => a.localeCompare(b)).map((id) => ({ value: id, label: id }))];
  });
  const costCenters = createMemo(() => costCenterSuggestions(store.rollup(), keys()));

  const preset = (): Preset => {
    if (customRange()) return 'custom';
    for (const p of ['1', '7', '30', 'mtd'] as const) {
      const r = usagePresetRange(p === 'mtd' ? 'mtd' : Number(p));
      if (store.from() === r.from && store.to() === r.to) return p;
    }
    return 'custom';
  };
  const choosePreset = (p: Preset) => {
    if (p === 'custom') {
      setCustomRange(true);
      return;
    }
    setCustomRange(false);
    resetPaging();
    void store.setPreset(p === 'mtd' ? 'mtd' : Number(p));
  };
  const resetPaging = () => setRollupShown(ROLLUP_PAGE);
  const apply = () => {
    resetPaging();
    void store.loadReport();
  };
  const chooseTenant = (id: string) => {
    store.setTenantId(id);
    // A key of another tenant would give an empty report.
    if (id && store.apiKeyId() && !keys().some((k) => String(k.id) === store.apiKeyId() && String(k.tenantId ?? '') === id)) {
      store.setApiKeyId('');
    }
  };

  // ---- report ----
  const loading = () => store.phase() === 'loading';
  const blocked = () => !!store.rangeError();
  const totals = () => (store.summary()?.summary ?? null) as Record<string, number | undefined> | null;
  const currency = () => String(store.summary()?.currency ?? 'USD');
  const loaded = () => store.loadedSnapshot();

  // What was paid to outside providers this month, whatever range the report is set to.
  // An operator's view: a tenant's own key cannot read the providers.
  const paid = useProvidersStore();
  const paidProviders = createMemo(() => paid.providers().filter((p) => p.requestsThisMonth > 0 || p.openTenantCount > 0));
  const paidTotal = createMemo(() => paidProviders().reduce((sum, p) => sum + p.spentThisMonthUsd, 0));
  // The range's cost split into what providers bill and what self-hosted models cost at their
  // internal rate card; null when the split cannot be trusted (see costSplit).
  const split = createMemo(() =>
    costSplit(store.rollup(), registryModels.paidModelIds(), Number(totals()?.totalCost ?? 0)),
  );

  const days = createMemo(() => {
    const snap = loaded();
    return snap ? dailyUsageSeries(store.rollup(), snap.from, snap.to) : [];
  });
  const dayValue = (d: { cost: number; requests: number }) => (metric() === 'cost' ? d.cost : d.requests);
  const axis = createMemo(() => niceAxis(Math.max(0, ...days().map(dayValue))));
  const axisText = (v: number) => (metric() === 'cost' ? formatCost(v, currency()) : compactNumber(v));
  const dayLabels = createMemo(() => new Set(axisLabelIndexes(days().length, Math.min(5, days().length))));

  const keyById = createMemo(() => new Map(keys().map((k) => [String(k.id ?? ''), k])));
  const keyShareRows = createMemo(() => {
    const data = store.keyShares();
    const cur = String(data?.currency ?? currency());
    return ((data?.keys as Record<string, unknown>[]) ?? []).map((k) => {
      const anonymous = k.apiKeyId == null;
      const known = anonymous ? undefined : keyById().get(String(k.apiKeyId));
      const share = Math.max(0, Math.min(1, Number(k.requestShare) || 0));
      return {
        id: String(k.apiKeyId ?? 'anonymous'),
        name: anonymous ? 'anonymous' : String(k.label || k.keyPrefix || `${String(k.apiKeyId).slice(0, 8)}… (deleted)`),
        tenant: known?.tenantName ? String(known.tenantName) : '',
        assignee: String(k.assignee ?? '—'),
        requests: formatNum(k.requests),
        requestShare: formatSharePct(k.requestShare),
        barStyle: `width:${(share * 100).toFixed(1)}%`,
        tokens: formatNum(Number(k.promptTokens ?? 0) + Number(k.completionTokens ?? 0)),
        tokenShare: formatSharePct(k.tokenShare),
        cost: formatCost(k.totalCost, cur),
        // Nothing priced: a share of zero would read as "this key costs nothing".
        costShare: k.costShare == null ? '—' : formatSharePct(k.costShare),
        anonymous,
      };
    });
  });

  const columns = () => ROLLUP_COLUMNS.filter((c) => !c.operatorOnly || operator());
  const sortedRollups = createMemo(() => sortRollups(store.rollup(), sort(), tenantLabel));
  const shownRollups = createMemo(() => sortedRollups().slice(0, rollupShown()));
  const sortBy = (key: RollupSortKey) => setSort((s) => nextRollupSort(s, key));
  const ariaSort = (key: RollupSortKey) =>
    sort().key === key ? (sort().dir === 'asc' ? 'ascending' : 'descending') : 'none';

  const scopeLine = () => {
    const snap = loaded();
    if (!snap) return 'From the billing ledger, UTC days.';
    const parts = [`${snap.from} → ${snap.to} UTC`];
    if (snap.tenantId) parts.push(`tenant ${tenantLabel(snap.tenantId)}`);
    else if (operator()) parts.push('every tenant');
    if (snap.apiKeyId) parts.push(`key ${keyOptions().find((o) => o.value === snap.apiKeyId)?.label ?? snap.apiKeyId.slice(0, 8)}`);
    if (snap.modelId) parts.push(`model ${snap.modelId}`);
    if (snap.costCenter) parts.push(`cost center ${snap.costCenter}`);
    if (operator()) parts.push(snap.includeAnonymous ? 'anonymous included' : 'anonymous left out');
    return parts.join(' · ');
  };

  const exportButton = (dataset: 'rollups' | 'events', format: 'csv' | 'json') => (
    <Button variant="secondary" size="sm" disabled={blocked()} onClick={() => void store.exportDataset(dataset, format)}>
      <span class="icon"><IconDownload /></span> {format.toUpperCase()}
    </Button>
  );

  return (
    <section class="page us-page" id="panel-usage">
      <header class="page-header">
        <div class="titles">
          <p class="eyebrow">Money</p>
          <h2>Usage and cost</h2>
          <p class="page-sub">{scopeLine()}</p>
        </div>
        <div class="page-actions us-exports">
          <span class="us-export-group" role="group" aria-label="Export daily rollups">
            <span class="us-export-label">Rollups</span>
            {exportButton('rollups', 'csv')}
            {exportButton('rollups', 'json')}
          </span>
          <span class="us-export-group" role="group" aria-label="Export billing events">
            <span class="us-export-label">Events</span>
            {exportButton('events', 'csv')}
            {exportButton('events', 'json')}
          </span>
        </div>
      </header>

      <div class="card us-filters">
        <div class="us-filter-row">
          <Segmented label="Date range" options={PRESETS} value={preset()} onChange={choosePreset} />
          <Show when={preset() === 'custom'}>
            <Field label="From" class="us-field-date">
              <input type="date" aria-label="From" value={store.from()} onInput={(e) => store.setFrom(e.currentTarget.value)} />
            </Field>
            <Field label="To" class="us-field-date">
              <input type="date" aria-label="To" value={store.to()} onInput={(e) => store.setTo(e.currentTarget.value)} />
            </Field>
          </Show>
        </div>
        <div class="us-filter-row">
          <Show when={showTenantFilter()}>
            <Field label="Tenant">
              <Select aria-label="Tenant" options={tenantOptions()} value={store.tenantId()} onChange={chooseTenant} />
            </Field>
          </Show>
          <Field label="API key">
            <Select aria-label="API key" options={keyOptions()} value={store.apiKeyId()} onChange={(v) => store.setApiKeyId(v)} />
          </Field>
          <Field label="Model">
            <Select aria-label="Model" options={modelOptions()} value={store.modelId()} onChange={(v) => store.setModelId(v)} />
          </Field>
          <Field label="Cost center">
            <input
              type="search"
              aria-label="Cost center"
              list="us-cost-centers"
              placeholder="Exact name or (none)"
              value={store.costCenter()}
              onInput={(e) => store.setCostCenter(e.currentTarget.value)}
              onKeyDown={(e) => e.key === 'Enter' && !blocked() && apply()}
            />
            <datalist id="us-cost-centers">
              <For each={costCenters()}>{(cc) => <option value={cc} />}</For>
            </datalist>
          </Field>
          <Show when={operator()}>
            <Switch
              label="Include anonymous usage"
              hint="Requests to public models sent without a key"
              checked={store.includeAnonymous()}
              onChange={(on) => store.setIncludeAnonymous(on)}
            />
          </Show>
          <span class="spacer" />
          <Button onClick={apply} disabled={blocked() || loading()}>{loading() ? 'Loading…' : 'Apply'}</Button>
        </div>
        <Show when={store.rangeError()}>
          <p class="field-error" role="alert">{store.rangeError()}</p>
        </Show>
      </div>

      <Show when={store.unpricedModelIds().length > 0}>
        <div class="card us-banner" role="status">
          <Chip tone="warn">Unpriced</Chip>
          <span class="us-banner-text">
            {store.unpricedModelIds().join(', ')} {store.unpricedModelIds().length === 1 ? 'has' : 'have'} usage in this range but no
            rate card, so {store.unpricedModelIds().length === 1 ? 'its' : 'their'} cost shows as —.
          </span>
          <Show when={operator() && store.unpricedModelIds().length === 1}>
            <A class="action secondary sm" href={`/models-and-gpus?model=${encodeURIComponent(store.unpricedModelIds()[0])}`}>
              Open model
            </A>
          </Show>
        </div>
      </Show>

      <Show when={operator() && paidProviders().length > 0}>
        <p class="notice us-paid">
          <strong>Paid providers, this month: {formatCost(paidTotal())}.</strong>{' '}
          <For each={paidProviders()}>
            {(p, i) => (
              <>
                {i() > 0 ? ' · ' : ''}
                <A class="rl-link" href={`/models-and-gpus?tab=providers&provider=${encodeURIComponent(p.provider)}`}>
                  {p.displayName} {formatCost(p.spentThisMonthUsd)}
                </A>
              </>
            )}
          </For>
          . Included in the totals here; each provider's drawer splits it by tenant, key and model.
        </p>
      </Show>

      <Show when={totals()}>
        {(t) => (
          <div class="us-tiles">
            <StatTile
              label={`Cost, ${loaded() ? rangeDaysLabel(loaded()!.from, loaded()!.to) : 'selected range'}`}
              value={formatCost(t().totalCost ?? 0, currency())}
              trend={
                split()
                  ? `${formatCost(split()!.paid, currency())} paid to providers · ${formatCost(split()!.internal, currency())} self-hosted at internal rates`
                  : 'Paid providers and self-hosted models at their internal rates'
              }
              title="Self-hosted models are priced from their rate card, an internal chargeback figure; only the paid-provider part is billed by someone outside."
            />
            <StatTile
              label="Projected this month"
              value={store.forecast() ? formatCost(store.forecast()!.projectedMonthlyCost, store.forecast()!.currency) : '—'}
              trend={
                store.forecast()
                  ? `${formatCost(store.forecast()!.monthToDateCost, store.forecast()!.currency)} so far · ${formatCost(store.forecast()!.averageDailyCost, store.forecast()!.currency)}/day over the last ${store.forecast()!.trailingDays} days`
                  : 'No forecast from this gateway'
              }
            />
            <StatTile
              label="Requests"
              value={<span title={formatNum(t().totalRequests ?? 0)}>{compactNumber(t().totalRequests ?? 0)}</span>}
              trend={Number(t().anonymousRequests ?? 0) > 0 ? `${formatNum(t().anonymousRequests)} anonymous` : 'recorded inference calls'}
            />
            <StatTile
              label="Tokens"
              value={
                <span title={formatNum(Number(t().totalPromptTokens ?? 0) + Number(t().totalCompletionTokens ?? 0))}>
                  {compactNumber(Number(t().totalPromptTokens ?? 0) + Number(t().totalCompletionTokens ?? 0))}
                </span>
              }
              trend={`${compactNumber(t().totalPromptTokens ?? 0)} prompt · ${compactNumber(t().totalCompletionTokens ?? 0)} completion`}
            />
          </div>
        )}
      </Show>

      <div class="card us-chart-card">
        <div class="us-card-head">
          <h3>{metric() === 'cost' ? 'Cost per day' : 'Requests per day'}</h3>
          <Segmented
            label="Chart shows"
            options={[
              { value: 'cost' as const, label: 'Cost' },
              { value: 'requests' as const, label: 'Requests' },
            ]}
            value={metric()}
            onChange={setMetric}
          />
        </div>
        {/* While a report loads the series is all zeros, and an empty $0–$1 chart read as "nothing was
            spent"; say it is loading until there is something to draw. */}
        <Show
          when={days().length > 0 && !(loading() && days().every((d) => dayValue(d) === 0))}
          fallback={<p class="hint us-chart-pending">{loading() ? 'Loading the report…' : 'No range loaded yet.'}</p>}
        >
          <div class="us-chart" role="img" aria-label={`${metric() === 'cost' ? 'Cost' : 'Requests'} per UTC day, ${days().length} days`}>
            <div class="us-yaxis" aria-hidden="true">
              <For each={[...axis().ticks].reverse()}>{(v) => <span>{axisText(v)}</span>}</For>
            </div>
            <div class="us-plot">
              <div class="us-grid" aria-hidden="true">
                <For each={axis().ticks}>{() => <span />}</For>
              </div>
              <div class="us-bars">
                <For each={days()}>
                  {(d) => (
                    <div
                      class="us-bar-col"
                      title={`${d.date}: ${formatCost(d.cost, currency())} · ${plural(d.requests, 'request')} · ${plural(d.tokens, 'token')}`}
                    >
                      <div
                        class="us-bar"
                        classList={{ 'is-zero': dayValue(d) === 0 }}
                        style={{ height: `${Math.min(100, (dayValue(d) / axis().top) * 100)}%` }}
                      />
                    </div>
                  )}
                </For>
              </div>
              <div class="us-xaxis" aria-hidden="true">
                <For each={days()}>{(d, i) => <span>{dayLabels().has(i()) ? shortDayLabel(d.date) : ''}</span>}</For>
              </div>
            </div>
          </div>
        </Show>
      </div>

      <div class="card us-table-card">
        <div class="us-card-head">
          <h3>{store.modelId() ? `Who uses ${store.modelId()} most` : 'Who uses it most'}</h3>
          <span class="hint flush">By API key, largest first; select a model to see which keys drive its traffic.</span>
        </div>
        <Show
          when={keyShareRows().length > 0}
          fallback={
            <Show when={!loading()}>
              <div class="empty-state">
                <span class="empty-state-icon icon"><IconKey /></span>
                <p>No keyed usage matches these filters.</p>
              </div>
            </Show>
          }
        >
          <div class="table-wrap">
            <table class="data-table t-usage-keys">
              <thead>
                <tr>
                  <th>Key</th>
                  <th>Assignee</th>
                  <th class="num">Requests</th>
                  <th class="num">Tokens (share)</th>
                  <th class="num">Cost (share)</th>
                  <th class="us-col-share">Share of requests</th>
                </tr>
              </thead>
              <tbody>
                <For each={keyShareRows()}>
                  {(row) => (
                    <tr>
                      <td>
                        <Show when={row.anonymous} fallback={<b>{row.name}</b>}>
                          <Chip>anonymous</Chip>
                        </Show>
                        <Show when={row.tenant && !store.loadedSnapshot()?.tenantId}>
                          <span class="muted"> · {row.tenant}</span>
                        </Show>
                      </td>
                      <td>{row.assignee}</td>
                      <td class="num">{row.requests}</td>
                      <td class="num">{row.tokens} <span class="muted">{row.tokenShare}</span></td>
                      <td class="num">{row.cost} <span class="muted">{row.costShare}</span></td>
                      <td>
                        <div class="share-cell">
                          <span class="load-track"><span class="load-fill" style={row.barStyle} /></span>
                          <span class="share-pct">{row.requestShare}</span>
                        </div>
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </Show>
      </div>

      <div class="card us-table-card">
        <div class="us-card-head">
          <h3>Daily rollups</h3>
          <Show when={store.rollup().length > 0}>
            <span class="hint flush">
              {formatNum(Math.min(rollupShown(), store.rollup().length))} of {formatNum(store.rollup().length)}{' '}
              {store.rollup().length === 1 ? 'row' : 'rows'}
            </span>
          </Show>
        </div>
        <Show
          when={store.rollup().length > 0}
          fallback={
            <Show when={!loading()}>
              <div class="empty-state">
                <span class="empty-state-icon icon"><IconBarChart /></span>
                <p>No usage in this date range. Try widening the range or clearing filters.</p>
              </div>
            </Show>
          }
        >
          <div class="table-wrap">
            <table class="data-table t-usage-rollups">
              <thead>
                <tr>
                  <For each={columns()}>
                    {(c) => (
                      <th classList={{ num: !!c.num }} aria-sort={ariaSort(c.key)}>
                        <button type="button" class="us-sort" onClick={() => sortBy(c.key)}>
                          {c.label}
                          <span class="us-sort-mark" aria-hidden="true">
                            {sort().key === c.key ? (sort().dir === 'asc' ? '▲' : '▼') : ''}
                          </span>
                        </button>
                      </th>
                    )}
                  </For>
                </tr>
              </thead>
              <tbody>
                <For each={shownRollups()}>
                  {(row) => {
                    const unpriced = () => store.unpricedModelIds().includes(String(row.modelId ?? ''));
                    return (
                      <tr>
                        <td class="nowrap">{String(row.usageDate ?? row.date ?? '—')}</td>
                        <td>{String(row.modelId ?? row.model ?? '—')}</td>
                        <Show when={operator()}>
                          <td>{tenantLabel(row.tenantId)}</td>
                        </Show>
                        <td>{String(row.costCenter ?? '—')}</td>
                        <td class="num">{formatNum(row.promptTokens)}</td>
                        <td class="num">{formatNum(row.completionTokens)}</td>
                        <td classList={{ num: true, muted: unpriced() }} title={unpriced() ? 'Unpriced: no rate card for this model' : ''}>
                          {unpriced() ? '—' : formatCost(row.totalCost ?? row.cost, row.currency as string | undefined)}
                        </td>
                        <td class="num">{formatNum(row.requestCount ?? row.count)}</td>
                      </tr>
                    );
                  }}
                </For>
              </tbody>
            </table>
          </div>
          <Show when={rollupShown() < store.rollup().length}>
            <div class="toolbar mt-2">
              <Button variant="secondary" size="sm" onClick={() => setRollupShown((n) => n + ROLLUP_PAGE)}>
                Show {Math.min(ROLLUP_PAGE, store.rollup().length - rollupShown())} more
              </Button>
            </div>
          </Show>
        </Show>
      </div>

      <div class="card us-table-card">
        <div class="us-card-head">
          <h3>Billing ledger</h3>
          <span class="hint flush">Newest first, times in UTC (your local time on hover).</span>
        </div>
        <Show
          when={store.events().length > 0}
          fallback={
            <Show when={!loading()}>
              <div class="empty-state">
                <span class="empty-state-icon icon"><IconClock /></span>
                <p>No billing events in this range.</p>
              </div>
            </Show>
          }
        >
          <div class="table-wrap">
            <table class="data-table t-usage-events">
              <thead>
                <tr>
                  <th>Time (UTC)</th>
                  <th>Key</th>
                  <th>Assignee</th>
                  <th>Model</th>
                  <th class="num">Prompt</th>
                  <th class="num">Completion</th>
                  <th class="num">Cost</th>
                </tr>
              </thead>
              <tbody>
                <For each={store.events()}>
                  {(row) => {
                    const anonymous = row.apiKeyId == null;
                    const time = row.recordedAt ?? row.timestampUtc ?? row.time;
                    const unpriced = row.totalCost == null && row.cost == null;
                    return (
                      <tr>
                        <td class="nowrap mono" title={formatLocalTime(time)}>{formatUtcTime(time)}</td>
                        <td>
                          <Chip mono tone={anonymous ? 'neutral' : 'accent'} title={anonymous ? 'No API key — public-model request' : String(row.apiKeyId)}>
                            {anonymous ? 'anonymous' : String(row.keyPrefix ?? `${String(row.apiKeyId).slice(0, 8)}…`)}
                          </Chip>
                        </td>
                        <td>{String(row.assignee ?? '—')}</td>
                        <td>{String(row.modelId ?? '—')}</td>
                        <td class="num">{formatNum(row.promptTokens ?? '—')}</td>
                        <td class="num">{formatNum(row.completionTokens ?? '—')}</td>
                        <td
                          classList={{ num: true, muted: unpriced }}
                          title={unpriced ? 'Unpriced — no rate card for this model when the request was recorded' : ''}
                        >
                          {formatCost(row.totalCost ?? row.cost, row.currency as string | undefined)}
                        </td>
                      </tr>
                    );
                  }}
                </For>
              </tbody>
            </table>
          </div>
          <Show when={store.eventsHasMore()}>
            <div class="toolbar mt-2">
              <Button variant="secondary" size="sm" onClick={() => void store.loadMoreEvents()} disabled={store.eventsLoadingMore()}>
                {store.eventsLoadingMore() ? 'Loading…' : `Load ${EVENTS_PAGE} more`}
              </Button>
            </div>
          </Show>
        </Show>
      </div>

      {/* Gateway-wide figures (every tenant, anonymous included), from the old Overview. */}
      <Show when={operator()}>
        <GatewaySpend
          navigate={navigate}
          onTenant={(id) => {
            chooseTenant(id);
            apply();
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
        />
      </Show>
    </section>
  );
}
