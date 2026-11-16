import { For, Show, createEffect, createMemo, on, onCleanup } from 'solid-js';
import { Button, Chip, Select } from '../../components/primitives';
import { IconCopy, IconExternalLink, IconHistory, IconRefresh, IconX } from '../../components/icons';
import { statusTone } from '../../components/RecentRequests';
import { formatNum, formatTime } from '../../domain/format';
import { countBars, isBadLine, type HistoryLevel, type HistoryLine, type RangeKey } from '../../domain/logsHistory';
import { debounceMs } from '../../domain/filters';
import { pushToast } from '../../stores/auth';
import { disposeHistorySource, loadHistorySource, useHistorySource, useLogsHistoryStatus } from '../../stores/logsHistory';
import { openPanel } from '../../stores/panels';

const LEVELS: { value: HistoryLevel; label: string }[] = [
  { value: 'all', label: 'Every level' },
  { value: 'warn', label: 'Warn and above' },
  { value: 'error', label: 'Errors only' },
];

export interface HistoryFiltersInAddress {
  tenant: string;
  key: string;
  model: string;
}

/** One line in a few words: the request line's fields, or the text of any other line. */
function summary(line: HistoryLine): string {
  const r = line.request;
  if (!r) return line.text;
  const who = r.key ? `${r.key} · ${r.tenant ?? '—'}` : (r.tenant ?? '—');
  const end = r.outcome && r.outcome !== 'success' ? ` · ${r.outcome}` : '';
  return `${r.model ?? '—'} · ${who}${end}`;
}

/**
 * "History (Loki)": everything Loki keeps, searched with structured filters the gateway turns into
 * LogQL. Shows the lines, how many fell in each slice of the range, the LogQL it ran and a link
 * to the same query in Grafana Explore.
 */
