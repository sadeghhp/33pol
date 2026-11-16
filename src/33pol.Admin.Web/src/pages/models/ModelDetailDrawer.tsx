import { For, Show, createMemo } from 'solid-js';
import { A, useNavigate } from '@solidjs/router';
import { RecentRequests } from '../../components/RecentRequests';
import { LOGS_PAGE } from '../../domain/logsHistory';
import { Button, Chip, Drawer } from '../../components/primitives';
import { IconCopy, IconEdit, IconPlay, IconTrash } from '../../components/icons';
import { pushToast } from '../../stores/auth';
import { allowedCount } from '../../domain/accessMatrix';
import { formatNum } from '../../domain/format';
import {
  formatPlacement,
  isBackendStopped,
  placeBackend,
  type BackendRow,
  type CatalogRow,
} from '../../domain/modelsCatalog';
import { isPaidProvider, providerName } from '../../domain/routingModels';
import { useAccessMatrixStore } from '../../stores/accessMatrix';
import {
  backendStateChangeId,
  isStaged,
  modelEditChangeId,
  modelStateChangeId,
  stageBackendState,
} from '../../stores/modelsAndGpus';
import type { useSotun40 } from '../../stores/sotun40Feed';
import type { ModelActions } from './ModelsAndGpusPage';

type Feed = ReturnType<typeof useSotun40>;

/**
 * One model: its backends with stop, start and test, the GPU each self-hosted backend runs on
 * (from 40sotun), its price, who can call it (from the access matrix), and the model's own stop,
 * start, edit and remove. Stop, start and edit go to the change tray.
 */
export function ModelDetailDrawer(props: {
  row: CatalogRow | null;
  allBackends: BackendRow[];
  feed: Feed;
  actions: ModelActions;
  onClose: () => void;
}) {
  return (
    <Drawer open={!!props.row} title={props.row?.id ?? ''} onClose={props.onClose}>
      <Show when={props.row}>{(row) => <Body row={row()} allBackends={props.allBackends} feed={props.feed} actions={props.actions} />}</Show>
    </Drawer>
  );
}

