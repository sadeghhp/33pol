# FinOps — Quota & Usage (Phase 4–5)

Phase 4 implements **quota gating** on the inference hot path. Phase 5 adds **billing event persistence**, **daily rollups**, and **admin usage APIs**.

## Quota vs rate limit

| Layer | When | Code |
|-------|------|------|
| Rate limit (RPM / concurrency) | Before forward | `rate_limit_exceeded`, `concurrency_limit_exceeded` |
| Quota (monthly tokens) | Before forward (check); after completion (commit) | `quota_exceeded` |

## Implementation (Phase 4)

- **Check:** synchronous `IQuotaService.CheckBeforeForward` in `QuotaMiddleware`
- **Commit:** `IUsageRecorder` queue commits tokens idempotently by `request_id`
- **Storage:** in-memory counters per tenant partition when no database; the embedded SQLite `billing_events` + `daily_usage_rollups` tables when configured

## Usage APIs (Phase 5)

| Endpoint | Purpose |
|----------|---------|
| `GET /admin/api/usage` | Daily rollup report + summary (admin auth) |
| `GET /admin/api/usage/export?dataset=rollups\|events&format=csv\|json` | Download rollups or the raw ledger (events capped at 5,000 rows; `X-Export-Truncated: true` when the cap was hit) |
| `GET /admin/api/usage/forecast?days=7` | Month-end projection |
| `GET /admin/api/usage/events?limit=100&cursor=` | Billing events, newest first, keyset-paged |

**Common query params** (all four routes accept them; the forecast ignores `from`/`to`):

| Param | Meaning |
|---|---|
| `from`, `to` | Inclusive UTC calendar days. Default: the 30 days ending today. `from > to` or a span over 366 days is a `400 {"code":"invalid_range" \| "range_too_long"}`. |
| `costCenter` | Case-insensitive exact match. The sentinel `(none)` selects rows with **no** cost centre. |
| `apiKeyId` | Restrict to one key. The rollup table has no per-key dimension, so the report is then aggregated from `billing_events` into the same daily buckets (`source: "events"` in the response). |
| `includeAnonymous` | Also include rows with no tenant — requests to `publicAccess` models sent without an API key. They are priced and persisted like any other request but belong to no tenant, so they are **excluded by default**. The admin console sends `true` by default (toggle on the page). |

**Report response** adds `currency` (from `Billing:DefaultCurrency`), `source` (`rollups` | `events`), `unpricedModelIds` (models in the report with no current rate card — their spend is recorded as `0`), and `summary.anonymousRequests`.

**Events response** is `{ events, limit, hasMore, nextCursor }`. Pass `nextCursor` back as `cursor` for the next page; the cursor is opaque and tie-safe (rows sharing a timestamp are never repeated or skipped). An unrecognised cursor is a `400 invalid_cursor`.

**Forecast formula:** `projectedMonthlyCost = monthToDateCost + averageDailyCost × daysRemainingInMonth`, where `averageDailyCost` is the mean of the last `days` **complete** UTC days (yesterday backwards; clamped 1–90) and `daysRemainingInMonth` excludes today. Today's partial spend counts toward month-to-date but does not dilute the average. The forecast honours the same `costCenter` / `apiKeyId` / `includeAnonymous` filters as the report, so it is comparable to the numbers beside it. Response: `trailingDays`, `windowStart`, `windowEnd`, `trailingTotalCost`, `averageDailyCost`, `monthToDateCost`, `daysRemainingInMonth`, `projectedMonthlyCost`, `currency`.

## Webhooks

Configure in `appsettings`:

```json
"Billing": {
  "Webhooks": {
    "EndpointUrl": "https://your-receiver.example/hooks/33pol",
    "Secret": "shared-hmac-secret"
  }
}
```

Events include `quota.warning` when period spend crosses a budget's warning threshold, and `usage.daily` once per tenant per UTC day (on rollup update plus a scheduled catch-up at `Billing:DailyWebhookUtcHour` for yesterday). Payloads are signed with `X-33pol-Signature` (HMAC-SHA256 hex of the JSON body). Envelope shape: `{ "type", "timestamp", "data" }`.

## Budget hard stop

Budgets with `HardStopEnabled` block inference when period spend ≥ `AmountLimit` (429 `quota_exceeded`, checked in `QuotaMiddleware` before monthly token quota).

