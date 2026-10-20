# Paid providers

The gateway holds one company key for each paid provider (OpenRouter, OpenAI, DeepSeek) and
forwards to it for the keys that are opened. This runbook covers the alerts in
`deploy/prometheus/alerts/33pol-providers.yml`. The console page is **Providers**.

What the gateway knows about each provider:

| Provider | Reports cost per request | Balance the gateway can read | Catalogue with prices |
|----------|--------------------------|------------------------------|-----------------------|
| OpenRouter | Yes (`usage.cost`) | Yes: the key's limit, or the account's credits | Yes |
| OpenAI | No: tokens times the model's price | No | Model ids only, no prices |
| DeepSeek | No: tokens times the model's price | Yes (`/user/balance`) | Model ids only, no prices |
| Deepgram, ElevenLabs | No | No | No |

Deepgram and ElevenLabs are listed, gated and capped, and cannot be called yet: the gateway
forwards chat, completions, embeddings and rerank, and their speech APIs are none of those.

## Credit low

`GatewayProviderCreditLow`: the remaining credit is under the level set on Providers › Settings.

1. Open Providers › the provider. **Credit left** and **Spent this month** are at the top.
2. Spend tab: which tenant, key and model the money went to, and the daily trend.
3. Top up the account at the provider. To slow the spend meanwhile, lower a tenant's monthly cap on
   the Access tab; a tenant at its cap is refused with `spend_cap_reached`, the others go on.

The level is per provider and there is none by default, so a provider with no level never fires
this alert.

## Credit exhausted

`GatewayProviderCreditExhausted`: the provider answered 402.

Every request to that provider's models now fails for every key. The model still shows as healthy:
402 is an answer, so neither the health check nor the circuit breaker counts it.

1. Top up the account. Nothing has to be restarted; the next request goes through.
2. A model with this provider as its **standby** is affected only while its own backends are down.
3. If callers must not see the errors meanwhile, stop the provider's models on the Routing page.
   They then answer `model_not_found`, which clients that fail over handle.

## Key rejected

`GatewayProviderKeyRejected`: the provider answered 401.

The company key is revoked, expired or wrong. Replace it on Providers › Settings › Replace the key.
The new key applies to every model of the provider at once and the balance is read with it
immediately, so a mistyped key shows on the same page. A stored key takes precedence over the
provider's environment variable; **Remove the stored key** goes back to the variable.

## Spend spike

`GatewayProviderSpendSpike`: the last 24 hours cost more than three times the daily average of the
seven days before, and more than 5 USD.

1. Providers › Spend, 7 days: the day and the tenant, key and model behind it.
2. A probe or a test loop is the usual cause. The probe container must not list a paid model
   (`PROBE_MODELS`); the console's Test button says so before it sends to one.
3. Cap the key (its access editor) or the tenant (Access tab). A cap takes effect on the next request.

## Tenant near cap

`GatewayProviderTenantNearCap`: a tenant has spent 80% of its monthly cap.

Informational until 100%. At 100% the tenant's keys are refused with 403 `spend_cap_reached`
until the month ends (calendar month, UTC) or an operator raises the cap on the Access tab. The
message a caller gets says whose cap it was, the key's or the tenant's.

## Spend drift

`GatewayProviderSpendDrift`: this month, the provider's balance fell by an amount that differs
from what the gateway charged for its requests there over the same time, past the threshold.

The gateway keeps every balance reading (every `Gateway:Providers:BalancePollSeconds`) and
compares, between each two readings, how far the balance fell with what its own ledger charged.
A stretch in which the balance rose held a top-up and counts on neither side. The threshold is
`Gateway:Providers:DriftThresholdPercent` of the larger figure (default 10) and at least
`Gateway:Providers:DriftMinimumUsd` (default 1).

1. Providers › the provider › Spend, **Reconciliation**: the two figures by day.
2. **The provider took more**: another client spends on the same account (the balance is the
   account's, not the gateway key's), or a request's usage never reached the ledger. Before the
   fix for canceled requests, every `client_canceled` request on a paid model was billed by the
   provider and recorded as nothing; check `gateway_usage_parse_failures_total` for the model.
3. **The gateway counted more**: a model's rate card is dearer than the provider's price, or
   has no cached-input price. For a provider with peak hours (DeepSeek), the card must hold the
   **off-peak** price: the gateway doubles it at peak itself. A card holding the peak price counts
   every hour twice over. If instead the provider took more mostly on
   weekday mornings UTC, check `Billing:PeakPricing` (see [FinOps › Peak hours](../finops.md#peak-hours)),
   and that Providers › DeepSeek › Models does not say the holiday calendar is missing this year. Fix the card (Routing › the model › Pricing), then reprice what
   was already stored: `POST /admin/api/usage/reprice` with
   `{"modelId": "…", "from": "YYYY-MM-DD", "to": "YYYY-MM-DD"}` reports the change; add
   `"dryRun": false` to write it. The ledger, the daily rollups and the provider spend behind
   the caps are all updated; a row whose cost the provider reported is left alone.

## Balance unknown

`GatewayProviderBalanceUnknown`: the credit has not been read for 30 minutes.

The low-credit alert is blind while this fires. Providers › the provider shows the last error.

- **HTTP 401**: the key is rejected; see above.
- **Could not be reached**: the gateway host has no route to the provider. From the host:
  `curl -sS -o /dev/null -w '%{http_code}\n' https://openrouter.ai/api/v1/models`.
- The reader runs every `Gateway:Providers:BalancePollSeconds` (default 300; 0 turns it off, and
  then this alert is the expected result).

## Standby

A self-hosted model can name a backend at a provider as its standby:

```bash
curl -X POST "$GATEWAY/admin/api/models/Qwen3-27B/backends" -H "Authorization: Bearer $ADMIN_KEY" \
  -H 'Content-Type: application/json' -d '{
    "backend": {
      "name": "openrouter",
      "url": "https://openrouter.ai/api",
      "priority": "standby",
      "upstreamModel": "qwen/qwen3-27b",
      "upstreamAuth": { "type": "bearer", "envVar": "OPENROUTER_API_KEY" }
    }
  }'
```

- It takes a request only when every primary backend of the model is stopped, unhealthy or behind
  an open circuit.
- Only for a key whose tenant and key are both opened for the standby's provider. Any other key
  gets the answer it gets today when the model is down.
- The cost counts against the key's and the tenant's cap at that provider.
- The response carries `X-33pol-Provider: openrouter` and `X-33pol-Standby: true`.
- A request refused by a rate limit is not sent to the standby.

`gateway_standby_served_total{model,provider}` counts the requests a standby carried.
