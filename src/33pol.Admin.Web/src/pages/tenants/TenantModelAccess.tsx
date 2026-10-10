import { For, Show, createEffect, untrack } from 'solid-js';
import { Button } from '../../components/primitives';
import { formatNum } from '../../domain/format';
import {
  loadTenantGrants,
  saveTenantGrants,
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

  // Reloads when the tenant changes, and only then: the load reads signals of its own, and
  // tracking those here would start it again every time it stored what it had fetched.
  createEffect(() => {
    const tenantId = props.tenantId ?? '';
    untrack(() => void loadTenantGrants(tenantId));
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
              <b>All models</b>
              <small>Every model in the registry, including ones added later.</small>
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

        <div class="card-foot-actions">
          <Button onClick={() => void saveTenantGrants()} disabled={grants.saving() || (grants.restricted() && grants.selected().length === 0)}>
            {grants.saving() ? 'Saving…' : 'Save model access'}
          </Button>
        </div>
      </Show>
    </div>
  );
}
