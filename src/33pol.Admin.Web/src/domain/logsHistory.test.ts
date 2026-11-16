import { describe, expect, it } from 'vitest';
import {
  NOT_CONFIGURED,
  countBars,
  historyQuery,
  historyWindow,
  isBadLine,
  keyLogLabel,
  logsRedirectTarget,
  looksLikeRequestId,
  parseHistoryResult,
  parseLogsHistoryStatus,
  requestLineOf,
  traceSteps,
  type HistoryLine,
  type InferenceRequestFields,
} from './logsHistory';

const request = (over: Partial<InferenceRequestFields> = {}): InferenceRequestFields => ({
  requestId: 'req_abc123',
  tenant: 'easy',
  key: 'easy-prod-1',
  model: 'qwen3',
  stream: true,
  status: 200,
  outcome: 'success',
  limitDecision: 'admitted',
  limitScope: null,
  upstreamStatus: 200,
  durationMs: 1840,
  ...over,
});

const line = (time: string, over: Partial<HistoryLine> = {}): HistoryLine => ({
  time,
  level: 'info',
  service: 'gateway',
  container: '33pol-gateway-31',
  text: '[10:47:11 INF] something',
  textTruncated: false,
  request: null,
  ...over,
});

describe('parseLogsHistoryStatus', () => {
  it('readsTheBlockOfThePanelsAnswer', () => {
    expect(
      parseLogsHistoryStatus({
        panels: [],
        logsHistory: { configured: true, reachable: false, path: '/admin/api/logs/history', maxRangeDays: 60, maxLimit: 1000 },
      }),
    ).toEqual({ configured: true, reachable: false, path: '/admin/api/logs/history', maxRangeDays: 60, maxLimit: 1000 });
  });

  it('hidesHistoryWhenNotConfiguredOrMissing', () => {
    expect(parseLogsHistoryStatus({ panels: [], logsHistory: { configured: false } })).toEqual(NOT_CONFIGURED);
    expect(parseLogsHistoryStatus({ panels: [] })).toEqual(NOT_CONFIGURED);
    expect(parseLogsHistoryStatus(null)).toEqual(NOT_CONFIGURED);
  });

  it('neverFollowsAPathOutsideTheConsole', () => {
    expect(parseLogsHistoryStatus({ logsHistory: { configured: true, path: 'https://evil.example/' } }).path).toBe('/admin/api/logs/history');
  });
});

describe('parseHistoryResult', () => {
  it('keepsTheLinesTheLogqlAndTheExploreLink', () => {
    const r = parseHistoryResult({
      lines: [
        { time: '2026-11-16T10:47:11.535+00:00', level: 'info', service: 'gateway', container: 'c', text: 't', textTruncated: false, request: { requestId: 'req_1', status: 429, outcome: 'rate_limit_exceeded', limitDecision: 'refused', limitScope: 'tenant', upstreamStatus: null } },
        { time: 5, text: 'dropped: no time' },
      ],
      logql: '{service="gateway"}',
      from: 'a',
      to: 'b',
      limit: 100,
      truncated: true,
      exploreUrl: '/admin/grafana/explore?x',
    });
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0].request).toMatchObject({ requestId: 'req_1', status: 429, limitScope: 'tenant', upstreamStatus: null, tenant: null });
    expect(r.logql).toBe('{service="gateway"}');
    expect(r.truncated).toBe(true);
    expect(r.exploreUrl).toBe('/admin/grafana/explore?x');
  });

  it('dropsAnExploreLinkOutsideTheConsole', () => {
    expect(parseHistoryResult({ lines: [], exploreUrl: 'https://grafana.example/' }).exploreUrl).toBeNull();
    expect(parseHistoryResult({ lines: [], exploreUrl: null }).exploreUrl).toBeNull();
  });
});

