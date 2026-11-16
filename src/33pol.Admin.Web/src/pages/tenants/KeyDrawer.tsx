import { For, Show, createEffect, createSignal, on } from 'solid-js';
import { A, useNavigate } from '@solidjs/router';
import { Button, Chip, Drawer, Field } from '../../components/primitives';
import {
  IconArchive,
  IconArchiveOut,
  IconBarChart,
  IconCheck,
  IconGauge,
  IconKey,
  IconShieldOff,
  IconTrash,
  IconX,
} from '../../components/icons';
import { KeyAccessEditor } from '../../components/KeyAccessEditor';
import { KeyRotatePanel } from '../../components/KeyRotatePanel';
import { RecentRequests } from '../../components/RecentRequests';
import { LOGS_PAGE, keyLogLabel } from '../../domain/logsHistory';
import { useTenantsStore } from '../../stores/tenants';
import { explainCell } from '../../domain/accessMatrix';
import { formatCost, formatNum, formatTime } from '../../domain/format';
import { canGrantKey } from '../../domain/keyGrants';
import { keyDisplayName, keyStatusOf, type KeyMeta } from '../../domain/tenantKeys';
import { useChangesStore } from '../../stores/changes';
import {
  closeKeyDrawer,
  dropStagedForKey,
  grantsChangeId,
  metaChangeId,
  refreshTenantMatrix,
  stageKeyMeta,
  syncGrantsChange,
  useKeyDrawer,
} from '../../stores/keyDrawer';
import { grantsSnapshot, useKeyGrantsStore } from '../../stores/keyGrants';
import { archiveKey, deleteKey, revokeKey, unarchiveKey } from '../../stores/keys';
import { isSignedInKey } from '../../stores/session';

export interface KeyDrawerProps {
  /** An operator key: rotation and the tenant-wide fixes are offered. */
  operator: boolean;
  /** The key's own limit in a few words, e.g. "60 rpm · 3 streams"; empty when it shares the tenant's. */
  ownLimit: (keyId: string) => string;
  /** Opens (or stages) the key's own limit; absent when this key may not change limits. */
  onLimit?: (keyId: string) => void;
  /** Opens the tenant's model list or provider switches, for a cell refused by the tenant. */
  onTenantAccess?: (tenantId: string) => void;
}

const STATUS_TONE = { active: 'ok', revoked: 'bad', archived: 'neutral' } as const;

/**
 * One key, everything about it: details, model access and provider switches, its own limit,
 * rotation, revoke, archive and restore, and deleting a key that never served a request. Edits to
 * the details and the access are staged in the change tray as they are made; revoke and delete
 * happen on the spot behind a confirmation.
 */