## Usage writer (WP5.2)

- In-memory channel capacity **10,000** events with **`DropOldest`** when saturated (oldest event discarded, newest kept).
- Batched persistence: flush at **100** events or **1 s** (`Billing:UsageWriterBatchSize`, `Billing:UsageWriterFlushIntervalMs`).
- Metrics: `gateway_usage_writer_queue_depth`, `gateway_usage_writer_dropped_total` (see `deploy/prometheus/alerts/33pol-writer.yml`).
- Admin read API: `GET /admin/api/usage/events?from=&to=&limit=&cursor=` for paginated billing event history (tenant comes from the admin key).

## Model pricing (rate cards)

Costs are only produced for models that have a price. Set one per model in the admin UI under
**Routing → Models → (edit a model)**, or via the model admin API:

```http
PATCH /admin/api/models/{id}
{
  "model": { "id": "gpt-4o", "url": "https://openrouter.ai/api" },
  "pricing": { "inputPricePerMillionTokens": 3.00, "outputPricePerMillionTokens": 15.00 }
}
```

- Prices are per **one million tokens**, in `Billing:DefaultCurrency` (USD).
- The model must already be registered — pricing an unknown id returns 404 rather than storing an
  orphan rate card that would never apply. Ids are resolved through the model registry, so aliases
  and differing case both resolve to the canonical model (`model_id` uses `NOCASE` collation).
- `GET /admin/api/models` returns each model's current `pricing` (null when unpriced).
- Omitting `pricing` leaves the existing price unchanged; `"clearPricing": true` removes it.
- Pricing is stored in the `rate_cards` table, not on the model itself, so it never reaches the
  `models.json` fallback registry. It therefore **requires a configured database** — without one the
  endpoint returns 503.
- Deleting a model also deletes its rate card.

**A model with no rate card records zero cost.** Its billing events persist with null costs and roll
up as `0`. The Usage & cost tab flags this: the report's `unpricedModelIds` lists any model in the
range without a current rate card and the page shows a warning with a link to Routing → Models, and
ledger rows with a null cost render as `—` rather than `$0.00`. The gateway also logs a warning once
per unpriced model.

**Caching:** rate cards are cached in-process for `Billing:RateCardCacheTtlSeconds` (default 60),
because budget enforcement prices every request before forwarding it. Admin edits invalidate the
entry immediately in-process; across replicas the TTL bounds staleness. Historical lookups bypass
the cache.

### Peak hours

Some providers charge more at certain hours. DeepSeek bills **twice** its off-peak price Monday to
Friday, **01:00–04:00 and 06:00–10:00 UTC**, except on Chinese public holidays, since
2026-08-16 16:00 UTC. A single price per model is wrong at one of the two times of day, whichever
price it holds.

A model's rate card holds the **off-peak** price. A provider's peak hours are configured under
`Billing:PeakPricing:{provider}`; the gateway ships DeepSeek's in `appsettings.json`:

```json
"PeakPricing": {
  "deepseek": {
    "Multiplier": 2,
    "EffectiveFromUtc": "2026-08-16T16:00:00Z",
    "Days": [ "Monday", "Tuesday", "Wednesday", "Thursday", "Friday" ],
    "WindowsUtc": [ "01:00-04:00", "06:00-10:00" ],
    "HolidayCalendar": "china"
  }
}
```

| Field | Meaning |
|---|---|
| `Multiplier` | Peak price over the rate card. Applies to the input, cached-input and output prices; a per-request price is not multiplied. |
| `EffectiveFromUtc` | Requests before it are priced at the card at every hour, so a reprice of older days does not charge a peak rate that did not exist yet. Optional. |
| `Days` | Days of the week, in UTC, that have peak hours. |
| `WindowsUtc` | `HH:mm-HH:mm` in UTC, start included, end excluded; `24:00` may end one. A window past midnight is written as two. |
| `HolidayCalendar` | A calendar whose days off have no peak hours. `china` is mainland China's public holidays as the State Council arranges them, from the [`lunar-csharp`](https://www.nuget.org/packages/lunar-csharp) package: the holidays and the weekdays joined to them, not the weekend days worked to make up for them. Matched on the request's UTC date; DeepSeek's windows fall inside the same day in Beijing time, so that is also the Chinese date. |
| `ExcludedDates` | More UTC dates with no peak hours, beside the calendar's: a holiday the package does not carry yet. |

