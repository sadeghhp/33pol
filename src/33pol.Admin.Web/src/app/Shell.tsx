import { For, Show, createEffect, createSignal, onCleanup, onMount, type Component } from 'solid-js';
import { useLocation, useNavigate } from '@solidjs/router';
import { Alert, Button, ToastContainer } from '../components/primitives';
import {
  IconActivity,
  IconBarChart,
  IconBug,
  IconExternalLink,
  IconFileText,
  IconGauge,
  IconGitBranch,
  IconKey,
  IconLogOut,
  IconMonitor,
  IconLayers,
  IconMoon,
  IconSettings,
  IconShield,
  IconSun,
  IconTimer,
  IconUsers,
  IconZap,
} from '../components/icons';
import { tabFromPath } from './router';
import { applyTheme, getStoredTheme, type ThemeMode } from './theme';
import {
  clearSession,
  dismissGlobalError,
  keyPrefix,
  persistApiKey,
  signedIn,
  useAuthSignals,
  verifyConnection,
  handleApiError,
  setVerifyConnection,
  requestConnectionRecheck,
} from '../stores/auth';
import { setActiveTab, setErrorsAutoRefresh, setLogsAutoRefresh, useConnectionLifecycle, useConnectionSnapshot } from '../stores/connection';
import { subscribeHealthPolling, useHealthSignals } from '../stores/health';
import { useSummary } from '../stores/summary';
import { SOTUN40_PATH, clearPanels, closePanelSession, loadPanels, loadSotun40, openPanel, usePanels } from '../stores/panels';
import { resetTenants } from '../stores/tenants';
import { resetOwnTenantLimits } from '../stores/tenantLimits';
import { isTenantAdmin, useSession } from '../stores/session';
import { liveBadgeView } from './liveBadge';
import { formatNum } from '../domain/format';

/** `tenant`: also for a tenant's own admin key. `tenantOnly`: for such a key and nobody else. */
const NAV: Array<{ key: string; label: string; path: string; Icon: Component; tenant?: boolean; tenantOnly?: boolean }> = [
  { key: 'dashboard', label: 'Overview', path: '/dashboard', Icon: IconGauge },
  { key: 'usage', label: 'Usage & cost', path: '/usage', Icon: IconBarChart, tenant: true },
  { key: 'routing', label: 'Routing', path: '/routing', Icon: IconGitBranch },
  { key: 'providers', label: 'Providers', path: '/providers', Icon: IconLayers },
  { key: 'tenants', label: 'Tenants', path: '/tenants', Icon: IconUsers },
  { key: 'keys', label: 'API keys', path: '/keys', Icon: IconKey, tenant: true },
  { key: 'access', label: 'Access grid', path: '/access', Icon: IconShield, tenant: true },
  { key: 'ratelimits', label: 'Rate limits', path: '/ratelimits', Icon: IconTimer },
  { key: 'limits', label: 'Limits', path: '/limits', Icon: IconTimer, tenant: true, tenantOnly: true },
  { key: 'logs', label: 'Logs', path: '/logs', Icon: IconFileText },
  { key: 'errors', label: 'Errors', path: '/errors', Icon: IconBug },
  { key: 'settings', label: 'Settings', path: '/settings', Icon: IconSettings },
];