describe('historyQuery', () => {
  it('sendsStructuredFiltersOnly_neverLogql', () => {
    const q = historyQuery({ from: 'f', to: 't', tenant: 'easy', key: 'easy-prod-1', model: 'qwen3', search: ' timeout ', level: 'warn', limit: 50 });
    expect(Object.fromEntries(q)).toEqual({
      from: 'f',
      to: 't',
      tenant: 'easy',
      key: 'easy-prod-1',
      model: 'qwen3',
      search: 'timeout',
      level: 'warn,error',
      limit: '50',
    });
  });

  it('leavesEmptyFiltersOut', () => {
    expect(historyQuery({ search: '  ', tenant: '', level: 'all' }).toString()).toBe('');
  });

  it('cutsLongTextAndClampsTheLimit', () => {
    const q = historyQuery({ search: 'x'.repeat(300), limit: 5000 });
    expect(q.get('search')).toHaveLength(200);
    expect(q.get('limit')).toBe('1000');
  });

  it('acceptsOnlyAPlainServiceNameOrStar', () => {
    expect(historyQuery({ service: '*' }).get('service')).toBe('*');
    expect(historyQuery({ service: 'gateway' }).get('service')).toBe('gateway');
    expect(historyQuery({ service: 'a"} |= "b' }).get('service')).toBeNull();
  });

  it('asksForErrorsOnly', () => {
    expect(historyQuery({ level: 'error' }).get('level')).toBe('error');
  });
});

describe('historyWindow', () => {
  const now = Date.parse('2026-11-16T12:00:00Z');

  it('turnsTheRangeIntoFromAndTo', () => {
    expect(historyWindow('1h', now, 60)).toEqual({ from: '2026-11-16T11:00:00.000Z', to: '2026-11-16T12:00:00.000Z' });
  });

  it('cutsTheRangeToWhatLokiKeeps', () => {
    expect(historyWindow('30d', now, 7).from).toBe('2026-11-09T12:00:00.000Z');
    expect(historyWindow('all', now, 60).from).toBe('2026-09-17T12:00:00.000Z');
  });
});

describe('countBars', () => {
  it('putsEachLineInItsSliceAndCountsTheBadOnes', () => {
    const bars = countBars(
      [
        line('2026-11-16T10:00:10Z'),
        line('2026-11-16T10:00:50Z', { level: 'error' }),
        line('2026-11-16T10:01:59Z', { request: request({ status: 503 }) }),
        line('2026-11-16T11:00:00Z'),
      ],
      '2026-11-16T10:00:00Z',
      '2026-11-16T10:02:00Z',
      2,
    );
    expect(bars.map((b) => [b.count, b.errors])).toEqual([[2, 1], [1, 1]]);
  });

  it('returnsNothingForAnEmptyOrBadRange', () => {
    expect(countBars([], 'x', 'y')).toEqual([]);
    expect(countBars([], '2026-11-16T10:00:00Z', '2026-11-16T10:00:00Z')).toEqual([]);
  });
});

describe('isBadLine', () => {
  it('flagsWarnErrorAndFailedRequests', () => {
    expect(isBadLine(line('t', { level: 'warn' }))).toBe(true);
    expect(isBadLine(line('t', { request: request({ status: 429 }) }))).toBe(true);
    expect(isBadLine(line('t', { request: request() }))).toBe(false);
  });
});

describe('looksLikeRequestId', () => {
  it('knowsTheGatewaysIdsAndUuids', () => {
    expect(looksLikeRequestId('req_5b1c9e0f2a')).toBe(true);
    expect(looksLikeRequestId(' 0f8fad5b-d9cb-469f-a165-70867728950e ')).toBe(true);
  });

  it('leavesFreeTextAlone', () => {
    expect(looksLikeRequestId('upstream timeout')).toBe(false);
    expect(looksLikeRequestId('qwen3')).toBe(false);
    expect(looksLikeRequestId('')).toBe(false);
  });
});