- **A new year's holidays arrive with a package update.** The State Council announces each
  year's arrangement late in the year before, and `lunar-csharp` publishes a release carrying it
  (1.6.8 added 2026's). Until then the calendar has no holidays for that year and every weekday is
  priced with its peak hours. Providers › DeepSeek › Models names such a year: a note for next
  year, a warning for this one. Bump `lunar-csharp` in `Directory.Packages.props`, or list the
  dates in `ExcludedDates` (`Billing__PeakPricing__deepseek__ExcludedDates__N` in the environment)
  meanwhile.
- **Make-up working days are off-peak** when they fall on a weekend: DeepSeek's peak days are
  Monday to Friday, and the calendar only removes days from those.
- **The provider that served the request decides**, not the model: a DeepSeek model carried by an
  OpenRouter standby is priced at the card at every hour.
- **When the request started decides.** The ledger records a request when it ends; its start is
  that time less its duration, so a request started at 03:59 and finished at 04:01 is a peak one.
- **Budgets and caps reserve at the peak price** in peak hours, so a hard stop holds then too.
- **Validation:** a provider id that is not a paid provider, a multiplier outside (0, 100], or a
  malformed window stops the gateway at start, since a misspelt schedule would silently price every
  peak hour at the off-peak rate.
- `GET /admin/api/providers` returns each provider's `peakPricing` (null for none), and Providers ›
  the provider › Models states it beside the prices.

### Repricing stored usage

A price change applies to requests from then on. To correct usage already stored at a wrong price,
`POST /admin/api/usage/reprice` (Operator only) prices a model's ledger rows again at its **current**
rate card:

```json
{ "modelId": "deepseek-v4-flash", "from": "2026-10-14", "to": "2026-10-17", "dryRun": true }
```

`from` and `to` are UTC days, both included, at most 366 days apart. **`dryRun` defaults to `true`**:
the answer reports the rows found, how many would change, the token totals (cached prompt tokens
included), the old and new cost by day and by tenant, and writes nothing. With `"dryRun": false`,
in one write transaction it sets each changed row's cost, moves `daily_usage_rollups` by the
difference (so the ledger/rollup reconciliation below stays balanced), and rebuilds the model's
`provider_spend_daily` buckets for those days from the ledger. The monthly caps and budgets drop
their cached spend for every tenant touched, and the write is audited as `usage.reprice`.

Rows are priced from their stored token counts, cached prompt tokens at the card's cached price,
and at the serving provider's peak price for a row that started in its peak hours; the report's
`peakEvents` counts those. A
row whose cost the upstream reported (`costSource: reported`, OpenRouter) is left alone, since that
is the provider's own charge; so is a row with no input/output split.

## Persistence pipeline

1. `IUsageRecorder` enqueues `UsageEvent` after inference.
2. Quota commit runs in-process (in-memory or future PG-backed quota).
3. When `ConnectionStrings:GatewayDb` is set, `BillingUsageBatchPersistenceHandler` batches writes (default 100 events or 1s), then `BillingUsagePersistenceHandler` appends `billing_events` (idempotent by `request_id`), applies **rate-card costs** from `rate_cards`, and upserts `daily_usage_rollups`.

**Idempotency:** `billing_events.request_id` has a unique index. `TryAppendAsync` returns `false` on duplicates (including concurrent inserts caught via unique-constraint violation), and rollup aggregation is skipped so retries or duplicate commits never double-count usage.

Prometheus metrics: `gateway_usage_writer_queue_depth`, `gateway_usage_writer_dropped_total`.

## Reconciliation

`billing_events` is the source of truth: an append-only, idempotent row per request. `daily_usage_rollups` is a derived aggregate — and it is the aggregate, not the ledger, that the admin usage pages, budget enforcement and the daily webhook all read. A defect anywhere between the two therefore produces numbers that are wrong but entirely plausible, with nothing logged and no request failing.

A background sweep compares them and reports the result:

| Setting | Default | Meaning |
|---|---|---|
| `Billing:ReconciliationEnabled` | `true` | Run the sweep at all. |
| `Billing:ReconciliationIntervalMinutes` | `60` | How often. |
| `Billing:ReconciliationLookbackDays` | `3` | Days reconciled per sweep, ending **yesterday** (UTC). |

The window ends at yesterday because today's rollups are still being written — comparing a day in progress races the usage writer's flush interval and reports drift that resolves itself seconds later. It is also clamped inside `UsageRetentionDays`, since retention prunes the ledger but not the rollups.

Each bucket is `(date, tenant, model, cost centre)`, keyed exactly as the rollup writer keys it. Costs are compared **exactly**, with no tolerance: both sides are decimal sums of the same per-request values, so correct code agrees to the last digit, and any tolerance wide enough to absorb a rounding difference is also wide enough to hide a dropped request.

Three findings are possible:

- **`MissingFromRollups`** — the ledger recorded spend that no rollup reflects. Usually a rollup write that failed after the ledger append (which logs an error of its own). This spend is invisible to budgets and dashboards, so hard stops will not fire on it.
- **`MissingFromEvents`** — a rollup with no ledger behind it. Check the window against retention first; otherwise suspect a double increment.
- **`TotalsDiffer`** — both exist and disagree. A token or request-count difference at identical cost still counts: usage was mis-attributed even though the money happened to match.

**The sweep never repairs what it finds.** A discrepancy means one of the two sides is wrong and the job cannot tell which; rewriting rollups from the ledger would destroy the evidence needed to diagnose it, and would itself be undetectable if the ledger were the faulty side.

Metrics: `gateway_billing_reconciliation_discrepancies` (gauge — **alert on any non-zero value**), `gateway_billing_reconciliation_cost_drift` (gauge, absolute money difference), `gateway_billing_reconciliation_runs_total` (counter — a flat line means the sweep stopped running). A balanced sweep publishes zero rather than not publishing, so "healthy" stays distinguishable from "the job died".

There is no admin endpoint for the full report: it spans every tenant while the admin usage surface is tenant-scoped, so serving it there would hand one tenant another's model ids, volumes and costs. Logs and metrics are the operator-level channel.

### Against the provider's balance

The sweep above checks the gateway against itself. For a paid provider whose balance the gateway
can read (DeepSeek, OpenRouter), it also checks the gateway against the provider: every successful
balance read (each `Gateway:Providers:BalancePollSeconds`, and **Read balance now**) is stored in
`provider_balance_readings`, kept 400 days. Between each two readings, the provider spent what the
balance fell by, and the gateway charged what its ledger rows for that provider recorded in between
cost. A stretch in which the balance rose held a top-up; it counts on neither side.

`GET /admin/api/providers/{id}/reconciliation` (Operator) reports this month in UTC, or the last
`?days=` days: both totals, the difference (provider minus gateway) and its share of the larger,
the readings and top-ups, and the figures by day. Providers › the provider › Spend shows it.

It is flagged as drifting when the difference is at least `Gateway:Providers:DriftThresholdPercent`
of the larger figure (default 10) **and** at least `Gateway:Providers:DriftMinimumUsd` (default 1).
The month-to-date result is published as `gateway_provider_spend_difference_usd{provider}` and
`gateway_provider_spend_drifting{provider}`, and `GatewayProviderSpendDrift` fires after an hour of it.

The balance is the **account's**: spend by keys that do not go through the gateway shows as the
provider taking more. A gateway that counts more points at a rate card; fix it, then reprice.

**Retention:** `Billing:UsageRetentionDays` (default 90) is the configured TTL for `billing_events` and rollup history. A background purge job is not implemented in v1; operators may run scheduled SQL deletes or rely on table partitioning in production.

Admin UI: `/admin` (static Alpine.js dashboard).

## Soft quota

When usage crosses `SoftLimitRatio` of the monthly limit, responses include header `X-33pol-Quota-Warning`.

## Overview tiles

The admin Overview's FinOps card (`GET /admin/api/overview/finops`, Operator only) is **gateway-wide** — every tenant plus anonymous usage — unlike the tenant-scoped Usage page. It reports today / yesterday / month-to-date spend, the same projection as `/admin/api/usage/forecast` (7 trailing complete days), tokens today, spend by model and cost centre, every budget's period spend versus its limit with a projected exhaustion date, rate-card coverage (registered models minus those with an active rate card), the last reconciliation sweep, and the usage-writer queue. It is memoised for `Gateway:Overview:SlowSectionTtlSeconds` (default 15) and refreshed in the background so the Overview's Attention rules can judge budgets and reconciliation without a page open.
