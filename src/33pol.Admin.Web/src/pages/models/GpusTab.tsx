import { For, Show } from 'solid-js';
import { GpuCard } from '../../components/GpuCard';
import { Chip } from '../../components/primitives';
import { IconExternalLink } from '../../components/icons';
import { formatTime } from '../../domain/format';
import { driftBanner } from '../../domain/modelsCatalog';
import { sotun40PageUrl, type useSotun40 } from '../../stores/sotun40Feed';

type Feed = ReturnType<typeof useSotun40>;

const LINKS: Array<{ page: Parameters<typeof sotun40PageUrl>[0]; label: string }> = [
  { page: 'models', label: 'Model store' },
  { page: 'downloads', label: 'Downloads' },
  { page: 'activity', label: 'Activity' },
  { page: 'gpus', label: 'Open 40sotun' },
];

/** What the console can say while it has no GPU readings. */
function accessText(feed: Feed): string {
  switch (feed.access()) {
    case 'signing-in':
      return 'Signing in to 40sotun with this key…';
    case 'refused':
      return `40sotun refused this key${feed.lastError() ? `: ${feed.lastError()!.message}` : '.'}`;
    case 'throttled':
      return '40sotun is refusing sign-ins for a minute after too many failures. The console asks again after it.';
    case 'error':
      return `40sotun did not answer${feed.lastError() ? `: ${feed.lastError()!.message}` : '.'}`;
    default:
      return 'Reading the GPUs…';
  }
}

/**
 * Per host, per GPU: load, memory, temperature and the model servers on it, read from 40sotun,
 * with what drifts between its inventory, what runs and what the gateway routes to. Writes stay
 * in 40sotun: the buttons open its pages in a new tab.
 */
export function GpusTab(props: { feed: Feed }) {
  const banners = () => driftBanner(props.feed.drift());
  return (
    <>
      <div class="toolbar">
        <span class="muted">
          <Show when={props.feed.fetchedAt() > 0} fallback={accessText(props.feed)}>
            Read from 40sotun {formatTime(new Date(props.feed.fetchedAt()).toISOString())}, every 15 s while this tab is open.
          </Show>
        </span>
        <span class="spacer" />
        <For each={LINKS}>
          {(l) => (
            <a class="action secondary" href={sotun40PageUrl(l.page)} target="_blank" rel="noopener">
              <span class="icon"><IconExternalLink /></span> {l.label}
            </a>
          )}
        </For>
      </div>

      <For each={banners().rows}>
        {(row) => (
          <div class="notice warn mg-drift" role="status">
            <Chip tone="warn">Drift</Chip>
            <div class="mg-drift-text">
              <b>{row.model}</b>: {row.summary}.
              <For each={row.issues}>{(issue) => <span class="mg-drift-issue">{issue}</span>}</For>
            </div>
            <a class="action secondary sm" href={sotun40PageUrl('gpus')} target="_blank" rel="noopener">
              Open the fix as a merge request
            </a>
          </div>
        )}
      </For>
      <Show when={banners().more > 0}>
        <p class="hint">{banners().more} more {banners().more === 1 ? 'model drifts' : 'models drift'}; 40sotun lists them all.</p>
      </Show>
      <Show when={props.feed.drift().unreadable.length > 0}>
        <p class="notice warn">
          40sotun could not read {props.feed.drift().unreadable.length} inventory{' '}
          {props.feed.drift().unreadable.length === 1 ? 'file' : 'files'}:{' '}
          {props.feed.drift().unreadable.map((u) => `${u.name} (${u.error})`).join('; ')}
        </p>
      </Show>

      <For each={props.feed.gpuHosts()}>
        {(host) => (
          <section class="card gpu-host" aria-labelledby={`gpu-host-${host.host}`}>
            <header class="gpu-host-head">
              <h3 id={`gpu-host-${host.host}`}>{host.host}</h3>
              <Show when={host.reachable === false}>
                <Chip tone="bad" title={host.error?.message}>not answering</Chip>
              </Show>
              <Show when={host.reachable === null}>
                <Chip tone="info">not read yet</Chip>
              </Show>
              <span class="muted">
                {host.cards.filter((c) => c.servers.length > 0).length} of {host.cards.length} GPUs in use
                {host.cards.some((c) => c.health === 'unhealthy')
                  ? ` · ${host.cards.filter((c) => c.health === 'unhealthy').length} not answering`
                  : ''}
              </span>
              <span class="spacer" />
              <Show when={host.reachable === false && host.lastOkAt}>
                <span class="muted">last reading {formatTime(new Date(host.lastOkAt! * 1000).toISOString())}</span>
              </Show>
            </header>
            <Show when={host.gpuError}>
              <p class="notice warn">nvidia-smi failed on {host.host}: {host.gpuError!.message}</p>
            </Show>
            <div class="gpu-grid">
              <For each={host.cards}>{(card) => <GpuCard card={card} />}</For>
            </div>
          </section>
        )}
      </For>
      <Show when={props.feed.fetchedAt() > 0 && props.feed.gpuHosts().length === 0}>
        <p class="hint">40sotun knows no GPU host.</p>
      </Show>
      <p class="hint">
        Changing what runs on a GPU goes through a merge request on the inventory, in 40sotun. This tab only reads.
      </p>
    </>
  );
}