export function HistoryPane(props: {
  search: string;
  range: RangeKey;
  filters: HistoryFiltersInAddress;
  onDropFilter: (name: keyof HistoryFiltersInAddress) => void;
  onTrace: (requestId: string) => void;
}) {
  const status = useLogsHistoryStatus();
  const source = useHistorySource();

  const run = () =>
    void loadHistorySource({
      search: props.search,
      range: props.range,
      tenant: props.filters.tenant,
      key: props.filters.key,
      model: props.filters.model,
    });
  const runSoon = debounceMs(run, 400);

  // The range and the structured filters search at once; typing waits for a pause.
  createEffect(on([() => props.range, () => props.filters.tenant, () => props.filters.key, () => props.filters.model, source.level], run));
  createEffect(on(() => props.search, runSoon, { defer: true }));
  onCleanup(disposeHistorySource);

  const result = () => source.result();
  const bars = createMemo(() => {
    const r = result();
    return r ? countBars(r.lines, r.from, r.to, 30) : [];
  });
  const peak = createMemo(() => Math.max(1, ...bars().map((b) => b.count)));

  const copyLogql = async () => {
    const q = result()?.logql;
    if (!q) return;
    try {
      await navigator.clipboard.writeText(q);
      pushToast('LogQL copied.');
    } catch {
      pushToast('Could not access clipboard.', 'error');
    }
  };

  const openExplore = () => {
    const url = result()?.exploreUrl;
    if (url) void openPanel({ id: 'grafana', label: 'Grafana', path: url, reachable: true });
  };

  const chips = () =>
    (['tenant', 'key', 'model'] as const).filter((name) => props.filters[name]).map((name) => ({ name, value: props.filters[name] }));

  return (
    <div id="panel-history" class="le-pane">
      <p class="page-sub">
        Every line the gateway wrote, kept by Loki for up to {status().maxRangeDays || '?'} days: one line per request, plus
        info, warnings and errors.
      </p>
      <Show when={!status().reachable}>
        <p class="hint" role="status">Loki did not answer its last health check. Searches may fail.</p>
      </Show>

      <div class="toolbar">
        <Select
          class="inline-select"
          aria-label="Level"
          options={LEVELS}
          value={source.level()}
          onChange={(v) => source.setLevel(v as HistoryLevel)}
        />
        <For each={chips()}>
          {(c) => (
            <Chip tone="accent" mono>
              {c.name}={c.value}
              <button type="button" class="chip-x" aria-label={`Remove the ${c.name} filter`} onClick={() => props.onDropFilter(c.name)}>
                <span class="icon"><IconX /></span>
              </button>
            </Chip>
          )}
        </For>
        <span class="spacer" />
        <Button variant="secondary" onClick={run} disabled={source.loading()}>
          <span class="icon"><IconRefresh /></span> Refresh
        </Button>
        <Button variant="secondary" onClick={() => void copyLogql()} disabled={!result()?.logql}>
          <span class="icon"><IconCopy /></span> Copy LogQL
        </Button>
        <Show when={result()?.exploreUrl}>
          <Button variant="secondary" onClick={openExplore}>
            <span class="icon"><IconExternalLink /></span> Open in Grafana Explore
          </Button>
        </Show>
      </div>

      <Show when={source.error()}>
        <p class="hint" role="alert">{source.error()}</p>
      </Show>

      <Show when={result() && result()!.lines.length > 0}>
        <div class="le-bars" role="img" aria-label={`${formatNum(result()!.lines.length)} lines over the range`}>
          <For each={bars()}>
            {(b) => (
              <span
                class="le-bar"
                classList={{ 'has-errors': b.errors > 0 }}
                style={{ height: `${Math.max(b.count ? 8 : 2, (b.count / peak()) * 100)}%` }}
                title={`${formatTime(new Date(b.start).toISOString())}: ${b.count} lines${b.errors ? `, ${b.errors} warn/error` : ''}`}
              />
            )}
          </For>
        </div>
        <p class="hint">
          {formatNum(result()!.lines.length)} lines, newest first, {formatTime(result()!.from)} to {formatTime(result()!.to)}.
          <Show when={result()!.truncated}> The limit was reached, so older lines may exist: narrow the range or the filters.</Show>
        </p>
      </Show>

      <div class="table-wrap">
        <Show when={result() && result()!.lines.length > 0}>
          <table class="t-history">
            <thead>
              <tr><th>Time</th><th>Level</th><th>Status</th><th>Line</th><th>Duration</th><th /></tr>
            </thead>
            <tbody>
              <For each={result()!.lines}>
                {(line) => {
                  const id = () => line.request?.requestId ?? '';
                  return (
                    <tr class={isBadLine(line) ? 'row-warn' : ''}>
                      <td>{formatTime(line.time)}</td>
                      <td><span class={`tag level-${(line.level ?? '').toLowerCase()}`}>{line.level ?? '—'}</span></td>
                      <td>
                        <Show when={line.request} fallback="—">
                          <Chip tone={statusTone(line.request?.status)} mono>{line.request?.status ?? '—'}</Chip>
                        </Show>
                      </td>
                      <td class="col-truncate" title={line.text}>
                        <Show when={line.request} fallback={<code>{line.text}</code>}>{summary(line)}</Show>
                        <Show when={line.textTruncated}> <span class="tag">cut</span></Show>
                      </td>
                      <td>{line.request?.durationMs != null ? `${formatNum(line.request.durationMs)} ms` : ''}</td>
                      <td>
                        <Show when={id()}>
                          <button type="button" class="icon-btn" aria-label={`Trace request ${id()}`} onClick={() => props.onTrace(id())}>
                            <span class="icon"><IconHistory /></span>
                          </button>
                        </Show>
                      </td>
                    </tr>
                  );
                }}
              </For>
            </tbody>
          </table>
        </Show>
        <Show when={source.loading() && !result()}>
          <table>
            <tbody>
              <tr class="skeleton-row"><td colspan="6" /></tr>
              <tr class="skeleton-row"><td colspan="6" /></tr>
            </tbody>
          </table>
        </Show>
      </div>
      <Show when={!source.loading() && !source.error() && result() && result()!.lines.length === 0}>
        <div class="empty-state">
          <span class="empty-state-icon icon"><IconHistory /></span>
          <p>No lines match in this range.</p>
        </div>
      </Show>
    </div>
  );
}
