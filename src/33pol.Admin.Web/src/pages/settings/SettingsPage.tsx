import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { useNavigate, useSearchParams } from '@solidjs/router';
import { GatewayHealth } from '../../components/overview/OverviewCards';
import { Button, Chip, Dialog } from '../../components/primitives';
import { IconLogOut, IconRefresh } from '../../components/icons';
import { connectedToolLines, originRisk } from '../../domain/settingsView';
import { formatTime, plural } from '../../domain/format';
import { clearSession, keyPrefix, verifyConnection } from '../../stores/auth';
import { useChangesStore } from '../../stores/changes';
import { useConnectedTools } from '../../stores/connectedTools';
import { CORS_CHANGE_ID, activateCorsPanel, loadCors, useCorsStore } from '../../stores/cors';
import { closePanelSession, usePanels } from '../../stores/panels';
import { isTenantAdmin, useSession } from '../../stores/session';
import { activateSettingsPage, disposeSettingsPage, reloadConfigFromDisk, useSettingsStore } from '../../stores/settings';
import { useSotun40 } from '../../stores/sotun40Feed';
import '../../styles/settings.css';

/**
 * Settings: gateway-wide only. Configuration (status, reload now), CORS origins (staged in the
 * change tray), the tools the console reaches through the gateway, and this browser's session.
 */
/** `?sub=` values and the card each scrolls to. */
const SUB_CARDS: Record<string, string> = {
  runtime: 'st-config',
  cors: 'st-cors',
  observability: 'st-tools',
  gateway: 'st-gateway',
  activity: 'st-activity',
};

