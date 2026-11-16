import { For, Show, createEffect, on } from 'solid-js';
import { Button, Chip, Switch, type Tone } from '../../components/primitives';
import { formatCost, formatNum, formatSharePct, formatTime } from '../../domain/format';
import type { BackendRow, CatalogRow } from '../../domain/modelsCatalog';
import {
  capTone,
  connectionOf,
  creditText,
  describePeakPricing,
  isCreditLow,
  providerCap,
  providerStandby,
  type ConnectionState,
  type ProviderOverview,
} from '../../domain/providers';
import { isStaged, loadProviderCaps, stageStandby, standbyChangeId, useModelsAndGpusStore } from '../../stores/modelsAndGpus';
import { loadProviders, refreshProviderBalance, useProvidersStore } from '../../stores/providers';
import type { ModelActions } from './ModelsAndGpusPage';

const TONE: Record<ConnectionState, Tone> = { ok: 'ok', warn: 'warn', fail: 'bad', muted: 'neutral' };

const barPct = (ratio: number) => Math.min(100, Math.round((Number.isFinite(ratio) ? ratio : 1) * 100));

/** Paid providers, one card each: is it working, how much is left and spent, who may spend, its standby, its rates. */
export function ProvidersTab(props: { catalog: CatalogRow[]; backends: BackendRow[]; actions: ModelActions }) {
  const store = useProvidersStore();

  // The caps are read again whenever the provider list is (after a tenant's cap is saved, too).
  createEffect(on(store.providers, (list) => void loadProviderCaps(list)));

  return (
    <>
      <Show when={store.loadError()}>
        <p class="notice error" role="alert">
          {store.loadError()}{' '}
          <button type="button" class="rl-link" onClick={() => void loadProviders()}>Retry</button>
        </p>
      </Show>
      <Show when={store.loading() && !store.loaded()}>
        <p class="loading-hint">Loading providers…</p>
      </Show>
      <Show when={store.loaded()}>
        <Show when={store.providers().length > 0} fallback={<p class="hint">The gateway manages no paid provider.</p>}>
          <div class="pv-cards">
            <For each={store.providers()}>
              {(p) => <ProviderCard provider={p} catalog={props.catalog} backends={props.backends} actions={props.actions} />}
            </For>
          </div>
        </Show>
        <p class="hint">
          Each provider is closed to every caller until it is opened for a tenant and for a key. Self-hosted models
          need no switch and have no cap; they are on the Models tab.
        </p>
      </Show>
    </>
  );
}

