import { For, Show, createEffect, createSignal, on, onCleanup } from 'solid-js';
import { A } from '@solidjs/router';
import { Chip } from './primitives';
import { IconHistory } from './icons';
import { formatTime } from '../domain/format';
import { LOGS_PAGE, type HistoryLine } from '../domain/logsHistory';
import { historyErrorText, searchHistory, useLogsHistoryStatus, windowFor } from '../stores/logsHistory';
import '../styles/logs.css';

export interface RecentRequestsProps {
  /** Narrows the search: a tenant slug, a key label, a model id (the fields of the request line). */
  tenant?: string;
  keyLabel?: string;
  model?: string;
  /** Opens one request's trace; the drawer that holds this block decides how. */
  onOpen: (requestId: string) => void;
  limit?: number;
}

/** The status a request ended with, coloured. */
export function statusTone(status: number | null | undefined): 'ok' | 'warn' | 'bad' | 'neutral' {
  if (!status) return 'neutral';
  if (status >= 500) return 'bad';
  if (status >= 400) return 'warn';
  return 'ok';
}

/** The address of the History source with the same filters, for "See all". */
export function historyLink(p: { tenant?: string; keyLabel?: string; model?: string }): string {
  const q = new URLSearchParams({ source: 'history', range: '24h' });
  if (p.tenant) q.set('tenant', p.tenant);
  if (p.keyLabel) q.set('key', p.keyLabel);
  if (p.model) q.set('model', p.model);
  return `${LOGS_PAGE}?${q}`;
}

/**
 * "Recent requests": the last request lines Loki holds for one key or model, over the last day.
 * Hidden when the gateway has no Loki to ask.
 */
export function RecentRequests(props: RecentRequestsProps) {
  const status = useLogsHistoryStatus();
  const [lines, setLines] = createSignal<HistoryLine[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal('');
  let controller: AbortController | null = null;
  onCleanup(() => controller?.abort());

  createEffect(
    on([() => status().configured, () => props.tenant, () => props.keyLabel, () => props.model], ([configured, tenant, key, model]) => {
      controller?.abort();
      if (!configured || !(tenant || key || model)) return;
      const mine = new AbortController();
      controller = mine;
      setLoading(true);
      setError('');
      searchHistory({ ...windowFor('24h'), tenant, key, model, limit: props.limit ?? 10 }, mine.signal)
        .then((res) => {
          if (controller === mine) setLines(res.lines.filter((l) => l.request));
        })
        .catch((e) => {
          if (mine.signal.aborted) return;
          setLines([]);
          setError(historyErrorText(e));
        })
        .finally(() => {
          if (controller === mine) setLoading(false);
        });
    }),
  );

  return (
    <Show when={status().configured}>
      <section class="kd-block recent-requests" aria-label="Recent requests">
        <h4 class="ka-step">Recent requests</h4>
        <Show when={!status().reachable}>
          <p class="hint flush">Loki did not answer its last health check; the list may be empty.</p>
        </Show>
        <Show when={error()}>
          <p class="hint flush" role="alert">{error()}</p>
        </Show>
        <Show when={loading() && lines().length === 0}>
          <p class="hint flush">Searching the last 24 hours…</p>
        </Show>
        <Show when={!loading() && !error() && lines().length === 0}>
          <p class="hint flush">No requests in the last 24 hours.</p>
        </Show>
        <Show when={lines().length > 0}>
          <ul class="rr-list">
            <For each={lines()}>
              {(line) => {
                const r = () => line.request!;
                return (
                  <li>
                    <button
                      type="button"
                      class="rr-row"
                      onClick={() => r().requestId && props.onOpen(r().requestId!)}
                      aria-label={`Trace request ${r().requestId ?? ''}`}
                    >
                      <span class="rr-time">{formatTime(line.time)}</span>
                      <Chip tone={statusTone(r().status)} mono>{r().status ?? '—'}</Chip>
                      <span class="rr-what col-truncate" title={r().outcome ?? ''}>
                        {props.model ? `${r().key ?? '—'} · ${r().tenant ?? '—'}` : (r().model ?? '—')}
                        <Show when={r().outcome && r().outcome !== 'success'}> · {r().outcome}</Show>
                      </span>
                      <span class="rr-ms">{r().durationMs != null ? `${r().durationMs} ms` : ''}</span>
                    </button>
                  </li>
                );
              }}
            </For>
          </ul>
        </Show>
        <A class="rl-link" href={historyLink({ tenant: props.tenant, keyLabel: props.keyLabel, model: props.model })}>
          <span class="icon"><IconHistory /></span> See all in Logs and errors
        </A>
      </section>
    </Show>
  );
}
