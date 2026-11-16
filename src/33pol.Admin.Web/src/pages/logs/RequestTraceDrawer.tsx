import { For, Show, createMemo } from 'solid-js';
import { useNavigate } from '@solidjs/router';
import { Button, Chip, Drawer } from '../../components/primitives';
import { IconCopy, IconExternalLink, IconLightbulb } from '../../components/icons';
import { statusTone } from '../../components/RecentRequests';
import { formatTime } from '../../domain/format';
import {
  requestLineOf,
  traceSteps,
  type FixTarget,
  type InferenceRequestFields,
  type TraceStep,
} from '../../domain/logsHistory';
import { pushToast } from '../../stores/auth';
import { useLogsHistoryStatus } from '../../stores/logsHistory';
import { closeRequestTrace, useRequestTrace, widenRequestTrace, type ErrorOccurrence } from '../../stores/requestTrace';

const STATE_TONE = { ok: 'ok', bad: 'bad', skipped: 'neutral', unknown: 'neutral' } as const;
const STATE_TEXT = { ok: 'passed', bad: 'stopped here', skipped: 'not reached', unknown: 'not logged' } as const;

const FIX_LABEL: Record<FixTarget, string> = {
  key: 'Open the key',
  tenant: 'Open the tenant',
  limits: 'Open rate limits',
  model: 'Open the model',
};

function s(v: unknown): string {
  return v == null ? '' : String(v);
}

/**
 * With no request line in Loki (no Loki, or older than it keeps) the steps are guessed from the
 * recorded error: its status, its code as the outcome, its model.
 */
export function requestFromOccurrence(o: ErrorOccurrence): InferenceRequestFields {
  const status = Number(o.statusCode);
  const ms = Number(o.durationMs);
  return {
    requestId: s(o.requestId) || null,
    tenant: null,
    key: null,
    model: s(o.modelId) || null,
    stream: typeof o.isStreaming === 'boolean' ? o.isStreaming : null,
    status: Number.isFinite(status) && status > 0 ? status : null,
    outcome: s(o.outcome || o.errorCode) || null,
    limitDecision: null,
    limitScope: null,
    upstreamStatus: null,
    durationMs: Number.isFinite(ms) && o.durationMs != null ? Math.round(ms) : null,
  };
}

async function copy(text: string, done: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    pushToast(done);
  } catch {
    pushToast('Could not access clipboard.', 'error');
  }
}

/**
 * One request, start to end: the error recorded for it and every Loki line with its ID, with the
 * request line laid out as the steps it went through, and a way to the place to fix the one that
 * stopped it.
 */
