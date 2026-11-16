import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiJson = vi.hoisted(() => vi.fn());
vi.mock('./auth', () => ({
  apiClient: { apiJson },
  handleApiError: vi.fn(),
  pushToast: vi.fn(),
}));

import {
  historyErrorText,
  loadHistorySource,
  logsHistoryStatusKnown,
  searchHistory,
  setLogsHistoryStatusFrom,
  useHistorySource,
  useLogsHistoryStatus,
} from './logsHistory';
import { closeRequestTrace, openRequestTrace, useRequestTrace, widenRequestTrace } from './requestTrace';

const CONFIGURED = { panels: [], logsHistory: { configured: true, reachable: true, path: '/admin/api/logs/history', maxRangeDays: 60, maxLimit: 1000 } };

const flush = () => new Promise((r) => setTimeout(r, 0));

function urlOf(call: unknown[]): URL {
  return new URL(String(call[0]), 'http://console.test');
}

beforeEach(() => {
  apiJson.mockReset();
  closeRequestTrace();
  setLogsHistoryStatusFrom(CONFIGURED);
});

describe('history status', () => {
  it('followsThePanelsAnswer', () => {
    expect(useLogsHistoryStatus()().configured).toBe(true);
    expect(logsHistoryStatusKnown()).toBe(true);
    setLogsHistoryStatusFrom({});
    expect(useLogsHistoryStatus()().configured).toBe(false);
    expect(logsHistoryStatusKnown()).toBe(true);
    setLogsHistoryStatusFrom(null);
    expect(logsHistoryStatusKnown()).toBe(false);
  });
});

describe('searchHistory', () => {
  it('callsTheRouteWithStructuredFilters', async () => {
    apiJson.mockResolvedValue({ lines: [], logql: '{service="gateway"}', from: 'a', to: 'b', truncated: false, exploreUrl: null });
    const r = await searchHistory({ key: 'easy-prod-1', tenant: 'easy', limit: 10 });
    const url = urlOf(apiJson.mock.calls[0]);
    expect(url.pathname).toBe('/admin/api/logs/history');
    expect(url.searchParams.get('key')).toBe('easy-prod-1');
    expect(url.searchParams.get('tenant')).toBe('easy');
    expect(url.searchParams.has('logql')).toBe(false);
    expect(r.logql).toBe('{service="gateway"}');
  });
});

describe('historyErrorText', () => {
  it('saysWhatWentWrongInPlainWords', () => {
    expect(historyErrorText({ status: 504 })).toMatch(/too long/);
    expect(historyErrorText({ status: 502, message: 'parse error' })).toMatch(/parse error/);
    expect(historyErrorText({ status: 404 })).toMatch(/not configured/);
  });
});

describe('loadHistorySource', () => {
  it('keepsTheResult_andShowsAnErrorInPlace', async () => {
    apiJson.mockResolvedValueOnce({ lines: [{ time: '2026-11-16T10:00:00Z', text: 'x' }], logql: 'q', from: 'a', to: 'b' });
    await loadHistorySource({ search: 'timeout', range: '1h', model: 'qwen3' });
    const source = useHistorySource();
    expect(source.result()?.lines).toHaveLength(1);
    const url = urlOf(apiJson.mock.calls[0]);
    expect(url.searchParams.get('search')).toBe('timeout');
    expect(url.searchParams.get('model')).toBe('qwen3');

    apiJson.mockRejectedValueOnce({ status: 504 });
    await loadHistorySource({ search: '', range: '1h' });
    expect(source.result()).toBeNull();
    expect(source.error()).toMatch(/too long/);
  });
});

describe('request trace', () => {
  it('readsTheErrorAndEveryLokiLineForTheId_oldestFirst', async () => {
    apiJson.mockImplementation(async (url: string) => {
      if (url.startsWith('/admin/api/errors')) return { occurrences: [{ requestId: 'req_abc123', statusCode: 429 }] };
      return {
        lines: [
          { time: '2026-11-16T10:00:02Z', text: 'inference_request', request: { requestId: 'req_abc123', status: 429 } },
          { time: '2026-11-16T10:00:01Z', text: 'rate limited' },
        ],
        logql: 'q',
        from: 'a',
        to: 'b',
      };
    });
    openRequestTrace(' req_abc123 ');
    await flush();
    const trace = useRequestTrace();
    expect(trace.traceId()).toBe('req_abc123');
    expect(trace.occurrences()).toHaveLength(1);
    expect(trace.lines().map((l) => l.text)).toEqual(['rate limited', 'inference_request']);

    const errorsCall = apiJson.mock.calls.map(urlOf).find((u) => u.pathname === '/admin/api/errors')!;
    expect(errorsCall.searchParams.get('requestId')).toBe('req_abc123');
    const lokiCall = apiJson.mock.calls.map(urlOf).find((u) => u.pathname === '/admin/api/logs/history')!;
    expect(lokiCall.searchParams.get('requestId')).toBe('req_abc123');
    expect(lokiCall.searchParams.get('service')).toBe('*');
  });

  it('asksOnlyForTheErrorWhenLokiIsNotConfigured', async () => {
    setLogsHistoryStatusFrom({});
    apiJson.mockResolvedValue({ occurrences: [] });
    openRequestTrace('req_abc123');
    await flush();
    expect(apiJson.mock.calls.map(urlOf).map((u) => u.pathname)).toEqual(['/admin/api/errors']);
  });

  it('searchesEverythingLokiKeepsWhenWidened', async () => {
    apiJson.mockResolvedValue({ lines: [], occurrences: [] });
    openRequestTrace('req_abc123');
    await flush();
    apiJson.mockClear();
    widenRequestTrace();
    await flush();
    expect(useRequestTrace().range()).toBe('all');
    const url = urlOf(apiJson.mock.calls[0]);
    const days = (Date.parse(url.searchParams.get('to')!) - Date.parse(url.searchParams.get('from')!)) / 86400000;
    expect(Math.round(days)).toBe(60);
  });
});