function ProviderCard(props: { provider: ProviderOverview; catalog: CatalogRow[]; backends: BackendRow[]; actions: ModelActions }) {
  const page = useModelsAndGpusStore();
  const store = useProvidersStore();
  const p = () => props.provider;
  const connection = () => connectionOf(p());
  const cap = () => providerCap(page.providerAccess()[p().provider], p().spentThisMonthUsd);
  const standby = () => providerStandby(p().provider, props.backends);
  const rates = () => props.catalog.filter((r) => r.provider === p().provider);
  const peak = () => describePeakPricing(p());
  const capped = () => {
    const c = cap();
    return c?.kind === 'capped' ? c : null;
  };
  const uncappedText = () => {
    const c = cap();
    if (c?.kind === 'closed') return 'No monthly cap: closed to every tenant.';
    if (c?.kind === 'uncapped') {
      return `No monthly cap: ${c.uncappedTenants} of the ${c.openTenants} open ${c.openTenants === 1 ? 'tenant has' : 'tenants have'} none, so spend is held only by the credit left.`;
    }
    return '';
  };

  return (
    <article class="card pv-card" data-provider={p().provider} aria-labelledby={`pv-card-${p().provider}`}>
      <header class="pv-card-head">
        <h3 id={`pv-card-${p().provider}`}>{p().displayName}</h3>
        <Chip tone="warn">Paid</Chip>
        <span class="spacer" />
        <Chip tone={TONE[connection().state]} dot title={connection().detail}>{connection().label}</Chip>
      </header>

      <Show when={connection().detail && connection().state !== 'ok'}>
        <p class="notice" classList={{ warn: connection().state === 'warn' || connection().state === 'muted', error: connection().state === 'fail' }}>
          {connection().detail}
        </p>
      </Show>

      <dl class="pv-stats">
        <div class="pv-stat">
          <dt>Credit left</dt>
          <dd classList={{ 'is-warn': isCreditLow(p()) }}>{creditText(p())}</dd>
          <span class="pv-sub">
            <Show when={p().balance?.readAtUtc} fallback={isCreditLow(p()) ? `below ${formatCost(p().lowBalanceUsd)}` : ''}>
              read {formatTime(p().balance?.readAtUtc)}
            </Show>
          </span>
        </div>
        <div class="pv-stat">
          <dt>Spent this month</dt>
          <dd>{formatCost(p().spentThisMonthUsd)}</dd>
          <span class="pv-sub">{formatNum(p().requestsThisMonth)} requests</span>
        </div>
        <div class="pv-stat">
          <dt>Who can spend</dt>
          <dd>{p().openTenantCount > 0 ? `${formatNum(p().openTenantCount)} ${p().openTenantCount === 1 ? 'tenant' : 'tenants'}` : 'Nobody'}</dd>
          <span class="pv-sub">
            {p().openTenantCount > 0 ? `${formatNum(p().openKeyCount)} ${p().openKeyCount === 1 ? 'key' : 'keys'} opened` : 'closed to every tenant'}
          </span>
        </div>
      </dl>

      <div class="pv-capbar">
        <Show when={cap()} fallback={<p class="pv-sub">Reading the tenants' caps…</p>}>
          <Show when={capped()} fallback={<p class="pv-sub">{uncappedText()}</p>}>
            {(c) => (
              <>
                <div class="pv-capbar-label">
                  <span>Monthly cap {formatCost(c().totalUsd)}</span>
                  <span>{Number.isFinite(c().ratio) ? formatSharePct(c().ratio) : 'over'}</span>
                </div>
                <div
                  class={`bar bar-${capTone(c().ratio)}`}
                  role="meter"
                  aria-label={`${p().displayName} spend against the monthly cap`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={barPct(c().ratio)}
                >
                  <span style={{ width: `${barPct(c().ratio)}%` }} />
                </div>
                <span class="pv-sub">The open tenants' caps added up, this month in UTC.</span>
              </>
            )}
          </Show>
        </Show>
      </div>

      <div class="pv-standby">
        <Show
          when={standby().backends.length > 0}
          fallback={<p class="pv-sub">No self-hosted model falls back to {p().displayName}.</p>}
        >
          <Switch
            label="Standby: used only when self-hosted is down"
            hint={`${standby().backends.length} standby ${standby().backends.length === 1 ? 'backend' : 'backends'}: ${[...new Set(standby().backends.map((b) => b.modelId))].join(', ')}`}
            checked={standby().on}
            onChange={(on) => stageStandby(p(), standby().backends, on)}
          />
          <Show when={isStaged(standbyChangeId(p().provider))}>
            <Chip tone="accent">change staged</Chip>
          </Show>
        </Show>
      </div>

      <div class="pv-rates">
        <h4>Rates</h4>
        <Show when={rates().length > 0} fallback={<p class="pv-sub">No {p().displayName} model is registered yet.</p>}>
          <ul>
            <For each={rates().slice(0, 4)}>
              {(r) => (
                <li>
                  <button type="button" class="link-btn" onClick={() => props.actions.openModel(r.id)}><code>{r.id}</code></button>
                  <span classList={{ 'pv-low': r.price === 'no price' }}>{r.price}</span>
                </li>
              )}
            </For>
          </ul>
          <Show when={rates().length > 4}>
            <p class="pv-sub">and {rates().length - 4} more</p>
          </Show>
        </Show>
        <Show when={peak()}>{(pk) => <p class="pv-sub">{pk().text}</p>}</Show>
      </div>

      <footer class="pv-card-actions">
        <Button size="sm" onClick={() => props.actions.openProvider(p().provider)} aria-label={`Open ${p().displayName}`}>
          Caps, access and models
        </Button>
        <Show when={p().supportsBalance}>
          <Button size="sm" variant="secondary" disabled={store.busy()} onClick={() => void refreshProviderBalance(p().provider)}>
            Read balance now
          </Button>
        </Show>
      </footer>
    </article>
  );
}
