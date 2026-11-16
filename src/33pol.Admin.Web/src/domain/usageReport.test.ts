import { describe, expect, it } from 'vitest';
import {
  costSplit,
  DEFAULT_ROLLUP_SORT,
  axisLabelIndexes,
  compactNumber,
  costCenterSuggestions,
  dailyUsageSeries,
  formatUtcTime,
  nextRollupSort,
  niceAxis,
  rangeDaysLabel,
  shortDayLabel,
  sortRollups,
} from './usageReport';

describe('dailyUsageSeries', () => {
  it('has one entry per UTC day, zero days included, rows of a day added up', () => {
    const days = dailyUsageSeries(
      [
        { usageDate: '2026-11-01', totalCost: 1.5, requestCount: 3, promptTokens: 10, completionTokens: 5 },
        { usageDate: '2026-11-01', totalCost: 0.5, requestCount: 1, promptTokens: 1, completionTokens: 1 },
        { usageDate: '2026-11-03', totalCost: 2, requestCount: 4 },
        { usageDate: '2026-10-31', totalCost: 99, requestCount: 99 },
      ],
      '2026-11-01',
      '2026-11-04',
    );
    expect(days.map((d) => d.date)).toEqual(['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04']);
    expect(days[0]).toEqual({ date: '2026-11-01', cost: 2, requests: 4, tokens: 17 });
    expect(days[1]).toEqual({ date: '2026-11-02', cost: 0, requests: 0, tokens: 0 });
    expect(days[2].cost).toBe(2);
  });

  it('crosses a month end and gives nothing for a reversed range', () => {
    expect(dailyUsageSeries([], '2026-10-30', '2026-11-02')).toHaveLength(4);
    expect(dailyUsageSeries([], '2026-11-02', '2026-11-01')).toEqual([]);
    expect(dailyUsageSeries([], '', '2026-11-01')).toEqual([]);
  });

  it('reads the older field names too', () => {
    const [day] = dailyUsageSeries([{ date: '2026-11-01T00:00:00', cost: 3, count: 2 }], '2026-11-01', '2026-11-01');
    expect(day).toMatchObject({ cost: 3, requests: 2 });
  });
});

describe('niceAxis', () => {
  it('rounds the top up to a readable number with even ticks', () => {
    expect(niceAxis(37)).toEqual({ top: 40, ticks: [0, 10, 20, 30, 40] });
    expect(niceAxis(0.27).top).toBe(0.4);
    expect(niceAxis(0.27).ticks).toEqual([0, 0.1, 0.2, 0.3, 0.4]);
    expect(niceAxis(9).top).toBe(10);
  });

  it('draws 0..1 when there is nothing to show', () => {
    expect(niceAxis(0).top).toBe(1);
    expect(niceAxis(Number.NaN).ticks[0]).toBe(0);
  });
});

describe('axis labels', () => {
  it('labels the first and last day and a few between', () => {
    expect(axisLabelIndexes(30, 4)).toEqual([0, 10, 19, 29]);
    expect(axisLabelIndexes(3, 4)).toEqual([0, 1, 2]);
    expect(axisLabelIndexes(0)).toEqual([]);
    expect(shortDayLabel('2026-11-16')).toBe('Nov 16');
  });
});

describe('sortRollups', () => {
  const rows = [
    { usageDate: '2026-11-01', modelId: 'b', totalCost: 5, requestCount: 1, tenantId: 't2' },
    { usageDate: '2026-11-03', modelId: 'a', totalCost: 1, requestCount: 9, tenantId: 't1' },
    { usageDate: '2026-11-02', modelId: 'c', totalCost: 3, requestCount: 4, tenantId: null },
  ];

  it('defaults to newest day first', () => {
    expect(sortRollups(rows, DEFAULT_ROLLUP_SORT).map((r) => r.usageDate)).toEqual(['2026-11-03', '2026-11-02', '2026-11-01']);
  });

  it('sorts numbers as numbers and text as text', () => {
    expect(sortRollups(rows, { key: 'cost', dir: 'desc' }).map((r) => r.totalCost)).toEqual([5, 3, 1]);
    expect(sortRollups(rows, { key: 'model', dir: 'asc' }).map((r) => r.modelId)).toEqual(['a', 'b', 'c']);
  });

  it('sorts tenants by the name shown', () => {
    const names: Record<string, string> = { t1: 'zeta', t2: 'alpha' };
    const label = (id: unknown) => (id ? names[String(id)] : 'anonymous');
    expect(sortRollups(rows, { key: 'tenant', dir: 'asc' }, label).map((r) => r.tenantId)).toEqual(['t2', null, 't1']);
  });

  it('does not change the rows it was given', () => {
    const copy = [...rows];
    sortRollups(rows, { key: 'cost', dir: 'asc' });
    expect(rows).toEqual(copy);
  });

  it('flips the same column and starts a new one in its natural order', () => {
    expect(nextRollupSort({ key: 'cost', dir: 'desc' }, 'cost')).toEqual({ key: 'cost', dir: 'asc' });
    expect(nextRollupSort(DEFAULT_ROLLUP_SORT, 'model')).toEqual({ key: 'model', dir: 'asc' });
    expect(nextRollupSort(DEFAULT_ROLLUP_SORT, 'requests')).toEqual({ key: 'requests', dir: 'desc' });
  });
});

describe('labels', () => {
  it('writes ledger times in UTC', () => {
    expect(formatUtcTime('2026-11-16T10:47:11.535+00:00')).toBe('2026-11-16 10:47:11 UTC');
    expect(formatUtcTime('2026-11-16T14:17:11+03:30')).toBe('2026-11-16 10:47:11 UTC');
    expect(formatUtcTime(null)).toBe('—');
  });

  it('suggests (none) and the cost centres seen, once each', () => {
    expect(costCenterSuggestions([{ costCenter: 'eng' }, { costCenter: null }], [{ costCenter: 'ops' }, { costCenter: 'eng ' }])).toEqual([
      '(none)',
      'eng',
      'ops',
    ]);
  });

  it('shortens big numbers and counts the days of a range', () => {
    expect(compactNumber(1234)).toBe('1,234');
    expect(compactNumber(1_240_000)).toBe('1.2M');
    expect(compactNumber('x')).toBe('—');
    expect(rangeDaysLabel('2026-11-01', '2026-11-30')).toBe('30 days');
    expect(rangeDaysLabel('2026-11-16', '2026-11-16')).toBe('1 day');
  });
});

describe('costSplit', () => {
  const rows = [
    { modelId: 'DeepSeek-V4.1-Flash', totalCost: 900 },
    { modelId: 'openai/gpt-6.1-terra-pro', totalCost: 30 },
    { modelId: 'nova-3', totalCost: 8 },
  ];
  const paid = new Set(['openai/gpt-6.1-terra-pro', 'nova-3']);

  it('splitsPaidProvidersFromSelfHostedInternalRates', () => {
    expect(costSplit(rows, paid, 938)).toEqual({ paid: 38, internal: 900 });
  });

  it('showsNoSplitWhenTheRowsDoNotAddUpToTheTotal', () => {
    // A capped rollup: a split of part of the range would be wrong.
    expect(costSplit(rows, paid, 5000)).toBeNull();
    expect(costSplit([], paid, 0)).toBeNull();
  });
});
