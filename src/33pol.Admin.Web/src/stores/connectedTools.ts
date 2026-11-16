import { createSignal } from 'solid-js';
import { normalizeLogsHistory, type LogsHistoryStatus } from '../domain/settingsView';
import { apiClient } from './auth';
import { normalizePanelsResponse, type PanelLink } from './panels';

/**
 * The Settings page's health lines: one fresh read of `GET /admin/api/panels`, which answers both
 * the panels (Grafana, Prometheus, each probed) and whether Loki is configured and ready. Kept
 * apart from stores/panels.ts, which the shell owns, so the rail is not re-read from here.
 */
const [known, setKnown] = createSignal(false);
const [checking, setChecking] = createSignal(false);
const [panels, setPanels] = createSignal<PanelLink[]>([]);
const [logsHistory, setLogsHistory] = createSignal<LogsHistoryStatus | null>(null);
const [checkedAt, setCheckedAt] = createSignal<Date | null>(null);

export function useConnectedTools() {
  return { known, checking, panels, logsHistory, checkedAt, refresh: loadConnectedTools };
}

export async function loadConnectedTools(): Promise<void> {
  if (checking()) return;
  setChecking(true);
  try {
    const data = await apiClient.apiJson('/admin/api/panels');
    setPanels(normalizePanelsResponse(data));
    setLogsHistory(normalizeLogsHistory(data));
  } catch {
    // 404 (an older gateway) or 403 (not an operator): nothing is offered through the gateway.
    setPanels([]);
    setLogsHistory(null);
  } finally {
    setKnown(true);
    setChecking(false);
    setCheckedAt(new Date());
  }
}
