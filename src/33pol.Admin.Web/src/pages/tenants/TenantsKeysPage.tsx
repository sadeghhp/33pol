import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from 'solid-js';
import { useNavigate, useParams, useSearchParams } from '@solidjs/router';
import { KeyHygiene } from '../../components/overview/OverviewCards';
import { Button, Chip, Drawer, Field, Segmented, Select } from '../../components/primitives';
import { IconPlus, IconRefresh, IconSearch, IconUsers } from '../../components/icons';
import { formatNum, plural } from '../../domain/format';
import { effectiveTenantTier, ruleAddress, ruleSubject, tenantRules, tenantUsageRow } from '../../domain/tenantLimits';
import { tenantListRows } from '../../domain/tenantKeys';
import { keyLogLabel } from '../../domain/logsHistory';
import { closeKeyDrawer, openKeyDrawer, useKeyDrawer } from '../../stores/keyDrawer';
import { activateKeysPage, disposeKeysPage, useKeysStore } from '../../stores/keys';
import { useModelOptions } from '../../stores/modelOptions';
import {
  activateRateLimitsPage,
  loadRateLimitUsage,
  rateLimitRuleIdentity,
  useRateLimitActivityStore,
  useRateLimitDrawersStore,
  useRateLimitsStore,
  type RateLimitConfig,
  type RateLimitRule,
} from '../../stores/rateLimits';
import { isTenantAdmin, useSession } from '../../stores/session';
import { useOwnTenantLimits } from '../../stores/tenantLimits';
import {
  EMPTY_TENANT_DRAFT,
  createTenant,
  useTenantsStore,
  validateTenantSlug,
  type Tenant,
  type TenantDraft,
} from '../../stores/tenants';
import { RateLimitRuleDrawer } from '../ratelimits/RateLimitRuleDrawer';
import { RateLimitSaveBar } from '../ratelimits/RateLimitSaveBar';
import { AccessGridView } from './AccessGridView';
import { KeyDrawer } from './KeyDrawer';
import { TenantPanel } from './TenantPanel';
import '../../styles/tenants.css';

type View = 'tenants' | 'grid';

const VIEWS = [
  { value: 'tenants' as const, label: 'By tenant' },
  { value: 'grid' as const, label: 'Access grid' },
];

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? (v[0] ?? '') : (v ?? ''));

/** A rule's numbers in a few words, for the keys table and the key drawer. */
function ruleText(rule: RateLimitRule, perModel: number): string {
  const parts = [`${formatNum(rule.rpm)} rpm`];
  if (rule.maxConcurrentStreams > 0) parts.push(`${formatNum(rule.maxConcurrentStreams)} streams`);
  if ((rule.tpm ?? 0) > 0) parts.push(`${formatNum(rule.tpm ?? 0)} tpm`);
  if (!rule.enabled) parts.push('switched off');
  if (perModel > 0) parts.push(`+ ${perModel} per-model`);
  return parts.join(' · ');
}

/**
 * Tenants and keys (console redesign, phase 2): the tenant list on the left, the chosen tenant on
 * the right with its keys, models and limits, and the access grid one toggle away. A key opens in
 * the key drawer. A tenant's own admin key sees its own tenant only, with no list and none of the
 * operator's controls.
 */
