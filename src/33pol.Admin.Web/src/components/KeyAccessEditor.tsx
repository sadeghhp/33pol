import { For, Show, createSignal } from 'solid-js';
import {
  addPrefix,
  checkModel,
  describeDraft,
  grantsSnapshot,
  hasPattern,
  removePattern,
  setAllOfProvider,
  setProviderCap,
  setProviderOpen,
  useKeyGrantsStore,
} from '../stores/keyGrants';
import { parseKeyCap, providerPattern } from '../domain/keyGrants';
import type { DrawerFocus } from '../domain/tenantKeys';
import { formatCost } from '../domain/format';
import { ModelMultiSelect } from './ModelMultiSelect';
import { IconX } from './icons';
import { Button, Switch } from './primitives';

/**
 * What one key may call, top to bottom in the order the gateway checks it: providers, then
 * models, then a box to test one model. The editor of the key drawer; it holds the draft in
 * `stores/keyGrants` and the drawer stages it in the change tray as it changes.
 */
export function KeyAccessEditor(props: { subject: string; focus?: DrawerFocus }) {
  const grants = useKeyGrantsStore();
  const [prefix, setPrefix] = createSignal('');
  const [prefixError, setPrefixError] = createSignal('');
  const [probe, setProbe] = createSignal('');
  const removed = () => grants.choices().filter((c) => c.note === 'removed').length;
  const prefixes = () =>
    grants.patterns().filter((p) => !(grants.providers() ?? []).some((x) => providerPattern(x.provider) === p.toLowerCase()));
  const sentence = () => {
    const snap = grantsSnapshot();
    return snap ? describeDraft(snap.draft, snap.providers, props.subject) : grants.summary();
  };

  const submitPrefix = (e: Event) => {
    e.preventDefault();
    const error = addPrefix(prefix());
    setPrefixError(error ?? '');
    if (!error) setPrefix('');
  };

  return (
    <div class="ka-editor">
      <Show when={grants.loading()}><p class="loading-hint">Loading access…</p></Show>
      <Show when={!grants.loading()}>
        <Show when={grants.providers()?.length}>
          <section id="kd-providers" class="kd-block" classList={{ 'is-focus': props.focus === 'providers' }}>
            <h4 class="ka-step">1. Providers</h4>
            <p class="hint">Self-hosted models need no switch. A paid provider is closed until it is opened here.</p>
            <For each={grants.providers() ?? []}>
              {(p) => (
                <div class="kd-provider">
                  <Switch
                    label={p.displayName}
                    hint={p.tenantOpen ? 'Paid' : 'Closed for this tenant. An operator can open it.'}
                    checked={grants.isProviderOpen(p.provider)}
                    disabled={!p.tenantOpen}
                    onChange={(on) => setProviderOpen(p.provider, on)}
                  />
                  <Show when={p.forwardable === false}>
                    <p class="hint">The gateway does not forward {p.displayName}'s API yet, so opening it lets nothing through for now.</p>
                  </Show>
                  <Show when={p.tenantOpen && grants.isProviderOpen(p.provider)}>
                    <div class="ka-cap">
                      <label for={`ka-cap-${p.provider}`}>Monthly cap (USD)</label>
                      <input
                        id={`ka-cap-${p.provider}`}
                        type="text"
                        inputmode="decimal"
                        placeholder="no cap of its own"
                        value={grants.providerCap(p.provider)}
                        onInput={(e) => setProviderCap(p.provider, e.currentTarget.value)}
                      />
                    </div>
                    <Show when={parseKeyCap(grants.providerCap(p.provider), p.tenantMonthlyCapUsd).error}>
                      <p class="field-error">{parseKeyCap(grants.providerCap(p.provider), p.tenantMonthlyCapUsd).error}</p>
                    </Show>
                    <p class="hint">
                      Spent this month: {formatCost(p.spentThisMonthUsd ?? 0)}.{' '}
                      {p.tenantMonthlyCapUsd == null
                        ? 'The tenant has no cap, so only this one holds the key.'
                        : `The tenant's cap is ${formatCost(p.tenantMonthlyCapUsd)} for all of its keys together.`}
                      {' '}At the cap the key is refused until the month ends.
                    </p>
                  </Show>
                </div>
              )}
            </For>
          </section>
        </Show>

        <section id="kd-models" class="kd-block" classList={{ 'is-focus': props.focus === 'models' }}>
          <h4 class="ka-step">{grants.providers()?.length ? '2. Models' : 'Models'}</h4>
          <p class="hint">The models in service now. A stopped model is listed only while this key holds it.</p>
          <ModelMultiSelect
            choices={grants.choices()}
            selected={grants.selected()}
            onChange={(next) => grants.setSelected(next)}
          />
          <For each={(grants.providers() ?? []).filter((p) => grants.isProviderOpen(p.provider))}>
            {(p) => (
              <label class="checkbox-row">
                <input
                  type="checkbox"
                  checked={hasPattern(providerPattern(p.provider))}
                  onChange={(e) => setAllOfProvider(p.provider, e.currentTarget.checked)}
                />
                <span>All {p.displayName} models, including ones added later</span>
              </label>
            )}
          </For>

          <form class="ka-prefix" onSubmit={submitPrefix}>
            <input
              type="text"
              placeholder="qwen/"
              aria-label="Model id prefix"
              value={prefix()}
              onInput={(e) => setPrefix(e.currentTarget.value)}
            />
            <Button type="submit" variant="secondary" size="sm">Add prefix</Button>
          </form>
          <p class="hint">A prefix covers every model whose id starts with it, now and later.</p>
          <Show when={prefixError()}><p class="field-error">{prefixError()}</p></Show>
          <Show when={prefixes().length > 0}>
            <ul class="msel-chips" aria-label="Prefixes">
              <For each={prefixes()}>
                {(p) => (
                  <li class="tag msel-chip">
                    <span class="msel-id">{p}</span>
                    <button type="button" aria-label={`Remove ${p}`} onClick={() => removePattern(p)}><IconX /></button>
                  </li>
                )}
              </For>
            </ul>
          </Show>

          <Show when={grants.patterns().length > 0}>
            <p class="hint">Hold a model back from this key even though an entry above covers it.</p>
            <ModelMultiSelect
              label="Hold back models"
              choices={grants.deniedChoices()}
              selected={grants.denied()}
              onChange={(next) => grants.setDenied(next)}
            />
          </Show>

          <Show when={removed() > 0}>
            <p class="hint">A model marked removed is no longer registered. Its grant is dropped when you save.</p>
          </Show>
        </section>

        <p
          class="notice kd-effect"
          classList={{ warn: grants.selected().length === 0 && grants.patterns().length === 0 }}
          aria-live="polite"
        >
          {sentence()}
        </p>

        <Show when={grants.providers()}>
          <section class="kd-block">
            <h4 class="ka-step">Check a model</h4>
            <p class="hint">What the gateway answers this key now, from what is saved.</p>
            <form class="ka-prefix" onSubmit={(e) => { e.preventDefault(); void checkModel(probe()); }}>
              <input
                type="text"
                placeholder="Model name"
                aria-label="Model to check"
                value={probe()}
                onInput={(e) => setProbe(e.currentTarget.value)}
              />
              <Button type="submit" variant="secondary" size="sm" disabled={grants.checking() || !probe().trim()}>
                {grants.checking() ? 'Checking…' : 'Check'}
              </Button>
            </form>
            <Show when={grants.check()}>
              {(result) => (
                <p class="notice" classList={{ warn: !result().allowed }} role="status">
                  <strong>{result().allowed ? 'Allowed' : `Refused: ${result().reason ?? 'unknown'}`}</strong>
                  {' '}{result().message}
                </p>
              )}
            </Show>
          </section>
        </Show>
      </Show>
    </div>
  );
}
