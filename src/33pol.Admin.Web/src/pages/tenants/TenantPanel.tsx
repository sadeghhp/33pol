import { For, Show, createEffect, createMemo, createSignal, on, untrack } from 'solid-js';
import { A, useSearchParams } from '@solidjs/router';
import { Button, Chip, Dialog, Drawer, Field, Select, StatTile } from '../../components/primitives';
import { IconEdit, IconKey, IconPlus, IconSearch, IconShieldOff } from '../../components/icons';
import { formatCost, formatNum, formatTime, plural } from '../../domain/format';
import type { EffectiveTenantTier } from '../../domain/tenantLimits';
import { ruleModel, ruleSubject } from '../../domain/tenantLimits';
import {
  filterTenantKeys,
  keyDisplayName,
  keyStatusOf,
  modelsSummary,
  monthToDate,
  useShare,
  type KeyTableFilter,
} from '../../domain/tenantKeys';
import { loadTenantMatrix, matrixOf } from '../../stores/accessMatrix';
import { DEFAULT_NEW_KEY, bulkRevoke, createKey, type NewKeyDraft } from '../../stores/keys';
import type { RateLimitRule } from '../../stores/rateLimits';
import { moveKeysToTenant, updateTenant, useTenantsStore, type Tenant } from '../../stores/tenants';
import { isSignedInKey } from '../../stores/session';
import { RateLimitRulesTable } from '../ratelimits/RateLimitRulesTable';
import { TenantLimitFigures, tierSourceLabel } from './TenantLimitFigures';
import { TenantModelAccess } from './TenantModelAccess';

const ROLES = [
  { value: 'Inference', label: 'Inference' },
  { value: 'Admin', label: 'Admin' },
];

const KEY_FILTERS = [
  { value: 'active', label: 'Active' },
  { value: 'revoked', label: 'Revoked' },
  { value: 'archived', label: 'Archived' },
  { value: 'all', label: 'All' },
];

export interface TenantUsage {
  requests: number;
  rejected: number;
  peakRequestsInOneMinute: number;
}

export interface TenantPanelProps {
  tenant: Tenant;
  operator: boolean;
  /** The tenant id key and access calls name in `X-33pol-Tenant`; empty on a single-tenant gateway or a tenant's own key. */
  scopeTenantId: string;
  keys: Record<string, unknown>[];
  effective: EffectiveTenantTier | null;
  /** Every rule naming the tenant or one of its keys. */
  rules: RateLimitRule[];
  usage: TenantUsage | null;
  /** Minutes the live usage report covers; null when this key cannot read it. */
  usageWindow: number | null;
  /** Whether the rules can be changed here (an operator key on an editable config). */
  limitsEditable: boolean;
  planOptions: Array<{ value: string; label: string }>;
  ownLimit: (keyId: string) => string;
  onOpenKey: (row: Record<string, unknown>) => void;
  /** Operator only: opens or stages the tenant's own rule. */
  onTenantLimit?: () => void;
  /** Operator only: the "Add a limit" form. */
  addLimit?: (subjectKeyId: string, modelId: string) => void;
  modelOptions: Array<{ value: string; label: string }>;
  onRefreshKeys: () => void;
}

/**
 * The tenant on the right of the Tenants and keys page: what it may use and what it used, its
 * keys, the models it may call and the limits that name it or its keys.
 */
