/**
 * Logs and errors (console redesign, phase 5): the pure parts. The History (Loki) query the
 * console sends, the count-over-time bars, the request trace laid out as steps, and where the old
 * `#/logs` and `#/errors` addresses lead.
 *
 * The console never writes LogQL: it sends structured filters to `GET /admin/api/logs/history`,
 * which builds the query itself and returns it for "Copy LogQL".
 */

/** The fields the gateway parsed from one `inference_request` line; `none` comes back as null. */
export interface InferenceRequestFields {
  requestId: string | null;
  tenant: string | null;
  key: string | null;
  model: string | null;
  stream: boolean | null;
  status: number | null;
  outcome: string | null;
  limitDecision: string | null;
  limitScope: string | null;
  upstreamStatus: number | null;
  durationMs: number | null;
}

export interface HistoryLine {
  time: string;
  level: string | null;
  service: string | null;
  container: string | null;
  text: string;
  textTruncated: boolean;
  request: InferenceRequestFields | null;
}

export interface HistoryResult {
  lines: HistoryLine[];
  logql: string;
  from: string;
  to: string;
  limit: number;
  truncated: boolean;
  exploreUrl: string | null;
}

/** What `GET /admin/api/panels` says about the History route. */
export interface LogsHistoryStatus {
  configured: boolean;
  reachable: boolean;
  path: string;
  maxRangeDays: number;
  maxLimit: number;
}

export const LOGS_HISTORY_PATH = '/admin/api/logs/history';

export const NOT_CONFIGURED: LogsHistoryStatus = {
  configured: false,
  reachable: false,
  path: LOGS_HISTORY_PATH,
  maxRangeDays: 0,
  maxLimit: 1000,
};

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** The `logsHistory` block of the panels answer. A gateway that predates it has no History. */
export function parseLogsHistoryStatus(body: unknown): LogsHistoryStatus {
  const s = rec(rec(body)?.logsHistory);
  if (!s || s.configured !== true) return NOT_CONFIGURED;
  const path = str(s.path);
  return {
    configured: true,
    reachable: s.reachable !== false,
    path: path && path.startsWith('/admin/') ? path : LOGS_HISTORY_PATH,
    maxRangeDays: Math.max(0, num(s.maxRangeDays) ?? 0),
    maxLimit: Math.max(1, num(s.maxLimit) ?? 1000),
  };
}

function parseRequest(v: unknown): InferenceRequestFields | null {
  const r = rec(v);
  if (!r) return null;
  return {
    requestId: str(r.requestId),
    tenant: str(r.tenant),
    key: str(r.key),
    model: str(r.model),
    stream: typeof r.stream === 'boolean' ? r.stream : null,
    status: num(r.status),
    outcome: str(r.outcome),
    limitDecision: str(r.limitDecision),
    limitScope: str(r.limitScope),
    upstreamStatus: num(r.upstreamStatus),
    durationMs: num(r.durationMs),
  };
}

export function parseHistoryResult(body: unknown): HistoryResult {
  const b = rec(body) ?? {};
  const lines = Array.isArray(b.lines) ? b.lines : [];
  return {
    lines: lines
      .map(rec)
      .filter((l): l is Record<string, unknown> => !!l && typeof l.time === 'string')
      .map((l) => ({
        time: l.time as string,
        level: str(l.level),
        service: str(l.service),
        container: str(l.container),
        text: typeof l.text === 'string' ? l.text : '',
        textTruncated: l.textTruncated === true,
        request: parseRequest(l.request),
      })),
    logql: typeof b.logql === 'string' ? b.logql : '',
    from: typeof b.from === 'string' ? b.from : '',
    to: typeof b.to === 'string' ? b.to : '',
    limit: num(b.limit) ?? lines.length,
    truncated: b.truncated === true,
    exploreUrl: str(b.exploreUrl)?.startsWith('/admin/') ? (b.exploreUrl as string) : null,
  };
}

