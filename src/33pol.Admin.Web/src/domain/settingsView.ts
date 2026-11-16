/**
 * Pure helpers for the Settings page: CORS origin checks and the tray sentence, and one health
 * line per connected tool. No signals or fetches here, so Vitest covers it.
 */
import type { Tone } from '../components/primitives/Chip';

// ---- CORS ----

/**
 * An origin as the browser sends it: scheme, host and optional port, nothing after. Returns the
 * cleaned value (trailing slash dropped, scheme and host lower-cased) or an error sentence.
 */
export function checkOrigin(raw: string): { origin: string } | { error: string } {
  const value = raw.trim();
  if (!value) return { error: 'Type an origin, such as https://app.example.com.' };
  if (value === '*') return { error: 'A wildcard is not accepted; list each origin.' };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { error: `"${value}" is not an origin. Write it as https://host or https://host:port.` };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { error: 'An origin starts with https:// or http://.' };
  }
  const rest = value.replace(/^[a-z]+:\/\/[^/?#]+/i, '');
  if (rest && rest !== '/') return { error: 'An origin has no path, query or #: just scheme, host and port.' };
  if (url.username || url.password) return { error: 'An origin carries no user name or password.' };
  return { origin: url.origin };
}

/**
 * Why an allowed origin is risky in Production, or '' when it is not. A host wildcard lets any site
 * under it call `/v1/*` from a visitor's browser (`*.github.io` is every GitHub Pages site, anyone's);
 * a plain-http or localhost origin is a developer's machine, not an app users reach.
 */
export function originRisk(origin: string): string {
  const host = origin.replace(/^[a-z]+:\/\//i, '').replace(/:\d+$/, '').toLowerCase();
  if (host.includes('*')) {
    return `Any site under ${host.replace(/^\*\./, '')} can call the API from a browser, including sites you do not control.`;
  }
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost')) {
    return 'A developer machine: whatever runs on this port on any visitor\'s computer may call the API.';
  }
  if (/^http:\/\//i.test(origin)) return 'Plain http: the page and the key it sends can be read and changed on the way.';
  return '';
}

export interface CorsDiff {
  added: string[];
  removed: string[];
}

export function corsDiff(saved: readonly string[], draft: readonly string[]): CorsDiff {
  const before = new Set(saved);
  const after = new Set(draft);
  return {
    added: draft.filter((o) => !before.has(o)),
    removed: saved.filter((o) => !after.has(o)),
  };
}

export function corsDirty(saved: readonly string[], draft: readonly string[]): boolean {
  const d = corsDiff(saved, draft);
  return d.added.length > 0 || d.removed.length > 0;
}

/** The tray's sentence: what saving does, in one line. */
export function corsEffect(saved: readonly string[], draft: readonly string[]): string {
  const { added, removed } = corsDiff(saved, draft);
  let what: string;
  if (added.length && removed.length) {
    what = `browser apps at ${listText(added)} may call /v1/*, and ${listText(removed)} may no longer`;
  } else if (added.length) {
    what = `browser apps at ${listText(added)} may call /v1/*`;
  } else if (removed.length) {
    what = `browser apps at ${listText(removed)} may no longer call /v1/*`;
  } else {
    return 'Nothing changes.';
  }
  const total = draft.length;
  return `After saving, ${what}. ${total} ${total === 1 ? 'origin is' : 'origins are'} allowed, applied without a restart.`;
}

function listText(items: readonly string[]): string {
  if (items.length <= 2) return items.join(' and ');
  return `${items.slice(0, 2).join(', ')} and ${items.length - 2} more`;
}

// ---- Connected tools ----

export interface LogsHistoryStatus {
  configured: boolean;
  reachable: boolean;
  maxRangeDays: number;
}

/** `logsHistory` from `GET /admin/api/panels`; null when the gateway predates it. */
export function normalizeLogsHistory(data: unknown): LogsHistoryStatus | null {
  const raw = (data as { logsHistory?: unknown } | null)?.logsHistory;
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const days = Number(r.maxRangeDays);
  return {
    configured: r.configured === true,
    reachable: r.reachable === true,
    maxRangeDays: Number.isFinite(days) && days > 0 ? days : 0,
  };
}

export interface PanelState {
  id: string;
  reachable: boolean;
}

/** 40sotun as the console sees it: the hub's health probe and the client's sign-in state. */
export interface Sotun40State {
  deployed: boolean;
  access: string;
  lastError?: string;
}

export interface ToolLine {
  id: 'loki' | 'grafana' | 'prometheus' | 'sotun40';
  name: string;
  what: string;
  state: string;
  tone: Tone;
  /** One more sentence when the state needs it, e.g. what to set. */
  detail?: string;
}

/**
 * One line per tool the console can reach through the gateway. `panelsKnown` is false until the
 * gateway has answered `/admin/api/panels`, so "not set up" is not claimed too early.
 */
export function connectedToolLines(input: {
  panelsKnown: boolean;
  panels: readonly PanelState[];
  logsHistory: LogsHistoryStatus | null;
  sotun40: Sotun40State;
}): ToolLine[] {
  const checking = { state: 'checking', tone: 'neutral' as Tone };
  const panelLine = (id: 'grafana' | 'prometheus', name: string, what: string, setting: string): ToolLine => {
    if (!input.panelsKnown) return { id, name, what, ...checking };
    const p = input.panels.find((x) => x.id === id);
    if (!p) return { id, name, what, state: 'not set up', tone: 'neutral', detail: `Set ${setting} on the gateway to offer it.` };
    return p.reachable
      ? { id, name, what, state: 'online', tone: 'ok' }
      : { id, name, what, state: 'offline', tone: 'bad', detail: 'Configured, but the gateway cannot reach it.' };
  };

  const lokiWhat = input.logsHistory?.maxRangeDays ? `log history, ${input.logsHistory.maxRangeDays} days` : 'log history';
  let loki: ToolLine;
  if (!input.panelsKnown) loki = { id: 'loki', name: 'Loki', what: lokiWhat, ...checking };
  else if (!input.logsHistory) {
    loki = { id: 'loki', name: 'Loki', what: lokiWhat, state: 'unknown', tone: 'neutral', detail: 'This gateway does not report Loki.' };
  } else if (!input.logsHistory.configured) {
    loki = {
      id: 'loki',
      name: 'Loki',
      what: lokiWhat,
      state: 'not set up',
      tone: 'neutral',
      detail: 'Set Gateway:Panels:LokiUrl to search log history from the console.',
    };
  } else {
    loki = input.logsHistory.reachable
      ? { id: 'loki', name: 'Loki', what: lokiWhat, state: 'online', tone: 'ok' }
      : { id: 'loki', name: 'Loki', what: lokiWhat, state: 'offline', tone: 'bad', detail: 'Configured, but Loki does not answer /ready.' };
  }

  const s = input.sotun40;
  const what = 'GPUs and model servers';
  let sotun: ToolLine;
  if (!s.deployed) {
    sotun = { id: 'sotun40', name: '40sotun', what, state: 'not deployed', tone: 'neutral', detail: 'No hub answers on /admin/40sotun/.' };
  } else {
    switch (s.access) {
      case 'ready':
        sotun = { id: 'sotun40', name: '40sotun', what, state: 'online', tone: 'ok' };
        break;
      case 'signing-in':
        sotun = { id: 'sotun40', name: '40sotun', what, state: 'signing in', tone: 'info' };
        break;
      case 'refused':
        sotun = { id: 'sotun40', name: '40sotun', what, state: 'refused', tone: 'warn', detail: 'The hub did not accept this key.' };
        break;
      case 'throttled':
        sotun = { id: 'sotun40', name: '40sotun', what, state: 'throttled', tone: 'warn', detail: 'Too many sign-ins; the console waits a minute.' };
        break;
      case 'error':
        sotun = { id: 'sotun40', name: '40sotun', what, state: 'error', tone: 'bad', detail: s.lastError || 'The hub answered with an error.' };
        break;
      case 'not-operator':
        sotun = { id: 'sotun40', name: '40sotun', what, state: 'operator only', tone: 'neutral' };
        break;
      default:
        sotun = { id: 'sotun40', name: '40sotun', what, state: 'deployed', tone: 'info' };
    }
  }

  return [
    loki,
    panelLine('grafana', 'Grafana', 'dashboards', 'Gateway:Panels:GrafanaUrl'),
    panelLine('prometheus', 'Prometheus', 'metrics', 'Gateway:Panels:PrometheusUrl'),
    sotun,
  ];
}