export function Shell(props: { children: unknown }) {
  const location = useLocation();
  const navigate = useNavigate();
  const conn = useConnectionSnapshot();
  const { summary } = useSummary();
  const { toasts, globalError, apiKey } = useAuthSignals();
  const [theme, setTheme] = createSignal<ThemeMode>(getStoredTheme());
  const [showChangeKey, setShowChangeKey] = createSignal(false);
  const [headerKey, setHeaderKey] = createSignal('');
  const [showKey, setShowKey] = createSignal(false);
  const [appVersion, setAppVersion] = createSignal('');
  const health = useHealthSignals();
  const { panels, sotun40 } = usePanels();
  const session = useSession();
  const nav = () => NAV.filter((item) => (isTenantAdmin() ? item.tenant : !item.tenantOnly));
  // 40sotun manages the GPUs every tenant shares: offered to an operator, and only once the gateway said so.
  const showSotun40 = () => sotun40() && session()?.operator === true;

  setVerifyConnection(verifyConnection);
  useConnectionLifecycle();

  createEffect(() => {
    const tab = tabFromPath(location.pathname);
    setActiveTab(tab);
    setLogsAutoRefresh(tab === 'logs');
    if (tab !== 'errors') setErrorsAutoRefresh(false);
  });

  onMount(() => {
    applyTheme(theme());
    // A key kept from an earlier visit: ask again who it is, since its tenant may have changed.
    requestConnectionRecheck();
    void fetch('/', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        const version = body?.version;
        if (typeof version === 'string' && version) setAppVersion(`v${version}`);
      })
      .catch(() => {});
  });

  onCleanup(subscribeHealthPolling());

  // Re-read on every key change: whether the panels are offered depends on the key's role.
  createEffect(() => {
    if (apiKey()) {
      void loadPanels();
      void loadSotun40();
    } else clearPanels();
    // Another key may be an operator where this one was not, or the other way round.
    resetTenants();
    resetOwnTenantLimits();
  });

  const setThemeMode = (mode: ThemeMode) => {
    setTheme(mode);
    applyTheme(mode);
  };

  const saveHeaderKey = async () => {
    try {
      await verifyConnection(headerKey());
      setShowChangeKey(false);
      setHeaderKey('');
    } catch (e) {
      handleApiError(e);
    }
  };

  const s = () => summary();
  const totalErrors = () => formatNum(s()?.totalErrors ?? 0);
  const activeRequests = () => formatNum(s()?.activeRequests ?? 0);
  const activeStreams = () => formatNum(s()?.activeStreams ?? 0);
  const live = () => liveBadgeView(conn());
  const healthLive = () => health.healthLive();
  const healthReady = () => health.healthReady();

  return (
    <>
      <ToastContainer toasts={toasts()} />
      <Show when={signedIn()}>
        <div class="app-shell">
          <aside class="rail" role="navigation" aria-label="Main">
            <div class="rail-top">
              <div class="brand">
                <span class="brand-mark"><span class="icon"><IconZap /></span></span>
                <div>
                  <span class="brand-name">33pol</span>
                  <span class="brand-sub">
                    Gateway
                    <Show when={appVersion()}>
                      <span class="brand-version"> {appVersion()}</span>
                    </Show>
                  </span>
                </div>
              </div>
              <nav class="rail-nav" role="tablist" aria-label="Sections">
                <For each={nav()}>
                  {(item) => {
                    const active = () => tabFromPath(location.pathname) === item.key;
                    return (
                      <button
                        type="button"
                        role="tab"
                        id={`tab-${item.key}`}
                        aria-selected={active()}
                        class={active() ? 'rail-link active' : 'rail-link'}
                        onClick={() => navigate(item.path)}
                      >
                        <span class="icon"><item.Icon /></span>
                        <span>{item.label}</span>
                      </button>
                    );
                  }}
                </For>
              </nav>
              <Show when={panels().length > 0}>
                <div class="rail-nav rail-panels" role="group" aria-label="Monitoring">
                  <span class="rail-group-label">Monitoring</span>
                  <For each={panels()}>
                    {(panel) => (
                      <button
                        type="button"
                        class="rail-link"
                        title={panel.reachable
                          ? `Open ${panel.label} in a new tab`
                          : `${panel.label} is not answering the gateway`}
                        onClick={() => void openPanel(panel)}
                      >
                        <span class="icon"><IconExternalLink /></span>
                        <span>{panel.label}</span>
                        <Show when={!panel.reachable}>
                          <span class="rail-tag">offline</span>
                        </Show>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={showSotun40()}>
                <div class="rail-nav rail-panels" role="group" aria-label="GPUs and models">
                  <span class="rail-group-label">GPUs and models</span>
                  <button
                    type="button"
                    class="rail-link"
                    title="Open 40sotun, the GPU and model console, in a new tab"
                    onClick={() => window.open(SOTUN40_PATH, '_blank', 'noopener')}
                  >
                    <span class="icon"><IconExternalLink /></span>
                    <span>40sotun</span>
                  </button>
                </div>
              </Show>
            </div>
            <div class="rail-foot">
              <div class="theme-switch" role="group" aria-label="Theme">
                <button type="button" class={theme() === 'light' ? 'active' : ''} aria-pressed={theme() === 'light'} onClick={() => setThemeMode('light')} title="Light">
                  <span class="icon"><IconSun /></span>
                </button>
                <button type="button" class={theme() === 'dark' ? 'active' : ''} aria-pressed={theme() === 'dark'} onClick={() => setThemeMode('dark')} title="Dark">
                  <span class="icon"><IconMoon /></span>
                </button>
                <button type="button" class={theme() === 'system' ? 'active' : ''} aria-pressed={theme() === 'system'} onClick={() => setThemeMode('system')} title="Match system">
                  <span class="icon"><IconMonitor /></span>
                </button>
              </div>
            </div>
          </aside>

          <div class="app-main">
            <header class="topbar">
              <div class="vitals">
                <span class={live().className} title={live().title} role="status">
                  <span class="pulse-dot" classList={{ live: live().dotClass === 'live' }} />
                  <span>{live().text}</span>
                </span>
                <Show when={conn().status === 'ok' || conn().status === ''}>
                  <span class="vital-chip is-ok"><span class="pulse-dot" /> Connected</span>
                </Show>
                <Show when={conn().status === 'fail'}>
                  <span class="vital-chip is-fail">Invalid key</span>
                </Show>
                <Show when={conn().degraded && conn().status !== 'fail'}>
                  <span class="vital-chip is-warn">Session check failed</span>
                </Show>
                <Show when={healthLive() !== null}>
                  <span class={`vital-chip ${healthLive() ? 'is-ok' : 'is-fail'}`}>
                    <span class="pulse-dot" classList={{ live: healthLive() === true }} />
                    {healthLive() ? 'Live' : 'Live down'}
                  </span>
                </Show>
                <Show when={healthReady() !== null}>
                  <span class={`vital-chip ${healthReady() ? 'is-ok' : 'is-fail'}`}>
                    <span class="vc-label">Ready</span>
                    <span class="vc-value">{healthReady() ? 'ok' : 'no'}</span>
                  </span>
                </Show>
                <Show when={Number(s()?.activeRequests ?? 0) > 0}>
                  <span class="vital-chip is-live">
                    <span class="pulse-dot live" />
                    <span class="vc-value">{activeRequests()}</span> <span class="vc-label">in flight</span>
                  </span>
                </Show>
                <Show when={Number(s()?.activeStreams ?? 0) > 0}>
                  <span class="vital-chip is-live">
                    <span class="pulse-dot live" />
                    <span class="vc-value">{activeStreams()}</span> <span class="vc-label">streams</span>
                  </span>
                </Show>
                <Show when={Number(s()?.totalErrors ?? 0) > 0}>
                  <button type="button" class="vital-chip is-fail is-actionable" onClick={() => navigate('/errors')}>
                    <span class="vc-value">{totalErrors()}</span> <span class="vc-label">errors</span>
                  </button>
                </Show>
              </div>
              <div class="topbar-right">
                <Show when={isTenantAdmin()}>
                  <span class="key-tag" title="This key manages one tenant.">
                    <span class="vc-label">tenant</span> <code>{session()?.tenantName}</code>
                  </span>
                </Show>
                <span class="key-tag">
                  <span class="vc-label">key</span> <code>{keyPrefix()}</code>
                </span>
                <button type="button" class="icon-btn" title="Change key" aria-label="Change key" onClick={() => setShowChangeKey((v) => !v)}>
                  <span class="icon"><IconKey /></span>
                </button>
                <Button variant="ghost" size="sm" onClick={() => { closePanelSession(); clearSession(); navigate('/dashboard'); }}>
                  <span class="icon"><IconLogOut /></span> Sign out
                </Button>
              </div>
            </header>

            <Show when={showChangeKey()}>
              <div class="card change-key-panel">
                <label for="header-apiKey">Admin API key</label>
                <div class="key-row">
                  <input
                    id="header-apiKey"
                    type={showKey() ? 'text' : 'password'}
                    value={headerKey()}
                    onInput={(e) => setHeaderKey(e.currentTarget.value)}
                    placeholder="Paste the new admin key"
                    onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), saveHeaderKey())}
                    autocomplete="off"
                  />
                  <button type="button" class="icon-btn" onClick={() => setShowKey((v) => !v)} aria-label="Toggle key visibility">
                    <span class="icon"><IconActivity /></span>
                  </button>
                  <Button onClick={saveHeaderKey}>Save</Button>
                </div>
              </div>
            </Show>

            <Show when={globalError()}>
              <Alert
                title={globalError()!.title}
                message={globalError()!.message}
                detail={globalError()!.detail}
                onDismiss={dismissGlobalError}
              />
            </Show>

            <main class="page-content" role="main" data-solid-root>
              {props.children as never}
            </main>
          </div>
        </div>
      </Show>
    </>
  );
}