/** The page's one time range. `all` means "as far back as each source goes". */
export type RangeKey = '1h' | '24h' | '7d' | '30d' | 'all';

export const RANGES: { value: RangeKey; label: string }[] = [
  { value: '1h', label: 'Last hour' },
  { value: '24h', label: 'Last 24h' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'all', label: 'All time' },
];

const RANGE_HOURS: Record<Exclude<RangeKey, 'all'>, number> = { '1h': 1, '24h': 24, '7d': 168, '30d': 720 };

export function isRangeKey(v: unknown): v is RangeKey {
  return typeof v === 'string' && RANGES.some((r) => r.value === v);
}

/**
 * The from/to History asks Loki for. Loki keeps at most `maxRangeDays`, so a longer range (or
 * "all time") is cut to that rather than refused.
 */
export function historyWindow(range: RangeKey, now: number, maxRangeDays: number): { from: string; to: string } {
  const maxHours = maxRangeDays > 0 ? maxRangeDays * 24 : 24 * 30;
  const hours = range === 'all' ? maxHours : Math.min(RANGE_HOURS[range], maxHours);
  return { from: new Date(now - hours * 3600000).toISOString(), to: new Date(now).toISOString() };
}

export type HistoryLevel = 'all' | 'warn' | 'error';

export interface HistoryFilters {
  search?: string;
  level?: HistoryLevel;
  tenant?: string;
  key?: string;
  model?: string;
  requestId?: string;
  /** A label value, or `*` for every service; the gateway's own lines when empty. */
  service?: string;
  from?: string;
  to?: string;
  limit?: number;
}

/** The text filters the route takes are at most 200 characters; longer ones are cut, not refused. */
const MAX_FILTER = 200;

/** The query string for the History route: structured filters only, empty ones left out. */
export function historyQuery(f: HistoryFilters): URLSearchParams {
  const p = new URLSearchParams();
  const put = (name: string, value: string | undefined) => {
    const v = (value ?? '').trim().slice(0, MAX_FILTER);
    if (v) p.set(name, v);
  };
  put('from', f.from);
  put('to', f.to);
  if (f.service && /^(\*|[a-zA-Z0-9_-]+)$/.test(f.service)) p.set('service', f.service);
  if (f.level === 'error') p.set('level', 'error');
  else if (f.level === 'warn') p.set('level', 'warn,error');
  put('tenant', f.tenant);
  put('key', f.key);
  put('model', f.model);
  put('requestId', f.requestId);
  put('search', f.search);
  if (f.limit) p.set('limit', String(Math.max(1, Math.min(1000, Math.floor(f.limit)))));
  return p;
}

export interface CountBar {
  /** Start of the bucket, ms since the epoch. */
  start: number;
  count: number;
  errors: number;
}

/**
 * The small count-over-time chart over the History lines: `n` equal buckets between from and to,
 * with how many lines (and how many warn/error lines) fall in each. Lines outside are dropped.
 */
export function countBars(lines: HistoryLine[], from: string, to: string, n = 30): CountBar[] {
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || n < 1) return [];
  const width = (end - start) / n;
  const bars: CountBar[] = Array.from({ length: n }, (_, i) => ({ start: start + i * width, count: 0, errors: 0 }));
  for (const line of lines) {
    const t = Date.parse(line.time);
    if (!Number.isFinite(t) || t < start || t > end) continue;
    const bar = bars[Math.min(n - 1, Math.floor((t - start) / width))];
    bar.count += 1;
    if (isBadLine(line)) bar.errors += 1;
  }
  return bars;
}

/** A line worth colouring: warn/error level, or a request that ended in a 4xx/5xx. */
export function isBadLine(line: HistoryLine): boolean {
  const level = (line.level ?? '').toLowerCase();
  if (level === 'error' || level === 'warn' || level === 'warning' || level === 'critical') return true;
  return (line.request?.status ?? 0) >= 400;
}

