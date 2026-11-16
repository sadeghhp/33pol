import { describe, expect, it } from 'vitest';
import { checkOrigin, connectedToolLines, corsDiff, corsDirty, corsEffect, normalizeLogsHistory, originRisk } from './settingsView';

describe('checkOrigin', () => {
  it('accepts scheme, host and port and cleans them', () => {
    expect(checkOrigin(' https://App.Example.com/ ')).toEqual({ origin: 'https://app.example.com' });
    expect(checkOrigin('http://localhost:5173')).toEqual({ origin: 'http://localhost:5173' });
  });

  it('refuses what a browser never sends as an origin', () => {
    for (const bad of ['', '*', 'example.com', 'ftp://example.com', 'https://example.com/app', 'https://example.com?x=1', 'https://u:p@example.com']) {
      expect('error' in checkOrigin(bad), bad).toBe(true);
    }
  });
});

describe('CORS tray sentence', () => {
  it('lists what is added and removed', () => {
    expect(corsDiff(['a', 'b'], ['b', 'c'])).toEqual({ added: ['c'], removed: ['a'] });
    expect(corsDirty(['a'], ['a'])).toBe(false);
    expect(corsDirty(['a', 'b'], ['b', 'a'])).toBe(false);
  });

  it('says what saving does in one line', () => {
    const s = corsEffect(['https://a.ir'], ['https://a.ir', 'https://b.ir']);
    expect(s).toBe('After saving, browser apps at https://b.ir may call /v1/*. 2 origins are allowed, applied without a restart.');
    expect(corsEffect(['https://a.ir'], [])).toContain('https://a.ir may no longer');
    expect(corsEffect([], ['1', '2', '3', '4'])).toContain('1, 2 and 2 more');
  });
});

describe('normalizeLogsHistory', () => {
  it('reads the panels answer and is null for an older gateway', () => {
    expect(normalizeLogsHistory({ panels: [], logsHistory: { configured: true, reachable: false, maxRangeDays: 60 } })).toEqual({
      configured: true,
      reachable: false,
      maxRangeDays: 60,
    });
    expect(normalizeLogsHistory({ panels: [] })).toBeNull();
    expect(normalizeLogsHistory(null)).toBeNull();
  });
});

describe('connectedToolLines', () => {
  const base = {
    panelsKnown: true,
    panels: [
      { id: 'grafana', reachable: true },
      { id: 'prometheus', reachable: false },
    ],
    logsHistory: { configured: true, reachable: true, maxRangeDays: 60 },
    sotun40: { deployed: true, access: 'ready' },
  };
  const byId = (lines: ReturnType<typeof connectedToolLines>) => Object.fromEntries(lines.map((l) => [l.id, l]));

  it('has one line each for Loki, Grafana, Prometheus and 40sotun', () => {
    const lines = connectedToolLines(base);
    expect(lines.map((l) => l.name)).toEqual(['Loki', 'Grafana', 'Prometheus', '40sotun']);
    const l = byId(lines);
    expect(l.loki).toMatchObject({ state: 'online', tone: 'ok', what: 'log history, 60 days' });
    expect(l.grafana).toMatchObject({ state: 'online', tone: 'ok' });
    expect(l.prometheus).toMatchObject({ state: 'offline', tone: 'bad' });
    expect(l.sotun40).toMatchObject({ state: 'online', tone: 'ok' });
  });

  it('says "checking" until the gateway answered, then "not set up" for what it lacks', () => {
    const waiting = byId(connectedToolLines({ ...base, panelsKnown: false }));
    expect(waiting.loki.state).toBe('checking');
    expect(waiting.grafana.state).toBe('checking');

    const bare = byId(
      connectedToolLines({ ...base, panels: [], logsHistory: { configured: false, reachable: false, maxRangeDays: 0 } }),
    );
    expect(bare.loki).toMatchObject({ state: 'not set up', what: 'log history' });
    expect(bare.loki.detail).toContain('LokiUrl');
    expect(bare.grafana.detail).toContain('GrafanaUrl');
  });

  it('follows the 40sotun client', () => {
    expect(byId(connectedToolLines({ ...base, sotun40: { deployed: false, access: 'off' } })).sotun40.state).toBe('not deployed');
    expect(byId(connectedToolLines({ ...base, sotun40: { deployed: true, access: 'refused' } })).sotun40.tone).toBe('warn');
    const err = byId(connectedToolLines({ ...base, sotun40: { deployed: true, access: 'error', lastError: 'boom' } })).sotun40;
    expect(err).toMatchObject({ state: 'error', detail: 'boom' });
  });
});

describe('originRisk', () => {
  it('flagsWildcardsLocalhostAndPlainHttp', () => {
    expect(originRisk('https://*.github.io')).toContain('github.io');
    expect(originRisk('http://localhost:5173')).toContain('developer machine');
    expect(originRisk('http://127.0.0.1:3000')).toContain('developer machine');
    expect(originRisk('http://app.example.com')).toContain('Plain http');
  });

  it('passesAnOrdinaryHttpsOrigin', () => {
    expect(originRisk('https://sadeghhp.github.io')).toBe('');
    expect(originRisk('https://app.example.com:8443')).toBe('');
  });
});
