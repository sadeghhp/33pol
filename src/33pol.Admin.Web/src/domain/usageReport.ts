/**
 * Pure helpers for the Usage and cost page: the per-day series behind the chart, its y-axis,
 * sorting the daily rollups, and UTC time labels. No signals or fetches here, so Vitest covers it.
 */

export type UsageRow = Record<string, unknown>;

/** One UTC day in the chart. Days without usage are present with zeros. */
export interface UsageDay {
  date: string;
  cost: number;
  requests: number;
  tokens: number;
}

export type ChartMetric = 'cost' | 'requests';

const DAY_MS = 86_400_000;

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** The UTC date a rollup row is for, `YYYY-MM-DD`, or '' when it has none. */
export function rollupDate(row: UsageRow): string {
  return String(row.usageDate ?? row.date ?? '').slice(0, 10);
}

/**
 * Every UTC day from `from` to `to` inclusive, each with the rollups of that day added up.
 * Rows outside the range are ignored. An invalid or reversed range gives no days.
 */
export function dailyUsageSeries(rows: readonly UsageRow[], from: string, to: string): UsageDay[] {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return [];
  // Same cap as the gateway's longest report, so a typo in a year cannot draw 10,000 columns.
  const count = Math.min(366, Math.round((end - start) / DAY_MS) + 1);
  const days: UsageDay[] = [];
  const byDate = new Map<string, UsageDay>();
  for (let i = 0; i < count; i++) {
    const date = new Date(start + i * DAY_MS).toISOString().slice(0, 10);
    const day = { date, cost: 0, requests: 0, tokens: 0 };
    days.push(day);
    byDate.set(date, day);
  }
  for (const row of rows) {
    const day = byDate.get(rollupDate(row));
    if (!day) continue;
    day.cost += num(row.totalCost ?? row.cost);
    day.requests += num(row.requestCount ?? row.count);
    day.tokens += num(row.promptTokens) + num(row.completionTokens);
  }
  return days;
}

/**
 * A y-axis for values up to `max`: a round top (1, 2, 2.5 or 5 times a power of ten) and the
 * ticks from 0 to it, evenly spaced. With nothing to show the axis is 0..1.
 */
export function niceAxis(max: number, tickCount = 4): { top: number; ticks: number[] } {
  if (!Number.isFinite(max) || max <= 0) {
    return { top: 1, ticks: Array.from({ length: tickCount + 1 }, (_, i) => i / tickCount) };
  }
  const rough = max / tickCount;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= rough) ?? 10 * pow;
  const top = step * tickCount;
  // Rounded so 0.1 * 3 does not print as 0.30000000000000004.
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) => Number((step * i).toPrecision(12)));
  return { top: Number(top.toPrecision(12)), ticks };
}

/** Which day labels to print under the chart: first, last and a few evenly between. */
export function axisLabelIndexes(count: number, labels = 4): number[] {
  if (count <= 0) return [];
  if (count <= labels) return Array.from({ length: count }, (_, i) => i);
  const out = new Set<number>();
  for (let i = 0; i < labels; i++) out.add(Math.round((i * (count - 1)) / (labels - 1)));
  return [...out].sort((a, b) => a - b);
}

/** "Nov 16" for `2026-11-16`, in UTC. */
export function shortDayLabel(date: string): string {
  const t = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(t)) return date;
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export type RollupSortKey = 'date' | 'model' | 'tenant' | 'costCenter' | 'prompt' | 'completion' | 'cost' | 'requests';
export type SortDir = 'asc' | 'desc';

export interface RollupSort {
  key: RollupSortKey;
  dir: SortDir;
}

export const DEFAULT_ROLLUP_SORT: RollupSort = { key: 'date', dir: 'desc' };

const NUMERIC_KEYS = new Set<RollupSortKey>(['prompt', 'completion', 'cost', 'requests']);

