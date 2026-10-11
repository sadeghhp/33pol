# Runbook: High gateway error rate

## Symptoms

- Prometheus alert `GatewayHighErrorRate` or elevated `gateway_inference_errors_total`. The alert
  counts gateway and upstream failures only and names the three most frequent model and code
  pairs. Errors that are the caller's own (`insufficient_scope`, `upstream_4xx`, `model_stopped`,
  a budget refusal) are on the Errors tab and do not fire it
- Clients see 502/503 from `/v1/chat/completions`

## Checks

1. `GET /admin/api/summary` — error count and per-model breakdown
2. `GET /admin/api/backends` — unhealthy backends
3. `GET /health` — aggregate backend status
4. Grafana dashboard `33pol-gateway` — RED panels

## Common causes

| Cause | Action |
|-------|--------|
| All backends down | Restore upstream; verify `models.json` URLs |
| Circuit open | See [Circuit breaker open](#circuit-breaker-open). Wait for half-open or reduce upstream failures. A half-open probe holds the model shut only until `Gateway:Resilience:CircuitBreakerHalfOpenProbeTimeoutSeconds` (default 30) elapses; a "permit was reclaimed" warning in the log means probes are running longer than that |
| Backend unhealthy while the model server is merely busy | The sweep marks a backend down after `Gateway:HealthCheckUnhealthyThreshold` (default 2) consecutive failed probes at `Gateway:HealthCheckTimeoutSeconds` (default 15) each. A saturated model server answers `/v1/models` slowly, so raise the timeout or the threshold before suspecting the backend |
| Gateway draining | New deploy in progress; wait for ready |
| Rate limit storm | Expected 429; tune limits or client backoff |

<a id="circuit-breaker-open"></a>
## Circuit breaker open

`GatewayCircuitBreakerOpen` means the gateway is answering `circuit_open` for a model without
forwarding. The breaker counts timeouts, connection failures, bodies the backend broke off, and the
statuses 502, 503 and 504. A 500 is not counted, and neither is any 4xx: the backend answered.

It opens when the last `CircuitBreakerSamplingWindowSeconds` (30) hold at least
`CircuitBreakerFailureThreshold` (5) failures, those are at least half of all outcomes, and they
come from at least `CircuitBreakerMinFailingCallers` (2) callers. A caller is an API key, or a
client address block for keyless traffic. The last condition is waived when only one caller used
the model in the window, so a model with a single consumer still trips.

The alert lists the callers whose requests failed, by share, over 10 minutes:

- **Several callers, similar shares:** the backend is failing for everyone. Check the model server.
- **One caller near 100%:** its requests are what fails, usually a very large prompt that times out.
  The breaker opened because nobody else was using the model. Look at that caller's requests in the
  Errors tab before touching the backend.

`sum by (model, upstream_status) (rate(gateway_forward_attempts_total[5m]))` shows what the backend
is answering now. The breaker tries one request every `CircuitBreakerBreakDurationSeconds` (30) and
closes on the first that succeeds.

<a id="probe-failing"></a>
## Probe failing

`GatewayProbeFailing` means the synthetic probe has had no correct answer from one model for 5
minutes. The probe sends what callers send, so users of that model are probably failing too, even
with the backend reported healthy and the breaker closed.

1. The alert names the last HTTP status. Reproduce it by hand:
   `python3 scripts/gateway-probe.py --gateway <url> --models <model> --once`
2. **500 on a chat model:** the model server cannot handle the request shape. The probe sends a
   `strict: true` function tool; a server without structured-output support for that model fails
   every agent that uses tools. Fix or reconfigure the model server.
3. **400 or 404:** the probe guessed the wrong kind for the model. Set
   `PROBE_MODEL_KINDS=<model>=embeddings` (or `rerank`, `chat`).
4. **401 or 403:** the probe's key was revoked, or is not granted the model.
5. **0 (no answer):** a timeout. Compare `gateway_probe_duration_seconds` with the model's usual time.

`GatewayProbeCannotReachGateway` from a probe on another host, with the gateway's own alerts quiet,
is the network between that host and the gateway, or whatever fronts the public address.

## Slow, not failing

`48 in flight · 4 streaming · 44 buffered` with no *queued* suffix on the Overview means the bulkhead is not the constraint: those requests are waiting on the model server, not on the gateway. Check the upstream's own queue depth (vLLM's scheduler, `OLLAMA_MAX_QUEUE`) before tuning anything here. The gateway's job in that state is to degrade gracefully rather than to start refusing traffic — the breaker and health thresholds above are what decide which of the two happens.

## Mitigation

- Reload registry: `POST /admin/api/config/reload` (admin key)
- Remove bad model: `DELETE /admin/api/models/{id}`
- Scale **vertically** (raise CPU/memory `resources`) if saturated. The gateway runs single-instance on embedded SQLite; horizontal scaling / `autoscaling.enabled` is rejected by the Helm chart.

## Escalation

Capture `X-Request-Id` from failing responses and search for it in the **33pol Logs** dashboard. The `inference_request` line for that id carries the tenant, key, model, limit decision and upstream status; see [observability.md](../observability.md#one-line-per-request).