export function TenantPanel(props: TenantPanelProps) {
  const tenants = useTenantsStore();
  const [search, setSearch] = useSearchParams();
  const t = () => props.tenant;
  const [keyFilter, setKeyFilter] = createSignal('');
  const [keyStatus, setKeyStatus] = createSignal<KeyTableFilter>('active');
  const [selected, setSelected] = createSignal<Set<string>>(new Set());
  const [moveOpen, setMoveOpen] = createSignal(false);
  const [moveTarget, setMoveTarget] = createSignal('');
  const [revokeOpen, setRevokeOpen] = createSignal(false);
  const [editOpen, setEditOpen] = createSignal(false);
  const [editDraft, setEditDraft] = createSignal({ name: '', planSlug: '', costCenter: '' });
  const [createOpen, setCreateOpen] = createSignal(false);
  const [keyDraft, setKeyDraft] = createSignal<NewKeyDraft>({ ...DEFAULT_NEW_KEY });
  const [createdSecret, setCreatedSecret] = createSignal('');
  const [createdAck, setCreatedAck] = createSignal(false);
  const [limitSubject, setLimitSubject] = createSignal('');
  const [limitModel, setLimitModel] = createSignal('');
  // The "Add a limit" form stays folded until asked for, so the tenant page stays short.
  const [addLimitOpen, setAddLimitOpen] = createSignal(false);
  // "Revoke selected" leaves out the key this console is signed in with: the gateway refuses that.
  const toRevoke = () => [...selected()].filter((id) => !isSignedInKey(id));
  const revokeSkipsMine = () => toRevoke().length < selected().size;
  const [busy, setBusy] = createSignal(false);

  // Another tenant: what was ticked or typed belonged to the one before. Its access grid is read
  // for the models column.
  createEffect(
    on(
      () => t().id,
      (id) => {
        setSelected(new Set<string>());
        setKeyFilter('');
        setLimitSubject('');
        setLimitModel('');
        setAddLimitOpen(false);
        untrack(() => void loadTenantMatrix({ id, name: t().name || t().slug, slug: t().slug }));
      },
    ),
  );

  const visibleKeys = createMemo(() => filterTenantKeys(props.keys, keyStatus(), keyFilter()));
  const matrix = () => matrixOf(t().id);
  const mtd = createMemo(() => monthToDate(props.keys));
  const activeKeys = () => props.keys.filter((r) => keyStatusOf(r) === 'active').length;
  const share = () => useShare(props.usage?.peakRequestsInOneMinute, props.effective?.tier.rpm);

  const subjectOptions = createMemo(() => [
    { value: '', label: 'The whole tenant' },
    ...props.keys
      .filter((row) => keyStatusOf(row) === 'active')
      .map((row) => ({ value: String(row.id ?? ''), label: `Key: ${keyDisplayName(row)}` }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ]);

  const moveOptions = createMemo(() => [
    { value: '', label: 'Choose a tenant…' },
    ...tenants
      .tenants()
      .filter((x) => x.id !== t().id && x.isActive)
      .map((x) => ({ value: x.id, label: x.name && x.name !== x.slug ? `${x.name} (${x.slug})` : x.slug })),
  ]);

  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const busyRun = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch {
      // Reported as a toast by the store; the form keeps what was typed.
    } finally {
      setBusy(false);
    }
  };

  const openEdit = () => {
    setEditDraft({ name: t().name, planSlug: t().planSlug, costCenter: t().costCenter });
    setEditOpen(true);
  };

  const planOptions = createMemo(() => {
    const current = editDraft().planSlug;
    const known = props.planOptions.some((o) => o.value === current);
    return current && !known ? [...props.planOptions, { value: current, label: `${current} (not configured)` }] : props.planOptions;
  });

  const openCreateKey = () => {
    setKeyDraft({ ...DEFAULT_NEW_KEY, tenantId: props.scopeTenantId });
    setCreatedSecret('');
    setCreatedAck(false);
    setCreateOpen(true);
  };
  // `?new=key` (the search palette's "New key") opens the create drawer for the tenant on screen, once.
  createEffect(() => {
    if (search.new !== 'key') return;
    setSearch({ new: undefined }, { replace: true });
    untrack(openCreateKey);
  });

  const closeCreateKey = () => {
    if (createdSecret() && !createdAck()) return;
    setCreateOpen(false);
  };

  const ruleWho = (rule: RateLimitRule) => {
    if (!rule.scope.toLowerCase().startsWith('api_key')) return 'The whole tenant';
    const row = props.keys.find((r) => String(r.id ?? '').toLowerCase() === ruleSubject(rule).toLowerCase());
    return row ? `Key ${keyDisplayName(row)}` : `Key ${ruleSubject(rule)}`;
  };

  return (
    <div class="tk-tenant" data-tenant-id={t().id}>
      <header class="tk-tenant-head">
        <div class="titles">
          <h2 class="tn-title">
            {t().name || t().slug}
            <Show when={t().isOperatorTenant}>
              <Chip tone="accent" title="Admin keys of this tenant manage every tenant.">operator</Chip>
            </Show>
            <Show when={!t().isActive}>
              <Chip>inactive</Chip>
            </Show>
          </h2>
          <p class="page-sub tn-meta">
            <code>{t().slug}</code>
            <Show when={t().planSlug}><span>plan {t().planSlug}</span></Show>
            <Show when={t().costCenter}><span>cost center {t().costCenter}</span></Show>
            <Show when={t().createdAt}><span>created {formatTime(t().createdAt)}</span></Show>
          </p>
        </div>
        <Show when={props.operator}>
          <div class="page-actions">
            <Button variant="secondary" onClick={openEdit}>
              <span class="icon"><IconEdit /></span> Edit tenant
            </Button>
          </div>
        </Show>
      </header>

      <div class="tk-summary">
        <StatTile
          class="tk-stat-limit"
          label="Shared limit · all keys together"
          value={<Show when={props.effective} fallback="—">{(e) => <TenantLimitFigures tier={e().tier} />}</Show>}
          trend={props.effective ? `from ${tierSourceLabel(props.effective)}` : undefined}
        />
        <StatTile
          label={props.usageWindow ? `Current use · last ${formatNum(props.usageWindow)} min` : 'Current use'}
          value={props.usage ? `${formatNum(props.usage.requests)} req` : props.usageWindow ? '0 req' : '—'}
          trend={
            props.usage && props.effective
              ? `busiest minute ${formatNum(props.usage.peakRequestsInOneMinute)} of ${formatNum(props.effective.tier.rpm)} rpm`
              : props.usageWindow
                ? undefined
                : 'Live use is read by an operator key'
          }
          trendTone={(share() ?? 0) >= 80 ? 'warn' : 'neutral'}
        >
          <Show when={share() != null}>
            <div class="tk-bar" role="meter" aria-label="Busiest minute against the shared rate" aria-valuemin={0} aria-valuemax={100} aria-valuenow={share()!}>
              <span classList={{ 'is-warn': share()! >= 80 }} style={{ width: `${share()}%` }} />
            </div>
          </Show>
        </StatTile>
        <StatTile
          label="Month to date"
          value={`${formatNum(mtd().requests)} req`}
          trend={`${formatCost(mtd().cost)} · ${formatNum(activeKeys())} active ${activeKeys() === 1 ? 'key' : 'keys'}`}
        />
        <StatTile
          label="Refused by a limit"
          value={props.usage ? formatNum(props.usage.rejected) : props.usageWindow ? '0' : '—'}
          trend={props.usageWindow ? `last ${formatNum(props.usageWindow)} min` : undefined}
          trendTone={(props.usage?.rejected ?? 0) > 0 ? 'bad' : 'neutral'}
        />
      </div>

      <section id="tk-section-keys" class="tk-section" aria-labelledby="tk-keys-title">
        <div class="tk-section-head">
          {/* The tenant list counts active keys; saying "17" here beside its "13 keys" read as a bug. */}
          <h3 id="tk-keys-title">
            Keys{' '}
            <span class="tn-sub">
              {formatNum(activeKeys())} active
              <Show when={props.keys.length > activeKeys()}> · {formatNum(props.keys.length - activeKeys())} revoked or archived</Show>
            </span>
          </h3>
          <span class="spacer" />
          <Button onClick={openCreateKey}>
            <span class="icon"><IconPlus /></span> New key
          </Button>
        </div>
        <div class="toolbar">
          <label class="field-inline" for="tk-key-status">Show</label>
          <Select
            id="tk-key-status"
            class="inline-select"
            options={KEY_FILTERS}
            value={keyStatus()}
            onChange={(v) => setKeyStatus(v as KeyTableFilter)}
          />
          <label class="filter-field">
            <span class="icon"><IconSearch /></span>
            <input
              placeholder="label, prefix, assignee, cost center…"
              aria-label="Filter this tenant's keys"
              value={keyFilter()}
              onInput={(e) => setKeyFilter(e.currentTarget.value)}
            />
          </label>
          <span class="spacer" />
          {/* Red only once something is ticked: a disabled red button was the loudest thing on the page. */}
          <Button
            variant={selected().size > 0 ? 'danger' : 'secondary'}
            onClick={() => setRevokeOpen(true)}
            disabled={selected().size === 0}
          >
            <span class="icon"><IconShieldOff /></span> Revoke selected ({selected().size})
          </Button>
          <Show when={props.operator}>
            <Button
              variant="secondary"
              onClick={() => setMoveOpen(true)}
              disabled={selected().size === 0 || moveOptions().length < 2}
            >
              Move to another tenant ({selected().size})
            </Button>
          </Show>
        </div>

        <div class="table-wrap">
          <table class="data-table t-tenant-keys">
            {/* Shares for every column: with only Key and Own limit sized, the rest were squeezed until
                "Assignee · cost center" broke into four lines and "Models" into "MODE LS". */}
            <colgroup>
              <col class="tn-c-select" /><col class="tn-c-key" /><col class="tn-c-who" /><col class="tn-c-models" />
              <col class="tn-c-own" /><col class="tn-c-month" /><col class="tn-c-used" />
            </colgroup>
            <thead>
              <tr>
                <th class="cell-select"><span class="sr-only">Select</span></th>
                <th class="tn-col-key">Key</th>
                <th>Assignee · cost center</th>
                <th>Models</th>
                <th class="tn-col-own">Own limit</th>
                <th class="num">This month</th>
                <th class="tn-col-used">Last used</th>
              </tr>
            </thead>
            <tbody>
              <For each={visibleKeys()}>
                {(row) => {
                  const id = String(row.id ?? '');
                  const status = () => keyStatusOf(row);
                  const models = () => modelsSummary(matrix(), id);
                  return (
                    <tr class="tk-key-row" classList={{ off: status() !== 'active' }} onClick={() => props.onOpenKey(row)}>
                      <td class="cell-select" onClick={(e) => e.stopPropagation()}>
                        <Show when={status() === 'active'}>
                          <input
                            type="checkbox"
                            checked={selected().has(id)}
                            onChange={() => toggleSelected(id)}
                            aria-label={`Select ${keyDisplayName(row)}`}
                          />
                        </Show>
                      </td>
                      <td class="tn-col-key">
                        <button
                          type="button"
                          class="tk-key-open"
                          aria-label={`Open key ${keyDisplayName(row)}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            props.onOpenKey(row);
                          }}
                        >
                          {keyDisplayName(row)}
                        </button>
                        <span class="tn-slug">
                          <code>{String(row.keyPrefix ?? '')}</code>
                          <Show when={row.role === 'Admin'}> <span class="tag role-tag admin">Admin</span></Show>
                          <Show when={status() !== 'active'}> <Chip tone={status() === 'revoked' ? 'bad' : 'neutral'}>{status()}</Chip></Show>
                        </span>
                      </td>
                      <td class="col-truncate">
                        <span>{String(row.assignee || '—')}</span>
                        <Show when={row.costCenter}><span class="tn-sub"> · {String(row.costCenter)}</span></Show>
                      </td>
                      <td title={models()?.title || undefined}>
                        <Show when={row.role !== 'Admin'} fallback={<span class="tn-sub">admin key</span>}>
                          <Show when={models()} fallback={<span class="tn-sub">—</span>}>
                            {(m) => <span classList={{ 'tn-sub': m().allowed === 0 }}>{m().text}</span>}
                          </Show>
                        </Show>
                      </td>
                      <td class="tn-col-own">
                        <span classList={{ 'tn-sub': !props.ownLimit(id) }}>{props.ownLimit(id) || 'shares the tenant limit'}</span>
                      </td>
                      <td class="num">
                        {formatNum(row.mtdRequests as number | undefined)}
                        <Show when={row.mtdCost != null}><span class="tn-sub"> · {formatCost(row.mtdCost)}</span></Show>
                      </td>
                      <td class="cell-time">{formatTime(row.lastUsedAt as string | undefined)}</td>
                    </tr>
                  );
                }}
              </For>
            </tbody>
          </table>
        </div>
        <Show when={visibleKeys().length === 0}>
          <div class="empty-state">
            <span class="empty-state-icon icon"><IconKey /></span>
            <p>{props.keys.length === 0 ? 'This tenant has no keys yet.' : 'No key matches these filters.'}</p>
          </div>
        </Show>
      </section>

      <section id="tk-section-access" class="tk-section">
        <TenantModelAccess tenantId={props.scopeTenantId} tenantName={t().name || t().slug} />
      </section>

      <section id="tk-section-limits" class="tk-section rl-page tn-limits" aria-labelledby="tk-limits-title">
        <div class="tk-section-head">
          <h3 id="tk-limits-title">Limits <span class="tn-sub">{formatNum(props.rules.length)}</span></h3>
          <span class="spacer" />
          <A class="rl-link" href={props.operator ? '/ratelimits' : '/limits'}>
            {props.operator ? 'Open Rate limits' : 'Open Limits'}
          </A>
        </div>
        <div class="card tn-shared">
          <div class="tn-shared-main">
            <span class="eyebrow">Shared limit</span>
            <Show when={props.effective} fallback={<p class="loading-hint">Loading limits…</p>}>
              {(e) => (
                <>
                  <TenantLimitFigures tier={e().tier} />
                  <p class="hint">
                    All keys of this tenant draw on this one budget. It comes from {tierSourceLabel(e())}.
                    <Show when={e().planMissing}>
                      {' '}The tenant is set to plan “{t().planSlug}”, which is not configured.
                    </Show>
                  </p>
                </>
              )}
            </Show>
          </div>
          <Show when={props.operator}>
            <div class="tn-shared-actions">
              <Button variant="secondary" size="sm" onClick={openEdit}>Change plan</Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!props.effective?.rule && !props.limitsEditable}
                onClick={() => props.onTenantLimit?.()}
              >
                {props.effective?.rule ? 'Open tenant rule' : 'Give this tenant its own limit'}
              </Button>
            </div>
          </Show>
        </div>

        <Show
          when={props.operator}
          fallback={
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr><th>Applies to</th><th>On</th><th>Limit</th></tr>
                </thead>
                <tbody>
                  <For each={props.rules} fallback={<tr><td colSpan={3} class="hint">No rule names this tenant or its keys, so the shared limit above is all that applies.</td></tr>}>
                    {(rule) => (
                      <tr classList={{ off: !rule.enabled }}>
                        <td>{ruleWho(rule)}</td>
                        <td>{ruleModel(rule) || 'All models'}</td>
                        <td><TenantLimitFigures tier={{ rpm: rule.rpm, burst: rule.burst, maxConcurrentStreams: rule.maxConcurrentStreams, tpm: rule.tpm }} /></td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
          }
        >
          <RateLimitRulesTable
            rules={props.rules}
            empty="No rule names this tenant or its keys, so the shared limit above is all that applies."
          />
          <Show when={props.limitsEditable && props.addLimit && !addLimitOpen()}>
            <div class="tn-add-limit">
              <Button variant="secondary" size="sm" onClick={() => setAddLimitOpen(true)}>
                <span class="icon"><IconPlus /></span> Add a limit…
              </Button>
            </div>
          </Show>
          <Show when={props.limitsEditable && props.addLimit && addLimitOpen()}>
            <div class="card rl-new-rule">
              <h4 class="rl-h4">Add a limit</h4>
              <div class="filter-row">
                <Field label="Applies to">
                  <Select aria-label="Applies to" options={subjectOptions()} value={limitSubject()} onChange={setLimitSubject} />
                </Field>
                <Field label="On">
                  <Select aria-label="On model" options={props.modelOptions} value={limitModel()} onChange={setLimitModel} />
                </Field>
                <div class="field">
                  <label>&nbsp;</label>
                  <Button
                    onClick={() => {
                      props.addLimit?.(limitSubject(), limitModel());
                      setLimitSubject('');
                      setLimitModel('');
                      setAddLimitOpen(false);
                    }}
                  >
                    <span class="icon"><IconPlus /></span> Add limit
                  </Button>
                </div>
                <div class="field">
                  <label>&nbsp;</label>
                  <Button variant="ghost" onClick={() => setAddLimitOpen(false)}>Cancel</Button>
                </div>
              </div>
            </div>
          </Show>
          <p class="hint">
            A key's rule stacks on the shared limit and can only tighten it. Limits on a model for everyone, and the
            gateway-wide ones, also apply; they are on the <A class="rl-link" href="/ratelimits">Rate limits page</A>.
          </p>
        </Show>
      </section>

      <Drawer open={editOpen()} title="Edit tenant" onClose={() => setEditOpen(false)}>
        <p class="hint">Slug: <code>{t().slug}</code>. It cannot be changed.</p>
        <Field label="Name">
          <input value={editDraft().name} onInput={(e) => setEditDraft((d) => ({ ...d, name: e.currentTarget.value }))} />
        </Field>
        <Field label="Plan" hint="The tier the shared limit comes from. Plans are defined under Rate limits.">
          <Select options={planOptions()} value={editDraft().planSlug} onChange={(v) => setEditDraft((d) => ({ ...d, planSlug: v }))} />
        </Field>
        <Field label="Cost center">
          <input
            value={editDraft().costCenter}
            placeholder="FinOps grouping (optional)"
            onInput={(e) => setEditDraft((d) => ({ ...d, costCenter: e.currentTarget.value }))}
          />
        </Field>
        <div class="modal-actions">
          <Button variant="secondary" onClick={() => setEditOpen(false)}>Cancel</Button>
          <Button
            onClick={() => void busyRun(async () => { await updateTenant(t().id, editDraft()); setEditOpen(false); })}
            disabled={busy() || !editDraft().name.trim()}
          >
            {busy() ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </Drawer>

      <Dialog open={moveOpen()} title={`Move ${selected().size} key(s) to another tenant?`} onClose={() => setMoveOpen(false)}>
        <p>
          A moved key starts drawing on the other tenant's shared limit and model access at once. A rule on the key
          itself stays with the key.
        </p>
        <Field label="Move to">
          <Select aria-label="Move to" options={moveOptions()} value={moveTarget()} onChange={setMoveTarget} />
        </Field>
        <div class="modal-actions">
          <Button variant="secondary" onClick={() => setMoveOpen(false)}>Cancel</Button>
          <Button
            onClick={() =>
              void busyRun(async () => {
                await moveKeysToTenant(moveTarget(), [...selected()]);
                setSelected(new Set<string>());
                setMoveOpen(false);
                setMoveTarget('');
              })
            }
            disabled={busy() || !moveTarget()}
          >
            {busy() ? 'Moving…' : 'Move keys'}
          </Button>
        </div>
      </Dialog>

      <Dialog open={revokeOpen()} title="Revoke selected keys?" onClose={() => setRevokeOpen(false)}>
        <p>
          {toRevoke().length > 0
            ? `Revoke ${plural(toRevoke().length, 'selected key')}? This cannot be undone.`
            : 'Nothing else is selected, so there is nothing to revoke here.'}
        </p>
        <Show when={revokeSkipsMine()}>
          <p class="kd-self-warning" role="note">
            <strong>The key you are signed in with is left out.</strong> A key cannot revoke itself; sign in with
            another admin key to revoke it.
          </p>
        </Show>
        <div class="modal-actions">
          <Button variant="secondary" onClick={() => setRevokeOpen(false)}>Cancel</Button>
          <Button
            variant="danger"
            onClick={() =>
              void busyRun(async () => {
                await bulkRevoke(toRevoke());
                setSelected(new Set<string>());
                setRevokeOpen(false);
                void loadTenantMatrix({ id: t().id, name: t().name || t().slug, slug: t().slug });
              })
            }
            disabled={busy() || toRevoke().length === 0}
          >
            Revoke all
          </Button>
        </div>
      </Dialog>

      <Drawer open={createOpen()} title={`Create API key in ${t().name || t().slug}`} onClose={closeCreateKey}>
        <Show
          when={!createdSecret()}
          fallback={
            <div>
              <p class="notice warn"><strong>Copy now — this secret is shown only once.</strong></p>
              <code class="secret-display">{createdSecret()}</code>
              <Button onClick={() => navigator.clipboard?.writeText(createdSecret())}>Copy secret</Button>
              <label class="checkbox-label">
                <input type="checkbox" checked={createdAck()} onChange={(e) => setCreatedAck(e.currentTarget.checked)} />
                I have saved this secret
              </label>
              <p class="hint">An inference key starts with no models. Open it from the list to choose them.</p>
            </div>
          }
        >
          <Field label="Role">
            <Select options={ROLES} value={keyDraft().role} onChange={(v) => setKeyDraft((d) => ({ ...d, role: v }))} />
          </Field>
          <Field label="Label">
            <input value={keyDraft().label} onInput={(e) => setKeyDraft((d) => ({ ...d, label: e.currentTarget.value }))} placeholder="e.g. prod-chatbot" />
          </Field>
          <Field label="Assignee">
            <input value={keyDraft().assignee} onInput={(e) => setKeyDraft((d) => ({ ...d, assignee: e.currentTarget.value }))} placeholder="Person or team name" />
          </Field>
          <Field label="Cost center">
            <input value={keyDraft().costCenter} onInput={(e) => setKeyDraft((d) => ({ ...d, costCenter: e.currentTarget.value }))} placeholder="FinOps grouping (optional)" />
          </Field>
          <Field label="Description">
            <textarea rows={2} value={keyDraft().description} onInput={(e) => setKeyDraft((d) => ({ ...d, description: e.currentTarget.value }))} placeholder="Optional notes" />
          </Field>
          <Button
            onClick={() =>
              void busyRun(async () => {
                setCreatedSecret(await createKey(keyDraft()));
                props.onRefreshKeys();
              })
            }
            disabled={busy()}
          >
            Create key
          </Button>
        </Show>
      </Drawer>
    </div>
  );
}