describe('traceSteps', () => {
  const states = (r: InferenceRequestFields) => traceSteps(r).map((s) => `${s.id}:${s.state}`);

  it('passesEveryStepForASuccess', () => {
    expect(states(request())).toEqual(['key:ok', 'access:ok', 'limit:ok', 'route:ok', 'upstream:ok', 'end:ok']);
  });

  it('stopsAtTheLimitForARefusal_andOffersTheLimits', () => {
    const steps = traceSteps(request({ status: 429, outcome: 'rate_limit_exceeded', limitDecision: 'refused', limitScope: 'tenant', upstreamStatus: null }));
    expect(steps.map((s) => s.state)).toEqual(['ok', 'ok', 'bad', 'skipped', 'skipped', 'bad']);
    expect(steps[2]).toMatchObject({ fix: 'limits', detail: 'Refused by the tenant limit' });
  });

  it('stopsAtTheKeyForARejectedKey', () => {
    const steps = traceSteps(request({ status: 401, outcome: 'invalid_api_key', limitDecision: null, upstreamStatus: null }));
    expect(steps[0]).toMatchObject({ state: 'bad', fix: 'key' });
    expect(steps.slice(1, 5).every((s) => s.state === 'skipped')).toBe(true);
  });

  it('stopsAtAccessForAModelTheKeyMayNotCall', () => {
    const steps = traceSteps(request({ status: 403, outcome: 'model_not_on_key_list', limitDecision: null, upstreamStatus: null }));
    expect(steps[1]).toMatchObject({ id: 'access', state: 'bad', fix: 'key' });
    expect(traceSteps(request({ status: 403, outcome: 'provider_closed_for_tenant' }))[1].fix).toBe('tenant');
  });

  it('stopsAtRouteForAnOpenCircuit_andOffersTheModel', () => {
    const steps = traceSteps(request({ status: 503, outcome: 'circuit_open', upstreamStatus: null }));
    expect(steps[3]).toMatchObject({ id: 'route', state: 'bad', fix: 'model' });
    expect(steps[4].state).toBe('skipped');
  });

  it('blamesTheUpstreamForAForwardFailure', () => {
    const steps = traceSteps(request({ status: 502, outcome: 'upstream_5xx', upstreamStatus: 503 }));
    expect(steps.map((s) => s.state)).toEqual(['ok', 'ok', 'ok', 'ok', 'bad', 'bad']);
    expect(steps[4]).toMatchObject({ fix: 'model', detail: 'Model server answered 503' });
  });

  it('showsAnonymousTrafficAndUnloggedLimits', () => {
    const steps = traceSteps(request({ tenant: 'anonymous', key: '(none)', limitDecision: null }));
    expect(steps[0].detail).toBe('No key (anonymous)');
    expect(steps[2].state).toBe('skipped');
  });
});

describe('requestLineOf', () => {
  it('findsTheRequestLineAmongTheOthers', () => {
    const req = line('b', { request: request() });
    expect(requestLineOf([line('a'), req])).toBe(req);
    expect(requestLineOf([line('a')])).toBeNull();
  });
});

describe('keyLogLabel', () => {
  it('matchesWhatTheRequestLineCarries', () => {
    expect(keyLogLabel('  prod-1 ')).toBe('prod-1');
    expect(keyLogLabel('')).toBe('(unlabeled)');
    expect(keyLogLabel(null)).toBe('(unlabeled)');
    expect(keyLogLabel('x'.repeat(80))).toHaveLength(64);
  });
});

describe('logsRedirectTarget', () => {
  it('sendsTheOldErrorsTabToTheErrorsSource_withItsFilters', () => {
    expect(logsRedirectTarget('/errors', '?model=qwen&status=503&code=upstream_error&range=7d')).toBe(
      '/logs-and-errors?source=errors&model=qwen&status=503&code=upstream_error&range=7d',
    );
    expect(logsRedirectTarget('/errors', '')).toBe('/logs-and-errors?source=errors');
  });

  it('sendsTheOldLogsTabToEverything', () => {
    expect(logsRedirectTarget('/logs', '')).toBe('/logs-and-errors?source=everything');
    expect(logsRedirectTarget('/logs', 'source=history&q=x')).toBe('/logs-and-errors?source=everything&q=x');
  });
});
