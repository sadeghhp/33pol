import type { ConnectionSnapshot } from '../realtime/types';

export interface LiveBadgeView {
  className: string;
  dotClass: string;
  text: string;
  title: string;
}

/** Connection mode label for `.live-badge` (perf harness + Overview header). */
export function liveBadgeView(conn: ConnectionSnapshot): LiveBadgeView {
  const mode = conn.mode;
  if (conn.status === 'fail') {
    return {
      className: 'live-badge is-fail',
      dotClass: '',
      text: 'Disconnected',
      title: 'Admin API key rejected',
    };
  }
  if (mode === 'stream') {
    return {
      className: 'live-badge is-live',
      dotClass: 'live',
      text: 'Live',
      title: 'Receiving SSE updates',
    };
  }
  if (mode === 'reconnecting' || mode === 'connecting') {
    return {
      className: 'live-badge is-warn',
      dotClass: '',
      text: 'Reconnecting',
      title: 'Reconnecting to live stream',
    };
  }
  if (mode === 'polling') {
    return {
      className: 'live-badge is-poll',
      dotClass: '',
      text: 'Polling',
      title: 'Polling every 2s',
    };
  }
  return {
    className: 'live-badge muted',
    dotClass: '',
    text: 'Idle',
    title: 'Not connected',
  };
}

/**
 * The top bar's one status chip: the worst of the key check, the gateway's own health probes and
 * the live stream, so "is the console working?" is answered once. The tooltip carries all of them.
 * `healthLive`/`healthReady` are null until the gateway's probes have answered.
 */
export function topbarStatusView(
  conn: ConnectionSnapshot,
  healthLive: boolean | null,
  healthReady: boolean | null,
): LiveBadgeView {
  const stream = liveBadgeView(conn);
  const lines = [
    `Key: ${conn.status === 'fail' ? 'rejected' : conn.degraded ? 'session check failed' : 'accepted'}`,
    `Updates: ${stream.text.toLowerCase()} (${stream.title.toLowerCase()})`,
  ];
  if (healthLive !== null) lines.push(`Gateway: ${healthLive ? 'up' : 'not answering its liveness probe'}`);
  if (healthReady !== null) {
    lines.push(`Ready: ${healthReady ? 'yes' : 'no, the readiness check fails (a model or dependency is down)'}`);
  }
  const title = lines.join('\n');
  if (conn.status === 'fail') return { ...stream, text: 'Invalid key', title };
  if (healthLive === false) return { className: 'live-badge is-fail', dotClass: '', text: 'Gateway down', title };
  if (conn.degraded) return { className: 'live-badge is-warn', dotClass: '', text: 'Session check failed', title };
  if (healthReady === false) {
    return { className: 'live-badge is-warn', dotClass: stream.dotClass, text: `${stream.text} · not ready`, title };
  }
  return { ...stream, title };
}