export function KeyDrawer(props: KeyDrawerProps) {
  const drawer = useKeyDrawer();
  const navigate = useNavigate();
  const grants = useKeyGrantsStore();
  const changes = useChangesStore();
  const [busy, setBusy] = createSignal(false);
  const [deleteText, setDeleteText] = createSignal('');

  const tenants = useTenantsStore();
  const row = () => drawer.row();
  // The request line names the tenant by its slug; a gateway with one tenant may list none.
  const tenantSlug = () => tenants.byId(String(row()?.tenantId ?? ''))?.slug || undefined;
  const id = () => String(row()?.id ?? '');
  const name = () => (row() ? keyDisplayName(row()!) : '');
  const status = () => (row() ? keyStatusOf(row()!) : 'active');
  const active = () => status() === 'active';
  const editsAccess = () => !!row() && canGrantKey(row()!) && grants.keyId() === id();
  const staged = () =>
    changes.changes().filter((c) => c.id === metaChangeId(id()) || c.id === grantsChangeId(id())).length;

  // Every edit of the access editor stages (or unstages) one change for this key.
  createEffect(
    on(
      () => (editsAccess() ? grantsSnapshot() : null),
      (snap) => syncGrantsChange(snap),
      { defer: true },
    ),
  );

  // Opened from a refused cell: bring the check that refused into view.
  createEffect(
    on([() => drawer.context()?.focus, () => grants.loading()], ([focus, loading]) => {
      if (!focus || loading) return;
      const target = focus === 'providers' ? 'kd-providers' : focus === 'models' ? 'kd-models' : 'kd-why';
      requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    }),
  );

  const setMeta = (patch: Partial<KeyMeta>) => {
    const r = row();
    if (r) stageKeyMeta(r, { ...drawer.meta(), ...patch });
  };

  const run = async (action: () => Promise<void>, after?: () => void) => {
    setBusy(true);
    try {
      await action();
      after?.();
    } catch {
      // Reported as a toast by the store.
    } finally {
      setBusy(false);
    }
  };

  // The key this console is signed in with. The gateway refuses to revoke or delete it
  // (`self_action`), so the console does not offer either: it says why instead of failing.
  const mine = () => isSignedInKey(id());

  const revoke = () =>
    run(
      async () => {
        const keyId = id();
        await revokeKey(keyId);
        dropStagedForKey(keyId);
        void refreshTenantMatrix(String(row()?.tenantId ?? ''));
      },
      () => drawer.setMode('key'),
    );

  const remove = () =>
    run(
      async () => {
        const keyId = id();
        await deleteKey(keyId, String(row()?.keyPrefix ?? ''));
        dropStagedForKey(keyId);
      },
      () => {
        setDeleteText('');
        closeKeyDrawer();
      },
    );

  const reviewChanges = () => {
    if (closeKeyDrawer()) changes.openTray();
  };

  const title = () => {
    const ctx = drawer.context();
    if (drawer.mode() === 'rotate') return `Rotate ${name()}`;
    return ctx ? `${name()} → ${ctx.model.id}` : name();
  };

  return (
    <Drawer open={!!drawer.openId()} title={title()} onClose={() => void closeKeyDrawer()}>
      <Show when={row()}>
        {(r) => (
          <div class="kd" data-key-id={id()}>
            <div class="kd-head">
              <Chip mono>{String(r().keyPrefix ?? '')}</Chip>
              <Chip tone={STATUS_TONE[status()]} dot>{status()}</Chip>
              <Chip tone={r().role === 'Admin' ? 'accent' : 'neutral'}>{String(r().role ?? '—')}</Chip>
              <Show when={mine()}>
                <Chip tone="warn" title="The console is signed in with this key">Signed in with this key</Chip>
              </Show>
              <Show when={props.operator && r().tenantName}>
                <Chip tone="info">{String(r().tenantName)}</Chip>
              </Show>
            </div>
            <dl class="kd-facts">
              <div><dt>Last used</dt><dd>{formatTime(r().lastUsedAt as string | undefined)}</dd></div>
              <div><dt>This month</dt><dd>{formatNum(r().mtdRequests as number | undefined)} req · {r().mtdCost != null ? formatCost(r().mtdCost) : '—'}</dd></div>
              <div><dt>Created</dt><dd>{formatTime(r().createdAt as string | undefined)}</dd></div>
            </dl>

            <Show when={drawer.mode() === 'rotate'}>
              <KeyRotatePanel row={r()} onClose={() => drawer.setMode('key')} onLock={drawer.setLocked} />
            </Show>

            <Show when={drawer.mode() === 'revoke'}>
              <div class="kd-confirm card" role="alertdialog" aria-label="Revoke API key?">
                <h4>Revoke API key?</h4>
                <p>This will revoke the key immediately. This cannot be undone.</p>
                <div class="modal-actions">
                  <Button variant="secondary" onClick={() => drawer.setMode('key')}>Cancel</Button>
                  <Button variant="danger" onClick={() => void revoke()} disabled={busy() || mine()}>Revoke</Button>
                </div>
              </div>
            </Show>

            <Show when={drawer.mode() === 'delete'}>
              <div class="kd-confirm card" role="alertdialog" aria-label="Delete API key permanently?">
                <h4>Delete API key permanently?</h4>
                <p>
                  Type the key prefix <code>{String(r().keyPrefix ?? '')}</code> to confirm permanent deletion. Its
                  history is kept.
                </p>
                <Field label="Prefix confirmation" for="kd-delete-confirm">
                  <input id="kd-delete-confirm" value={deleteText()} onInput={(e) => setDeleteText(e.currentTarget.value)} />
                </Field>
                <div class="modal-actions">
                  <Button variant="secondary" onClick={() => { setDeleteText(''); drawer.setMode('key'); }}>Cancel</Button>
                  <Button
                    variant="danger"
                    onClick={() => void remove()}
                    disabled={busy() || deleteText().trim() !== String(r().keyPrefix ?? '')}
                  >
                    Delete permanently
                  </Button>
                </div>
              </div>
            </Show>

            <Show when={drawer.mode() === 'key'}>
              <Show when={drawer.context()}>
                {(ctx) => {
                  const steps = () => explainCell(ctx().cell, ctx().model, ctx().tenant);
                  const provider = () => ctx().model.providerDisplayName;
                  return (
                    <section id="kd-why" class="kd-block kd-why card">
                      <p class="am-verdict">
                        <Chip tone={ctx().cell.allowed ? 'ok' : 'bad'}>{ctx().cell.allowed ? 'Allowed' : 'Refused'}</Chip>
                        <span class="hint flush">
                          {name()} on{' '}
                          <code>{ctx().model.id}</code> · tenant <strong>{ctx().tenant.tenantName}</strong>
                        </span>
                      </p>
                      <h4 class="ka-step">Checks, in the order the gateway runs them</h4>
                      <ol class="am-steps">
                        <For each={steps()}>
                          {(s) => (
                            <li class={`am-step is-${s.state}`}>
                              <span class="icon" aria-hidden="true">
                                {s.state === 'pass' ? <IconCheck /> : s.state === 'fail' ? <IconX /> : '–'}
                              </span>
                              <span>
                                {s.label}
                                <Show when={s.state === 'skipped'}> <span class="hint flush">(not reached)</span></Show>
                              </span>
                            </li>
                          )}
                        </For>
                      </ol>
                      <Show when={ctx().cell.rule}>
                        <p class="hint">Decided by the entry <code>{ctx().cell.rule}</code>.</p>
                      </Show>
                      <div class="am-actions">
                        <Show when={ctx().focus === 'providers'}>
                          <p class="hint">Open {provider()} for this key under Providers below.</p>
                        </Show>
                        <Show when={ctx().focus === 'models'}>
                          <p class="hint">Add {ctx().model.id} to this key's models below.</p>
                        </Show>
                        <Show when={ctx().focus === 'tenant-providers' || ctx().focus === 'tenant-models'}>
                          <Show
                            when={props.operator && props.onTenantAccess}
                            fallback={
                              <p class="hint">
                                {ctx().focus === 'tenant-providers'
                                  ? `An operator has to open ${provider()} for your tenant first.`
                                  : "Ask an operator to add this model to your tenant's list."}
                              </p>
                            }
                          >
                            <Button variant="secondary" size="sm" onClick={() => { const t = ctx().tenant.tenantId; if (closeKeyDrawer()) props.onTenantAccess?.(t); }}>
                              {ctx().focus === 'tenant-providers' ? `Open ${provider()} for the tenant` : "Edit the tenant's model list"}
                            </Button>
                          </Show>
                        </Show>
                        <Show when={ctx().focus === 'routing'}>
                          <Show when={props.operator} fallback={<p class="hint">An operator stopped this model.</p>}>
                            <A class="action sm" href="/routing">Open Routing</A>
                          </Show>
                        </Show>
                      </div>
                    </section>
                  );
                }}
              </Show>

              <section class="kd-block" aria-labelledby="kd-details-title">
                <h4 class="ka-step" id="kd-details-title">Details</h4>
                <Show
                  when={active()}
                  fallback={
                    <dl class="kd-facts">
                      <div><dt>Label</dt><dd>{String(r().label || '—')}</dd></div>
                      <div><dt>Assignee</dt><dd>{String(r().assignee || '—')}</dd></div>
                      <div><dt>Cost center</dt><dd>{String(r().costCenter || '—')}</dd></div>
                    </dl>
                  }
                >
                  <Field label="Label" for="kd-label">
                    <input id="kd-label" value={drawer.meta().label} onInput={(e) => setMeta({ label: e.currentTarget.value })} placeholder="e.g. prod-chatbot" />
                  </Field>
                  <Field label="Assignee" for="kd-assignee">
                    <input id="kd-assignee" value={drawer.meta().assignee} onInput={(e) => setMeta({ assignee: e.currentTarget.value })} placeholder="Person or team name" />
                  </Field>
                  <Field label="Cost center" for="kd-costCenter">
                    <input id="kd-costCenter" value={drawer.meta().costCenter} onInput={(e) => setMeta({ costCenter: e.currentTarget.value })} placeholder="FinOps grouping (optional)" />
                  </Field>
                  <Field label="Description" for="kd-description">
                    <textarea rows={2} id="kd-description" value={drawer.meta().description} onInput={(e) => setMeta({ description: e.currentTarget.value })} placeholder="Optional notes" />
                  </Field>
                </Show>
              </section>

              <Show when={editsAccess()}>
                <section class="kd-block" aria-label="Model access">
                  <h4 class="kd-section-title">Model access</h4>
                  <KeyAccessEditor subject={name()} focus={drawer.context()?.focus ?? null} />
                </section>
              </Show>
              <Show when={row() && !canGrantKey(row()!) && r().role === 'Admin' && active()}>
                <p class="hint">An admin key manages the console; it calls no models, so it has no model access to set.</p>
              </Show>

              <section class="kd-block kd-limit">
                <h4 class="ka-step">Own limit</h4>
                <p class="hint flush">{props.ownLimit(id()) || "None: it shares the tenant's limit."}</p>
                <Show when={active()}>
                  <Show
                    when={props.onLimit}
                    fallback={<A class="rl-link" href="/limits">See this tenant's limits</A>}
                  >
                    <Button variant="secondary" size="sm" onClick={() => { const k = id(); if (closeKeyDrawer()) props.onLimit?.(k); }}>
                      <span class="icon"><IconGauge /></span> {props.ownLimit(id()) ? 'Open its limit' : 'Limit this key…'}
                    </Button>
                  </Show>
                </Show>
              </section>

              <Show when={props.operator}>
                <RecentRequests
                  tenant={tenantSlug()}
                  keyLabel={keyLogLabel(r().label)}
                  onOpen={(requestId) => {
                    if (closeKeyDrawer()) navigate(`${LOGS_PAGE}?trace=${encodeURIComponent(requestId)}`);
                  }}
                />
              </Show>

              <section class="kd-block kd-actions" aria-label="Key actions">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const k = id();
                    if (closeKeyDrawer()) navigate(`/usage?key=${encodeURIComponent(k)}`);
                  }}
                >
                  <span class="icon"><IconBarChart /></span> View usage
                </Button>
                <Show when={active() && props.operator}>
                  <Button variant="secondary" size="sm" onClick={() => drawer.setMode('rotate')}>
                    <span class="icon"><IconKey /></span> Rotate key…
                  </Button>
                </Show>
                <Show when={active()}>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={mine()}
                    title={mine() ? 'A key cannot revoke itself' : undefined}
                    onClick={() => drawer.setMode('revoke')}
                  >
                    <span class="icon"><IconShieldOff /></span> Revoke key
                  </Button>
                </Show>
                <Show when={r().canArchive === true && !r().isArchived}>
                  <Button variant="secondary" size="sm" disabled={busy()} onClick={() => void run(() => archiveKey(id()))}>
                    <span class="icon"><IconArchive /></span> Archive key
                  </Button>
                </Show>
                <Show when={r().canUnarchive === true}>
                  <Button variant="secondary" size="sm" disabled={busy()} onClick={() => void run(() => unarchiveKey(id()))}>
                    <span class="icon"><IconArchiveOut /></span> Restore key to the list
                  </Button>
                </Show>
                <Show when={r().canDelete === true && !mine()}>
                  <Button variant="danger" size="sm" onClick={() => { setDeleteText(''); drawer.setMode('delete'); }}>
                    <span class="icon"><IconTrash /></span> Delete key permanently
                  </Button>
                </Show>
                <Show when={mine() && active()}>
                  <p class="hint flush kd-self-note">
                    This console is signed in with this key, so it cannot revoke or delete it: the gateway refuses, since
                    that would lock you out. Sign in with another admin key to do that.
                  </p>
                </Show>
              </section>

              <Show when={staged() > 0}>
                <div class="kd-staged" role="status">
                  <span>
                    {staged() === 1 ? '1 change' : `${staged()} changes`} to this key waiting in the tray. Nothing is saved
                    yet.
                  </span>
                  <Button size="sm" onClick={reviewChanges}>Review and save</Button>
                </div>
              </Show>
            </Show>
          </div>
        )}
      </Show>
    </Drawer>
  );
}
