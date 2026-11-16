# 33pol Gateway Observability

## Metrics

Prometheus scrape endpoint: `GET /metrics` (OpenTelemetry Prometheus exporter). Meter name: `Pol33.Gateway`.

### Scrape authentication

The exposition carries a `model` label on request, error, latency, stream and token series, so an anonymous scrape enumerates the model inventory and the traffic profile — the same data `/stats` is gated behind the Operator policy to protect. `/metrics` is therefore **not anonymous by default** once the gateway has API keys. A scrape is accepted when it presents any one of:

| Credential | How | Configure |
|---|---|---|
| Scrape token | `Authorization: Bearer <token>` | `Gateway:Metrics:ScrapeToken` — env `Gateway__Metrics__ScrapeToken`; the compose stack maps `GATEWAY_METRICS_SCRAPE_TOKEN` onto it |
| Operator API key | `X-API-Key: <key>` or `Authorization: Bearer <key>` | Any key satisfying the Operator policy (admin role in the operator tenant) |
| Nothing | — | `Gateway:Metrics:AllowAnonymous=true` (explicit opt-in; only when the port is reachable solely from the scraper's network) |

Anything else is answered `401` with the standard `invalid_api_key` error body. With no token configured and `AllowAnonymous=false` (the shipped default) only an Operator key works, and the gateway logs a startup warning saying so.

A gateway running **without authentication** (no database, `Gateway:Security:AllowAnonymous=true`) is no exception, and this changed: disabling authentication used to satisfy the Operator check and hand the scrape to anyone. It no longer does — there is no key store, so no caller can satisfy an Operator check, and `/metrics` answers `401`. To scrape such a gateway set `Gateway:Metrics:AllowAnonymous=true` or configure a scrape token. See [security.md](security.md#running-without-authentication).

Prometheus side (`deploy/docker/config/prometheus.yml`):

```yaml
  - job_name: gateway
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials: ${GATEWAY_METRICS_SCRAPE_TOKEN}   # or credentials_file: /run/secrets/gateway_metrics_token
    static_configs:
      - targets: ["gateway:8080"]
```

`/health/ready` means **a backend has been proven reachable**, not "nothing has said otherwise yet".
A route the health sweep has not yet reached a verdict on does not count as healthy, so a pod is
unready from boot until its first successful probe — the sweep runs immediately at startup, so that
is about a second for a reachable upstream. The response carries `configuredBackends` and
`probedBackends` alongside `healthyBackends` so warm-up is distinguishable from an outage. An empty
registry stays *ready*: it is an install state, not an outage, and a gateway that failed readiness
here would be dropped from its Service exactly when an operator needs the admin console to add the
first route. `gateway_models_configured` is what reports it.

`/health`, `/health/live` and `/health/ready` stay anonymous for probes. Anonymous callers of `/health` get the summary shape (status, counts, per-backend up/down); the per-backend upstream `url` and probe `error` text are included only when the request carries an Operator key.

Canonical definitions live in `GatewayMeters` (`33pol.Observability`) — that file is the source of truth; this table mirrors it.

**Label rules:** never label a metric with a raw API key or a full request id. `model` is the canonical model id; prefer tenant *slug* over uuid where a tenant dimension is added.

### Caller labels

The request, error, duration, token and rate-limit decision series name the caller with two labels:

| Label | Value |
|-------|-------|
| `tenant` | The tenant slug. `anonymous` for keyless traffic, `unknown` for a tenant with no slug. |
| `key` | The label the API key was issued with, trimmed and cut at 64 characters. `(unlabeled)` for a key without one, `(none)` for keyless traffic. |

`key` is the label an operator typed. It is never the secret, its hash or its prefix. Two keys of one tenant with the same label, or both without one, are one series; `GET /admin/api/usage/keys` still tells them apart. A renamed key keeps its old label until its cached validation expires (`Gateway:Security:CacheTtlMinutes`), and the old series stays in the exposition until the gateway restarts.

**The number of callers is bounded.** The first `RateLimiting:UsageReportMaxKeys` callers seen (default 500, the same bound the usage report holds its keys to) get series of their own. A caller that arrives after that is counted under `key="other"` — under its own `tenant` when that tenant is already known, otherwise under `tenant="other"` too — so totals and per-tenant sums stay right. Nobody is evicted to make room, because an exported series lives as long as the process does. Any series with `key="other"` means the bound is too low for this gateway.

These labels put tenant slugs and key labels in the exposition, which is one more reason to leave `Gateway:Metrics:AllowAnonymous` off.

Queries that aggregate (`sum by (model)`, `sum(rate(...))`) read the same as before. A query that selects one of these series without aggregating now returns one row per caller.

### Inference (RED)

| Metric | Type | Labels |
|--------|------|--------|
| `gateway_inference_requests_total` | Counter | `model`, `status` (`success`/`error`/`canceled`), `tenant`, `key` |
| `gateway_inference_errors_total` | Counter | `model`, `code` (error catalog code, or `unknown`), `tenant`, `key` |
| `gateway_inference_duration_seconds` | Histogram | `model`, `tenant`, `key` |
| `gateway_time_to_first_token_seconds` | Histogram | `model` |
| `gateway_upstream_duration_seconds` | Histogram | `model` |
| `gateway_active_streams` | UpDownCounter | `model` |
| `gateway_active_requests` | UpDownCounter | `model` |
| `gateway_key_open_streams` | ObservableGauge | `tenant`, `key` |
| `gateway_key_open_streams_peak` | ObservableGauge | `tenant`, `key` |
| `gateway_inference_route_total` | Counter | `model`, `route` (`chat`/`completions`/`embeddings`/`rerank`/`unknown`), `stream` |
| `gateway_model_resolve_total` | Counter | `result` (`resolved`/`alias`/`not_found`) |
| `gateway_forward_attempts_total` | Counter | `model`, `outcome`, `upstream_status` |

`outcome` distinguishes why a forward ended: `success`, `upstream_error`, `upstream_timeout`, `upstream_first_byte_timeout`, `stream_idle_timeout`, `upstream_body_error`, `client_write_timeout`, `client_canceled`, `backend_unhealthy`, `circuit_open`, `bulkhead_full`, `budget_exceeded`. The outcomes that count as backend ill-health against the circuit breaker are `upstream_error`, `upstream_timeout`, `upstream_first_byte_timeout` and `upstream_body_error` — see `ModelRouterMiddleware`. An `upstream_5xx` counts only when the status is 502, 503 or 504: a 500 is an answer, and model servers give it for one caller's request shape while serving everyone else.

`upstream_status` is the status the model server answered with (`200`, `400`, `500`, `503`), or `none` when it never answered: a timeout, a broken connection, or a request the gateway refused before forwarding. It separates a backend that is failing from one caller's requests being refused by it:

```promql
sum by (model, upstream_status) (rate(gateway_forward_attempts_total{upstream_status!="none"}[5m]))
```

`gateway_upstream_duration_seconds` is the time the model server held a request, from the start of the forward to the end of the response, with the same buckets as `gateway_inference_duration_seconds`. The difference between the two is what the gateway added, queueing included. A histogram cannot be subtracted from another, so read the overhead as a mean:

```promql
(sum by (model) (rate(gateway_inference_duration_seconds_sum[5m])) - sum by (model) (rate(gateway_upstream_duration_seconds_sum[5m])))
  / sum by (model) (rate(gateway_upstream_duration_seconds_count[5m]))
```

`upstream_timeout` means response headers never arrived, so the backend never answered at all. Its allowance is `Gateway:Resilience:ForwardTimeoutSeconds` widened by `ForwardTimeoutSecondsPerRequestMegabyte` for every megabyte of prompt forwarded (capped at `MaxForwardTimeoutSeconds`), because time to first byte scales with the context the backend has to pre-fill — a flat allowance made long-context requests look like a dead backend and opened the breaker on models that were working.

Once headers are in, three independent deadlines govern the rest of the forward, and each has its own outcome.

`upstream_first_byte_timeout` means the upstream answered with headers and then produced no response byte at all. Its allowance is whatever the prompt-scaled header allowance left unused, and never less than `StreamIdleTimeoutSeconds`. An SSE upstream such as vLLM writes its headers on admission — before scheduling, before prefill — so for a streaming request those headers are not evidence that anything works, and the wait for the first token is the wait the header allowance was sized for. Producing nothing for the whole of it is backend ill health (a hung worker, a deadlocked scheduler, a dead GPU process), so **this one counts against the breaker**. The breaker needs both an absolute failure count and a failure ratio over its window, so a backend that is merely busy and still answering other callers does not trip on these.

`stream_idle_timeout` means the upstream produced tokens and then stopped, with the gap between chunks reaching the client exceeding `StreamIdleTimeoutSeconds`. The backend demonstrably produced output, so this stays inconclusive and is *not* counted against the breaker.

`client_write_timeout` means the client held the connection open and stopped reading, so a single write to it exceeded `DownstreamWriteTimeoutSeconds` (default 120). This is the application's own bound, and it exists because backpressure from a stalled consumer reaches all the way to the upstream read: without it the client, not the backend, holds the upstream connection, the per-model bulkhead slot and the budget reservation for as long as it cares to. It says nothing about the backend and is never counted against the breaker, but unlike a clean `client_canceled` it *is* recorded in the Errors tab — a consumer that stalls mid-response is how one caller starves a model's concurrency.

Two response-side writes sit outside that per-write bound, and deliberately so. `Response.StartAsync`, which commits a streaming response's headers, and the small gateway error body the router writes under `!Response.HasStarted` both write well under Kestrel's response buffer threshold (`MaxResponseBufferSize`, 64 KB by default and not changed here) into an *empty* buffer. An ASP.NET Core write completes once the bytes are in that buffer and is deferred only once the buffer already holds more unsent bytes than the threshold, so neither can be stranded by a consumer that stops reading: `StartAsync` runs before the body phase, and nothing can be in the buffer while the response has not started, because the first byte to reach it is what starts the response. `KestrelResponseBackpressureTests` pins all of this against a real Kestrel host with the response data rate disabled, including a control proving backpressure does engage for a larger write. A disconnect ends `StartAsync` promptly because it is passed the client's own abort token.

`client_canceled` on a model a **paid provider** serves does not stop the upstream request. The provider bills a request it accepted whether or not the answer is read, so the gateway stops writing to the departed client and reads the upstream response to its end, within the same header and idle deadlines, to record its real usage. The request keeps its concurrency slot and reservations until then, which is also what stops a client that cancels and retries from running up parallel billed requests. A self-hosted backend is cancelled with the client as before.

Kestrel's `MinResponseDataRate` (240 B/s after a 5 s grace, by default) usually aborts such a connection first, and that abort arrives as `client_canceled`. It is a transport-level guard on a different measure — average throughput rather than per-write latency — and it is the host's to configure or remove. Gateway correctness does not depend on it: `DownstreamWriteTimeoutSeconds` bounds the write whether or not the host enforces any rate, so relaxing Kestrel's rate for long-lived SSE clients (a common change) does not reintroduce an unbounded write. There is deliberately no "off" value for it.

The error record says which deadline ran out without needing the outcome name: `responseBytesForwarded` is 0 for a first-byte failure and non-zero for a mid-stream stall, and `timeToFirstTokenMs` is null whenever no byte ever reached the client. Those, plus `streaming` and `upstreamBodySnippet`, are columns in the CSV export.

`request_incomplete` is a request-body failure, recorded before routing, so it carries no model. Its message includes how many bytes arrived against how many the client declared, and over how long: "Unexpected end of request content" with a shortfall is a client (or intermediate proxy) that closed early; "data arriving too slowly" is Kestrel's minimum body data rate, `Gateway:Resilience:MinRequestBodyBytesPerSecond` after `MinRequestBodyDataRateGraceSeconds` (defaults 240 B/s and 5 s, the framework's), which a client that pauses mid-upload trips even when its throughput while sending is fine. Set the rate to 0 to disable the check.

`gateway_key_open_streams` is the number of streaming responses a caller has open at the moment of the scrape. `gateway_key_open_streams_peak` is the most that caller has had open at once since the gateway started; it is updated on every stream start, so it also holds a burst that began and ended between two scrapes. Both follow the [caller labels](#caller-labels) and their bound, and a caller that has streamed once keeps its series at zero afterwards. Together they are what a per-key stream cap is set from: a cap below a key's normal peak refuses traffic that is admitted today.

```promql
# Highest sampled count per key over a day, beside the exact peak since the last restart.
max by (tenant, key) (max_over_time(gateway_key_open_streams[1d]))
max by (tenant, key) (gateway_key_open_streams_peak)
```

The peak resets with the process, so read it only after the gateway has been up through a normal busy period. The count is of streams the gateway is forwarding, whether or not a stream cap applies to them.

### Policy and resilience

| Metric | Type | Labels |
|--------|------|--------|
| `gateway_rate_limit_rejections_total` | Counter | `reason` |
| `gateway_rate_limit_decisions_total` | Counter | `tenant`, `key`, `model`, `scope`, `control` (`rate`/`tokens`/`concurrency`), `outcome` (`admitted`/`refused`) |
| `gateway_quota_rejections_total` | Counter | — |
| `gateway_backend_health` | ObservableGauge | `model`, `backend` (one series per backend; `default` for a model with one url) |
| `gateway_models_configured` | ObservableGauge | — (serving routes; 0 when nothing is configured) |
| `gateway_circuit_breaker_state` | ObservableGauge | `model`, `backend` (0=closed, 1=half_open, 2=open) |
| `gateway_circuit_breaker_transitions_total` | Counter | `model`, `to_state` |
| `gateway_bulkhead_rejections_total` | Counter | `model` |
| `gateway_bulkhead_inflight` | UpDownCounter | `model` |
| `gateway_bulkhead_queued` | UpDownCounter | `model` |
| `gateway_bulkhead_queue_wait_seconds` | Histogram | `model` |
| `gateway_rate_limit_utilization_ratio` | ObservableGauge | `limit_id` |
| `gateway_process_start_time_seconds` | ObservableGauge | — |
| `gateway_build_info` | ObservableGauge | `version` (always 1) |
| `gateway_config_version` | ObservableGauge | `section` (`general`) |

`gateway_rate_limit_decisions_total` counts every decision of the inference limiter against the caller it was made for. A request that passes the rate stage is one `admitted`; a refusal is one `refused` with the `scope` that refused (`global`, `tenant`, `api_key`, `model`, `tenant_model`, `api_key_model`). An admission has `scope="none"`. A tokens-per-minute limit refuses with `control="tokens"`, once, in place of the admission. A stream cap is checked after the rate stage, so a streaming request it refuses is counted twice: `admitted` with `control="rate"`, then `refused` with `control="concurrency"`. The two outcomes therefore sum to decisions, not to requests. A caller's refusal ratio:

```promql
sum by (tenant, key) (rate(gateway_rate_limit_decisions_total{outcome="refused"}[5m]))
  / sum by (tenant, key) (rate(gateway_rate_limit_decisions_total[5m]))
```

`model` is `unknown` on a decision made before the request body is parsed. Tenant, key and global limits are decided first and gate the parse, so on a gateway with no model-scoped rule every decision except a stream-cap refusal has `model="unknown"`. Use the request series for traffic by model.

`gateway_rate_limit_utilization_ratio` is the tokens a limit kept per minute over the rate it enforces, averaged over the last 5 complete minutes. `limit_id` is the id the usage report uses: `model:<id>`, `tenant:<id>`, `api_key:<id>`, `tenant_model:<a>|<b>`, `api_key_model:<a>|<b>` or `global:*`. Only limits that drain one bucket are exported. The default tier and the plans are not, because each caller of a tier has a bucket of its own and their sum is not a share of one limit. It comes from the in-memory usage tracker, so it holds at most `RateLimiting:UsageReportMaxKeys` limits and starts empty after a restart. `GatewayModelNearCeiling` reads the `model:` ones.

`gateway_bulkhead_queue_wait_seconds` is how long a request waited for a forwarding slot, recorded only for requests that had to queue, whether or not they got one. It rises before `gateway_bulkhead_rejections_total` does.

`gateway_process_start_time_seconds` changes when the process restarts, and `gateway_config_version` rises on every stored configuration change (rate limits, quotas, CORS, routes). `GatewayRestarted` and `GatewayConfigChanged` report them. A circuit breaker opens when its window holds enough failures from at least `Gateway:Resilience:CircuitBreakerMinFailingCallers` callers (default 2), or from the only caller a model had in that window.

`gateway_rate_limit_rejections_total` is unchanged and is still what `GatewayRateLimitRefusing` reads. It also counts the limiters with no caller to name: the control plane (`rate_limit:control_plane`), failed credentials (`auth_failure`) and the anonymous admission guard.

### Usage and billing pipeline

| Metric | Type | Labels |
|--------|------|--------|
| `gateway_tokens_total` | Counter | `model`, `direction` (`input`/`output`/`total`), `tenant`, `key` |
| `gateway_usage_parse_failures_total` | Counter | `model` |
| `gateway_usage_unsplit_total` | Counter | `model` |
| `gateway_usage_estimated_total` | Counter | `model` |
| `gateway_usage_writer_queue_depth` | UpDownCounter | — |
| `gateway_usage_writer_dropped_total` | Counter | — |
| `gateway_billing_reconciliation_discrepancies` | ObservableGauge | — |
| `gateway_billing_reconciliation_cost_drift` | ObservableGauge | — |
| `gateway_billing_reconciliation_runs_total` | Counter | — |
| `gateway_billed_cost_dollars_total` | Counter | `tenant`, `model`, `cost_center` |
| `gateway_billing_cost_dollars` | ObservableGauge | `window` (`today`/`mtd`) |
| `gateway_unpriced_models` | ObservableGauge | — |
| `gateway_anonymous_request_share` | ObservableGauge | — |
| `gateway_budget_spend_ratio` | ObservableGauge | `tenant`, `budget`, `hard_stop` (`true`/`false`) |
| `gateway_quota_used_ratio` | ObservableGauge | `tenant`, `period` |
| `gateway_tenant_cost_month_to_date_dollars` | ObservableGauge | `tenant` |
| `gateway_api_key_cost_dollars` | ObservableGauge | `tenant`, `key_label`, `assignee`, `key_id` |
| `gateway_api_keys` | ObservableGauge | `state` (`active`/`expiring`/`idle`) |

`gateway_billed_cost_dollars_total` increments when a priced billing event is newly inserted. `tenant` is the tenant slug, or `anonymous` for keyless traffic. It is not a tenant id, and it is never an API key. Sum it across replicas. The gauges are a copy of the admin Overview snapshot (the same numbers as `GET /admin/api/overview/finops` and `/tenants`), refreshed on the overview interval. Each replica exports the same snapshot, so read them with `max`, not `sum`. They are absent when the gateway has no database.

`gateway_api_key_cost_dollars` is the top 25 keys by month-to-date cost. The label is the key's label and assignee plus its id. The secret and the key prefix are not labels. The long tail stays on `GET /admin/api/usage/keys`.

`gateway_usage_unsplit_total` counts responses whose upstream reported only a combined token total — their cost is approximated at the dearer rate, so a persistently non-zero value for one model means that upstream's usage reporting needs checking. `gateway_usage_estimated_total` counts responses billed from a streamed-frame estimate rather than authoritative usage; a rise concentrated on one tenant can indicate deliberate disconnect-before-completion.

ASP.NET Core and Kestrel runtime metrics are exported alongside these by the OTel instrumentation — do not duplicate them with custom RED series.

### .NET runtime

Exported by `OpenTelemetry.Instrumentation.Runtime` (see `GatewayOpenTelemetryExtensions`). Names follow the current OTel semantic conventions (`dotnet_*`), **not** the legacy `process_runtime_dotnet_*` ones — dashboards or alerts copied from older examples will silently match nothing.

| Metric | Type | Labels | Read it for |
|--------|------|--------|-------------|
| `dotnet_process_memory_working_set_bytes` | Gauge | — | Resident memory, against the container limit |
| `dotnet_gc_heap_total_allocated_bytes_total` | Counter | — | Allocation rate; divide by request rate to get bytes allocated per request |
| `dotnet_gc_last_collection_heap_size_bytes` | Gauge | `gc_heap_generation` (`gen0`/`gen1`/`gen2`/`loh`/`poh`) | Where memory actually sits |
| `dotnet_gc_last_collection_heap_fragmentation_size_bytes` | Gauge | `gc_heap_generation` | LOH fragmentation from large short-lived buffers |
| `dotnet_gc_last_collection_memory_committed_size_bytes` | Gauge | — | Committed vs resident divergence |
| `dotnet_gc_collections_total` | Counter | `gc_heap_generation` | Gen2 rate — the expensive collections |
| `dotnet_gc_pause_time_seconds_total` | Counter | — | The link between memory pressure and tail latency |
| `dotnet_thread_pool_queue_length_total`, `dotnet_thread_pool_thread_count_total` | Counter | — | Saturation before it becomes a stall |
| `dotnet_monitor_lock_contentions_total` | Counter | — | Lock contention under concurrency |

**Why this is not optional here.** The gateway buffers, scans and forwards whole request bodies, so heap pressure — not request rate — is what decides whether the process stays inside its memory limit. None of the RED series above move when that goes wrong; the first visible symptom is an OOMKill with no preceding signal.

Two of these carry most of the weight for long-context traffic:

- **`gc_heap_generation="loh"`** — every buffer above 85 KB lands on the Large Object Heap, which is the regime a multi-megabyte body operates in. Total heap size alone hides it.
- **`dotnet_gc_heap_total_allocated_bytes_total`** divided by request rate gives bytes allocated per request. Compare that against mean request body size: the ratio should stay near flat as bodies grow. A ratio that scales with body size means something on the request path is copying it.

`RuntimeMetricsIntegrationTests` pins these names, so an instrumentation removal or a package rename fails the build rather than blanking a dashboard.

## Dashboards

Docker Compose auto-provisions dashboards under the Grafana folder **33pol**.

The gateway also serves Grafana at `/admin/grafana/` and Prometheus at `/admin/prometheus/` for
Operator keys, linked from the admin console's **Monitoring** group, so neither needs a port of its
own on a remote host ([admin-ui.md](admin-ui.md#monitoring-panels-grafana-prometheus)). Through the
gateway a dashboard is at `http://<gateway>/admin/grafana/d/33pol-gateway/33pol-gateway`.

On Grafana's published port the pages are under the same prefix
(`http://localhost:3000/admin/grafana/d/…`). The URLs in the table below redirect to
`GRAFANA_ROOT_URL`, which is the gateway's address; Grafana's API and health check did not move.

| Dashboard | URL | Source |
|-----------|-----|--------|
| **33pol Gateway** (SRE / RED) | http://localhost:3000/d/33pol-gateway/33pol-gateway | [33pol-gateway.json](../deploy/grafana/dashboards/33pol-gateway.json) |
| **33pol Gateway — Traffic & tokens** | http://localhost:3000/d/33pol-gateway-traffic/33pol-gateway-traffic | [33pol-gateway-traffic.json](../deploy/grafana/dashboards/33pol-gateway-traffic.json) |
| **33pol Models** | http://localhost:3000/d/33pol-models/33pol-models | [33pol-models.json](../deploy/grafana/dashboards/33pol-models.json) |
| **33pol Platform** | http://localhost:3000/d/33pol-platform/33pol-platform | [33pol-platform.json](../deploy/grafana/dashboards/33pol-platform.json) |
| **33pol Cost, tenants & keys** | http://localhost:3000/d/33pol-finops/33pol-finops | [33pol-finops.json](../deploy/grafana/dashboards/33pol-finops.json) |
| **33pol Tenants** | http://localhost:3000/d/33pol-tenants/33pol-tenants | [33pol-tenants.json](../deploy/grafana/dashboards/33pol-tenants.json) |
| **33pol Capacity** | http://localhost:3000/d/33pol-capacity/33pol-capacity | [33pol-capacity.json](../deploy/grafana/dashboards/33pol-capacity.json) |
| **33pol Logs** (search, see [Logs](#logs)) | http://localhost:3000/d/33pol-logs/33pol-logs | [33pol-logs.json](../deploy/grafana/dashboards/33pol-logs.json) |

**Ops dashboard:** overview stats (RPS, error rate, duration p99, TTFT p95, in-flight requests, active streams, share of backends healthy, billing discrepancies), RED including time-to-first-token percentiles, streaming/policy with the timeout split, FinOps/usage writer/reconciliation, backend health and circuit state.

**Traffic dashboard:** inference route rate by `route`/`stream`, forward outcomes by `outcome` plus the same outcomes as a percentage mix, timeouts and cancellations (including the breaker-counting first-byte timeout), resilience policy, bulkhead in-flight versus queue, and token rates.

**Models dashboard:** one row per model (health, breaker, in-flight, queue, error ratio, TTFT p95, duration p99, tokens/s), state timelines, latency heatmaps, and bulkhead queue.

**Platform dashboard:** scrape `up`, models configured, rate-limit partition fill, forced evictions, adaptive factor, backed-off partitions, and the `dotnet_*` process series (working set, large-object heap, bytes allocated per request, gen2, GC pause, thread-pool queue).

**Cost dashboard:** today's and month-to-date spend, unpriced models, anonymous share, spend by tenant and model, budget and quota ratios, and the top API keys. Tenants are the user dimension. Gauges on this board are empty until a database is configured.

**Tenants dashboard:** requests, errors, tokens, refusals by limit and request duration, per tenant and per key, with each key's share of a model and its open streams. Filter by **Tenant**, **Key** and **Model**.

**Capacity dashboard:** uptime, release and configuration version; utilization of each model rule and of every other single-bucket limit; adaptive factor; in-flight and queued requests with queue wait; upstream duration beside the gateway's own overhead; and what the backends answer, by status.

The timeout series are kept apart on purpose: `upstream_timeout` and `upstream_first_byte_timeout` are the ones the circuit breaker counts, so a rise in `stream_idle_timeout` alongside a closed breaker is the expected shape, not a contradiction. Watch TTFT p99 against `Gateway:Resilience:ForwardTimeoutSeconds` — the two panels sit side by side because a TTFT distribution creeping toward the allowance is what precedes `upstream_timeout` outcomes.

Use the **Model** variable to filter; the dashboards link to each other and carry the selection and time range across. Rate windows use `$__rate_interval`, so panels stay correct when zoomed. Token metrics are recorded when upstream `usage` is parsed on the inference path (`IUsageRecorder`).

After changing the JSON or datasource provisioning, restart Grafana: `docker compose restart grafana`.

## Alerts

`GatewayBillingReconciliationDrift` fires when the billing rollups stop matching the ledger behind them; `GatewayBillingReconciliationStalled` fires when the sweep that checks this stops running. Both are documented in [finops.md](finops.md#reconciliation) — the drift alert is the only signal that billing numbers have gone wrong, because every other symptom of it looks like normal operation.

`GatewayBudgetHardStop` fires when a hard-stop budget's spend ratio reaches 1. `GatewayUnpricedModels` fires when a registered model has had no rate card for an hour. Expiring and idle keys stay on the cost dashboard; they are info in the console and are not paged.

`GatewayDown` fires when Prometheus has had no successful scrape of the gateway for 2 minutes, including when it has never had one. It is the only gateway alert that can fire while the gateway is down, because every other rule reads series the gateway exports. `GatewayBackendScrapeDown` fires for a model server listed in `deploy/docker/config/prometheus-targets/` that has not answered for 5 minutes. Both live in `33pol-scrape.yml` and select by the compose stack's job names (`gateway`, `vllm`).

`GatewayTenantThrottled` fires for one tenant when more than 10% of that tenant's rate-limit decisions over 5 minutes were refusals, with at least 20 decisions, held 10 minutes. It reads `gateway_rate_limit_decisions_total`, so it names the tenant, and it carries the tenant slug as a `team` label so an Alertmanager route can send it to that tenant's team; with no such route it goes to the gateway owner. `GatewayRateLimitRefusing` is kept beside it: it judges the gateway as a whole and names the limit, not the caller. While every key sits in one tenant the two fire together. See [the runbook](runbooks/rate-limit-admin.md#tenant-throttled).

`GatewayRetryStorm` fires for one key when more than 80% of its rate-limit decisions over 5 minutes were refusals and it is sending no slower than 5 minutes earlier, held 5 minutes. It carries the tenant slug as `team`, like `GatewayTenantThrottled`. `GatewayNoisyNeighbour` fires when one key sends more than half of a model's requests while a tenant other than its own is being refused; it stays with the gateway owner. `GatewayModelNearCeiling` fires when a `model` rule has run above 85% of its rate for 15 minutes, with `team: capacity` for a route to whoever owns the backends. See [the runbook](runbooks/rate-limit-admin.md#retry-storm).

`GatewayKeyRequestSpike` fires for one key that has averaged at least 120 requests a minute over 5 minutes and at least twice its rate over the hour before, held 2 minutes; `GatewayKeyTokenSpike` is the same in tokens, with a floor of 4 million a minute. They need nobody to be refused, so they name the key behind a burst that fills a model while every limit holds. Both list the key's models and stay with the gateway owner. See [the runbook](runbooks/rate-limit-admin.md#key-spike).

`GatewayModelAvailabilityFastBurn` (critical) and `GatewayModelAvailabilitySlowBurn` (warning) judge each model against an objective of 99.9% of requests not ending in a gateway or upstream failure. The fast one needs 14.4 times the allowed failure share over both the last hour and the last 5 minutes; the slow one needs 6 times over 6 hours and 30 minutes. Each also needs a number of failures, 10 in the hour or 20 in the 6 hours, so a few timeouts on a quiet model are not an outage, and stays firing 15 (or 30) minutes after the short window clears, so a model failing on and off is one alert. A firing fast burn silences `GatewayTimeToFirstTokenHigh` for the same model in Alertmanager, and a model server that cannot be scraped silences `GatewayProbeFailing` for its model. A 4xx the backend returned, a budget refusal and a client that hung up are not failures here. `GatewayTimeToFirstTokenHigh` fires when a model's p95 time to first token has been more than 50% and more than 2 seconds above its own p95 over the last 7 days for 15 minutes, and stays firing for 30 minutes after it drops back, so a model hovering at the line is one alert. `GatewayHighErrorRate` counts every error, the caller's own included, and its description lists the three most frequent model and error-code pairs.

`GatewayHighErrorRate` is the same failure codes judged for the gateway as a whole: more than 5% of all inference requests over 5 minutes, held 5 minutes, which a failure across several models reaches long before any one model's hour does. An error that is the caller's own (`insufficient_scope`, `upstream_4xx`, `model_stopped`, a budget refusal) does not count.

`GatewayRestarted` and `GatewayConfigChanged` are `severity: info`: they are what to look for first when another alert fires. `GatewayCircuitBreakerOpen` now lists the callers whose requests failed, by share.

`GatewayProbeFailing`, `GatewayProbeCannotReachGateway` and `GatewayProbeStale` live in `33pol-probe.yml` and read the [synthetic probe](#synthetic-probe). With no probe scraped they cannot fire.

`GatewayProviderCreditLow`, `GatewayProviderCreditExhausted`, `GatewayProviderKeyRejected`, `GatewayProviderSpendSpike`, `GatewayProviderTenantNearCap`, `GatewayProviderSpendDrift` and `GatewayProviderBalanceUnknown` live in `33pol-providers.yml` and read the paid-provider series: `gateway_provider_credit_remaining{provider,currency}`, `gateway_provider_spend_difference_usd{provider}`, `gateway_provider_spend_drifting{provider}`, `gateway_provider_credit_low_threshold{provider}`, `gateway_provider_credit_last_read_timestamp_seconds{provider}`, `gateway_provider_tenant_cap_used_ratio{provider,tenant}`, `gateway_provider_spend_dollars_total{provider}`, `gateway_provider_requests_total{provider}`, `gateway_provider_account_refusals_total{provider,upstream_status}`, `gateway_provider_spend_cap_rejections_total{provider,scope,tenant,model}` and `gateway_standby_served_total{model,provider}`. The request, error, duration, token and billed-cost series carry a `provider` label: the provider that served the request, which for one carried by a standby is not the model's own. See [the providers runbook](runbooks/providers.md).

Every rule states what is wrong in `summary`, the figures in `description`, and where to read on in `runbook`, a path in this repository; a receiver decides how to show them.

A rule that fires notifies nobody by itself. The compose observability profile runs Alertmanager beside Prometheus, with one receiver that needs a webhook URL before it delivers anything: see [deploy/docker/README.md](../deploy/docker/README.md#alert-delivery), which also covers the Telegram receiver and its message layout, how often each severity repeats, and which alerts hold others back. The Helm chart ships a ServiceMonitor only; routing is the cluster Alertmanager's.

Validate rules:

```bash
promtool check rules deploy/prometheus/alerts/33pol.yml deploy/prometheus/alerts/33pol-scrape.yml deploy/prometheus/alerts/33pol-probe.yml deploy/prometheus/alerts/33pol-providers.yml
promtool test rules deploy/prometheus/alerts/tests/*_test.yml
```

### In-app Attention list

The admin Overview evaluates the same conditions in-process and lists them under **Attention**, so the console is useful without a monitoring stack (not instead of one). Thresholds live under `Gateway:Overview:Attention` and default to the rule values below.

| Prometheus rule | Attention code | Severity | Default |
|---|---|---|---|
| `GatewayHighErrorRate` | `error_rate_high` | warning | error rate > 5 % over 5 m, ≥ 20 requests, for 5 m. The rule counts gateway and upstream failures only; the Attention item counts every error, the caller's own included |
| `GatewayNoHealthyBackends` | `no_healthy_backends` | critical | every registered model unhealthy, for 2 m |
| — | `backend_unhealthy` | warning | per model, for 2 m |
| `GatewayCircuitBreakerOpen` | `circuit_open` | warning | per model, for 5 m |
| — | `bulkhead_saturated` | warning | in-flight at the ceiling with a queue, for 1 m |
| `GatewayUsageParseFailures` | `usage_parse_failures` | warning | > 0.1/s over 5 m |
| `GatewayUsageWriterQueueHigh` | `usage_writer_backlog` | warning | queue depth > 5000, for 5 m |
| `GatewayUsageWriterDroppedEvents` | `usage_events_dropped` | critical | any drop in the last 5 m |
| `GatewayBillingReconciliationDrift` | `reconciliation_discrepancies` | warning | > 0 buckets, for 15 m |
| `GatewayBillingReconciliationStalled` | `reconciliation_stalled` | warning | last sweep older than 3 h |
| — | `budget_near_limit` / `budget_exceeded` / `budget_hard_stop` | warning / warning / critical | budget warning ratio, exhausted, exhausted with hard stop |
| — | `quota_near_limit` / `quota_exceeded` | info / warning | monthly token quota at the soft ratio / exhausted |
| — | `unpriced_models` | info | registered models with no rate card |
| — | `secrets_undecryptable` | critical | stored upstream credentials that no longer decrypt and that a registered model points at |
| — | `backup_stale` / `backup_failed` | info / warning | no verified backup in 7 d / last attempt failed |
| — | `key_expiring` / `key_idle` | info | keys expiring within 7 d / unused for 30 d |
| `GatewayRateLimitRefusing` | `rate_limit_refusing` | warning | ≥ 10 % of rate-limit decisions refused over 5 m, ≥ 20 decisions, for 5 m |
| `GatewayTenantThrottled` | — | warning | > 10 % of one tenant's rate-limit decisions refused over 5 m, ≥ 20 decisions, for 10 m |
| `GatewayRetryStorm` | — | warning | > 80 % of one key's rate-limit decisions refused over 5 m, ≥ 20 decisions, not slowing down, for 5 m |
| `GatewayNoisyNeighbour` | — | warning | one key > 50 % of a model's requests while another tenant is refused, for 5 m |
| `GatewayKeyRequestSpike` / `GatewayKeyTokenSpike` | — | warning | one key ≥ 120 requests / ≥ 4 M tokens a minute over 5 m and ≥ 2× its rate over the hour before, for 2 m |
| `GatewayModelNearCeiling` | — | warning | a `model` rule above 85 % of its rate, for 15 m |
| `GatewayModelAvailabilityFastBurn` / `SlowBurn` | — | critical / warning | failure share above 1.44 % over 1 h and 5 m, ≥ 10 failures / above 0.6 % over 6 h and 30 m, ≥ 20 failures |
| `GatewayTimeToFirstTokenHigh` | — | warning | p95 over 15 m more than 50 % and 2 s above the model's 7-day p95, ≥ 20 streams, for 15 m |
| `GatewayRestarted` / `GatewayConfigChanged` | — | info | process start time / configuration version changed |
| `GatewayRateLimitPartitionsNearCeiling` | `rate_limit_partitions_near_ceiling` | warning | fuller partition table / ceiling (floored at 1) > 0.8, for 10 m — the rule's own expression |
| — | `rate_limit_tracker_saturated` | info | the usage tracker dropped at least one decision (a dimension was full); while it lasts |
| — | `rate_limit_adaptive_shedding` | info | adaptive load shedding holding at least one model below its configured rate; while it lasts |
| — | `rate_limit_not_enforced` | info | rules configured (and switched on) but the rate-limit master switch is off, for 60 s; not judged while a config reload is in progress |

The rate-limit items are read from the Overview's rate-limit section (`GET /admin/api/overview/rate-limits`), which is rebuilt every `Gateway:Overview:SlowSectionTtlSeconds` (15 s) even with no console open, so they can lag by up to that. The section's counters come from the in-memory usage tracker. It is process-local, keeps about 3 hours of per-minute counts, restarts with the gateway and is not shared between replicas, so these items describe this instance only. Prometheus remains the durable record. `rate_limit_partitions_near_ceiling` uses the same expression as `GatewayRateLimitPartitionsNearCeiling` (fuller table over the ceiling floored at 1), the same strict `> 0.8`, and the same 10-minute hold. The scope differs: the Prometheus rule takes the `max` across every scraped replica, while the in-app rule sees only the instance serving the console. On a single instance the two agree. On several, Prometheus fires if any replica is near its ceiling, and each console reports its own instance. Its defaults (`RateLimitPartitionsNearCeilingRatio`, `RateLimitPartitionsNearCeilingForSeconds`) are held to the YAML rule by a test, so a change to one without the other fails the build. `GatewayRateLimitRefusing` judges the same share, minimum and hold as `rate_limit_refusing` (a test holds the numbers together) and raises one alert per refusing limit kind, labelled with the `reason` that refused. It is computed from the exported counters, so on several replicas it describes the gateway as a whole. The other rate-limit alerts (`GatewayRateLimitsNotEnforced` on forced evictions, `GatewayCredentialGuessing`, `GatewayControlPlaneThrottled`) have no in-app counterpart yet. Despite the similar names, `rate_limit_not_enforced` and `GatewayRateLimitsNotEnforced` are different conditions and neither implies the other. `rate_limit_not_enforced` (info) means an operator switched the master switch off while rules are configured. `GatewayRateLimitsNotEnforced` (critical) means forced partition evictions are happening while the switch is on, so evicted callers go unlimited. The forced-eviction condition has no in-app counterpart; `rate_limit_partitions_near_ceiling` is its early warning.

## Logs

The compose observability profile keeps container output in Loki and shows it in Grafana on the
**33pol Logs** dashboard ([33pol-logs.json](../deploy/grafana/dashboards/33pol-logs.json)), at
`/admin/grafana/d/33pol-logs` through the gateway. The admin console links to it as **Logs** in the
rail's **Monitoring** group.

| Control | What it does |
|---------|--------------|
| **Service** | The compose service that wrote the line. Starts on `gateway`. |
| **Level** | `info`, `warn`, `error` and so on. **All** includes lines with no level. |
| **Search** | Text to find, matched as typed and ignoring case. Paste an `X-Request-Id` to follow one request. Empty shows everything. |

The list shows the newest 1000 lines in the selected time range, so narrow the range or the filters
to reach older ones. Dragging across the bar chart zooms to that time. For anything the dashboard
does not cover, Grafana's **Explore** with the **Loki** datasource takes LogQL directly, for example
`{service="gateway", level="error"} |= "upstream_timeout"`.

How it is wired:

- **Alloy** ([config.alloy](../deploy/alloy/config.alloy)) reads the containers of the `33pol`
  compose project through the Docker API. The gateway itself is unchanged: it still writes Serilog's
  console format to stdout, and `docker logs` still works.
- A stack trace is stored with the line that reported it, as one entry.
- Lines carry three labels: `service`, `container` and `level`. Request ids, tenants and models are
  not labels. They are in the text and found with **Search**. Keep it that way: every distinct label
  value is a separate stream in Loki, and a label per request would make the store unusable.
- **Loki** ([config.yml](../deploy/loki/config.yml)) is one process storing on the `loki-data`
  volume, with no published port.

Logs and metrics are both kept for `MONITORING_RETENTION` (60 days by default) and deleted by Loki
and Prometheus themselves. See
[deploy/docker/README.md](../deploy/docker/README.md#logs-retention-and-housekeeping) for every
store and its limit.

If the shipper or Loki is down, lines are not lost as long as Docker still holds them (5 files of
50 MB per container by default): Alloy remembers how far it read and resumes from there. Loki
refuses lines older than a week.

### Log history through the gateway

`GET /admin/api/logs/history` searches Loki for the admin console (Operator keys only: the lines
are every tenant's traffic). Loki stays unpublished; the gateway reaches it at
`Gateway:Panels:LokiUrl` (compose `GATEWAY_PANELS_LOKI_URL`, default `http://loki:3100` in compose,
unset elsewhere). Unset, the route answers `404` with `code: logs_history_not_configured`, and
`GET /admin/api/panels` reports `logsHistory.configured: false`.

The console sends filters, never LogQL. The gateway turns them into one query:

| Parameter | Becomes | Default |
|-----------|---------|---------|
| `from`, `to` | The range, ISO 8601 or Unix milliseconds | the last hour |
| `service` | `{service="…"}`; `*` for every service | `gateway` |
| `level` | `level="…"`, or `level=~"a\|b"` for a comma list | every level |
| `tenant`, `key`, `model` | `\|= "inference_request" \|= "tenant=\"…\""` and so on, matching the request line | |
| `requestId` | `\|= "…"`: every line with that id, not only the request line | |
| `search` | `\|= "…"`, case-sensitive | |
| `limit` | Lines returned, newest first | 100, at most 1000 |

For example `tenant=easy&level=warn` runs
`{service="gateway", level="warn"} |= "inference_request" |= "tenant=\"easy\""`. Values are written
inside LogQL string literals with quotes, backslashes and control characters escaped; `service` and
`level` must be plain names. Text filters are at most 200 characters.

Limits: the range may not span more than `Gateway:Panels:LokiRetention` (compose passes
`MONITORING_RETENTION`, 60 days), and Loki gets `Gateway:Panels:LokiTimeoutSeconds` (15) to answer.
A line longer than 16 KB is cut and marked `textTruncated`.

The answer has `lines` (each with `time`, `level`, `service`, `container`, `text`, and `request`
holding the parsed fields of an `inference_request` line, or null), the `logql` it ran, the range,
`truncated` (true when the limit was reached, so older lines may exist) and `exploreUrl`, the same
query in Grafana Explore under `/admin/grafana/` when Grafana is configured
(`Gateway:Panels:LokiDatasourceUid`, default `loki`). Loki refusing or failing the query is `502`
(`loki_error`, with Loki's reason, or `loki_unreachable`); no answer in time is `504` (`loki_timeout`).

### One line per request

Every inference request writes one line when it ends, whoever answered it: the rate limiter, the router, the model server or authentication.

```text
[14:03:22 INF] inference_request request_id=req_5b1c… tenant="easy" key="easy-prod-1" model="qwen3" stream=True status=200 outcome=success limit_decision=admitted limit_scope=none upstream_status=200 duration_ms=1840 client=10.233.73.174 forwarded_for="none" user_agent="AsyncOpenAI/Python 1.99.0"
```

| Field | Value |
|-------|-------|
| `request_id` | The id the gateway minted, also in `X-Request-Id` unless the client sent its own. |
| `tenant`, `key` | The tenant slug and the key's label, as on the metrics. Never the secret. `anonymous` and `(none)` for keyless traffic. Quoted, like `model`, because a key label may hold spaces. |
| `model` | The canonical model id; the name the client sent when the registry does not know it; `unknown` when the body was not parsed. |
| `status` | The status the client got. |
| `outcome` | `success`, a forward outcome (`upstream_5xx`, `upstream_timeout`, `circuit_open`, …), or the gateway's error code (`rate_limit_exceeded`, `invalid_api_key`, …). |
| `limit_decision`, `limit_scope` | `admitted` or `refused`, and the scope that refused (`tenant`, `api_key`, `model`, …). `none` when rate limiting is off or the request did not reach it. |
| `upstream_status` | What the model server answered; `none` when it never did. |
| `duration_ms` | Whole request, as the client saw it. |
| `client` | The address the request came from: the connection's peer, or the forwarded address when `Gateway:ForwardedHeaders` trusts the proxy in front. Behind a NAT or an egress proxy this is that hop, not the pod. `unknown` when there is none. |
| `forwarded_for`, `user_agent` | The `X-Forwarded-For` and `User-Agent` headers as they reached the gateway, quoted, with quotes and control characters replaced and cut to 120 and 160 characters. `X-Forwarded-For` is read before `Gateway:ForwardedHeaders` consumes it, so it is the chain as sent, never the edge proxy itself. `none` when absent. With `client`, they tell apart two programs that share one key. |

In Grafana, `{service="gateway"} |= "inference_request" |= "tenant=\"easy\""` finds one tenant's requests, and a request id finds one request with every other line it produced. To send these lines to Splunk, copy [splunk.alloy.example](../deploy/alloy/splunk.alloy.example): see [deploy/docker/README.md](../deploy/docker/README.md#request-lines-to-splunk).

The admin console's **Logs** tab is a different thing: an in-memory tail of warnings and errors
from the running process, emptied by a restart.

## Traces

Tracing is off until `Gateway:Tracing:OtlpEndpoint` is set. With it set, each `/v1` request is one server span with one client span under it for the forward to the model server, exported over OTLP.

| Setting | Default | |
|---------|---------|---|
| `Gateway:Tracing:OtlpEndpoint` | empty | For example `http://tempo:4318`. Empty records nothing. Compose: `GATEWAY_TRACING_OTLP_ENDPOINT`. |
| `Gateway:Tracing:OtlpProtocol` | `http/protobuf` | Spans are posted to `/v1/traces` on the endpoint when it names no path. `grpc` needs HTTP/2, which the compose stack switches off for the gateway process. |
| `Gateway:Tracing:SampleRatio` | `1` | Share of requests traced when the caller sent no `traceparent`. Compose: `GATEWAY_TRACING_SAMPLE_RATIO`. |
| `Gateway:Tracing:ServiceName` | `33pol-gateway` | The `service.name` on the spans. |

A request that carries a W3C `traceparent` header joins the caller's trace and follows the caller's sampling decision. The gateway writes its own `traceparent` on the forwarded request, so a model server that reads the header continues the same trace. The server span carries `gateway.request_id`, `gateway.tenant`, `gateway.key`, `gateway.model`, `gateway.outcome`, `gateway.limit_decision`, `gateway.limit_scope`, `client.address` and `user_agent.original`. The admin API, `/metrics`, the health endpoints and the gateway's own health probes are not traced.

The compose `tracing` profile runs Tempo to keep the traces, and Grafana has it as the **Tempo** datasource: open **Explore**, pick Tempo and search by service or paste a trace id. See [deploy/docker/README.md](../deploy/docker/README.md#request-traces). For a collector of your own there is a sample config in [deploy/otel-collector/config.yaml](../deploy/otel-collector/config.yaml).

## Synthetic probe

[scripts/gateway-probe.py](../scripts/gateway-probe.py) sends each model one real request a minute through the gateway and reports whether it worked. A chat model gets a request with a `strict: true` tool, because that is what agents send and what a health check does not: a backend answered 500 to every such request for five days behind a green health probe. Embedding and rerank models get a request of their own kind.

| Series | Labels | |
|--------|--------|---|
| `gateway_probe_success` | `model`, `kind`, `origin` | 1 when the last request was answered correctly. A 429 on the probe's own key leaves it at 1. |
| `gateway_probe_rate_limited` | `model`, `kind`, `origin` | 1 when the last request was refused with 429. |
| `gateway_probe_http_status` | `model`, `kind`, `origin` | Status of the last request; 0 when there was no answer. |
| `gateway_probe_duration_seconds` | `model`, `kind`, `origin` | Time the last request took. |
| `gateway_probe_listed` | `model`, `kind`, `origin` | 1 when `GET /v1/models` listed the model. 0 for a model named in `PROBE_MODELS` that the listing leaves out (stopped, removed, or not granted to the probe's key): it is skipped, sent nothing, and has no success, status or duration series, so a stopped model does not page. |
| `gateway_probe_models_listed` | `origin` | 1 when the last round could read `GET /v1/models`. |
| `gateway_probe_last_round_timestamp_seconds` | `origin` | When the last round finished. |

Run one copy beside the gateway (the compose `probe` profile) to watch the models, and one on another host against the public address, to learn that the gateway cannot be reached at all. The second copy can post to a webhook by itself, for when the Prometheus that would alert is on the host that is down. See [deploy/docker/README.md](../deploy/docker/README.md#synthetic-probe).

## Admin APIs

| Endpoint | Purpose |
|----------|---------|
| `GET /admin/api/summary` | Operational snapshot |
| `GET /admin/api/backends` | Registry + health |
| `GET /admin/api/overview/rate-limits` | Overview rate-limit section: 1 h / 5 m refusals, refusing limits, refused subjects, tracker/adaptive/store state, schedule (`204` without a usage tracker) |
| `GET /admin/api/requests?limit=` | Recent requests ring buffer |
| `GET /admin/api/logs?limit=&level=&search=` | In-memory diagnostic tail (warning and above) |
| `DELETE /admin/api/logs` | Empty the diagnostic tail (audited) |
| `GET /admin/api/logs/history` | Search Loki's history (Operator; see [Log history through the gateway](#log-history-through-the-gateway)) |
| `GET /admin/api/errors/groups` | Persisted failures grouped by fingerprint, with occurrence counts |
| `GET /admin/api/errors` | Individual occurrences; filter by `fingerprint` or `requestId` |
| `GET /admin/api/errors/{id}` | One occurrence in full, including its stack trace |
| `GET /admin/api/errors/facets` | Filter values present in the window, with counts |
| `GET /admin/api/errors/export?format=json\|csv` | Bulk export of the filtered set |
| `DELETE /admin/api/errors?confirm=true` | Clear records, error counters and the persisted snapshot (audited) |

All require admin API key scope.

**Error tracking** is configured under `Gateway:ErrorTracking` — hot-buffer capacity, tracked
fingerprints, batch-writer size and interval, and retention (`RetentionDays`, `MaxRows`). It
degrades to in-memory-only when no database is configured; the list responses report `persisted:
false` in that case. See `docs/admin-ui.md` for the Logs-versus-Errors split.

## Correlation

- `X-Request-Id` on every response (Phase 3)
- Structured Serilog request logging
- OTel traces when collector is configured

## Runbooks

| Scenario | Document |
|----------|----------|
| High error rate | [runbooks/high-error-rate.md](./runbooks/high-error-rate.md) |
| All backends down | [runbooks/all-backends-down.md](./runbooks/all-backends-down.md) |
| Usage writer backlog / drops | [runbooks/writer-backlog.md](./runbooks/writer-backlog.md) |
| Circuit breaker open, probe failing | [runbooks/high-error-rate.md](./runbooks/high-error-rate.md#circuit-breaker-open) |
| Rate limits: refusals, a throttled tenant, a retry storm, a noisy neighbour, a model near its ceiling | [runbooks/rate-limit-admin.md](./runbooks/rate-limit-admin.md#refusals) |

Prometheus alert annotations reference these paths under `deploy/prometheus/alerts/`.