export default function TenantsKeysPage() {
  const params = useParams();
  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const tenants = useTenantsStore();
  const keys = useKeysStore();
  const limits = useRateLimitsStore();
  const drawers = useRateLimitDrawersStore();
  const activity = useRateLimitActivityStore();
  const own = useOwnTenantLimits();
  const models = useModelOptions();
  const session = useSession();
  const keyDrawer = useKeyDrawer();
  const operator = () => !isTenantAdmin();

  const [listFilter, setListFilter] = createSignal('');
  const [createOpen, setCreateOpen] = createSignal(false);
  const [draft, setDraft] = createSignal<TenantDraft>({ ...EMPTY_TENANT_DRAFT });
  const [draftError, setDraftError] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  const view = (): View => (one(search.view) === 'grid' ? 'grid' : 'tenants');
  const setView = (v: View) => setSearch({ view: v === 'grid' ? 'grid' : undefined, tab: undefined }, { replace: true });

  const loadAll = (force = false) => {
    activateKeysPage();
    void keys.load({ force });
    void models.load();
    if (operator()) {
      void tenants.load({ force });
      // Also starts the usage report the summary and the list badges read.
      activateRateLimitsPage();
      void limits.load({ force });
      if (force) void loadRateLimitUsage();
    } else {
      void own.load();
    }
  };

  onMount(() => loadAll());
  onCleanup(() => {
    closeKeyDrawer();
    disposeKeysPage();
  });

  const listRows = createMemo(() => tenantListRows(tenants.tenants(), listFilter()));

  // The tenant on the right. An operator opens the one in the address, else the first listed; a
  // tenant's own admin key always has its own.
  const tenant = createMemo<Tenant | null>(() => {
    if (!operator()) {
      const s = session();
      const mine = own.limits()?.tenant;
      if (!s?.tenantId && !mine) return null;
      const rows = keys.allRows();
      return {
        id: s?.tenantId || mine?.id || '',
        slug: s?.tenantSlug || mine?.slug || '',
        name: s?.tenantName || mine?.name || '',
        planSlug: mine?.planSlug ?? '',
        costCenter: '',
        isActive: true,
        isOperatorTenant: false,
        createdAt: '',
        updatedAt: '',
        keyCount: rows.filter((r) => r.isArchived !== true).length,
        activeKeyCount: rows.filter((r) => r.active === true).length,
      };
    }
    const id = String(params.id ?? '');
    return id ? tenants.byId(id) : (listRows()[0] ?? null);
  });

  // A gateway with a single tenant, and a tenant's own key, list keys without naming the tenant.
  const singleTenant = () => keys.tenants().length === 0;
  const scopeTenantId = () => (operator() && !singleTenant() ? (tenant()?.id ?? '') : '');
  const tenantKeys = createMemo(() => {
    const t = tenant();
    if (!t) return [];
    return singleTenant() ? keys.allRows() : keys.allRows().filter((row) => row.tenantId === t.id);
  });
  const keyIds = createMemo(() => tenantKeys().map((r) => String(r.id ?? '')));

  const config = (): RateLimitConfig | null => (operator() ? limits.draft() : (own.limits()?.config ?? null));
  const effective = createMemo(() => {
    const cfg = config();
    const t = tenant();
    return cfg && t ? effectiveTenantTier(cfg, t) : null;
  });
  const rules = createMemo(() => {
    const cfg = config();
    const t = tenant();
    if (!cfg || !t) return [];
    if (operator()) return tenantRules(cfg, t, keyIds());
    // The gateway has already left out every rule that is not this tenant's or one of its keys'.
    const ids = cfg.rules.filter((r) => r.scope.toLowerCase().startsWith('api_key')).map((r) => ruleSubject(r));
    return tenantRules(cfg, t, [...new Set([...keyIds(), ...ids])]);
  });

  const ownLimit = (id: string) => {
    const lower = id.toLowerCase();
    const mine = rules().filter((r) => ruleSubject(r).toLowerCase() === lower);
    const all = mine.find((r) => r.scope.toLowerCase() === 'api_key');
    const perModel = mine.filter((r) => r.scope.toLowerCase() === 'api_key_model').length;
    if (all) return ruleText(all, perModel);
    return perModel > 0 ? `${perModel} per-model rule${perModel === 1 ? '' : 's'}` : '';
  };

  const usageOf = (t: Tenant) => (operator() ? tenantUsageRow(activity.usageReport()?.byTenant, t) : null);
  const usageWindow = () => (operator() && activity.usageReport() ? (activity.usageReport()?.windowMinutes ?? 60) : null);

  /** Opens the rule for this subject and model, staging a new one first when there is none. */
  const openLimit = (subject: { kind: 'tenant'; slug: string } | { kind: 'key'; keyId: string }, modelId = '') => {
    const cfg = limits.draft();
    const t = tenant();
    if (!cfg || !t) return;
    const address = ruleAddress(subject, modelId);
    // A tenant rule written against the tenant's id is the same rule as one against its slug.
    const existing = cfg.rules.find((r) => {
      if (r.scope.toLowerCase() !== address.scope) return false;
      if (subject.kind === 'key') return rateLimitRuleIdentity(r.scope, r.target) === rateLimitRuleIdentity(address.scope, address.target);
      const [who, model = ''] = r.target.split('|');
      return (who.toLowerCase() === t.id.toLowerCase() || who.toLowerCase() === t.slug.toLowerCase()) && model.toLowerCase() === modelId.trim().toLowerCase();
    });
    if (!existing) {
      if (!limits.editable()) return;
      // A tenant rule with rpm 0 keeps the plan's rate, so a new one starts from the rate in force.
      const rpm = subject.kind === 'tenant' && !modelId ? (effective()?.tier.rpm ?? 60) : 60;
      const burst = subject.kind === 'tenant' && !modelId ? (effective()?.tier.burst ?? 0) : 0;
      limits.addRule({ ...address, rpm, burst });
    }
    const target = existing ?? address;
    drawers.openRuleDrawer(rateLimitRuleIdentity(target.scope, target.target));
  };

  const planOptions = createMemo(() => [
    { value: '', label: 'Default tier' },
    ...Object.keys(limits.saved()?.plans ?? {}).map((slug) => ({ value: slug, label: slug })),
  ]);
  const modelOptions = createMemo(() => [
    { value: '', label: 'All models' },
    ...models.modelIds().map((id) => ({ value: id, label: id })),
  ]);

  // The key in the address (`?key=<id>`) opens in the drawer once the keys are read; the drawer
  // closing takes it out again, so the address can be shared.
  createEffect(
    on([() => one(search.key), () => keys.allRows().length], ([wanted]) => {
      if (!wanted || keyDrawer.openId() === wanted) return;
      const row = keys.keyById(wanted);
      if (row) void openKeyDrawer(row);
    }),
  );
  createEffect(
    on(keyDrawer.openId, (id, prev) => {
      if (prev && !id && one(search.key)) setSearch({ key: undefined }, { replace: true });
    }),
  );
  // The request trace (Logs and errors) knows a key by the label and tenant slug its request line
  // carries, not by id: `?keyLabel=&tenantSlug=` find the key (or the tenant) and open it.
  createEffect(
    on([() => one(search.keyLabel), () => one(search.tenantSlug), () => keys.allRows().length, () => tenants.tenants().length], ([label, slug]) => {
      if (!label && !slug) return;
      const tenantOf = (row: Record<string, unknown>) => tenants.byId(String(row.tenantId ?? ''))?.slug ?? '';
      const row = label
        ? keys.allRows().find((r) => keyLogLabel(r.label) === label && (!slug || !tenantOf(r) || tenantOf(r) === slug))
        : undefined;
      const tenantId = row ? String(row.tenantId ?? '') : (tenants.tenants().find((t) => t.slug === slug)?.id ?? '');
      // A label not found yet may be a key list still loading: wait for it before falling back to the tenant.
      if (!row && (!tenantId || (label && keys.allRows().length === 0))) return;
      const query = row ? `?key=${encodeURIComponent(String(row.id ?? ''))}` : '';
      navigate(`${tenantId ? `/tenants/${encodeURIComponent(tenantId)}` : '/tenants'}${query}`, { replace: true });
    }),
  );
  const openKey = (row: Record<string, unknown>) => {
    setSearch({ key: String(row.id ?? '') }, { replace: true });
    void openKeyDrawer(row);
  };

  // Old links named a tab of the tenant page (`?tab=limits`, `?tab=access`); they scroll to it.
  createEffect(
    on([() => one(search.tab), () => tenant()?.id, view], ([tab, id, v]) => {
      if (!tab || !id || v !== 'tenants') return;
      setTimeout(() => document.getElementById(`tk-section-${tab}`)?.scrollIntoView({ block: 'start' }), 50);
    }),
  );

  const openCreate = () => {
    setDraft({ ...EMPTY_TENANT_DRAFT });
    setDraftError('');
    setCreateOpen(true);
  };

  // `?new=tenant` (the search palette's "New tenant") opens the create drawer once.
  createEffect(() => {
    if (one(search.new) !== 'tenant') return;
    setSearch({ new: undefined }, { replace: true });
    if (operator()) openCreate();
  });

  const submitCreate = async () => {
    const error = validateTenantSlug(draft().slug);
    setDraftError(error);
    if (error) return;
    setBusy(true);
    try {
      const created = await createTenant(draft());
      setCreateOpen(false);
      if (created) navigate(`/tenants/${encodeURIComponent(created.id)}`);
    } catch {
      // Reported as a toast by the store; the drawer stays open with what was typed.
    } finally {
      setBusy(false);
    }
  };

  const refreshing = () => tenants.loading() || keys.phase() === 'loading';

  return (
    <section class="page tk-page" id="panel-tenants">
      <header class="page-header">
        <div class="titles">
          <span class="eyebrow">{operator() ? 'Configure' : tenant()?.name || 'Your tenant'}</span>
          <h2>Tenants and keys</h2>
          <p class="page-sub">
            {operator()
              ? 'A tenant is one team or product. Its keys share one limit and one list of allowed models.'
              : "Your tenant's keys, the models they may call and the limits they share."}
          </p>
        </div>
        <div class="page-actions">
          <Segmented label="View" options={VIEWS} value={view()} onChange={setView} />
          <Button variant="secondary" onClick={() => loadAll(true)} disabled={refreshing()}>
            <span class="icon"><IconRefresh /></span> Refresh
          </Button>
          <Show when={operator()}>
            <Button onClick={openCreate}>
              <span class="icon"><IconPlus /></span> New tenant
            </Button>
          </Show>
        </div>
      </header>

      <Show when={tenants.loadError()}>
        <p class="notice error" role="alert">
          {tenants.loadError()}{' '}
          <button type="button" class="rl-link" onClick={() => loadAll(true)}>Retry</button>
        </p>
      </Show>

      <Show when={view() === 'grid'}>
        <AccessGridView operator={operator()} />
      </Show>

      <Show when={view() === 'tenants'}>
        <div class="tk-layout" classList={{ 'is-single': !operator() }}>
          <Show when={operator()}>
            <aside class="tk-list card" aria-label="Tenants">
              <label class="filter-field">
                <span class="icon"><IconSearch /></span>
                <input
                  placeholder="name, slug, plan, cost center…"
                  aria-label="Filter tenants"
                  value={listFilter()}
                  onInput={(e) => setListFilter(e.currentTarget.value)}
                />
              </label>
              <p class="hint flush tk-list-count">
                {listRows().length === tenants.tenants().length
                  ? plural(listRows().length, 'tenant')
                  : `${formatNum(listRows().length)} of ${plural(tenants.tenants().length, 'tenant')}`}
                {/* The badges' window, said once: "39 req" alone did not say over what. */}
                <Show when={usageWindow()}>{(w) => <> · requests in the last {formatNum(w())} min</>}</Show>
              </p>
              <Show when={tenants.loading() && !tenants.loaded()}>
                <p class="loading-hint">Loading tenants…</p>
              </Show>
              <ul class="tk-tenants">
                <For each={listRows()}>
                  {(t) => {
                    const u = () => usageOf(t);
                    const current = () => tenant()?.id === t.id;
                    return (
                      <li>
                        <button
                          type="button"
                          class="tk-tenant-item"
                          classList={{ 'is-current': current(), off: !t.isActive }}
                          aria-current={current() ? 'page' : undefined}
                          onClick={() => navigate(`/tenants/${encodeURIComponent(t.id)}`)}
                        >
                          <span class="tk-tenant-name">
                            {t.name || t.slug}
                            <Show when={t.isOperatorTenant}>
                              <Chip tone="accent" title="Admin keys of this tenant manage every tenant.">operator</Chip>
                            </Show>
                            <Show when={!t.isActive}>
                              <Chip>inactive</Chip>
                            </Show>
                          </span>
                          <span class="tk-tenant-sub">
                            {t.slug} · {formatNum(t.activeKeyCount)} {t.activeKeyCount === 1 ? 'key' : 'keys'}
                          </span>
                          <span class="tk-tenant-badges">
                            <Show
                              when={u()}
                              fallback={<Chip title="Requests in the live usage window">{usageWindow() ? 'idle' : '—'}</Chip>}
                            >
                              {(x) => (
                                <>
                                  <Chip tone="info" title={`Requests in the last ${formatNum(usageWindow() ?? 60)} min`}>
                                    {formatNum(x().requests)} req
                                  </Chip>
                                  <Show when={x().rejected > 0}>
                                    <Chip tone="bad" title="Refused by a limit">{formatNum(x().rejected)} refused</Chip>
                                  </Show>
                                </>
                              )}
                            </Show>
                          </span>
                        </button>
                      </li>
                    );
                  }}
                </For>
              </ul>
              <Show when={listRows().length === 0 && tenants.loaded()}>
                <div class="empty-state">
                  <span class="empty-state-icon icon"><IconUsers /></span>
                  <p>{tenants.tenants().length === 0 ? 'No tenants yet.' : 'No tenant matches this filter.'}</p>
                </div>
              </Show>
            </aside>
          </Show>

          <div class="tk-detail">
            <Show when={operator() && tenants.loaded() && params.id && !tenant()}>
              <p class="notice warn">There is no tenant with this id. It may have been opened from an old link.</p>
            </Show>
            <Show when={tenant()} fallback={<Show when={!operator()}><p class="loading-hint">Loading your tenant…</p></Show>}>
              {(t) => (
                <TenantPanel
                  tenant={t()}
                  operator={operator()}
                  scopeTenantId={scopeTenantId()}
                  keys={tenantKeys()}
                  effective={effective()}
                  rules={rules()}
                  usage={usageOf(t())}
                  usageWindow={usageWindow()}
                  limitsEditable={operator() && limits.editable()}
                  planOptions={planOptions()}
                  ownLimit={ownLimit}
                  onOpenKey={openKey}
                  onTenantLimit={operator() ? () => openLimit({ kind: 'tenant', slug: t().slug }) : undefined}
                  addLimit={
                    operator()
                      ? (subject, model) =>
                          openLimit(subject ? { kind: 'key', keyId: subject } : { kind: 'tenant', slug: t().slug }, model)
                      : undefined
                  }
                  modelOptions={modelOptions()}
                  onRefreshKeys={() => void tenants.load({ force: true })}
                />
              )}
            </Show>
          </div>
        </div>
        {/* Expiring and idle keys across every tenant, from the old Overview. */}
        <Show when={operator()}>
          <KeyHygiene navigate={navigate} />
        </Show>
      </Show>

      <KeyDrawer
        operator={operator()}
        ownLimit={ownLimit}
        onLimit={operator() ? (keyId) => openLimit({ kind: 'key', keyId }) : undefined}
        onTenantAccess={(tenantId) => navigate(`/tenants/${encodeURIComponent(tenantId)}?tab=access`)}
      />

      <Show when={operator()}>
        <RateLimitRuleDrawer />
        <RateLimitSaveBar />
      </Show>

      <Drawer open={createOpen()} title="New tenant" onClose={() => setCreateOpen(false)}>
        <Field
          label="Slug"
          hint="Lowercase letters, digits and hyphens. Rate-limit rules and the metric label use it, so it cannot be changed later."
          error={draftError()}
        >
          <input
            value={draft().slug}
            placeholder="e.g. easy-agent"
            onInput={(e) => {
              setDraft((d) => ({ ...d, slug: e.currentTarget.value.toLowerCase() }));
              setDraftError('');
            }}
          />
        </Field>
        <Field label="Name">
          <input
            value={draft().name}
            placeholder="Shown in lists; the slug when left empty"
            onInput={(e) => setDraft((d) => ({ ...d, name: e.currentTarget.value }))}
          />
        </Field>
        <Field label="Plan" hint="The tier the tenant's shared limit comes from. Plans are defined under Rate limits.">
          <Select options={planOptions()} value={draft().planSlug} onChange={(v) => setDraft((d) => ({ ...d, planSlug: v }))} />
        </Field>
        <Field label="Cost center">
          <input
            value={draft().costCenter}
            placeholder="FinOps grouping (optional)"
            onInput={(e) => setDraft((d) => ({ ...d, costCenter: e.currentTarget.value }))}
          />
        </Field>
        <div class="modal-actions">
          <Button variant="secondary" onClick={() => setCreateOpen(false)}>Cancel</Button>
          <Button onClick={() => void submitCreate()} disabled={busy() || !draft().slug.trim()}>
            {busy() ? 'Creating…' : 'Create tenant'}
          </Button>
        </div>
      </Drawer>
    </section>
  );
}