function sortValue(row: UsageRow, key: RollupSortKey, tenantLabel: (id: unknown) => string): string | number {
  switch (key) {
    case 'date':
      return rollupDate(row);
    case 'model':
      return String(row.modelId ?? row.model ?? '');
    case 'tenant':
      return tenantLabel(row.tenantId);
    case 'costCenter':
      return String(row.costCenter ?? '');
    case 'prompt':
      return num(row.promptTokens);
    case 'completion':
      return num(row.completionTokens);
    case 'cost':
      return num(row.totalCost ?? row.cost);
    case 'requests':
      return num(row.requestCount ?? row.count);
  }
}

/**
 * The rollups in the order asked for. Ties fall back to newest day first, then model, so the
 * order is stable whatever the gateway sent.
 */
export function sortRollups(
  rows: readonly UsageRow[],
  sort: RollupSort,
  tenantLabel: (id: unknown) => string = (id) => String(id ?? ''),
): UsageRow[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  const cmp = (a: string | number, b: string | number) =>
    typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
  return [...rows].sort((a, b) => {
    const primary = cmp(sortValue(a, sort.key, tenantLabel), sortValue(b, sort.key, tenantLabel)) * sign;
    if (primary !== 0) return primary;
    const byDate = rollupDate(b).localeCompare(rollupDate(a));
    if (byDate !== 0) return byDate;
    return String(a.modelId ?? '').localeCompare(String(b.modelId ?? ''));
  });
}

/** Clicking a column: the same column flips, a new one starts descending for numbers and the date, ascending for text. */
export function nextRollupSort(current: RollupSort, key: RollupSortKey): RollupSort {
  if (current.key === key) return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' };
  return { key, dir: NUMERIC_KEYS.has(key) || key === 'date' ? 'desc' : 'asc' };
}

/** `2026-11-16 10:47:11 UTC` for a ledger timestamp; '—' when it cannot be read. */
export function formatUtcTime(value: unknown): string {
  if (value == null || value === '') return '—';
  const t = Date.parse(String(value));
  if (!Number.isFinite(t)) return String(value);
  return `${new Date(t).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

/** The same moment in the browser's own time zone, for the tooltip. */
export function formatLocalTime(value: unknown): string {
  const t = Date.parse(String(value ?? ''));
  return Number.isFinite(t) ? new Date(t).toLocaleString() : '';
}

/** Cost centres seen in the rollups and on the keys, for the filter's suggestions; `(none)` first. */
export function costCenterSuggestions(rows: readonly UsageRow[], keys: readonly UsageRow[]): string[] {
  const seen = new Set<string>();
  for (const r of [...rows, ...keys]) {
    const cc = String(r.costCenter ?? '').trim();
    if (cc) seen.add(cc);
  }
  return ['(none)', ...[...seen].sort((a, b) => a.localeCompare(b))];
}

/** 1.2K, 3.4M, 2.9B: for tiles, where the exact figure is in the tooltip. */
export function compactNumber(value: unknown): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) < 10_000) return n.toLocaleString('en-US');
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

/** Title of the cost tile for the range on screen: "Cost, 30 days", "Cost, 1 day". */
export function rangeDaysLabel(from: string, to: string): string {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return 'selected range';
  const days = Math.round((end - start) / DAY_MS) + 1;
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

export interface CostSplit {
  /** Billed by a paid provider: money that leaves the company. */
  paid: number;
  /** Self-hosted models at their internal rate card: a chargeback figure, not a bill. */
  internal: number;
}

/**
 * The range's cost split by who is paid. The $78,671 "Cost, 30 days" on gpu1 was nearly all
 * self-hosted tokens at an internal rate while paid providers cost $38, and the tile read as a
 * bill. Null when the rollup rows do not add up to the report's total (a capped or partial
 * rollup), so a wrong split is never shown.
 */
export function costSplit(rows: readonly UsageRow[], paidModelIds: ReadonlySet<string>, total: number): CostSplit | null {
  let paid = 0;
  let internal = 0;
  for (const row of rows) {
    const cost = num(row.totalCost ?? row.cost);
    if (paidModelIds.has(String(row.modelId ?? row.model ?? ''))) paid += cost;
    else internal += cost;
  }
  const sum = paid + internal;
  if (!(total > 0) || Math.abs(sum - total) > Math.max(0.01, total * 0.005)) return null;
  return { paid, internal };
}