/**
 * Whether a search box value looks like a request ID rather than free text, so pasting one opens
 * the request trace. The gateway mints `req_…`; a client may send its own `X-Request-Id`, which is
 * usually a UUID or a long token with no spaces.
 */
export function looksLikeRequestId(text: string): boolean {
  const t = text.trim();
  if (!t || /\s/.test(t) || t.length > 200) return false;
  if (/^req_[A-Za-z0-9_-]{6,}$/.test(t)) return true;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t);
}

// ---- Request trace --------------------------------------------------------------------------

export type StepId = 'key' | 'access' | 'limit' | 'route' | 'upstream' | 'end';
export type StepState = 'ok' | 'bad' | 'skipped' | 'unknown';
/** Where the console can send an operator to fix the step that refused. */
export type FixTarget = 'key' | 'tenant' | 'limits' | 'model';

export interface TraceStep {
  id: StepId;
  label: string;
  state: StepState;
  detail: string;
  fix?: FixTarget;
}

const STEP_LABELS: Record<StepId, string> = {
  key: 'Key',
  access: 'Access',
  limit: 'Limit',
  route: 'Route',
  upstream: 'Upstream',
  end: 'End',
};

/** Error codes (the `outcome` of a refused request) and the step that gave them. */
const OUTCOME_STEP: Record<string, { step: StepId; fix?: FixTarget }> = {
  invalid_api_key: { step: 'key', fix: 'key' },
  expired_api_key: { step: 'key', fix: 'key' },
  api_key_required: { step: 'key' },
  insufficient_scope: { step: 'key', fix: 'key' },
  model_not_allowed: { step: 'access', fix: 'key' },
  model_not_on_key_list: { step: 'access', fix: 'key' },
  provider_closed_for_key: { step: 'access', fix: 'key' },
  provider_closed_for_tenant: { step: 'access', fix: 'tenant' },
  fallback_model_not_allowed: { step: 'access', fix: 'key' },
  spend_cap_reached: { step: 'limit', fix: 'limits' },
  rate_limit_exceeded: { step: 'limit', fix: 'limits' },
  quota_exceeded: { step: 'limit', fix: 'limits' },
  concurrency_limit_exceeded: { step: 'limit', fix: 'limits' },
  model_not_found: { step: 'route', fix: 'model' },
  missing_model: { step: 'route' },
  model_not_on_provider_route: { step: 'route', fix: 'model' },
  backend_unhealthy: { step: 'route', fix: 'model' },
  circuit_open: { step: 'route', fix: 'model' },
  bulkhead_full: { step: 'route', fix: 'model' },
  budget_exceeded: { step: 'route', fix: 'limits' },
  gateway_draining: { step: 'route' },
  not_ready: { step: 'route' },
  invalid_json: { step: 'route' },
  request_incomplete: { step: 'route' },
  request_too_large: { step: 'route' },
  unsupported_parameter: { step: 'route' },
};

const STEP_ORDER: StepId[] = ['key', 'access', 'limit', 'route', 'upstream', 'end'];

/** Forward outcomes that mean the upstream (the model server) is where it went wrong. */
function isUpstreamOutcome(outcome: string): boolean {
  return outcome.startsWith('upstream_') || outcome === 'stream_idle_timeout';
}

/**
 * The request's path through the gateway, from its `inference_request` line: the key was read,
 * access checked, the rate limiter asked, the model routed, the upstream answered, and the
 * request ended. The step that refused is `bad`; the ones after it never ran (`skipped`).
 */
