export function formatNum(n: unknown): string {
  const x = Number(n);
  if (!Number.isFinite(x)) return n == null || n === '' ? '—' : String(n);
  return x.toLocaleString();
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * A moment in the browser's time zone as `2026-11-16 16:33:43`: 24-hour and year-first, the same
 * on every page and in every locale. `toLocaleString()` gave `11/16/2026, 4:33:43 PM` on Logs while
 * the live tail read `16:33:48`, and it wrapped onto two lines in a table cell.
 */
export function formatTime(iso: unknown): string {
  if (!iso) return '—';
  const d = new Date(String(iso));
  if (Number.isNaN(d.getTime())) return String(iso);
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  );
}

/**
 * Money. null/undefined is "not priced" and renders as a dash — it must not collapse into $0.00,
 * which is what a free request costs. Sub-cent amounts keep three significant digits so a
 * $0.0000014 event is distinguishable from zero. A dollar or more is shown in cents ($725.80, not
 * $725.8016): a balance or a total is read, not reconciled to a hundredth of a cent. Under a dollar
 * keeps up to four places, which one request's cost needs.
 */
export function formatCost(value: unknown, currency?: string): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  const opts: Intl.NumberFormatOptions = { style: 'currency', currency: currency || 'USD' };
  if (n !== 0 && Math.abs(n) < 0.01) {
    opts.maximumSignificantDigits = 3;
  } else if (Math.abs(n) >= 1) {
    opts.minimumFractionDigits = 2;
    opts.maximumFractionDigits = 2;
  } else {
    opts.minimumFractionDigits = 2;
    opts.maximumFractionDigits = 4;
  }
  try {
    return new Intl.NumberFormat(undefined, opts).format(n);
  } catch {
    return n.toFixed(4);
  }
}

export function formatMsParts(ms: unknown): { value: string; unit: string } {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return { value: '—', unit: '' };
  if (n < 1000) return { value: String(Math.round(n)), unit: 'ms' };
  if (n < 60000) return { value: (n / 1000).toFixed(n < 10000 ? 2 : 1), unit: 's' };
  const m = Math.floor(n / 60000);
  const sec = Math.round((n % 60000) / 1000);
  return { value: `${m}m ${String(sec).padStart(2, '0')}`, unit: 's' };
}

export function formatMsShort(ms: unknown): string {
  const { value, unit } = formatMsParts(ms);
  return value === '—' ? value : `${value}${unit}`;
}

export function formatSharePct(v: unknown): string {
  const n = Number(v) || 0;
  if (n > 0 && n < 0.001) return '<0.1%';
  return (n * 100).toFixed(n >= 0.1 ? 0 : 1) + '%';
}

export function formatDurationMs(ms: unknown): string {
  if (ms == null || !Number.isFinite(Number(ms))) return '—';
  const value = Number(ms);
  if (value < 1000) return Math.round(value) + ' ms';
  if (value < 60000) return (value / 1000).toFixed(value < 10000 ? 2 : 1) + ' s';
  const m = Math.floor(value / 60000);
  const sec = Math.round((value % 60000) / 1000);
  return m + 'm ' + String(sec).padStart(2, '0') + 's';
}

/** "1 tenant", "3 tenants", "1,204 error groups": the count with the word that agrees with it. */
export function plural(n: unknown, one: string, many = `${one}s`): string {
  const count = Number(n) || 0;
  return `${formatNum(count)} ${count === 1 ? one : many}`;
}
