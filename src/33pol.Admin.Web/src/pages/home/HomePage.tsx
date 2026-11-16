import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { useNavigate, useSearchParams } from '@solidjs/router';
import { GpuStrip } from '../../components/GpuStrip';
import {
  BackendsCard,
  ErrorsByModelCard,
  ModelTrafficCard,
  PolicyCard,
  RateLimitsCard,
} from '../../components/overview/OverviewCards';
import { Button } from '../../components/primitives';
import { Sparkline } from '../../components/Sparkline';
import {
  IconAlertTriangle,
  IconMaximize,
  IconMinimize,
  IconPause,
  IconPlay,
  IconRefresh,
  IconZap,
} from '../../components/icons';
import { liveBadgeView } from '../../app/liveBadge';
import { useWallboard } from '../../app/useWallboard';
import { hasCriticalAttention, homeAttention } from '../../domain/attention';
import { formatMsParts, formatMsShort, formatNum } from '../../domain/format';
import { useConnectionSnapshot, syncConnection } from '../../stores/connection';
import { loadProviders, useProvidersStore } from '../../stores/providers';
import { sotun40PageUrl, useSotun40 } from '../../stores/sotun40Feed';
import { HomeAttention } from './HomeAttention';
import { LiveTail } from './LiveTail';
import { RefusalCheck } from './RefusalCheck';
import '../../styles/home.css';
import { loadOverviewSections, useOverviewSections, watchOverviewSections } from '../../stores/overviewSections';
import { tenantSlugs } from '../../domain/overviewDetail';
import { pushToast } from '../../stores/auth';
import { resumeFromPause, useRequestsStore } from '../../stores/requests';
import { useSummary } from '../../stores/summary';
import {
  hasTrailingWindows,
  sparkSourceText,
  sparkValues,
  useVitalsHistory,
  windowStats,
} from '../../stores/vitalsHistory';

const WINDOWS = [
  { value: '1m', label: '1 min' },
  { value: '5m', label: '5 min' },
  { value: '1h', label: '1 hour' },
  { value: '24h', label: '24 h' },
];

const DISMISSED_KEY = '33pol-admin-attention-dismissed';