export function traceSteps(r: InferenceRequestFields): TraceStep[] {
  const outcome = (r.outcome ?? '').toLowerCase();
  const status = r.status ?? 0;
  const refused = OUTCOME_STEP[outcome];
  let failedAt: StepId | null = refused?.step ?? null;
  if (!failedAt && r.limitDecision === 'refused') failedAt = 'limit';
  if (!failedAt && outcome && isUpstreamOutcome(outcome)) failedAt = 'upstream';
  if (!failedAt && (r.upstreamStatus ?? 0) >= 400) failedAt = 'upstream';
  const failedIndex = failedAt ? STEP_ORDER.indexOf(failedAt) : -1;

  const anonymous = r.key === '(none)' || r.tenant === 'anonymous';
  const who = anonymous ? 'No key (anonymous)' : r.key ? `${r.key} of ${r.tenant ?? '?'}` : 'Key not recorded';

  const detail: Record<StepId, string> = {
    key: who,
    access: r.model ? `May call ${r.model}` : 'Model not read',
    limit:
      r.limitDecision === 'refused'
        ? `Refused by the ${r.limitScope ?? 'rate'} limit`
        : r.limitDecision === 'admitted'
          ? 'Admitted'
          : 'Rate limiting off or not reached',
    route: r.model ? `${r.model}${r.stream ? ', streaming' : ''}` : 'No model',
    upstream: r.upstreamStatus != null ? `Model server answered ${r.upstreamStatus}` : 'Model server never answered',
    end: `${status || '?'} ${outcome || ''}`.trim() + (r.durationMs != null ? ` in ${r.durationMs} ms` : ''),
  };

  return STEP_ORDER.map((id, i): TraceStep => {
    const base = { id, label: STEP_LABELS[id] };
    if (id === 'end') {
      return { ...base, state: status >= 400 || failedIndex >= 0 ? 'bad' : status ? 'ok' : 'unknown', detail: detail.end };
    }
    if (failedIndex >= 0 && i > failedIndex) return { ...base, state: 'skipped', detail: 'Not reached' };
    if (i === failedIndex) {
      const fix = refused?.fix ?? (id === 'limit' ? 'limits' : id === 'upstream' ? 'model' : undefined);
      const why = outcome ? outcome.replace(/_/g, ' ') : detail[id];
      return { ...base, state: 'bad', detail: id === 'limit' || id === 'upstream' ? detail[id] : why, fix };
    }
    if (id === 'limit' && !r.limitDecision) return { ...base, state: 'skipped', detail: detail.limit };
    if (id === 'upstream' && r.upstreamStatus == null) return { ...base, state: status && status < 400 ? 'unknown' : 'skipped', detail: detail.upstream };
    return { ...base, state: 'ok', detail: detail[id] };
  });
}

/** The trace reads the request line among the lines for an ID; the first one wins. */
export function requestLineOf(lines: HistoryLine[]): HistoryLine | null {
  return lines.find((l) => l.request?.requestId) ?? null;
}

// ---- Old addresses --------------------------------------------------------------------------

export const LOGS_PAGE = '/logs-and-errors';

export type LogsSource = 'everything' | 'errors' | 'history';

export function isLogsSource(v: unknown): v is LogsSource {
  return v === 'everything' || v === 'errors' || v === 'history';
}

/**
 * Where the old Logs and Errors tabs lead: the one Logs and errors page, on the matching source,
 * with every filter in the address kept. `#/errors?model=x&range=7d` opens
 * `#/logs-and-errors?source=errors&model=x&range=7d`; `#/logs` opens the in-memory tail.
 */
export function logsRedirectTarget(path: string, search: string): string {
  const query = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const source: LogsSource = path.replace(/^\//, '').startsWith('errors') ? 'errors' : 'everything';
  query.delete('source');
  // `#/logs?requestId=<id>` (an early search-palette link) opens that request's trace.
  const requestId = query.get('requestId');
  if (requestId && !query.has('trace')) {
    query.delete('requestId');
    query.set('trace', requestId);
  }
  const rest = query.toString();
  return `${LOGS_PAGE}?source=${source}${rest ? `&${rest}` : ''}`;
}

/**
 * The `key` a request line carries for a key: its label as stored, trimmed and cut to 64
 * characters (MetricCaller), or `(unlabeled)` for a key without one.
 */
export function keyLogLabel(label: unknown): string {
  const t = typeof label === 'string' ? label.trim() : '';
  return t ? t.slice(0, 64) : '(unlabeled)';
}
