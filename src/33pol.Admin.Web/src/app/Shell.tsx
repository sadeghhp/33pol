import { For, Show, Suspense, createEffect, createSignal, onCleanup, onMount, type Component } from 'solid-js';
import { useLocation, useNavigate } from '@solidjs/router';
import { Alert, Button, Chip, Segmented, ToastContainer } from '../components/primitives';
import {
  IconActivity,
  IconBarChart,
  IconCpu,
  IconExternalLink,
  IconFileText,
  IconGauge,
  IconKey,
  IconLogOut,
  IconMonitor,
  IconMoon,
  IconSearch,
  IconSettings,
  IconSun,
  IconTimer,
  IconUsers,
  IconZap,
} from '../components/icons';
import { ChangeTray } from '../components/ChangeTray';
import { ChangeTrayButton } from '../components/ChangeTrayButton';
import {
  SearchPalette,
  closeSearchPalette,
  openSearchPalette,
  otherModalOpen,
  searchPaletteOpen,
} from '../components/SearchPalette';
import { isPaletteShortcut } from '../domain/search';
import { tabFromPath } from './router';
import { GROUP_LABELS, sectionOfTab, visibleSections, type Section, type SectionGroup } from './sections';
import { applyTheme, getStoredTheme, type ThemeMode } from './theme';
import {
  clearSession,
  dismissGlobalError,
  keyPrefix,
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
import { topbarStatusView } from './liveBadge';
import { formatNum } from '../domain/format';

const SECTION_ICONS: Record<Section['id'], Component> = {
  home: IconGauge,
  logs: IconFileText,
  models: IconCpu,
  tenants: IconUsers,
  limits: IconTimer,
  usage: IconBarChart,
  settings: IconSettings,
};

const GROUP_ORDER: SectionGroup[] = ['watch', 'configure', 'money', 'gateway'];

/** The shape of a page (title, a row of tiles, a table) while its code loads. */
function PageSkeleton() {
  return (
    <div class="page-skeleton" role="status" aria-label="Loading the page">
      <span class="sk sk-eyebrow" />
      <span class="sk sk-title" />
      <div class="sk-tiles">
        <span class="sk sk-tile" /><span class="sk sk-tile" /><span class="sk sk-tile" /><span class="sk sk-tile" />
      </div>
      <span class="sk sk-block" />
    </div>
  );
}

const THEME_OPTIONS = [
  { value: 'light' as const, label: 'Light', icon: <span class="icon"><IconSun /></span> },
  { value: 'dark' as const, label: 'Dark', icon: <span class="icon"><IconMoon /></span> },
  { value: 'system' as const, label: 'Match system', icon: <span class="icon"><IconMonitor /></span> },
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
  const sections = () => visibleSections(isTenantAdmin());
  const groups = () =>
    GROUP_ORDER.map((g) => ({ id: g, label: GROUP_LABELS[g], items: sections().filter((s) => s.group === g) })).filter(
      (g) => g.items.length > 0,
    );
  const tab = () => tabFromPath(location.pathname);
  const currentSection = () => {
    const id = sectionOfTab(tab())?.id;
    return sections().find((s) => s.id === id);
  };
  // 40sotun manages the GPUs every tenant shares: offered to an operator, and only once the gateway said so.
  const showSotun40 = () => sotun40() && session()?.operator === true;
  const showOpenIn = () => panels().length > 0 || showSotun40();

  setVerifyConnection(verifyConnection);
  useConnectionLifecycle();

  createEffect(() => {
    const t = tab();
    setActiveTab(t);
    setLogsAutoRefresh(t === 'logs');
    if (t !== 'errors') setErrorsAutoRefresh(false);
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

  // Ctrl K (⌘K) anywhere, or `/` outside a text field, opens the search palette; a second Ctrl K closes it.
  const onShortcut = (e: KeyboardEvent) => {
    if (!signedIn() || !isPaletteShortcut(e, e.target as HTMLElement | null)) return;
    if (searchPaletteOpen()) {
      if (e.key.toLowerCase() === 'k') {
        e.preventDefault();
        closeSearchPalette();
      }
      return;
    }
    if (otherModalOpen()) return;
    e.preventDefault();
    openSearchPalette();
  };
  onMount(() => {
    document.addEventListener('keydown', onShortcut);
    onCleanup(() => document.removeEventListener('keydown', onShortcut));
  });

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
  const live = () => topbarStatusView(conn(), health.healthLive(), health.healthReady());
  const whoLabel = () => (isTenantAdmin() ? session()?.tenantName ?? 'tenant' : 'Operator');

  return (
    <>
      <ToastContainer toasts={toasts()} />
      <ChangeTray />
      <Show when={signedIn()}>
        <SearchPalette />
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
              <For each={groups()}>
                {(group) => (
                  <div class="rail-nav rail-group" role="group" aria-label={group.label}>
                    <span class="rail-group-label">{group.label}</span>
                    <For each={group.items}>
                      {(section) => {
                        const Icon = SECTION_ICONS[section.id];
                        const active = () => currentSection()?.id === section.id;
                        return (
                          <a
                            href={`#${section.visible[0].path}`}
                            id={`section-${section.id}`}
                            class={active() ? 'rail-link active' : 'rail-link'}
                            aria-current={active() ? 'page' : undefined}
                            title={section.label}
                          >
                            <span class="icon"><Icon /></span>
                            <span>{section.label}</span>
                          </a>
                        );
                      }}
                    </For>
                  </div>
                )}
              </For>
              <Show when={showOpenIn()}>
                <div class="rail-nav rail-group rail-panels" role="group" aria-label="Open in">
                  <span class="rail-group-label">Open in</span>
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
                  <Show when={showSotun40()}>
                    <button
                      type="button"
                      class="rail-link"
                      title="Open 40sotun, the GPU and model console, in a new tab"
                      onClick={() => window.open(SOTUN40_PATH, '_blank', 'noopener')}
                    >
                      <span class="icon"><IconExternalLink /></span>
                      <span>40sotun</span>
                    </button>
                  </Show>
                </div>
              </Show>
            </div>
          </aside>

          <div class="app-main">
            <header class="topbar">
              <button
                type="button"
                class="topbar-search"
                id="topbar-search"
                title="Search (Ctrl K or /)"
                aria-label="Search the console"
                aria-haspopup="dialog"
                aria-keyshortcuts="Control+K /"
                onClick={openSearchPalette}
              >
                <span class="icon"><IconSearch /></span>
                <span class="topbar-search-text">Find a key, tenant, model, setting or request ID</span>
                <kbd class="kbd">Ctrl K</kbd>
              </button>
              <div class="vitals">
                {/* One chip for the key, the gateway's probes and the live stream; details in its tooltip. */}
                <span class={live().className} title={live().title} role="status">
                  <span class="pulse-dot" classList={{ live: live().dotClass === 'live' }} />
                  <span>{live().text}</span>
                </span>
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
                  {/* A running total kept across restarts, not a current rate: neutral, and said so, so it is
                      not read against Home's "errors, last 5 min". */}
                  <button
                    type="button"
                    class="vital-chip is-actionable"
                    title="Every error the gateway has counted since its counters were last cleared; they survive a restart. Home shows the last few minutes. Open Logs and errors."
                    onClick={() => navigate('/errors')}
                  >
                    <span class="vc-value">{totalErrors()}</span> <span class="vc-label">errors in total</span>
                  </button>
                </Show>
              </div>
              <div class="topbar-right">
                <ChangeTrayButton />
                <Segmented
                  class="theme-switch"
                  label="Theme"
                  iconOnly
                  options={THEME_OPTIONS}
                  value={theme()}
                  onChange={setThemeMode}
                />
                <Chip
                  tone="accent"
                  mono
                  class="key-tag"
                  title={isTenantAdmin() ? 'This key manages one tenant.' : 'An operator key: the whole gateway.'}
                >
                  {keyPrefix()} · {whoLabel()}
                </Chip>
                <button type="button" class="icon-btn" title="Change key" aria-label="Change key" onClick={() => setShowChangeKey((v) => !v)}>
                  <span class="icon"><IconKey /></span>
                </button>
                <Button variant="ghost" size="sm" title="Sign out" onClick={() => { closePanelSession(); clearSession(); navigate('/dashboard'); }}>
                  <span class="icon"><IconLogOut /></span> <span class="hide-narrow">Sign out</span>
                </Button>
              </div>
            </header>

            <Show when={showChangeKey()}>
              <div class="card change-key-panel">
                <label for="header-apiKey">Admin API key</label>
                <div class="key-input-row">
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
              <Show when={(currentSection()?.visible.length ?? 0) > 1}>
                <div class="section-tabs" role="tablist" aria-label={`${currentSection()!.label} pages`}>
                  <For each={currentSection()!.visible}>
                    {(page) => (
                      <button
                        type="button"
                        role="tab"
                        id={`tab-${page.key}`}
                        aria-selected={tab() === page.key}
                        class={tab() === page.key ? 'tab active' : 'tab'}
                        onClick={() => navigate(page.path)}
                      >
                        {page.label}
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              {/* Pages are lazy chunks: without a fallback the page area stayed blank for a second on every
                  first visit, which read as broken. */}
              <Suspense fallback={<PageSkeleton />}>{props.children as never}</Suspense>
            </main>
          </div>
        </div>
      </Show>
    </>
  );
}
