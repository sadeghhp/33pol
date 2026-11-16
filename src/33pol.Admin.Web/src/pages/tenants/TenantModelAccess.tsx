import { For, Show, createEffect, untrack } from 'solid-js';
import { A } from '@solidjs/router';
import { Button, Chip } from '../../components/primitives';
import { formatCost, formatNum } from '../../domain/format';
import { useChangesStore } from '../../stores/changes';
import {
  loadTenantGrants,
  setTenantProviderOpen,
  tenantGrantsChangeId,
  toggleModel,
  toggleRestricted,
  useTenantGrantsStore,
} from '../../stores/tenantGrants';

/**
 * Which models a tenant may call. Without a tenant id it edits the signed-in key's own tenant,
 * which is all a tenant's own admin can reach.
 */
export function TenantModelAccess(props: { tenantId?: string; tenantName?: string }) {
  const grants = useTenantGrantsStore();
  const changes = useChangesStore();
  const staged = () => changes.changes().some((c) => c.id === tenantGrantsChangeId(props.tenantId ?? ''));

  // Reloads when the tenant changes, and only then: the load reads signals of its own, and
  // tracking those here would start it again every time it stored what it had fetched.
  createEffect(() => {
    const tenantId = props.tenantId ?? '';
    untrack(() => void loadTenantGrants(tenantId, props.tenantName ?? ''));
  });

  const selectAll = () => {
    for (const m of grants.registryModels()) {
      if (!grants.selected().includes(m.id)) toggleModel(m.id);
    }
  };
  const clearAll = () => {
    for (const id of [...grants.selected()]) toggleModel(id);
  };

  return (
    <div class="card tn-access">
      <div class="card-title-row">
        <div>
          <h3>Model access</h3>
          <p class="hint">
            Which models {props.tenantName ? <strong>{props.tenantName}</strong> : 'this tenant'} may call. A key can be
            narrowed further on its own, never widened past its tenant.
          </p>
        </div>
      </div>
      <Show when={grants.loading()}><p class="loading-hint">Loading…</p></Show>
      <Show when={!grants.loading()}>
        <div class="tn-access-mode" role="radiogroup" aria-label="Model access">
          <label class="tn-choice" classList={{ active: !grants.restricted() }}>
            <input
              type="radio"
              name="tn-access-mode"
              checked={!grants.restricted()}
              onChange={() => toggleRestricted(false)}
            />
            <span>
              <b>All self-hosted models</b>
              <small>Every self-hosted model, including ones added later. Never a paid provider.</small>
            </span>
          </label>
          <label class="tn-choice" classList={{ active: grants.restricted() }}>
            <input
              type="radio"
              name="tn-access-mode"
              checked={grants.restricted()}
              onChange={() => toggleRestricted(true)}
            />
            <span>
              <b>Only chosen models</b>
              <small>A model added later stays closed to this tenant until it is ticked here.</small>
            </span>
          </label>
        </div>

        <Show when={grants.restricted()}>
          <div class="tn-access-head">
            <span class="hint flush">
              {formatNum(grants.selected().length)} of {formatNum(grants.registryModels().length)} models allowed
            </span>
            <span class="spacer" />
            <button type="button" class="rl-link" onClick={selectAll}>Select all</button>
            <button type="button" class="rl-link" onClick={clearAll}>Clear</button>
          </div>
          <div class="tn-model-grid">
            <For each={grants.registryModels()}>
              {(m) => (
                <label class="checkbox-row tn-model">
                  <input
                    type="checkbox"
                    checked={grants.selected().includes(m.id)}
                    onChange={() => toggleModel(m.id)}
                  />
                  <span title={m.id}>{m.id}</span>
                </label>
              )}
            </For>
          </div>
          <Show when={grants.selected().length === 0}>
            <p class="notice warn">
              Tick at least one model. To take all access away, clear the model access of the tenant's keys instead.
            </p>
          </Show>
        </Show>

        {/* Edits wait in the change tray with the rest; there is no Save of its own here. */}
        <Show when={staged()}>
          <div class="kd-staged" role="status">
            <span>This edit waits in the change tray. Nothing is saved yet.</span>
            <Button size="sm" onClick={() => changes.openTray()}>Review and save</Button>
          </div>
        </Show>

        <Show when={grants.providers().length > 0}>
          <h3>External providers</h3>
          <p class="hint">
            A paid provider is closed until an operator opens it for the tenant. Each key is then opened on its own.
          </p>
          <For each={grants.providers()}>
            {(p) => (
              <div class="tn-access-head">
                <span>{p.displayName}</span>
                <Chip tone="warn">Paid</Chip>
                <span class="hint flush">
                  {p.open ? `Open · ${formatNum(p.openKeyCount ?? 0)} ${p.openKeyCount === 1 ? 'key' : 'keys'} opened` : 'Closed'}
                  <Show when={p.open}>
                    {' · '}
                    {p.monthlyCapUsd == null
                      ? `${formatCost(p.spentThisMonthUsd ?? 0)} this month, no cap`
                      : `${formatCost(p.spentThisMonthUsd ?? 0)} of ${formatCost(p.monthlyCapUsd)} this month`}
                  </Show>
                </span>
                <span class="spacer" />
                <Show
                  when={props.tenantId}
                  fallback={<span class="hint flush">An operator can {p.open ? 'close' : 'open'} it.</span>}
                >
                  <A class="rl-link" href={`/providers/${encodeURIComponent(p.provider)}`}>Cap and spend</A>
                  <Button
                    variant={p.open ? 'danger' : 'secondary'}
                    size="sm"
                    disabled={grants.saving()}
                    onClick={() => void setTenantProviderOpen(p.provider, !p.open)}
                  >
                    {p.open ? `Close ${p.displayName}` : `Open ${p.displayName}`}
                  </Button>
                </Show>
              </div>
            )}
          </For>
        </Show>
      </Show>
    </div>
  );
}
