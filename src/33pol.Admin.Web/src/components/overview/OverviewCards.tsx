import { For, Show, createMemo, onMount } from 'solid-js';
import type { JSX } from 'solid-js';
import { Button, Chip } from '../primitives';
import { IconBug, IconGitBranch, IconServer, IconSettings } from '../icons';
import { MODELS_PATH, modelPath } from '../../domain/attention';
import { LOGS_PAGE } from '../../domain/logsHistory';
import { loadTenants, useTenantsStore } from '../../stores/tenants';
import { useOverviewSectionWatch, useOverviewSections } from '../../stores/overviewSections';
import {
  activityRows,
  backendRows,
  backendsHealth,
  controlPlaneStats,
  errorModelBars,
  finopsView,
  modelPerfRows,
  policyView,
  rateLimitsView,
  tenantSlugs,
  tenantsView,
  type BarRow,
} from '../../domain/overviewDetail';
import '../../styles/overview-cards.css';

/**
 * The cards of the old Overview, one component each, so every page can show the ones about its
 * subject (docs/admin-ui.md, "Where the Overview cards went"). One family: an eyebrow and a title
 * on the left, a headline figure or an action on the right, then ranked rows. `wb-hide` parts drop
 * out on Home's wallboard.
 */

type Rec = Record<string, unknown>;
type Navigate = (path: string) => void;

const errorsPath = (modelId?: string) =>
  modelId ? `${LOGS_PAGE}?source=errors&model=${encodeURIComponent(modelId)}` : `${LOGS_PAGE}?source=errors`;

/** A key named by the gateway's overview, opened by its label and tenant slug (Tenants and keys). */
const keyByLabelPath = (label: string, tenantSlug: string) =>
  `/tenants?keyLabel=${encodeURIComponent(label)}&tenantSlug=${encodeURIComponent(tenantSlug)}`;

function Bars(props: { rows: BarRow[]; error?: boolean; mono?: boolean; onOpen?: (row: BarRow) => void }) {
  return (
    <div class="hbars">
      <For each={props.rows}>
        {(row) => {
          const cells = (
            <>
              <span class="hbar-label" classList={{ mono: props.mono }} title={row.label}>{row.label}</span>
              <span class="hbar-track"><span class="hbar-fill" style={{ width: `${row.pct}%` }} /></span>
              <span class="hbar-value">{row.value}</span>
            </>
          );
          return (
            <Show when={props.onOpen} fallback={<div class="hbar" classList={{ 'is-error': props.error }}>{cells}</div>}>
              <button type="button" class="hbar is-clickable" classList={{ 'is-error': props.error }} onClick={() => props.onOpen?.(row)}>
                {cells}
              </button>
            </Show>
          );
        }}
      </For>
    </div>
  );
}

function CardTitle(props: { eyebrow: string; title: string; children?: JSX.Element }) {
  return (
    <div class="card-title-row">
      <div><span class="eyebrow">{props.eyebrow}</span><h3>{props.title}</h3></div>
      {props.children}
    </div>
  );
}

function SectionError(props: { error?: string }) {
  return <Show when={props.error}><p class="notice warn">{props.error}</p></Show>;
}

// ---------------------------------------------------------------- Home (live summary)

/** Probe result, circuit, bulkhead, 5-minute error rate and p95 per model. Home. */
export function BackendsCard(props: { summary: Rec | null; navigate: Navigate }) {
  const backends = createMemo(() => backendRows(props.summary));
  const health = createMemo(() => backendsHealth(props.summary));
  return (
    <div class="card backends-card">
      <CardTitle eyebrow="Routing" title="Backends & health">
        <span class={health().cls}>{health().text}</span>
      </CardTitle>
      <Show when={backends().length > 0} fallback={<p class="hint">No models registered — add one under <strong>Models and GPUs</strong>.</p>}>
        <div class="backend-rows">
          <For each={backends()}>
            {(bk) => (
              <button type="button" class="backend-row" title={bk.url} onClick={() => props.navigate(modelPath(bk.modelId))}>
                <span class={`health-dot ${bk.dotClass}`} title={bk.healthTitle} />
                <span class="backend-model">
                  <span class="backend-id">{bk.modelId}</span>
                  <Show when={bk.alias}><span class="backend-alias muted">{bk.alias}</span></Show>
                </span>
                <span class={bk.circuitClass} title="Circuit breaker">{bk.circuitText}</span>
                <span class="backend-load">
                  <Show when={bk.loadPct !== null}>
                    <span class="load-track"><span class={bk.loadClass} style={{ width: `${bk.loadPct ?? 0}%` }} /></span>
                  </Show>
                  <span class="backend-load-text">{bk.loadText}</span>
                </span>
                <span class={bk.errorRateClass} title="Error rate, last 5 minutes">{bk.errorRateText}</span>
                <span class="num" title="p95 latency, last 5 minutes">{bk.p95Text}</span>
                <span class="backend-checked muted" title="Last health probe">{bk.checkedText}</span>
                <Show when={bk.error}><span class="backend-error">{bk.error}</span></Show>
              </button>
            )}
          </For>
        </div>
      </Show>
      <div class="card-foot-actions wb-hide">
        <Button variant="secondary" onClick={() => props.navigate(MODELS_PATH)}>
          <span class="icon"><IconServer /></span> Models and GPUs
        </Button>
      </div>
    </div>
  );
}

