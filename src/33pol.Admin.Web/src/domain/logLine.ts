/**
 * How a line of the gateway's in-memory log reads on Logs and errors → Everything. Most lines are
 * already sentences; ASP.NET's request logging is not: `HTTP "POST" "/v1/chat/completions"
 * responded 500 in 32.5884 ms` from `RequestLoggingMiddleware`. That one is rewritten as
 * `POST /v1/chat/completions → 500 in 33 ms` from "Request log", and the original stays in the
 * tooltip and the expanded row.
 */
export interface LogLineView {
  source: string;
  message: string;
}

const REQUEST_LOG = /^HTTP "([A-Z]+)" "([^"]*)" responded (\d{3}) in ([\d.]+) ms$/;

const SOURCE_NAMES: Record<string, string> = {
  RequestLoggingMiddleware: 'Request log',
  'Serilog.AspNetCore.RequestLoggingMiddleware': 'Request log',
};

export function logLineView(category: unknown, message: unknown): LogLineView {
  const rawSource = String(category ?? '');
  const rawMessage = String(message ?? '');
  const source = SOURCE_NAMES[rawSource] ?? rawSource;
  const m = REQUEST_LOG.exec(rawMessage);
  if (!m) return { source, message: rawMessage };
  const ms = Number(m[4]);
  const took = ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10_000 ? 1 : 2)} s` : `${Math.round(ms)} ms`;
  return { source, message: `${m[1]} ${m[2]} → ${m[3]} in ${took}` };
}