export default function SettingsPage() {
  const store = useSettingsStore();
  const cors = useCorsStore();
  const tray = useChangesStore();
  const tools = useConnectedTools();
  const { sotun40: sotun40Deployed } = usePanels();
  const sotun40 = useSotun40();
  const session = useSession();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [reloadConfirm, setReloadConfirm] = createSignal(false);
  const [reloadBusy, setReloadBusy] = createSignal(false);
  const [newOrigin, setNewOrigin] = createSignal('');
  const [originError, setOriginError] = createSignal('');
  const [changingKey, setChangingKey] = createSignal(false);
  const [candidateKey, setCandidateKey] = createSignal('');
  const [keyError, setKeyError] = createSignal('');
  const [keyBusy, setKeyBusy] = createSignal(false);

  // Rate limits and model access were tabs here once; links to them still land on the right page.
  const sub = params.sub as string | undefined;
  if (sub === 'ratelimits') navigate('/ratelimits', { replace: true });
  if (sub === 'access') navigate('/tenants', { replace: true });

  onMount(() => {
    activateSettingsPage();
    activateCorsPanel();
    void tools.refresh();
  });

  // `?sub=<card>` scrolls to that card (the search palette, and the old sub-tab links), also when
  // Settings is already on screen.
  createEffect(() => {
    const target = SUB_CARDS[String(params.sub ?? '')];
    if (target) queueMicrotask(() => document.getElementById(target)?.scrollIntoView({ block: 'start' }));
  });
  onCleanup(() => disposeSettingsPage());

  const status = () => store.configStatus();
  const corsStaged = () => tray.changes().some((c) => c.id === CORS_CHANGE_ID);

  const toolLines = createMemo(() =>
    connectedToolLines({
      panelsKnown: tools.known(),
      panels: tools.panels(),
      logsHistory: tools.logsHistory(),
      sotun40: { deployed: sotun40Deployed(), access: sotun40.access(), lastError: sotun40.lastError()?.message ?? undefined },
    }),
  );

  const runReload = async () => {
    setReloadBusy(true);
    try {
      await reloadConfigFromDisk();
      setReloadConfirm(false);
    } catch {
      /* the toast says why */
    } finally {
      setReloadBusy(false);
    }
  };

  const addOrigin = () => {
    const err = cors.addOrigin(newOrigin());
    setOriginError(err);
    if (!err) setNewOrigin('');
  };

  const saveKey = async () => {
    const key = candidateKey().trim();
    if (!key) {
      setKeyError('Paste an admin key.');
      return;
    }
    setKeyBusy(true);
    setKeyError('');
    try {
      const ok = await verifyConnection(key);
      if (ok === false) {
        setKeyError('The gateway did not accept that key. The current key is still in use.');
        return;
      }
      setChangingKey(false);
      setCandidateKey('');
    } catch (e) {
      setKeyError((e as { message?: string })?.message || 'The gateway did not accept that key. The current key is still in use.');
    } finally {
      setKeyBusy(false);
    }
  };

  const signOut = () => {
    closePanelSession();
    clearSession();
    navigate('/dashboard');
  };

  const who = () => {
    const s = session();
    if (!s) return 'checking…';
    if (s.operator) return 'operator: the whole gateway';
    return `tenant ${s.tenantName || s.tenantSlug}`;
  };

  return (
    <section class="page st-page" id="panel-settings">
      <header class="page-header">
        <div class="titles">
          <p class="eyebrow">Gateway</p>
          <h2>Settings</h2>
          <p class="page-sub">Gateway-wide only. Everything about a tenant, key or model lives on its own page.</p>
        </div>
      </header>

      <div class="st-grid">
        <div class="card st-card" id="st-config">
          <h3>Configuration</h3>
          <Show when={status()} fallback={<p class="hint">{store.phase() === 'loading' ? 'Loading status…' : 'No status yet.'}</p>}>
            {(s) => (
              <dl class="st-facts">
                <div>
                  <dt>Hot reload</dt>
                  <dd>{s().hotReloadEnabled ? 'on' : 'off'}</dd>
                </div>
                <div>
                  <dt>File watch</dt>
                  <dd>{s().watchEnabled ? 'on' : 'off'}</dd>
                </div>
                <div>
                  <dt>Models in file</dt>
                  <dd class="mono">{String(s().modelCount ?? (s().models as unknown[] | undefined)?.length ?? '—')}</dd>
                </div>
                <div>
                  <dt>Last reload</dt>
                  <dd class="mono">{s().lastReload ? formatTime(s().lastReload) : '—'}</dd>
                </div>
              </dl>
            )}
          </Show>
          <p class="hint">
            Reloading applies <code>models.json</code> edits from disk at once; it does not wait in the change tray. Live
            registry changes made through the API are kept.
          </p>
          <div class="st-actions">
            {/* The safe action first and as the primary look; reloading changes routing at once, so it is
                the secondary button and asks before it acts. */}
            <Button variant="secondary" size="sm" onClick={() => void store.load({ force: true })} disabled={store.phase() === 'loading'}>
              Refresh status
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setReloadConfirm(true)} disabled={store.phase() === 'loading'}>
              <span class="icon"><IconRefresh /></span> Reload config from disk…
            </Button>
          </div>
        </div>

        <div class="card st-card" id="st-cors">
          <h3>Browser origins allowed (CORS)</h3>
          <p class="hint">
            Browser apps at these origins may call <code>/v1/*</code> in Production. Edits wait in the change tray and apply
            without a restart once saved.
          </p>
          <Show when={cors.loadError()}>
            <p class="notice error">{cors.loadError()}</p>
          </Show>
          <Show when={cors.loading() && cors.origins() == null}>
            <p class="loading-hint">Loading CORS settings…</p>
          </Show>
          <Show when={cors.origins() != null}>
            <Show when={(cors.origins() ?? []).length > 0} fallback={<p class="hint">No origins: browsers cannot call the API from another site.</p>}>
              <ul class="st-origins" aria-label="Allowed origins">
                <For each={cors.origins() ?? []}>
                  {(origin) => {
                    const added = () => !(cors.saved() ?? []).includes(origin);
                    const risk = originRisk(origin);
                    return (
                      <li>
                        <Chip
                          mono
                          tone={risk ? 'warn' : added() ? 'accent' : 'neutral'}
                          title={[risk, added() ? 'Added; waits in the change tray' : ''].filter(Boolean).join(' ') || undefined}
                        >
                          {origin}
                          <button
                            type="button"
                            class="st-chip-remove"
                            aria-label={`Remove ${origin}`}
                            onClick={() => cors.removeOrigin(origin)}
                          >
                            ×
                          </button>
                        </Chip>
                      </li>
                    );
                  }}
                </For>
              </ul>
            </Show>
            {/* Production allowed https://*.github.io and five localhost ports; nothing on the page said
                what that opens up. */}
            <Show when={(cors.origins() ?? []).some((o) => originRisk(o))}>
              <p class="notice warn st-cors-risk" role="status">
                {plural((cors.origins() ?? []).filter((o) => originRisk(o)).length, 'origin')} in amber{' '}
                {(cors.origins() ?? []).filter((o) => originRisk(o)).length === 1 ? 'is' : 'are'} risky in Production: a
                wildcard lets any site under that domain call the API from a browser, and localhost or plain-http
                origins belong to a developer's machine. Hover an origin for why; remove the ones no live app needs.
              </p>
            </Show>
            <Show when={(cors.saved() ?? []).some((o) => !(cors.origins() ?? []).includes(o))}>
              <p class="hint st-removed">
                To be removed: {(cors.saved() ?? []).filter((o) => !(cors.origins() ?? []).includes(o)).join(', ')}
              </p>
            </Show>
            <div class="st-add-row">
              <input
                type="url"
                class="st-origin-input"
                aria-label="New origin"
                placeholder="https://app.example.com"
                value={newOrigin()}
                onInput={(e) => {
                  setNewOrigin(e.currentTarget.value);
                  setOriginError('');
                }}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addOrigin())}
              />
              <Button variant="secondary" size="sm" onClick={addOrigin}>Add</Button>
            </div>
            <Show when={originError()}>
              <p class="field-error" role="alert">{originError()}</p>
            </Show>
            <div class="st-actions">
              <Show when={corsStaged()}>
                <Chip tone="warn" dot>Waiting in the change tray</Chip>
                <Button size="sm" onClick={() => tray.openTray()}>Review and save</Button>
                <Button variant="ghost" size="sm" onClick={() => cors.revert()}>Undo</Button>
              </Show>
              <span class="spacer" />
              <Button variant="secondary" size="sm" onClick={() => void loadCors()} disabled={cors.loading()}>
                <span class="icon"><IconRefresh /></span> Reload
              </Button>
            </div>
          </Show>
        </div>

        <div class="card st-card" id="st-tools">
          <div class="st-card-head">
            <h3>Connected tools</h3>
            <Button variant="ghost" size="sm" onClick={() => void tools.refresh()} disabled={tools.checking()}>
              <span class="icon"><IconRefresh /></span> {tools.checking() ? 'Checking…' : 'Check again'}
            </Button>
          </div>
          <ul class="st-tools" aria-label="Connected tools">
            <For each={toolLines()}>
              {(line) => (
                <li data-tool={line.id}>
                  <span class="st-tool-name">
                    <b>{line.name}</b> <span class="muted">· {line.what}</span>
                    <Show when={line.detail}>
                      <span class="st-tool-detail">{line.detail}</span>
                    </Show>
                  </span>
                  <Chip tone={line.tone} dot>{line.state}</Chip>
                </li>
              )}
            </For>
          </ul>
          <p class="hint st-endpoints">
            Raw endpoints:{' '}
            <a href="/metrics" target="_blank" rel="noopener">/metrics</a> ·{' '}
            <a href="/health" target="_blank" rel="noopener">/health</a> ·{' '}
            <a href="/health/live" target="_blank" rel="noopener">/health/live</a> ·{' '}
            <a href="/health/ready" target="_blank" rel="noopener">/health/ready</a>
          </p>
        </div>

        {/* Gateway health and the audit trail, from the old Overview. */}
        <GatewayHealth />

        <div class="card st-card" id="st-session">
          <h3>Your session</h3>
          <dl class="st-facts">
            <div>
              <dt>Key</dt>
              <dd class="mono">{keyPrefix()}</dd>
            </div>
            <div>
              <dt>Signed in as</dt>
              <dd>{who()}</dd>
            </div>
          </dl>
          <p class="hint">The key is kept in this browser only and sent with every console request.</p>
          <Show when={changingKey()}>
            <div class="st-add-row">
              <input
                type="password"
                aria-label="New admin key"
                placeholder="Paste the new admin key"
                autocomplete="off"
                value={candidateKey()}
                onInput={(e) => {
                  setCandidateKey(e.currentTarget.value);
                  setKeyError('');
                }}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void saveKey())}
              />
              <Button size="sm" onClick={() => void saveKey()} disabled={keyBusy()}>{keyBusy() ? 'Checking…' : 'Use this key'}</Button>
              <Button variant="ghost" size="sm" onClick={() => { setChangingKey(false); setCandidateKey(''); setKeyError(''); }}>
                Cancel
              </Button>
            </div>
            <Show when={keyError()}>
              <p class="field-error" role="alert">{keyError()}</p>
            </Show>
          </Show>
          <div class="st-actions">
            <Show when={!changingKey()}>
              <Button variant="secondary" size="sm" onClick={() => setChangingKey(true)}>Change key</Button>
            </Show>
            <Button variant="danger" size="sm" onClick={signOut}>
              <span class="icon"><IconLogOut /></span> Sign out
            </Button>
          </div>
          <Show when={isTenantAdmin()}>
            <p class="hint">This key manages one tenant; gateway-wide settings need an operator key.</p>
          </Show>
        </div>
      </div>

      <Dialog open={reloadConfirm()} title="Reload config from disk?" onClose={() => setReloadConfirm(false)}>
        <p>Reload models and configuration from disk? Running traffic may briefly see registry changes. This happens at once.</p>
        <div class="modal-actions">
          <Button variant="secondary" onClick={() => setReloadConfirm(false)}>Cancel</Button>
          <Button onClick={runReload} disabled={reloadBusy()}>{reloadBusy() ? 'Reloading…' : 'Reload'}</Button>
        </div>
      </Dialog>
    </section>
  );
}