/** Errors per model since the gateway started, each opening its errors. Home. */
export function ErrorsByModelCard(props: { summary: Rec | null; navigate: Navigate }) {
  const errorBars = createMemo(() => errorModelBars(props.summary));
  return (
    <div class="card">
      <CardTitle eyebrow="Reliability" title="Errors by model">
        <Button variant="secondary" class="wb-hide" onClick={() => props.navigate(errorsPath())}>
          <span class="icon"><IconBug /></span> View all
        </Button>
      </CardTitle>
      <Show when={errorBars().length > 0} fallback={<p class="hint healthy">No errors — every model is clean.</p>}>
        <Bars rows={errorBars()} error mono onOpen={(row) => props.navigate(errorsPath(row.key))} />
      </Show>
    </div>
  );
}

/** Requests, share, error rate, p95, TTFT p95 and cost per model in Home's window. */
export function ModelTrafficCard(props: { summary: Rec | null; window: string; windowLabel: string; navigate: Navigate }) {
  const perf = createMemo(() => modelPerfRows(props.summary, props.window));
  return (
    <div class="card model-perf-card">
      <CardTitle eyebrow="Traffic" title={`By model · ${props.windowLabel}`} />
      <Show when={perf().length > 0} fallback={<p class="hint">No traffic in this window.</p>}>
        <div class="table-wrap">
          <table class="model-perf-table">
            <colgroup><col /><col /><col /><col /><col /><col /><col /><col /></colgroup>
            <thead>
              <tr>
                <th>Model</th><th class="num">Requests</th><th>Share</th>
                <th class="num" title="Errors ÷ requests">Errors</th>
                <th class="num">p95</th><th class="num">TTFT p95</th>
                <th class="num" title="Priced spend in the window">Cost</th><th />
              </tr>
            </thead>
            <tbody>
              <For each={perf()}>
                {(m) => (
                  <tr>
                    <td class="col-truncate mono" title={m.modelId}>{m.modelId}</td>
                    <td class="num">{m.requestsText}</td>
                    <td><span class="hbar-track"><span class="hbar-fill" style={{ width: `${m.sharePct}%` }} /></span></td>
                    <td class={m.errorRateClass} title={m.errorRateTitle}>{m.errorRateText}</td>
                    <td class="num">{m.p95Text}</td>
                    <td class="num">{m.ttftText}</td>
                    <td class="num">{m.costText}</td>
                    <td class="row-actions">
                      <button type="button" class="icon-btn" title="Errors for this model" aria-label="Errors for this model" onClick={() => props.navigate(errorsPath(m.modelId))}>
                        <span class="icon"><IconBug /></span>
                      </button>
                      <button type="button" class="icon-btn" title="Open the model" aria-label="Open the model" onClick={() => props.navigate(modelPath(m.modelId))}>
                        <span class="icon"><IconGitBranch /></span>
                      </button>
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
      </Show>
    </div>
  );
}

/** Tenant id → slug from the tenants store (loaded once) and the policy section's quotas. */
function useTenantSlugs(policy: () => Rec | null): () => ReadonlyMap<string, string> {
  const store = useTenantsStore();
  onMount(() => void loadTenants());
  return createMemo(() => {
    const map = tenantSlugs(policy(), null);
    for (const t of store.tenants()) if (!map.has(t.id)) map.set(t.id, t.slug);
    return map;
  });
}

// ---------------------------------------------------------------- Logs and errors

/** Policy pressure as Logs and errors shows it, read every 30 s while mounted. */
export function PolicyPressure() {
  useOverviewSectionWatch(['policy', 'summary']);
  const sections = useOverviewSections();
  const slugs = useTenantSlugs(() => sections.policy());
  return (
    <PolicyCard
      summary={sections.summary()}
      policy={sections.policy()}
      slugs={slugs()}
      error={sections.sectionErrors.policy}
    />
  );
}

/**
 * Rejections by reason, tenant and model in the last hour, keys denied a model, unknown model
 * names. Logs and errors, and (totals and reasons only) Home's wallboard. `slugs` names tenants.
 */
export function PolicyCard(props: {
  summary: Rec | null;
  policy: Rec | null;
  slugs: ReadonlyMap<string, string>;
  error?: string;
  /** The wallboard: totals and reasons only. */
  compact?: boolean;
}) {
  const policy = createMemo(() => policyView(props.summary, props.policy, props.slugs));
  const hasDetail = () =>
    policy().tenantBars.length + policy().modelBars.length + policy().grantDenialBars.length + policy().unknownModelBars.length > 0;
  return (
    <div class="card policy-card">
      <CardTitle eyebrow="Policy" title="Refusals before routing">
        <span class="mini-stats policy-totals">
          {/* Running totals, beside bars for the last hour: each says which, so 8,169,091 is not read
              against the 313 under it, nor against the page's own time range. */}
          <span class={policy().rateLimitedClass} title="Rate-limit rejections since the counters were last reset">
            <span class="ms-label">Rate-limited, in total</span><span class="ms-value">{policy().rateLimitedText}</span>
          </span>
          <span class={policy().quotaBlockedClass} title="Quota and budget rejections since the counters were last reset">
            <span class="ms-label">Quota-blocked, in total</span><span class="ms-value">{policy().quotaBlockedText}</span>
          </span>
        </span>
      </CardTitle>
      <SectionError error={props.error} />
      <Show when={policy().reasonBars.length > 0}>
        <div class="policy-section">
          <span class="eyebrow">Rejections by reason · last hour</span>
          <Bars rows={policy().reasonBars} error />
        </div>
      </Show>
      <Show when={!props.compact && hasDetail()}>
        <div class="policy-columns wb-hide">
          <Show when={policy().tenantBars.length > 0}>
            <div class="policy-section"><span class="eyebrow">By caller · last hour</span><Bars rows={policy().tenantBars} /></div>
          </Show>
          <Show when={policy().modelBars.length > 0}>
            <div class="policy-section"><span class="eyebrow">By model · last hour</span><Bars rows={policy().modelBars} mono /></div>
          </Show>
          <Show when={policy().grantDenialBars.length > 0}>
            <div class="policy-section"><span class="eyebrow">Keys denied a model · last hour</span><Bars rows={policy().grantDenialBars} /></div>
          </Show>
          <Show when={policy().unknownModelBars.length > 0}>
            <div class="policy-section"><span class="eyebrow">Unknown models requested · last hour</span><Bars rows={policy().unknownModelBars} mono /></div>
          </Show>
        </div>
      </Show>
      <Show when={policy().reasonBars.length === 0 && !hasDetail()}>
        <p class="hint healthy">No rejections in the last hour.</p>
      </Show>
      <Show when={!props.compact}>
        <p class="hint wb-hide">
          Refused before a request is routed: rate limits, quotas, missing grants and unknown model names. The
          bars cover the last hour whatever range the page is set to; the totals count since the counters were last
          reset. Rate-limit and quota refusals are counted here only; a refusal over a model's access or state is
          also listed in the error groups below.
        </p>
      </Show>
    </div>
  );
}

// ---------------------------------------------------------------- Limits

/** Rate-limit activity and monthly quotas as the Rate limits page shows them, every 30 s. */
export function LimitsPressure() {
  useOverviewSectionWatch(['policy', 'rateLimits']);
  const sections = useOverviewSections();
  const slugs = useTenantSlugs(() => sections.policy());
  return (
    <div class="ov-owned">
      <RateLimitsCard rateLimits={sections.rateLimits()} error={sections.sectionErrors.rateLimits} />
      <QuotaCard policy={sections.policy()} slugs={slugs()} error={sections.sectionErrors.policy} />
    </div>
  );
}

/** Monthly token quota per tenant, fullest first. Rate limits page. */
export function QuotaCard(props: { policy: Rec | null; slugs: ReadonlyMap<string, string>; error?: string }) {
  const rows = createMemo(() => policyView(null, props.policy, props.slugs).quotaRows);
  return (
    <Show when={rows().length > 0 || props.error}>
      <div class="card quota-card">
        <CardTitle eyebrow="Policy" title="Monthly token quota" />
        <SectionError error={props.error} />
        <div class="quota-rows">
          <For each={rows()}>
            {(q) => (
              <div class="budget-row">
                <span class="budget-name">{q.who}<Show when={q.plan}><Chip>{q.plan}</Chip></Show></span>
                <span class="load-track"><span class={q.fillClass} style={{ width: `${q.pct}%` }} /></span>
                <Chip tone={q.pct >= 100 ? 'bad' : q.pct >= 80 ? 'warn' : 'neutral'}>{q.pctText}</Chip>
                <span class="budget-spend mono">{q.usedText}</span>
              </div>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}

/**
 * Which limits refused, or ran near their rate, in the last hour; refused tenants and keys;
 * shedding, store fill, schedule. Rate limits page, and (title and head figures only) the wallboard.
 * Without `navigate` (on the Rate limits page itself) the card has no "Rate limits" button.
 */
export function RateLimitsCard(props: { rateLimits: Rec | null; error?: string; navigate?: Navigate; compact?: boolean }) {
  const limits = createMemo(() => rateLimitsView(props.rateLimits));
  return (
    <Show when={limits()}>
      {(rl) => (
        <div class="card rate-limits-card">
          <CardTitle eyebrow="Policy · rate limits" title={rl().title}>
            <span class="mini-stats policy-totals">
              <For each={rl().headStats}>
                {(m) => <span class={m.cls}><span class="ms-label">{m.label}</span><span class="ms-value">{m.value}</span></span>}
              </For>
            </span>
          </CardTitle>
          <SectionError error={props.error} />
          <Show when={!props.compact}>
            <Show when={rl().notEnforced}>
              <p class="notice warn">Rate limiting is switched off: these are the decisions it would have made.</p>
            </Show>
            <Show when={rl().limitRows.length > 0}>
              <div class="policy-section">
                <span class="eyebrow">Limits that refused, or ran near their rate · last hour</span>
                <div class="rl-ov-limits">
                  <For each={rl().limitRows}>
                    {(l) => (
                      <div class="rl-ov-limit">
                        <span class="rl-ov-limit-label" title={l.label}>{l.label}</span>
                        <Show when={l.pct !== null}>
                          <span class="load-track"><span class={l.fillClass} style={{ width: `${l.pct ?? 0}%` }} /></span>
                          <span class="rl-ov-peak">{l.peakText}</span>
                        </Show>
                        <Chip tone={l.countClass.includes('is-error') ? 'bad' : 'neutral'}>{l.countText}</Chip>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            </Show>
            <div class="policy-columns">
              <Show when={rl().tenantBars.length > 0}>
                <div class="policy-section"><span class="eyebrow">Refused tenants</span><Bars rows={rl().tenantBars} error /></div>
              </Show>
              <Show when={rl().keyBars.length > 0}>
                <div class="policy-section"><span class="eyebrow">Refused API keys</span><Bars rows={rl().keyBars} error /></div>
              </Show>
            </div>
            <For each={rl().hints}>{(h) => <p class="hint">{h}</p>}</For>
            <Show when={props.navigate}>
              <div class="card-foot-actions wb-hide">
                <Button variant="secondary" onClick={() => props.navigate?.('/ratelimits')}>
                  <span class="icon"><IconSettings /></span> Rate limits
                </Button>
              </div>
            </Show>
          </Show>
        </div>
      )}
    </Show>
  );
}

// ---------------------------------------------------------------- Usage and cost

/** Gateway-wide spend and the top consumers, as Usage and cost shows them to an operator. */
export function GatewaySpend(props: { navigate: Navigate; onTenant: (tenantId: string) => void }) {
  useOverviewSectionWatch(['finops', 'tenants']);
  const sections = useOverviewSections();
  return (
    <div class="ov-owned">
      <FinopsCard finops={sections.finops()} error={sections.sectionErrors.finops} navigate={props.navigate} />
      <TopConsumersCard tenants={sections.tenants()} error={sections.sectionErrors.tenants} onTenant={props.onTenant} />
    </div>
  );
}

/**
 * Gateway-wide spend: today, month to date, projected, by model and cost centre, budgets, rate-card
 * coverage, reconciliation. Usage and cost (operator).
 */
export function FinopsCard(props: { finops: Rec | null; error?: string; navigate: Navigate }) {
  const finops = createMemo(() => finopsView(props.finops));
  return (
    <Show when={finops()} fallback={<SectionError error={props.error} />}>
      {(f) => (
        <div class="card finops-card">
          <CardTitle eyebrow="FinOps · every tenant" title="Gateway spend" />
          <SectionError error={props.error} />
          <div class="finops-tiles">
            <For each={f().tiles}>
              {(t) => (
                <span class="mini-stat" title={t.foot}>
                  <span class="ms-label">{t.label}</span>
                  <span class="ms-value">{t.value}</span>
                  <span class="ms-foot">{t.foot}</span>
                </span>
              )}
            </For>
          </div>
          <Show when={f().noSpend}><p class="hint">No priced spend this month yet.</p></Show>
          <div class="policy-columns">
            <Show when={f().modelBars.length > 0}>
              <div class="finops-bars"><span class="eyebrow">By model · month to date</span><Bars rows={f().modelBars} mono /></div>
            </Show>
            <Show when={f().costCenterBars.length > 0}>
              <div class="finops-bars"><span class="eyebrow">By cost center · month to date</span><Bars rows={f().costCenterBars} /></div>
            </Show>
          </div>
          <Show when={f().budgetRows.length > 0}>
            <div class="finops-budgets">
              <span class="eyebrow">Budgets · this period</span>
              <For each={f().budgetRows}>
                {(b) => (
                  <div class="budget-row">
                    <span class="budget-name">{b.name}</span>
                    <span class="load-track"><span class={b.fillClass} style={{ width: `${b.pct}%` }} /></span>
                    <Chip tone={b.pct >= 100 ? 'bad' : b.pct >= 80 ? 'warn' : 'neutral'}>{b.pctText}</Chip>
                    <span class="budget-spend mono">{b.spendText}</span>
                  </div>
                )}
              </For>
            </div>
          </Show>
          <p class={f().coverageClass}>{f().coverageText}</p>
          <Show when={f().unpricedText}>
            <p class="notice warn">
              {f().unpricedText}{' '}
              <button type="button" class="link-btn" onClick={() => props.navigate(MODELS_PATH)}>Set prices</button>
            </p>
          </Show>
          <Show when={f().reconText}><p class={f().reconClass}>{f().reconText}</p></Show>
        </div>
      )}
    </Show>
  );
}

/** The tenants that used the gateway most this month, and the share that came without a key. Usage and cost (operator). */
export function TopConsumersCard(props: { tenants: Rec | null; error?: string; onTenant: (tenantId: string) => void }) {
  const t = createMemo(() => tenantsView(props.tenants));
  return (
    <Show when={t() && (t()!.consumers.length > 0 || t()!.anonymousText)}>
      <div class="card tenants-card">
        <CardTitle eyebrow="Every tenant · month to date" title="Top consumers" />
        <SectionError error={props.error} />
        <div class="consumer-rows">
          <For each={t()!.consumers}>
            {(tc) => (
              <button type="button" class="consumer-row" title="Filter this page to the tenant" onClick={() => props.onTenant(tc.key)}>
                <span class="consumer-who">{tc.who}<Show when={tc.plan}><Chip>{tc.plan}</Chip></Show></span>
                <span class="num" title="Requests this month">{tc.requestsText}</span>
                <span class="num muted" title="Tokens this month">{tc.tokensText}</span>
                <span class="num" title="Priced spend this month">{tc.costText}</span>
                <span class="consumer-recent muted">{tc.recentText}</span>
              </button>
            )}
          </For>
        </div>
        <Show when={t()!.anonymousText}><p class="hint">{t()!.anonymousText}</p></Show>
      </div>
    </Show>
  );
}

// ---------------------------------------------------------------- Tenants and keys

/** Expiring and idle keys across every tenant, as Tenants and keys shows them to an operator. */
export function KeyHygiene(props: { navigate: Navigate }) {
  useOverviewSectionWatch(['tenants']);
  const sections = useOverviewSections();
  return <KeyHygieneCard tenants={sections.tenants()} error={sections.sectionErrors.tenants} navigate={props.navigate} />;
}

/** Keys that expire soon and keys nobody uses, across every tenant. Tenants and keys (operator). */
export function KeyHygieneCard(props: { tenants: Rec | null; error?: string; navigate: Navigate }) {
  const t = createMemo(() => tenantsView(props.tenants));
  const KeyRows = (p: { rows: NonNullable<ReturnType<typeof tenantsView>>['idleKeys'] }) => (
    <For each={p.rows}>
      {(k) => (
        <button type="button" class="key-row" onClick={() => props.navigate(keyByLabelPath(k.label, k.tenant))}>
          <span class="key-row-label">{k.label}</span><span class="muted">{k.tenant}</span><span class="key-row-when">{k.whenText}</span>
        </button>
      )}
    </For>
  );
  return (
    <Show when={t()} fallback={<SectionError error={props.error} />}>
      {(view) => (
        <div class="card tenants-card key-hygiene-card">
          <CardTitle eyebrow="Every tenant" title={view().title} />
          <SectionError error={props.error} />
          <Show
            when={view().expiringKeys.length > 0 || view().idleKeys.length > 0}
            fallback={<p class="hint healthy">No key expires soon and every key is in use.</p>}
          >
            <div class="policy-columns">
              <Show when={view().expiringKeys.length > 0}>
                <div class="policy-section"><span class="eyebrow">Expiring soon</span><KeyRows rows={view().expiringKeys} /></div>
              </Show>
              <Show when={view().idleKeys.length > 0}>
                <div class="policy-section"><span class="eyebrow">Idle keys</span><KeyRows rows={view().idleKeys} /></div>
              </Show>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}

// ---------------------------------------------------------------- Settings

/** Gateway health and recent admin activity, as Settings shows them, every 30 s. */
export function GatewayHealth() {
  useOverviewSectionWatch(['controlPlane', 'activity', 'summary']);
  const sections = useOverviewSections();
  return (
    <>
      <ControlPlaneCard
        class="st-card"
        controlPlane={sections.controlPlane()}
        summary={sections.summary()}
        error={sections.sectionErrors.controlPlane}
      />
      <ActivityCard class="st-card" activity={sections.activity()} error={sections.sectionErrors.activity} />
    </>
  );
}

/** Uptime, config reload, secrets, last backup, database size, memory, dropped usage rows. Settings. */
export function ControlPlaneCard(props: { controlPlane: Rec | null; summary: Rec | null; error?: string; class?: string }) {
  const control = createMemo(() => controlPlaneStats(props.controlPlane, props.summary));
  return (
    <div class={`card cp-card ${props.class ?? ''}`.trim()} id="st-gateway">
      <CardTitle eyebrow="Control plane" title="Gateway health" />
      <SectionError error={props.error} />
      <Show when={control().length > 0} fallback={<p class="hint">Loading…</p>}>
        <dl class="glance-stats ov-cp-stats">
          <For each={control()}>
            {(s) => (
              <div class="glance-stat" title={s.title}>
                <dt>{s.label}</dt>
                <dd class={s.cls}>{s.value}</dd>
              </div>
            )}
          </For>
        </dl>
      </Show>
    </div>
  );
}

/** The audit trail's last admin actions: who, what, when. Settings. */
export function ActivityCard(props: { activity: Rec | null; error?: string; class?: string }) {
  const activity = createMemo(() => activityRows(props.activity));
  return (
    <div class={`card activity-card ${props.class ?? ''}`.trim()} id="st-activity">
      <CardTitle eyebrow="Audit" title="Recent admin activity" />
      <SectionError error={props.error} />
      <Show
        when={activity().length > 0}
        fallback={<p class="hint">{props.activity?.available === false ? 'Audit trail unavailable.' : 'No admin activity recorded yet.'}</p>}
      >
        <div class="table-wrap">
          <table class="t-activity">
            <colgroup><col /><col /><col /><col /></colgroup>
            <thead><tr><th>Time</th><th>Action</th><th>By</th><th>Details</th></tr></thead>
            <tbody>
              <For each={activity()}>
                {(ev) => (
                  <tr>
                    <td class="cell-time" title={ev.time}>{ev.ago}</td>
                    <td class="col-truncate" title={ev.action}><Chip>{ev.action}</Chip></td>
                    <td class="col-truncate" title={ev.actor}>{ev.actor}</td>
                    <td class="col-truncate mono" title={ev.details}>{ev.details}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
      </Show>
    </div>
  );
}
