import { Match, Show, Switch, createEffect, createSignal, on, onCleanup, onMount } from 'solid-js';
import { useSearchParams } from '@solidjs/router';
import { Button, Segmented, type SegmentedOption } from '../../components/primitives';
import { IconHistory, IconSearch } from '../../components/icons';
import { RANGES, isLogsSource, isRangeKey, looksLikeRequestId, type LogsSource, type RangeKey } from '../../domain/logsHistory';
import { useErrorsStore } from '../../stores/errors';
import { useLogsStore } from '../../stores/logs';
import { logsHistoryStatusKnown as historyKnown, useLogsHistoryStatus } from '../../stores/logsHistory';
import { closeRequestTrace, openRequestTrace, useRequestTrace } from '../../stores/requestTrace';
import { PolicyPressure } from '../../components/overview/OverviewCards';
import { ErrorsPane } from './ErrorsPane';
import { HistoryPane, type HistoryFiltersInAddress } from './HistoryPane';
import { RequestTraceDrawer } from './RequestTraceDrawer';
import { TailPane } from './TailPane';
import '../../styles/logs.css';

function one(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? '';
}

/**
 * Logs and errors (console redesign, phase 5): one search box, one time range, and three sources.
 * Everything is the in-memory tail of warnings and errors; Errors, grouped is the error store;
 * History searches Loki and is offered only when the gateway has it. A request ID pasted into
 * the search box, or clicked anywhere on the page, opens the request trace.
 *
 * The address keeps it all: `?source=&q=&range=`, the error filters `model`, `status`, `code`,
 * History's `tenant`, `key`, `model`, and `trace=<request id>` for an open trace.
 */
export default function LogsAndErrorsPage() {
  const [params, setParams] = useSearchParams();
  const errors = useErrorsStore();
  const logs = useLogsStore();
  const history = useLogsHistoryStatus();
  const trace = useRequestTrace();

  const wanted = (): LogsSource => {
    const s = one(params.source);
    return isLogsSource(s) ? s : 'errors';
  };
  // History is chosen only when the gateway has it; an old link to it falls back to the errors.
  const source = (): LogsSource => (wanted() === 'history' && !history().configured ? 'errors' : wanted());
  const range = (): RangeKey => {
    const r = one(params.range);
    return isRangeKey(r) ? r : '24h';
  };
  const [query, setQuery] = createSignal(one(params.q));

  const sources = (): SegmentedOption<LogsSource>[] => [
    { value: 'everything', label: 'Everything' },
    { value: 'errors', label: 'Errors, grouped' },
    ...(history().configured ? [{ value: 'history' as const, label: 'History (Loki)' }] : []),
  ];

  // The one search box feeds whichever source is showing.
  const pushSearch = (text: string) => {
    if (source() === 'errors') {
      errors.setSearch(text);
      errors.applyFilters();
    } else if (source() === 'everything') {
      logs.setSearch(text);
      void logs.load({ force: true });
    }
  };

  // A link to History waits for the panels answer before falling back, so the error filters do
  // not overwrite History's `model` in the address meanwhile.
  const waiting = () => wanted() === 'history' && !historyKnown();

  onMount(() => {
    errors.setRange(range());
    errors.setSearch(query());
    logs.setSearch(query());
  });

  createEffect(
    on(source, () => {
      pushSearch(query());
    }, { defer: true }),
  );

  const setSource = (next: LogsSource) => {
    // Filters belong to one source: switching drops the others' from the address.
    setParams({ source: next, model: undefined, status: undefined, code: undefined, tenant: undefined, key: undefined }, { replace: true });
  };

  const setRange = (next: RangeKey) => {
    setParams({ range: next === '24h' ? undefined : next }, { replace: true });
    errors.setRange(next);
    if (source() === 'errors') {
      void errors.loadFacets();
      void errors.load({ force: true });
    }
  };

  const onInput = (text: string) => {
    setQuery(text);
    setParams({ q: text.trim() || undefined }, { replace: true });
    pushSearch(text);
  };

  const openTrace = (id: string) => {
    if (id.trim()) setParams({ trace: id.trim() });
  };

  // The trace in the address opens the drawer; closing the drawer takes it out again.
  createEffect(
    on(() => one(params.trace), (id) => {
      if (id && trace.traceId() !== id) openRequestTrace(id);
      if (!id && trace.traceId()) closeRequestTrace();
    }),
  );
  createEffect(
    on(trace.traceId, (id, prev) => {
      if (prev && !id && one(params.trace)) setParams({ trace: undefined }, { replace: true });
    }, { defer: true }),
  );
  onCleanup(closeRequestTrace);

  const historyFilters = (): HistoryFiltersInAddress => ({
    tenant: one(params.tenant),
    key: one(params.key),
    model: one(params.model),
  });

  const pastedId = () => (looksLikeRequestId(query()) ? query().trim() : '');

  return (
    <section class="page" id="panel-logs-and-errors">
      <div class="page-header">
        <div class="titles">
          <span class="eyebrow">Watch</span>
          <h2>Logs and errors</h2>
        </div>
      </div>

      <div class="toolbar le-toolbar">
        <label class="filter-field le-search">
          <span class="icon"><IconSearch /></span>
          <input
            value={query()}
            onInput={(e) => onInput(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && pastedId()) {
                e.preventDefault();
                openTrace(pastedId());
              }
            }}
            placeholder="message, model, error code, or paste a request ID…"
            aria-label="Search logs and errors"
          />
        </label>
        <Show when={pastedId()}>
          <Button variant="secondary" onClick={() => openTrace(pastedId())}>
            <span class="icon"><IconHistory /></span> Trace this request
          </Button>
        </Show>
        <span class="spacer" />
        <Show when={source() !== 'everything'}>
          <Segmented label="Time range" options={RANGES} value={range()} onChange={setRange} />
        </Show>
      </div>

      <Segmented class="le-sources" label="Source" options={sources()} value={source()} onChange={setSource} />

      <Switch>
        <Match when={waiting()}>
          <p class="hint">Checking whether this gateway has History…</p>
        </Match>
        <Match when={source() === 'errors'}>
          <PolicyPressure />
          <ErrorsPane onTrace={openTrace} onClearSearch={() => onInput('')} />
        </Match>
        <Match when={source() === 'everything'}>
          <TailPane onTrace={openTrace} historyOn={history().configured} onHistory={() => setSource('history')} />
        </Match>
        <Match when={source() === 'history'}>
          <HistoryPane
            search={query()}
            range={range()}
            filters={historyFilters()}
            onDropFilter={(name) => setParams({ [name]: undefined }, { replace: true })}
            onTrace={openTrace}
          />
        </Match>
      </Switch>

      <RequestTraceDrawer />
    </section>
  );
}
