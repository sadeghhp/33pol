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
| Deepgram | No: audio seconds or characters times the model's price | Yes (`/v1/projects/{id}/balances`, needs the `billing:read` scope) | No |
| ElevenLabs | No | No | No |

ElevenLabs is listed, gated and capped, and cannot be called yet. Deepgram is forwarded over its
own speech routes; see [Deepgram](#deepgram). OpenRouter's speech is forwarded on the OpenAI-shaped
audio routes; see [OpenRouter speech](#openrouter-speech).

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

## Deepgram

The gateway forwards Deepgram's own speech routes, so a Deepgram client only needs its base
address set to the gateway and its key set to a gateway key. The gateway reads a caller's key from
`Authorization: Token …` (Deepgram's scheme) as well as `Bearer` and `X-API-Key`, so the client's
auth header can stay as it is:

| Route | Body | Billed by |
|-------|------|-----------|
| `POST /v1/listen?model=<id>` (speech to text, pre-recorded) | audio, or `{"url": …}` | audio seconds: `metadata.duration` times `metadata.channels`, rounded up |
| `POST /v1/speak?model=<id>` (text to speech) | `{"text": …}` | characters: the `dg-char-count` response header, else the request's text |

- The model is the `model` query parameter, not a body field. It must be a registered model, or an
  alias of one; the gateway sends Deepgram the canonical id (or the backend's `upstreamModel`).
  For text to speech each voice is a model (`aura-2-thalia-en`), so register each voice you open.
- Register a model on the Routing page with URL `https://api.deepgram.com` and upstream auth
  `DEEPGRAM_API_KEY`. The gateway sends the company key as `Authorization: Token …`, which is
  what Deepgram accepts.
- Price a Deepgram model's rate card per million **units** in the input price, output price 0.
  For speech to text the unit is a second: $0.0043 a minute is $71.67 a million seconds. For text
  to speech it is a character: $0.030 per 1,000 characters is $30 a million.
- Usage carries the units in the prompt-token columns, so the usage tables, caps, budgets and
  repricing work unchanged. A token-per-minute limit on a Deepgram model counts these units.
- Before forwarding, caps and budgets reserve the most the body could cost: a second for every
  1,000 bytes of audio, a character for every byte of text. A `{"url": …}` request reserves one
  second and is charged its real length.
- Streaming transcription (the `wss://` live route) is not supported. A `callback` request is
  refused with 400 `unsupported_parameter`: its answer has no duration in it, so it could not be
  billed or held to a cap.
- **Credit left** sums the USD balances of every project the key can see. A key without
  `billing:read` reads as "not answering" with HTTP 403, while calls through it still work.

## OpenRouter speech

OpenRouter's speech goes through the gateway on the OpenAI-shaped audio routes, so an OpenAI or
OpenRouter speech client only needs its base address (`…/v1` or `…/openrouter/v1`) and key changed:

| Route | Body | Billed by |
|-------|------|-----------|
| `POST /v1/audio/transcriptions` (speech to text) | multipart: `model`, `file` and the other fields; or JSON with `input_audio` | `usage.cost` from the answer, as for chat |
| `POST /v1/audio/speech` (text to speech) | `{"model": …, "input": …, "voice": …}` | characters of `input`, priced by the rate card |

- The model is the `model` field of the body, a form field for a multipart upload. An alias
  reaches OpenRouter as the canonical id; for a multipart upload the parts are re-sent with only
  the `model` value changed. The audio itself is never read.
- Register each model on the Routing page with URL `https://openrouter.ai/api` and upstream auth
  `OPENROUTER_API_KEY`, type `audio-transcription` or `speech-synthesis`
  (`openai/whisper-large-v3`, `google/gemini-3.8-flash-tts`). Then open it on the caller key, as
  for any OpenRouter model.
- A transcription answers JSON whose `usage` carries `cost`, `input_tokens`, `output_tokens` and
  `seconds`; the cost is what is recorded. Before forwarding it reserves like a Deepgram listen: a
  second for every 1,000 bytes of body.
- Text to speech answers audio with no usage and no cost on it. It is recorded as characters of
  `input` in the prompt-token column, so price the model's rate card per million characters in the
  input price, output price 0. Without a rate card the call is recorded with no cost, and the
  provider's spend reconciliation shows the gap.
- A transcription with `input_audio` inline is JSON of base64, a third larger than the audio. The
  gateway's body limit (`Resilience:MaxRequestBodyBytes`, 25 MiB) applies to the whole body, the
  same as OpenRouter's 25 MB file limit.
- Speech through a chat model (`input_audio` on `/v1/chat/completions`, for example Gemini) needs
  nothing of this: it is a chat completion.