export function RequestTraceDrawer() {
  const trace = useRequestTrace();
  const status = useLogsHistoryStatus();
  const navigate = useNavigate();

  const requestLine = createMemo(() => requestLineOf(trace.lines()));
  const occurrence = () => trace.occurrences()[0] ?? null;
  const fields = createMemo<InferenceRequestFields | null>(() => {
    const line = requestLine()?.request;
    if (line) return line;
    const o = occurrence();
    return o ? requestFromOccurrence(o) : null;
  });
  const steps = createMemo<TraceStep[]>(() => (fields() ? traceSteps(fields()!) : []));

  const goFix = (fix: FixTarget) => {
    const o = occurrence();
    const f = fields();
    const tenantId = s(o?.tenantId);
    const keyId = s(o?.apiKeyId);
    let href = '/ratelimits';
    if (fix === 'model') href = f?.model ? `/models-and-gpus?model=${encodeURIComponent(f.model)}` : '/models-and-gpus';
    else if (fix === 'key' || fix === 'tenant') {
      const q = new URLSearchParams();
      if (fix === 'key' && keyId) q.set('key', keyId);
      else if (fix === 'key' && requestLine()?.request?.key) q.set('keyLabel', requestLine()!.request!.key!);
      const tenant = requestLine()?.request?.tenant;
      if (!tenantId && tenant) q.set('tenantSlug', tenant);
      const query = q.toString();
      href = `${tenantId ? `/tenants/${encodeURIComponent(tenantId)}` : '/tenants'}${query ? `?${query}` : ''}`;
    }
    closeRequestTrace();
    navigate(href);
  };

  return (
    <Drawer open={!!trace.traceId()} title="Request trace" onClose={closeRequestTrace}>
      <Show when={trace.traceId()}>
        {(id) => (
          <div class="trace" data-request-id={id()}>
            <div class="trace-id">
              <code>{id()}</code>
              <button type="button" class="icon-btn" aria-label="Copy request ID" onClick={() => void copy(id(), 'Request ID copied.')}>
                <span class="icon"><IconCopy /></span>
              </button>
            </div>

            <Show
              when={steps().length > 0}
              fallback={
                <p class="hint">
                  {trace.loadingErrors() || trace.loadingLines()
                    ? 'Looking for this request…'
                    : status().configured
                      ? 'No error and no log line with this ID in the searched range.'
                      : 'No error recorded with this ID. History (Loki) is not configured, so its log lines cannot be searched.'}
                </p>
              }
            >
              <ol class="trace-steps" aria-label="Steps">
                <For each={steps()}>
                  {(step) => (
                    <li class={`trace-step trace-${step.state}`} data-step={step.id}>
                      <span class="trace-dot" aria-hidden="true" />
                      <div class="trace-step-body">
                        <div class="trace-step-head">
                          <strong>{step.label}</strong>
                          <Chip tone={STATE_TONE[step.state]}>{STATE_TEXT[step.state]}</Chip>
                        </div>
                        <span class="trace-step-detail">{step.detail}</span>
                        <Show when={step.state === 'bad' && step.fix}>
                          <div>
                            <Button variant="secondary" size="sm" onClick={() => goFix(step.fix!)}>
                              <span class="icon"><IconExternalLink /></span> {FIX_LABEL[step.fix!]}
                            </Button>
                          </div>
                        </Show>
                      </div>
                    </li>
                  )}
                </For>
              </ol>
              <Show when={!requestLine() && occurrence()}>
                <p class="hint">Steps read from the recorded error: Loki has no request line for this ID.</p>
              </Show>
            </Show>

            <Show when={occurrence()}>
              {(o) => (
                <section class="kd-block" aria-label="Recorded error">
                  <h4 class="ka-step">Recorded error</h4>
                  <p class="error-detail-message">{s(o().message)}</p>
                  <Show when={o().hint}>
                    <p class="log-hint">
                      <span class="icon"><IconLightbulb /></span>
                      <span>{s(o().hint)}</span>
                    </p>
                  </Show>
                  <dl class="request-detail-list">
                    <div><dt>Time</dt><dd>{formatTime(s(o().timestampUtc))}</dd></div>
                    <Show when={o().statusCode}><div><dt>Status</dt><dd>{s(o().statusCode)}</dd></div></Show>
                    <Show when={o().errorCode}><div><dt>Code</dt><dd><code>{s(o().errorCode)}</code></dd></div></Show>
                    <Show when={o().modelId}><div><dt>Model</dt><dd><code>{s(o().modelId)}</code></dd></div></Show>
                    <Show when={o().upstreamTarget}><div><dt>Upstream</dt><dd><code>{s(o().upstreamTarget)}</code></dd></div></Show>
                    <Show when={o().tenantId}><div><dt>Tenant</dt><dd><code>{s(o().tenantId)}</code></dd></div></Show>
                  </dl>
                  <Show when={o().upstreamBodySnippet}>
                    <p class="mb-0"><strong>Upstream said</strong></p>
                    <pre class="model-test-content">{s(o().upstreamBodySnippet)}</pre>
                  </Show>
                  <Show when={o().stackTrace}>
                    <p class="mb-0"><strong>Stack trace</strong></p>
                    <pre class="model-test-content stack-trace">{s(o().stackTrace)}</pre>
                  </Show>
                </section>
              )}
            </Show>

            <Show when={status().configured}>
              <section class="kd-block" aria-label="Log lines">
                <h4 class="ka-step">Log lines ({trace.lines().length})</h4>
                <Show when={trace.linesError()}>
                  <p class="hint flush" role="alert">{trace.linesError()}</p>
                </Show>
                <Show when={trace.loadingLines()}>
                  <p class="hint flush">Searching Loki…</p>
                </Show>
                <Show when={!trace.loadingLines() && trace.lines().length === 0 && !trace.linesError()}>
                  <p class="hint flush">
                    No line with this ID {trace.range() === 'all' ? 'in everything Loki keeps' : 'in the last 7 days'}.
                  </p>
                  <Show when={trace.range() !== 'all'}>
                    <div>
                      <Button variant="secondary" size="sm" onClick={widenRequestTrace}>Search everything Loki keeps</Button>
                    </div>
                  </Show>
                </Show>
                <ul class="trace-lines">
                  <For each={trace.lines()}>
                    {(line) => (
                      <li class={line.request ? 'trace-line is-request' : 'trace-line'}>
                        <span class="rr-time">{formatTime(line.time)}</span>
                        <Show when={line.request}>
                          <Chip tone={statusTone(line.request?.status)} mono>{line.request?.status ?? '—'}</Chip>
                        </Show>
                        <span class={`tag level-${(line.level ?? '').toLowerCase()}`}>{line.level ?? '—'}</span>
                        <span class="trace-line-service">{line.service ?? ''}</span>
                        <code class="trace-line-text">{line.text}</code>
                      </li>
                    )}
                  </For>
                </ul>
              </section>
            </Show>
          </div>
        )}
      </Show>
    </Drawer>
  );
}