function Body(props: { row: CatalogRow; allBackends: BackendRow[]; feed: Feed; actions: ModelActions }) {
  const matrix = useAccessMatrixStore();
  const navigate = useNavigate();
  const m = () => props.row.model;

  const access = createMemo(() =>
    matrix
      .tenants()
      .filter((t) => t.models.some((x) => x.id === props.row.id))
      .map((t) => {
        const keys = t.keys.filter((k) => k.status === 'active');
        return { tenant: t, allowed: allowedCount(t, keys, props.row.id), total: keys.length };
      }),
  );

  const gpuOf = (b: BackendRow) => {
    if (isPaidProvider(b.provider)) return null;
    const placed = placeBackend(b.modelId, b.backend, props.feed.drift(), props.feed.gpuHosts());
    if (!placed) return null;
    const host = props.feed.gpuHosts().find((h) => h.host === placed.host);
    const cards = (host?.cards ?? []).filter((c) => placed.gpus.includes(c.index));
    return { placed, cards };
  };

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      pushToast(`${what} copied.`);
    } catch {
      pushToast('Could not access clipboard.', 'error');
    }
  };

  return (
    <div class="mg-drawer">
      <div class="mg-drawer-chips">
        <Show when={props.row.paid} fallback={<Chip>Self-hosted</Chip>}>
          <Chip tone="warn">{props.row.sourceLabel}</Chip>
        </Show>
        <Chip tone={props.row.health.tone} dot>{props.row.health.label}</Chip>
        <Chip>{props.row.kind}</Chip>
        <Show when={isStaged(modelStateChangeId(props.row.id)) || isStaged(modelEditChangeId(props.row.id))}>
          <Chip tone="accent">change staged</Chip>
        </Show>
      </div>

      <dl class="mg-facts">
        <div><dt>Price</dt><dd>{m().pricing ? `${props.row.price}${props.row.price.includes(' / 1M ') ? '' : ' per 1M tokens in/out'}` : props.row.paid ? 'no price: recorded as free' : 'no price'}</dd></div>
        <div><dt>Context</dt><dd>{m().maxContextLength ? `${formatNum(m().maxContextLength)} tokens` : '—'}</dd></div>
        <div><dt>Aliases</dt><dd>{m().aliases.join(', ') || '—'}</dd></div>
        <div><dt>Listed</dt><dd>{m().publicAccess ? 'Public in /v1/models' : 'Key required'}</dd></div>
        <div><dt>Credential</dt><dd>{m().hasUpstreamCredential ? 'stored' : '—'}</dd></div>
        <div><dt>Requests, 24 h</dt><dd>{props.row.requests24h === null ? '—' : formatNum(props.row.requests24h)}</dd></div>
      </dl>

      <div class="mg-drawer-actions">
        <Show
          when={props.row.stopped}
          fallback={<Button variant="danger" onClick={() => props.actions.stageState(props.row.id, 'stop')}>Stop model</Button>}
        >
          <Button variant="primary" onClick={() => props.actions.stageState(props.row.id, 'start')}>Start model</Button>
        </Show>
        <Button variant="secondary" onClick={() => props.actions.test(props.row.id, props.row.provider)}>
          <span class="icon"><IconPlay /></span> Test
        </Button>
        <Button variant="secondary" onClick={() => props.actions.edit(props.row)}>
          <span class="icon"><IconEdit /></span> Edit
        </Button>
        <Button variant="ghost" onClick={() => void copy(props.row.id, 'Model ID')}>
          <span class="icon"><IconCopy /></span> Copy ID
        </Button>
        <Button variant="ghost" onClick={() => props.actions.askRemove(props.row.id)}>
          <span class="icon"><IconTrash /></span> Remove
        </Button>
      </div>

      <h4>Backends</h4>
      <Show when={props.row.backends.length > 0} fallback={<p class="hint">The gateway reports no backend for this model.</p>}>
        <ul class="mg-backends">
          <For each={props.row.backends}>
            {(b) => {
              const stopped = () => isBackendStopped(b);
              const gpu = () => gpuOf(b);
              return (
                <li class="mg-backend" data-backend={b.backend}>
                  <div class="mg-backend-head">
                    <code>{b.backend}</code>
                    <Show when={b.priority === 'standby'}>
                      <Chip title="Takes a request only when no primary backend of the model can">standby</Chip>
                    </Show>
                    <Show when={isPaidProvider(b.provider)}>
                      <Chip tone="warn">Paid · {providerName(b.provider)}</Chip>
                    </Show>
                    <span class="spacer" />
                    <Chip
                      tone={stopped() || !b.checked ? 'neutral' : b.isHealthy ? 'ok' : 'bad'}
                      dot
                      title={!stopped() && !b.checked ? 'The gateway has not probed this backend since it started serving.' : b.error}
                    >
                      {stopped() ? 'Stopped' : !b.checked ? 'Not checked yet' : b.isHealthy ? 'Healthy' : 'Unhealthy'}
                    </Chip>
                  </div>
                  <div class="mg-backend-meta">
                    <code title={b.url}>{b.url || '—'}</code>
                    <Show when={b.url}>
                      <button type="button" class="icon-btn" title="Copy URL" aria-label="Copy URL" onClick={() => void copy(b.url, 'URL')}>
                        <span class="icon"><IconCopy /></span>
                      </button>
                    </Show>
                    <span>{formatNum(b.inFlight)} in flight</span>
                    <Show when={b.maxContextLength > 0}><span>{formatNum(b.maxContextLength)} tokens</span></Show>
                  </div>
                  <Show when={gpu()}>
                    {(g) => (
                      <div class="mg-backend-gpu">
                        <span>Runs on <b>{formatPlacement(g().placed)}</b></span>
                        <For each={g().cards}>
                          {(c) => (
                            <span class="mg-backend-card" title={c.name}>
                              GPU {c.index}: {c.loadPct ?? '—'}% load, {c.memoryPct ?? '—'}% memory
                              {c.temperatureC != null ? `, ${c.temperatureC} °C` : ''}
                            </span>
                          )}
                        </For>
                      </div>
                    )}
                  </Show>
                  <Show when={!stopped() && !b.isHealthy && b.error}>
                    <p class="hint error-text">{b.error}</p>
                  </Show>
                  <div class="mg-backend-actions">
                    <Show when={isStaged(backendStateChangeId(b.modelId, b.backend))}>
                      <Chip tone="accent">staged</Chip>
                    </Show>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`${stopped() ? 'Start' : 'Stop'} backend ${b.backend}`}
                      title={stopped()
                        ? 'Send new requests to this backend again'
                        : 'Send no new requests to this backend; the ones in flight finish'}
                      onClick={() => stageBackendState(b, props.allBackends, stopped() ? 'start' : 'stop')}
                    >
                      {stopped() ? 'Start' : 'Stop'}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Test backend ${b.backend}`}
                      onClick={() => props.actions.testBackend(b)}
                    >
                      Test
                    </Button>
                  </div>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>

      <h4>Who can call it</h4>
      <Show when={matrix.loaded()} fallback={<p class="loading-hint">{matrix.loadError() || 'Reading the access grid…'}</p>}>
        <Show when={access().length > 0} fallback={<p class="hint">No tenant's grid lists this model.</p>}>
          <ul class="mg-access">
            <For each={access()}>
              {(a) => (
                <li>
                  <span>{a.tenant.tenantName || a.tenant.tenantSlug}</span>
                  <Chip tone={a.allowed > 0 ? 'ok' : 'neutral'}>
                    {a.allowed > 0 ? `${a.allowed} of ${a.total} keys` : 'no key'}
                  </Chip>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <p class="hint">
          The gateway's own answer for every active key.{' '}
          <A class="rl-link" href={`/access?q=${encodeURIComponent(props.row.id)}`}>Open in the access grid</A>
        </p>
      </Show>

      <RecentRequests
        model={props.row.id}
        onOpen={(requestId) => navigate(`${LOGS_PAGE}?trace=${encodeURIComponent(requestId)}`)}
      />
    </div>
  );
}