function loadDismissed(): string[] {
  try {
    const raw = sessionStorage.getItem(DISMISSED_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function onboardingModelId(summary: Record<string, unknown> | null): string {
  const backends = summary?.backends;
  if (Array.isArray(backends) && backends[0] && typeof backends[0] === 'object') {
    const model = (backends[0] as Record<string, unknown>).modelId;
    if (model) return String(model);
  }
  return 'your-model-id';
}

function onboardingCurl(model: string): string {
  const origin = typeof location !== 'undefined' ? location.origin : 'http://localhost:8080';
  return (
    `curl -s ${origin}/v1/chat/completions \\\n` +
    "  -H 'Authorization: Bearer <inference-key>' \\\n" +
    "  -H 'Content-Type: application/json' \\\n" +
    `  -d '{"model":"${model}","messages":[{"role":"user","content":"Hello"}]}'`
  );
}

/**
 * Home (console redesign, phase 6), at `#/dashboard` (`#/home` leads here). Top to bottom: what needs
 * the operator, the vitals with their sparklines, the GPUs from 40sotun, the live tail, the access
 * check, and under "More" the cards that read the live summary (backends, traffic and errors by
 * model). The slower Overview cards live on the page that owns each subject; the wallboard still
 * shows policy pressure and the rate-limits headline. Hash state: `window` (1m, 5m, 1h, 24h),
 * `wall=1` (wallboard), `more=1` (More open). Operator only (router.tsx).
 */
export default function HomePage() {
  const { summary, updatedAt } = useSummary();
  const req = useRequestsStore();
  const conn = useConnectionSnapshot();
  const sections = useOverviewSections();
  const vitals = useVitalsHistory();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const initialWindow = () => {
    const fromHash = params.window;
    if (typeof fromHash === 'string' && WINDOWS.some((w) => w.value === fromHash)) return fromHash;
    return localStorage.getItem('33pol-admin-overview-window') || '5m';
  };
  const [window, setWindow] = createSignal(initialWindow());
  const [dismissed, setDismissed] = createSignal<string[]>(loadDismissed());

  const wallboard = createMemo(() => params.wall === '1');
  const s = () => summary();
  const rows = () => req.visibleOrder();
  const providers = useProvidersStore();
  const sotun = useSotun40({ drift: true });
  const attention = createMemo(() =>
    homeAttention({
      items: s()?.attention,
      drift: sotun.shown() ? sotun.drift() : null,
      providers: providers.providers(),
      dismissed: dismissed(),
      wallboard: wallboard(),
      sotun40Url: sotun40PageUrl('gpus'),
    }),
  );
  const moreOpen = createMemo(() => params.more === '1' || wallboard());
  const criticalAttention = createMemo(() => hasCriticalAttention(attention()));
  const live = createMemo(() => liveBadgeView(conn()));
  const stats = createMemo(() => windowStats(s(), window(), vitals()));
  const sparkTitle = createMemo(() => sparkSourceText(s()));
  const showOnboarding = createMemo(
    () =>
      !!s() &&
      Number(s()?.totalInferenceRequests ?? 0) === 0 &&
      rows().length === 0,
  );
  const showOverviewBody = createMemo(() => !!s() && !showOnboarding());
  const showStaleNotice = createMemo(() => conn().degraded && conn().status !== 'fail');
  const connectionFailed = createMemo(() => conn().status === 'fail');

  const wb = useWallboard({
    active: () => wallboard(),
    summaryUpdatedAt: updatedAt,
    connectionFailed,
    hasCriticalAttention: criticalAttention,
    requestFilters: () => ({
      model: req.modelFilter(),
      tenant: req.tenantFilter(),
      status: req.statusFilter(),
      slowOnly: req.slowOnly(),
    }),
    onExit: () => setParams({ wall: undefined, window: window() }),
  });

  onMount(() => {
    syncConnection();
    void loadProviders();
    // Provider credit is read by the gateway every few minutes; Home asks again on the same beat.
    const timer = setInterval(() => void loadProviders(), 5 * 60_000);
    onCleanup(() => clearInterval(timer));
  });

  // The wallboard shows policy pressure and the rate-limits headline, polled every 30 s while it is
  // up; the rest of Home reads the live summary only.
  createEffect(() => {
    if (!wallboard()) return;
    onCleanup(watchOverviewSections(['policy', 'rateLimits']));
  });

  createEffect(() => {
    const on = wallboard();
    if (on) {
      req.setExpandedId(null);
      if (req.paused()) {
        resumeFromPause();
        pushToast('Live tail resumed — the wallboard has no pause control.');
      }
      void wb.enterFullscreen();
    }
  });

  createEffect(() => {
    const w = params.window;
    if (typeof w === 'string' && WINDOWS.some((x) => x.value === w) && w !== window()) {
      setWindow(w);
      localStorage.setItem('33pol-admin-overview-window', w);
    }
  });

  const dismissAttention = (key: string) => {
    const next = [...dismissed(), key];
    setDismissed(next);
    try {
      sessionStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  };

  const copyOnboardingCurl = async () => {
    const text = onboardingCurl(onboardingModelId(s()));
    try {
      await navigator.clipboard.writeText(text);
      pushToast('curl command copied.');
    } catch {
      pushToast('Could not access clipboard.', 'error');
    }
  };

  const togglePause = () => {
    if (req.paused()) resumeFromPause();
    else req.setPaused(true);
  };

  const setOverviewWindow = (v: string) => {
    setWindow(v);
    localStorage.setItem('33pol-admin-overview-window', v);
    setParams({ window: v, wall: wallboard() ? '1' : undefined });
  };

  const toggleWallboard = () => {
    if (wallboard()) setParams({ wall: undefined, window: window() });
    else setParams({ wall: '1', window: window() });
  };

  const cardTitle = (body: Record<string, unknown> | null, fallback: string) =>
    String(body?.title ?? body?.headline ?? fallback);

  const windowLabel = () => {
    if (!hasTrailingWindows(s())) return 'lifetime';
    return `last ${WINDOWS.find((w) => w.value === window())?.label ?? window()}`;
  };

  const latencyParts = () => {
    const w = stats();
    return formatMsParts(w.lifetime ? w.avgMs : (w.p95Ms ?? 0));
  };

  const ttftParts = () => {
    const w = stats();
    if (w.lifetime || w.ttftSamples === 0) return { value: '—', unit: '' };
    return formatMsParts(w.ttftP95Ms);
  };

  const spark = (metric: Parameters<typeof sparkValues>[1]) =>
    sparkValues(s(), metric, vitals());

  const inFlightFoot = () => {
    const streams = Number(s()?.activeStreams ?? 0);
    const inflight = Number(s()?.activeRequests ?? 0);
    if (streams > 0) {
      return `${streams} streaming · ${inflight - streams} buffered`;
    }
    return inflight > 0 ? 'active' : 'idle';
  };

  return (
    <section id="panel-dashboard" class="page overview-page" classList={{ 'is-wallboard': wallboard() }}>
      <Show when={wallboard()}>
        <div class="wallboard-bar wb-hide">
          <span class="wb-brand">33pol</span>
          <span class="wb-scope">{cardTitle(sections.controlPlane(), 'Live gateway overview')}</span>
          <span class="wb-gap" />
          <span class="wb-window">{WINDOWS.find((w) => w.value === window())?.label ?? window()}</span>
          <Show when={wb.hasWallboardFilters()}>
            <span class="wb-filter">{wb.wallboardFilterText()}</span>
          </Show>
          <span class={live().className} title={live().title} role="status">
            <span class="pulse-dot" classList={{ live: live().dotClass === 'live' }} />
            <span>{live().text}</span>
          </span>
          <span class="wb-clock">{wb.clockText()}</span>
          <button type="button" class="icon-btn wb-chrome" onClick={() => wb.enterFullscreen()} title="Fullscreen" aria-label="Fullscreen">
            <span class="icon"><IconMaximize /></span>
          </button>
          <button type="button" class="icon-btn wb-chrome" onClick={() => setParams(wb.exitWallboard())} title="Exit wallboard" aria-label="Exit wallboard">
            <span class="icon"><IconMinimize /></span>
          </button>
        </div>
        <Show when={wb.stale()}>
          <div class="wallboard-stale-band" role="status" aria-live="polite">
            <span class="icon"><IconAlertTriangle /></span>
            <strong>{wb.staleTitle()}</strong>
            <span>{wb.staleText()}</span>
          </div>
        </Show>
      </Show>

      <header class="page-header">
        <div class="titles">
          <span class="eyebrow">Watch</span>
          <h2>Home</h2>
          <p class="page-sub wb-hide">Gateway-wide across all tenants — for per-tenant spend see <strong>Usage &amp; cost</strong>.</p>
        </div>
        <div class="page-actions wb-hide">
          <div class="window-picker" role="group" aria-label="Time window">
            <For each={WINDOWS}>
              {(w) => (
                <button
                  type="button"
                  class={window() === w.value ? 'preset active' : 'preset'}
                  aria-pressed={window() === w.value}
                  disabled={!hasTrailingWindows(s())}
                  onClick={() => setOverviewWindow(w.value)}
                >
                  {w.label}
                </button>
              )}
            </For>
          </div>
          <span class={live().className} title={live().title} role="status">
            <span class="pulse-dot" classList={{ live: live().dotClass === 'live' }} />
            <span>{live().text}</span>
          </span>
          <Button variant="secondary" onClick={() => { syncConnection(); void loadOverviewSections(); }}>
            <span class="icon"><IconRefresh /></span> Refresh
          </Button>
          <Button variant="secondary" onClick={togglePause}>
            <span class="icon">{req.paused() ? <IconPlay /> : <IconPause />}</span>
            {req.paused() ? 'Resume' : 'Pause'}
          </Button>
          <Button variant="secondary" onClick={toggleWallboard}>
            <span class="icon">{wallboard() ? <IconMinimize /> : <IconMaximize />}</span>
            {wallboard() ? 'Exit wallboard' : 'Wallboard'}
          </Button>
        </div>
      </header>

      <Show when={showOnboarding()}>
        <div class="empty-state onboarding wb-hide">
          <span class="empty-state-icon icon"><IconZap /></span>
          <h3>No traffic yet</h3>
          <p>Point any OpenAI SDK at this gateway and send one request — this page lights up the moment it arrives.</p>
          <pre class="onboarding-snippet mono">{onboardingCurl(onboardingModelId(s()))}</pre>
          <div class="onboarding-actions">
            <Button onClick={copyOnboardingCurl}>Copy curl</Button>
            <Button variant="secondary" onClick={() => navigate('/models-and-gpus?tab=models')}>Add a model</Button>
            <Button variant="secondary" onClick={() => navigate('/tenants')}>Create an inference key</Button>
          </div>
        </div>
      </Show>

      <Show when={showStaleNotice()}>
        <p class="notice warn wb-hide" role="status">Live data may be stale — the last refresh failed. Check your connection.</p>
      </Show>
      <Show when={connectionFailed()}>
        <p class="notice error wb-hide" role="status">
          Your admin API key was rejected, so these figures have stopped updating. Use <strong>Change key</strong> in the top bar to sign in again.
        </p>
      </Show>

      <Show when={!!s()}>
        <HomeAttention rows={attention()} wallboard={wallboard()} navigate={navigate} onDismiss={dismissAttention} />
      </Show>

      <Show when={showOverviewBody()}>
        <div class="vitals-grid vitals-5">
          <article class="vital" title={sparkTitle()}>
            <div class="vital-head"><span class="vital-label">Requests</span></div>
            <strong class="vital-value">{formatNum(stats().requests)}</strong>
            <div class="vital-foot">
              <span>{stats().rps.toFixed(stats().rps < 10 ? 1 : 0)}/s · {windowLabel()}</span>
            </div>
            <Sparkline values={spark('throughput')} />
          </article>

          <article
            class="vital is-actionable"
            classList={{ 'accent-error': stats().errors > 0 }}
            role="button"
            tabIndex={0}
            aria-label="Open the errors"
            onClick={() => navigate('/logs-and-errors?source=errors')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                navigate('/logs-and-errors?source=errors');
              }
            }}
          >
            <div class="vital-head"><span class="vital-label">Errors</span></div>
            <strong class="vital-value">{formatNum(stats().errors)}</strong>
            <div class="vital-foot">
              <span>{(stats().errorRate * 100).toFixed(2)}% error rate · {windowLabel()}</span>
            </div>
            <Sparkline values={spark('errorRate')} />
          </article>

          <article class="vital" title={sparkTitle()}>
            <div class="vital-head">
              <span class="vital-label">{stats().lifetime ? 'Avg latency' : 'Latency p95'}</span>
            </div>
            <strong class="vital-value">
              <span>{latencyParts().value}</span>
              <span class="unit">{latencyParts().unit}</span>
            </strong>
            <div class="vital-foot">
              <Show when={stats().lifetime} fallback={
                <span>
                  p50 {formatMsShort(stats().p50Ms)} · p99 {formatMsShort(stats().p99Ms)} · {windowLabel()}
                </span>
              }>
                <span>mean upstream round-trip</span>
              </Show>
            </div>
            <Sparkline values={spark('latency')} />
          </article>

          <article class="vital" title={sparkTitle()}>
            <div class="vital-head"><span class="vital-label">TTFT p95</span></div>
            <strong class="vital-value">
              <span>{ttftParts().value}</span>
              <span class="unit">{ttftParts().unit}</span>
            </strong>
            <div class="vital-foot">
              <Show when={stats().lifetime} fallback={
                <Show when={stats().ttftSamples > 0} fallback={<span>no streams · {windowLabel()}</span>}>
                  <span>
                    p50 {formatMsShort(stats().ttftP50Ms)} · {formatNum(stats().ttftSamples)} streams · {windowLabel()}
                  </span>
                </Show>
              }>
                <span>needs a newer gateway</span>
              </Show>
            </div>
            <Sparkline values={spark('ttft')} />
          </article>

          <article class="vital accent-live">
            <div class="vital-head"><span class="vital-label">In flight</span></div>
            <strong class="vital-value">{formatNum(s()?.activeRequests ?? 0)}</strong>
            <div class="vital-foot"><span>{inFlightFoot()}</span></div>
            <Sparkline values={spark('inflight')} />
          </article>
        </div>
      </Show>

      {/* Renders nothing when 40sotun is not deployed or the key is not an operator's. */}
      <GpuStrip />

      <Show when={showOverviewBody()}>
        <LiveTail />
      </Show>

      <div class="wb-hide">
        <RefusalCheck navigate={navigate} />
      </div>

      <Show when={showOverviewBody() && wallboard()}>
        <div class="chart-row ov-row">
          <PolicyCard summary={s()} policy={sections.policy()} slugs={tenantSlugs(sections.policy(), null)} error={sections.sectionErrors.policy} compact />
          <RateLimitsCard rateLimits={sections.rateLimits()} error={sections.sectionErrors.rateLimits} compact />
        </div>
      </Show>

      <Show when={showOverviewBody()}>
        {/* The cards that read the live summary, which is pushed only while Home is open. The
            slower Overview cards moved to the page that owns each subject (docs/admin-ui.md, Home). */}
        <section class="home-more" classList={{ 'is-open': moreOpen() }} aria-labelledby="home-more-title">
          <header class="home-more-head wb-hide">
            <button
              type="button"
              class="home-more-toggle"
              aria-expanded={moreOpen()}
              aria-controls="home-more-body"
              onClick={() => setParams({ more: moreOpen() ? undefined : '1' })}
            >
              <span id="home-more-title">More</span>
              <span class="muted">Backends and health, traffic by model, errors by model</span>
            </button>
          </header>
          <Show when={moreOpen()}>
            <div id="home-more-body" class="home-more-body">
              <div class="chart-row ov-row">
                <BackendsCard summary={s()} navigate={navigate} />
                <ErrorsByModelCard summary={s()} navigate={navigate} />
              </div>
              <ModelTrafficCard
                summary={s()}
                window={hasTrailingWindows(s()) ? window() : ''}
                windowLabel={windowLabel()}
                navigate={navigate}
              />
              <p class="hint wb-hide">
                Elsewhere: spend and top consumers on <a href="#/usage">Usage and cost</a>, refusals before routing on{' '}
                <a href="#/logs-and-errors?source=errors">Logs and errors</a>, rate limits and quotas on{' '}
                <a href="#/ratelimits">Rate limits</a>, expiring and idle keys on <a href="#/tenants">Tenants and keys</a>,
                gateway health and recent admin activity on <a href="#/settings">Settings</a>.
              </p>
            </div>
          </Show>
        </section>
      </Show>
    </section>
  );
}
