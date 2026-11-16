# Changelog

All notable changes to this project are documented here. Version tags follow [SemVer](https://semver.org/) (`vMAJOR.MINOR.PATCH`).

## [Unreleased]

### Admin console — redesigned: seven sections, one change tray

The console keeps its stack, stores and admin API, and gets a new shell, the Autumn colours and
fewer, larger pages. See `docs/admin-ui.md` and `docs/console-redesign-plan-2026-11-16.md`.

- **Seven sections instead of twelve pages**, grouped in the rail as Watch (Home, Logs and errors),
  Configure (Models and GPUs, Tenants and keys, Limits), Money (Usage and cost) and Gateway
  (Settings), with **Open in** for Grafana, Prometheus, the logs dashboard and 40sotun. Light
  (Autumn, the default), dark (Autumn Ember) or the system's theme; every colour is a token in
  `styles/tokens.css`.
- **Every old address still works**, filters kept: `#/routing`, `#/providers/<id>`, `#/keys`,
  `#/access?…`, `#/errors?model=…`, `#/logs`, `#/settings?sub=…` and the rest redirect to their
  new place.
- **Change tray.** Configuration edits (key details and access, model edits, stop and start,
  standby, rate limits, CORS) are staged with a sentence on what saving does, and saved together
  from the top bar's tray, in order, stopping at the first failure. Leaving with something staged
  asks first.
- **Home** answers "is something wrong now?": "N things need you" (the gateway's attention items,
  40sotun drift and low provider credit, each with two actions), the windowed vitals, a GPU strip,
  the live tail, and "Why was a request refused?" for a key and a model. Wallboard mode stays.
- **Logs and errors** is one search over three sources: the in-memory tail, grouped errors and
  **History** from Loki through the new `GET /admin/api/logs/history` (structured filters only; the
  gateway builds the LogQL). A pasted request ID opens its **request trace**; the key and model
  drawers show their recent requests.
- **Models and GPUs** puts self-hosted and paid models in one table with a model drawer, the paid
  providers as cards with a drawer, and the **GPUs** from 40sotun with drift between its inventory,
  what answers and what the gateway routes to. Writes to 40sotun stay in 40sotun.
- **Tenants and keys** is one page: the tenant list, the tenant (summary, keys, model list,
  limits), the **key drawer** in place of the key pages and drawers, and the access grid as a view.
- **Search (Ctrl K)** finds tenants, keys, models, providers, GPUs, settings, actions and request
  IDs, in the browser, and opens the drawer rather than the page.
- **The Overview's cards moved to the page they are about**: gateway spend and top consumers to
  Usage and cost, refusals before routing to Logs and errors, rate-limit activity and monthly
  quotas to Rate limits, expiring and idle keys to Tenants and keys, gateway health and recent admin
  activity to Settings. Home keeps the backends, traffic and errors by model under **More**. Each
  section is read only while a page that shows it is open, every 30 s as before.
- **Usage and cost** and **Settings** are restyled; Settings is one page of cards and gains a health
  line per connected tool (Loki, Grafana, Prometheus, 40sotun).
- Old page components, about 600 lines of CSS no element used, and unused store and domain
  exports are deleted. A tenant's own admin key still sees only Tenants and keys, Limits and Usage
  and cost, for its own tenant.

### Admin console — fixes from a walk through the redesign on gpu1

- **Usage and cost** splits the range's cost into what paid providers bill and what self-hosted
  models cost at their internal rate card, so the total no longer reads as a bill. An empty chart
  is not drawn while a report loads, and pages show a skeleton while their code loads.
- **Tables**: the Keys, Models, live tail and error tables give the free-text columns room, a
  header never breaks inside a word, and timestamps read `2026-11-16 16:33:43` on every page.
  Amounts of a dollar or more show cents only; a reply of fewer than 5 tokens shows no tok/s.
- **Models**: speech prices read per million audio seconds or characters; a paid model's action
  reads Disable/Enable; "Requests, 24 h" says "since restart" when the gateway has been up less
  than a day (the window is in memory).
- **Key pickers** show the key's prefix beside its name, active keys first. The Keys heading counts
  active and revoked keys apart.
- **Logs and errors**: the refusals card says which numbers are running totals and which cover the
  last hour, names `authfail:` and `anon:` buckets as failed sign-ins and keyless callers, and its
  text no longer says model refusals are missing from the error groups. ASP.NET request-log lines
  read `POST /v1/chat/completions → 500 in 33 ms`.
- **Settings** marks wildcard, localhost and plain-http CORS origins as risky in Production.
- **Quieter controls**: Clear and Clear all are grey until hovered (they still ask first), Reload
  config from disk is no longer the primary button, Revoke selected is red only once a key is ticked,
  and an unused provider with no key is "not set up" rather than a red error.
- **Small screens**: the rail is one scrolling row with labels, the top bar drops the theme switch
  and key chip, and Home's alerts and toolbar wrap instead of widening the page.
- The top bar's error count says it is a running total; the sign-in field fills its card again
  (it shared a class name with a grid row); the GPU strip says how many GPUs are busy, not only
  loaded.

### Logs — who sent a request, and stopped models named as such

- **The `inference_request` line ends with `client`, `forwarded_for` and `user_agent`**: the
  address the request came from (the forwarded one when `Gateway:ForwardedHeaders` trusts the
  proxy), and the `X-Forwarded-For` and `User-Agent` headers, quoted and cut. Two programs sharing
  one key can now be told apart. The span carries `client.address` and `user_agent.original`.
  `forwarded_for` is the header as it arrived, read before `Gateway:ForwardedHeaders` consumes
  it; the first build logged `X-Original-For` there, which is the edge proxy with a port.
- **The probe skips a named model the gateway does not list.** A model in `PROBE_MODELS` that
  `GET /v1/models` leaves out (stopped, removed, not granted) is sent nothing and reported as
  `gateway_probe_listed` 0 with no success series, so it no longer 404s once a minute into the
  error log or fires `GatewayProbeFailing`. The probe logs once when a model drops out and once
  when it is back.
- **A request for a stopped model is logged as the gateway's refusal**, not as "Upstream returned
  404", with a hint pointing at Routing → Models. Other requests refused before reaching a backend
  no longer get a hint about the upstream.

### Providers — OpenRouter speech can be called

- **`POST /v1/audio/transcriptions` and `POST /v1/audio/speech` are forwarded**, also under
  `/openrouter/v1`, in the OpenAI shape OpenRouter serves. A speech client such as
  easy-agent-api's can now reach OpenRouter through the gateway instead of directly. The model is
  read from the body: the JSON `model`, or the `model` form field of a multipart upload (rewritten
  for an alias, the audio untouched). Grants, caps, budgets, rate limits and the breaker apply as
  for chat.
- **A transcription is billed by the `usage.cost` it answers with.** Usage objects that count
  `input_tokens` / `output_tokens` instead of `prompt_tokens` / `completion_tokens` are now read.
- **Text to speech is billed by characters** of `input`, carried as prompt tokens like Deepgram's
  speak, since its answer is audio with no usage. Caps reserve a character per byte of body.

### Fixed — a Deepgram client's key is read

- **`Authorization: Token <key>` is accepted** as a caller credential, next to `Bearer` and
  `X-API-Key`. Deepgram clients send their key that way, so a client pointed at the gateway, such
  as easy-agent-api's speech-to-text, was refused with 401 before. Its key is still stripped
  before forwarding; the upstream gets the company key.
- Error text redacts a `Token <key>` value (20+ characters) like a bearer token.

### Scripts — a smoke test for Easy's OpenRouter paths

- **`scripts/easy-openrouter-smoke.py`** sends one request down each OpenRouter path
  easy-agent-api uses, shaped the way Easy sends it: the chat failover chain, the vision
  failover, Gemini and GPT-6.1, the external embedding space, both rerankers and the guardrail
  judge's Decisions fallback (`/openrouter/alpha/decisions`). Several of these carry traffic only
  when something else fails, so live traffic does not prove them.
- It runs on a throwaway Inference key in tenant `easy` (30-minute expiry, only the probed models),
  revokes it whatever happens, then deletes it, or archives it once it has usage, since a used key
  keeps its billing history. The secret is never printed. Plans by default; `--apply` sends.

### Providers — Deepgram can be called

- **Deepgram speech goes through the gateway** on its own routes: `POST /v1/listen?model=<id>`
  (speech to text, audio or `{"url": …}`) and `POST /v1/speak?model=<id>` (text to speech). The
  model is the query parameter; an alias reaches Deepgram as the canonical id. The company key is
  sent as `Authorization: Token …`, which Deepgram requires. Grants, caps, budgets, rate limits
  and the breaker apply as for chat.
- **Speech is billed in its own units**, carried in the prompt-token columns: audio seconds
  (`metadata.duration` × channels, rounded up) for listen, characters (`dg-char-count`) for
  speak. A Deepgram rate card is priced per million of those units. Caps reserve the most the body
  could cost before forwarding.
- A `callback` request is refused with the new 400 `unsupported_parameter`: it could not be billed.
- **Providers shows Deepgram's credit**, summed over the USD balances of the key's projects
  (needs `billing:read`), so its badge reads Connected like DeepSeek's.
- New model type `speech-synthesis` (aliases `text-to-speech`, `tts`); `stt` folds onto
  `audio-transcription`.
- A provider the gateway cannot call yet (ElevenLabs) now says whether its key is set:
  "Key set · not callable yet".

### Admin console — Access grid

- **One grid answers "who can call this model?"** A new **Access grid** page (`#/access`) shows
  every key of every tenant against every model, each cell the gateway's own answer: allowed, or
  the first check that refused it (provider closed, not on the tenant's list, not on the key's
  list, model stopped). Opening a cell lists the checks in the gateway's order and links to where
  the answer is changed. Search, provider and outcome filters are kept in the address. A tenant's
  own admin key sees its own tenant.
- **`GET /admin/api/access/matrix`** returns one tenant's grid in one request, decided by the same
  evaluation as `GET /admin/api/access/check`, so the two never disagree.

### Forwarding — a paid request the client leaves is still recorded

- **When the client goes away, a request a paid provider serves is read to its end.** The provider
  bills a request it accepted whether or not anyone reads the answer, and cancelling the upstream
  with the client only lost the usage. A week of DeepSeek traffic showed it: every `client_canceled`
  request (2% to 45% of bourseview's a day, mostly non-streamed reasoning calls that outlived the
  caller's timeout) was billed by DeepSeek, about 45K input and 4K output tokens each, and recorded
  by the gateway as nothing, so the gateway counted half the output DeepSeek charged.
- The gateway now stops writing to the departed client but keeps reading the upstream response,
  within the usual header and idle deadlines, and records its real usage. The outcome is still
  `client_canceled`; the usage event settles the budget and cap reservations as a served request's
  does. A self-hosted backend is still cancelled with the client, where stopping saves the work.
- `gateway_usage_parse_failures_total` and `gateway_usage_estimated_total` for paid models should
  fall to about zero.

### Billing — peak-hour prices

- **DeepSeek's peak hours are priced.** DeepSeek bills twice its off-peak price Monday to Friday,
  01:00–04:00 and 06:00–10:00 UTC, except on Chinese public holidays. A model's rate card now
  holds the off-peak price, and `Billing:PeakPricing:{provider}` (multiplier, days, UTC windows,
  start date, holiday calendar) multiplies its token prices for a request that started in those
  hours. DeepSeek's schedule ships in `appsettings.json`.
- **China's holidays come from the `lunar-csharp` package** (MIT, no dependencies), which carries
  the State Council's arrangement for each published year, make-up working days included. A new
  year arrives with a package update; `ExcludedDates` adds dates by hand meanwhile.
- Applied where a cost is made: the usage writer, `POST /admin/api/usage/reprice` (which reports
  `peakEvents`), and the reservations of hard-stop budgets and monthly provider caps.
  `IBudgetEnforcementService.TryReserveAsync` takes the serving provider for this.
- The provider that served the request decides, so a standby on another provider is priced at the
  card. A per-request price is never multiplied.
- `GET /admin/api/providers` returns `peakPricing`; Providers › the provider › Models states it,
  and names this or next year when the calendar has no holidays for it yet.
- **Upgrading:** a DeepSeek rate card set to the peak price must be lowered to the off-peak one,
  then the usage since 2026-08-16 repriced.

### Providers — reconciliation against the balance, and repricing stored usage

- **The gateway's spend is checked against the provider's own.** Every balance read is kept
  (`provider_balance_readings`, 400 days). Between each two readings the fall of the balance is set
  beside what the gateway charged there; a stretch with a top-up counts on neither side. Providers ›
  Spend shows both figures this month and by day, and
  `GET /admin/api/providers/{id}/reconciliation` returns them. The balance is the account's, so
  keys outside the gateway show as the provider taking more.
- **Drift is flagged** past `Gateway:Providers:DriftThresholdPercent` (default 10) of the larger
  figure and `Gateway:Providers:DriftMinimumUsd` (default 1): new gauges
  `gateway_provider_spend_difference_usd` and `gateway_provider_spend_drifting`, and the alert
  `GatewayProviderSpendDrift` after an hour.
- **`POST /admin/api/usage/reprice`** (Operator) prices a model's stored usage again at its current
  rate card, cached prompt tokens included, for a range of UTC days. It is a dry run unless
  `"dryRun": false`; then it rewrites the ledger rows, moves the daily rollups by the difference,
  rebuilds `provider_spend_daily` for the model, and the caps and budgets see the new figures at
  once. Rows whose cost the provider reported are left alone. Audited as `usage.reprice`.
- Migration `ProviderBalanceReadings`: the new table, and an index on `billing_events (Provider, RecordedAt)`.

### Console — 40sotun is the operator's

- **The 40sotun link is shown to an operator key only.** A tenant's own admin key no longer sees
  it in the rail; 40sotun manages the GPUs every tenant shares.
- **Signing in, changing the key or signing out ends the browser's 40sotun session.** 40sotun keeps
  a session cookie of its own for 8 hours, so a 40sotun tab opened after switching from the
  operator's key to a tenant's still acted as the operator.

### Providers — cost, caps, a Providers page and standby

Phases 2 to 4 of the OpenRouter proposal, and four more providers.

- **Five paid providers**: `openrouter`, `openai`, `deepseek`, `deepgram`, `elevenlabs`, each
  read from a backend's address and each closed until a tenant and a key are opened. A model that
  was registered at `api.openai.com` or `api.deepseek.com` was read as self-hosted; **it is now a
  paid model and is refused until its tenant and its keys are opened.** Deepgram and ElevenLabs
  are gated and capped and cannot be called yet: the gateway does not forward their speech APIs.
- **The cost a provider reports is the cost stored** (`usage.cost`, OpenRouter). The model's price
  is the fallback, and now prices cached prompt tokens at their own rate
  (`cachedInputPricePerMillionTokens`) and adds a per-call price (`pricePerRequest`).
  `billing_events` records the provider, the cached tokens and where the cost came from.
- **A monthly cap in USD per key and per tenant, for each provider.** A request reserves its
  estimated cost before it is forwarded, so requests in flight together cannot overshoot. At the
  cap the answer is 403 `spend_cap_reached`, saying whose cap it was. A key's cap cannot exceed
  its tenant's. Set with `monthlyCapUsd` (or `clearCap`) on the provider-access routes.
- **The balance is read every 5 minutes** for OpenRouter and DeepSeek
  (`Gateway:Providers:BalancePollSeconds`). OpenAI offers none an API key can read.
- **Six alerts** in `33pol-providers.yml`: credit low, credit exhausted (402), key rejected (401),
  spend spike, tenant near cap, balance unknown. Runbook: `docs/runbooks/providers.md`.
- **A `provider` label** on `gateway_inference_requests_total`, `gateway_inference_errors_total`,
  `gateway_inference_duration_seconds`, `gateway_tokens_total` and
  `gateway_billed_cost_dollars_total`. A query that matches these series by their full label set
  needs the label added; sums and `by (...)` clauses are unaffected.
- **Providers page** (operators): each provider's connection, credit, spend and who can spend;
  tabs for Models (add from the catalogue with price and context filled in), Access (open a
  tenant, set its cap), Spend (by tenant, key, model and day) and Settings (replace the company
  key, alert level, whether new models start stopped). The key access editor gains the cap; Routing
  marks paid models and standby backends and asks before sending a paid test request.
- **One company key per provider.** A backend that names the provider's variable
  (`OPENROUTER_API_KEY`, …) is sent the key stored from Settings when there is one, the
  environment's otherwise.
- **Standby backends**: `priority: "standby"` and `upstreamModel` on a backend. A standby takes a
  request only when no primary backend can, only for a key opened for the standby's provider, and
  the cost counts against that key's cap. Responses carry `X-33pol-Provider`, and
  `X-33pol-Standby: true` when a standby served.
- Migration `ProviderCostAndCaps`: columns on `rate_cards`, `provider_access` and
  `billing_events`; tables `provider_spend_daily` and `provider_settings`.

Not in this change: forwarding Deepgram and ElevenLabs speech requests, a provider filter on the
Usage report (the page shows the month's paid total and links to each provider's Spend tab), and
a console form for adding a standby backend (it is an admin API call; see the runbook).

### Access — paid providers are closed until opened

First part of the OpenRouter proposal (access rules). No existing grant changes what it allows.

- **Every model has a provider**, `self-hosted` or `openrouter`, read from its backend addresses
  and correctable with `provider` on the model. `GET /admin/api/models` returns it per model.
- **An OpenRouter model is refused until its tenant and its key are both opened for OpenRouter**:
  the tenant by an operator, the key by the tenant's admin. Both start closed, and "all models" on
  a tenant no longer reaches a paid provider. An OpenRouter model that keys could already call is
  refused after this deploy until both switches are opened.
- **A key's model list takes prefixes (`qwen/*`), a whole provider (`openrouter:*`) and models
  held back** (`patterns`, `deniedModelIds`).
- **A refusal names its rule**: `provider_closed_for_tenant`, `provider_closed_for_key` and
  `model_not_on_key_list`, all 403. A key with no grant on a model used to be answered
  `insufficient_scope` and is now answered `model_not_on_key_list`. See `docs/errors.md`.
- **`GET /admin/api/access/check?keyId=&model=`** answers what a key would be told for a model.
- **Console**: the key's Model access editor gains the provider switches, prefixes, held-back
  models, a one-sentence result before the save and the check box; the tenant's Model access tab
  gains an External providers block. See `docs/security.md`, "Paid providers".
- Migration `ProviderAccess` adds `model_routes.Provider` and the `provider_access` table.

### Console — a tenant's own admin key can sign in

- **Sign-in no longer needs an operator key.** The console checked a key against
  `/admin/api/config/status`, an Operator route, so the Admin key of any tenant but the operator's
  was refused with "The API key does not have permission for this operation". It now reads
  `GET /admin/api/session`, which any admin key may call and which says the key's tenant and
  whether it is an operator.
- **Such a key sees its own tenant only**: Usage & cost, API keys, and a read-only **Limits** page
  with the tenant's shared limit and the limits on its keys. Operator pages are left out of the
  menu and their addresses lead back to Usage.
- **`GET /admin/api/tenant/rate-limits`** (Admin) answers the caller's part of the rate-limit
  configuration. `/admin/api/rate-limits` and every write stay Operator-only.

### Alerts — a key's burst is named

- **`GatewayKeyRequestSpike` and `GatewayKeyTokenSpike`** fire for one key that averages at least
  120 requests (or 4 million tokens) a minute over 5 minutes and at least twice its rate over the
  hour before, held 2 minutes. They name the key and list its models. On 2026-10-12 `bv-dev` sent
  419 requests a minute to DeepSeek-V4.1-Flash inside every limit it had; the model's concurrency
  filled and no alert said whose traffic it was. See `docs/runbooks/rate-limit-admin.md`,
  "Key spike".

### Alerts — less flapping on the service-level rules

- **`GatewayModelAvailabilityFastBurn` / `SlowBurn`** need at least 10 (or 20) failures in their
  long window and keep firing 15 (or 30) minutes after the short window clears. On 2026-10-12 a
  model taking ten requests a minute paged and resolved every few minutes on one timeout each.
- **`GatewayTimeToFirstTokenHigh`** needs the p95 to be 2 seconds over the weekly baseline as well
  as 50% over it, and holds 30 minutes instead of 10. A model at 1.2 s going to 2.2 s no longer warns.
- **Alertmanager** inhibits `GatewayTimeToFirstTokenHigh` while a fast burn fires for the same model,
  and `GatewayProbeFailing` while that model's server cannot be scraped. A server running
  `alertmanager.local.yml` needs the two rules copied in.

### Routing — several backends for one model

- **A model can have several backends**, each with its own url, upstream key, context length
  and state. A request goes to a backend that is in service and healthy: the smallest context
  that holds the request first, then the fewest requests in flight. The gateway never refuses
  a request on its size estimate. See `docs/multi-backend-models.md`.
- **Nothing registered changes.** A model written with one `url` has one backend named
  `default`, and every existing admin call means what it meant. The migration
  `ModelRouteBackends` adds two nullable columns and backfills nothing; the old columns keep
  being written, so the previous build still routes after a rollback.
- **Backends are written one at a time**: `POST /admin/api/models/{id}/backends`, and `PATCH`,
  `DELETE`, `/stop`, `/start` and `/test` under `/backends/{name}`. `stop` lets the requests in
  flight finish, and `GET /admin/api/backends` reports `inFlight` per backend, so a rollout can
  wait for a backend to empty before taking it down.
- **Health and the circuit breaker are per backend.** One backend failing no longer takes the
  model out while another can serve it. `gateway_backend_health` and
  `gateway_circuit_breaker_state` gain a `backend` label; `max by (model)` of either is
  unchanged.
- **A model may be left with no backends.** Removing the last one keeps the model, its grants
  and its price; it is absent from `/v1/models` and shown as needing attention.
- **A model and a backend carry `labels`**, a map the gateway stores and does not read, so
  whoever registered a route can recognise it.
- **The console's Backends & health table** has one row per backend, with its context length
  and requests in flight, and stops and starts a backend.

### Console — a menu for a key's models, and a link to 40sotun

- **A key's model access is a menu with a filter**, in place of one checkbox per registered model.
  It is read from the gateway every time the drawer opens, where the list used to be read once per
  page load, so a model registered since is there. It offers the models in service: a stopped model
  appears only while the key holds it, a model whose backend is down is marked, and a model outside
  the tenant's chosen models cannot be ticked. The ticked models stay listed under the menu.
- **A grant on a model that is no longer registered no longer blocks the key.** Deleting a model
  leaves the grants on it, and the gateway refuses a grants write that names an unregistered model,
  so such a key could not be changed from the console at all. The grant is now shown as removed and
  left out of the save.
- **The rail links to 40sotun** when its hub answers on `/admin/40sotun/healthz`. See
  `docs/admin-ui.md`, "40sotun (GPUs and models)".

### Edge — a route for the 40sotun console

- **`/admin/40sotun/` on the gateway's port goes to the 40sotun hub** (`deploy/haproxy/haproxy.cfg`).
  40sotun is the GPU and model console: a separate repository and compose project that joins
  this stack's network as `sotun40-hub`. The public name reaches only this port, so the edge is
  where the two meet. The gateway does not know it exists; with no hub on the host the path
  answers 503 and nothing else changes. The hub signs people in itself, with an admin key it
  checks against `/admin/api/config/status` and `/admin/api/keys`.
- **Rolling this out restarts the edge once.** `haproxy.cfg` is a single-file mount, so the
  running edge keeps the old file until its container is recreated
  (`docker compose up -d --force-recreate edge` in `deploy/docker`), and the port is closed for
  the second or two that takes. Pick a quiet moment, as for the edge's first deploy.

### Alerts — `GatewayHighErrorRate` counts failures, not callers' mistakes

- **`GatewayHighErrorRate` no longer counts errors that are the caller's own.** It counted every
  error, so one key asking for a model it has no grant on (`insufficient_scope`, 37% of all
  requests on 2026-10-11) fired it with no backend failing. It now counts the same gateway and
  upstream failure codes as the availability burn rules, over the gateway as a whole. The
  threshold, the floor and the hold are unchanged; the summary now reads "More than 5% of all
  inference requests are failing". The console's Attention item `error_rate_high` still counts
  every error.

### Rate limits — write one rule

- **`PUT /admin/api/rate-limits/rules` adds or replaces one rule, and `DELETE
  /admin/api/rate-limits/rules?scope=…&target=…` removes one.** The whole-set `PUT` replaces
  every rule, so adding one meant reading and sending back all the others. These leave the master
  switch, the tiers and every other rule as stored, answer with the rule's tier before and after,
  and are recorded in the audit log and under History. A rule sent with no `schedule` keeps its
  windows. Without `If-Match` the write is conditional on the version read while handling the
  request. See `docs/runbooks/rate-limit-admin.md#one-rule`. The console still saves the whole set.

### Probe — OCR models

- **`scripts/gateway-probe.py` has an `ocr` kind.** An OCR model was probed as chat, with a
  strict tool it does not take, so OCR models had to be left out of `PROBE_MODELS`. A model with
  `ocr` in its id (or `--kind id=ocr`) is now sent a 64 by 64 image in a chat request with no
  tools, and any 200 with a message counts, an empty one included: the image holds no text.
  Checked against `deepseek-ocr-2` and `unlimited-ocr` on 2026-10-11.

### Scripts — `rate-limit-cap-keys.py` covers every tenant

- **Fixed: the script planned caps for the operator tenant's keys only.** It listed keys without
  naming a tenant, so once keys were moved into a tenant per team it saw the admin keys and
  nothing else. With an Operator key it now lists every active tenant's keys, caps each at a
  share of its own tenant's tier (tenant rule, else plan, else default) and skips a key that is
  the only active one in its tenant. The table has a tenant column. Any other admin key still
  plans its own tenant, and the script says so.

### Docs — tokens per minute in the rate-limit guides

- The in-console guide and `docs/rate-limit-guide.en.md` / `.fa.md` gain a section on `tpm`:
  what it counts, how a request is reserved and settled, why callers should set `max_tokens`,
  how a token refusal reads, and how it behaves in a tenant rule and in a window.

### Admin console — Usage & cost covers every tenant again

- **Fixed: Usage & cost showed zero for an operator once keys moved into team tenants.** The
  usage endpoints were scoped to the caller's tenant, which after `scripts/tenant-assign-keys.py`
  held only the admin keys. They now take `allTenants=true`, honoured for an Operator key only
  (ignored for anyone else, like `includeAnonymous`; a tenant named with `X-33pol-Tenant` wins).
  The console always sends it, so a moved key's usage is reported whole: what it recorded under
  the operator tenant before the move and under its team's tenant after. A gateway that predates
  the parameter ignores it and answers as before.
- The API key filter lists every tenant's keys, each with its tenant, and "View usage" for a key
  in another tenant now shows that key's usage.
### Alerts — a readable Telegram message, and fewer of them

- **A message layout for Telegram** (`deploy/docker/config/alertmanager-templates/33pol.tmpl`,
  used by the new `alertmanager.telegram.yml.example`). A message opens with the severity
  (🔴 critical, 🟡 warning, 🔵 info, ✅ resolved) and the rule's name, then the summary, the
  figures, the labels that say which model or tenant, since when, and two links: the graph and
  the runbook. A resolved message says how long the alert lasted and leaves out the figures,
  which were those of the last evaluation that still fired. Times are in `ALERTMANAGER_TZ`.
- **Every rule carries its runbook as a `runbook` annotation**, a path in this repository, where
  it used to end its description with "See docs/…". A receiver that read the path out of the
  description has to read the annotation.
- **`GatewayHighErrorRate` says what is failing.** Its description was a pointer to the runbook
  and nothing else; it now gives the share of requests that failed and the three most frequent
  model and error-code pairs. It fires on the same condition as before.
- **`GatewayTimeToFirstTokenHigh` needs 50% above the weekly p95, not 20%,** and stays firing for
  10 minutes after the p95 drops back. At 20% a busy quarter of an hour fired it and the next
  one resolved it.
- **Severity decides how often an alert is repeated**: critical after 10 seconds and then hourly,
  warning every 12 hours (was 4), info once and without a "resolved".
- **Inhibit rules.** An alert a firing one already explains is not sent: everything read from the
  gateway while `GatewayDown` fires, the per-model alerts while `GatewayNoHealthyBackends` fires,
  a model's slow burn during its fast burn, a probe's per-model failures while it cannot reach
  the gateway.
- `GatewayCircuitBreakerOpen`, `GatewayNoHealthyBackends` and `GatewayUsageParseFailures` have
  descriptions that state the condition; the breaker's summary names the model.
- **Fixed: `alertmanager.teams.yml.example` did not keep the gateway owner informed.** A route
  with `continue: true` and nothing after it to continue to delivers to that team alone. The
  example now ends with a route that takes everything.

### Admin console — Tenants page, and Rate limits out of Settings

- **New Tenants page.** An Operator key sees one row per tenant: active keys, the shared limit in
  force and where it comes from (default tier, plan, or the tenant's own rule), how many of its keys
  carry a rule of their own, and requests and refusals from the live usage tracker. A tenant opens
  to its **Keys** (create a key, move keys to another tenant, limit one key, per-key model access),
  its **Limits** (the shared limit plus every rule that names the tenant or one of its keys) and
  its **Model access**. Tenants can be created and edited (name, plan, cost center) from the
  console; until now that needed the API or `scripts/tenant-assign-keys.py`.
- **Model access can be set for any tenant.** The old Settings tab edited only the tenant of the
  key signed in. A tenant's own admin key still edits its own tenant, now under Tenants.
- **Rate limits is its own menu item** (`#/ratelimits`). Rules name a key by its label and tenant
  and a tenant by its name instead of showing ids; the same goes for the activity tables and the
  rule drawer's title. The new-rule form picks the tenant, key and model from lists, the Limit
  column carries its units, and a filter appears above a long rule list.
- **Settings keeps the gateway-wide tabs**: Runtime, CORS, Observability. Old links
  (`#/settings?sub=ratelimits`, `?sub=access`) redirect.
- **Fixed: saving rate limits emptied the page until a reload.** The save answers with a message
  and a version; the console read that as a configuration, so the default tier showed 60 rpm and
  the plans and rules disappeared. A second save from that state would have sent the empty
  configuration to the gateway.
- **Fixed: a dropdown opened on a value other than its first option showed the first option**
  (the Scope of an open rule always read "Everyone on one model").
- The tenant pages' styles load with those pages, not with the console's first stylesheet.

### Admin console — the Overview has its detail cards back

- **Backends & health, policy pressure, rate limits, spend, errors by model, the per-model table,
  recent activity and tenants & keys are on the Overview again**, in place of the six small cards
  the Solid rewrite left there. Rejections name a tenant by its slug, the audit trail is a table
  with readable details instead of raw JSON, and an errors-by-model bar opens the Errors tab
  filtered to that model.
- A new control-plane card shows database size, the last backup, the last config reload, uptime
  and memory.
- The sparkline in a vital tile no longer runs through the footer text, and the window picker and
  buttons stay on the title row at laptop width.

### Admin console — an operator sees every tenant's API keys again

- **The API keys page lists the keys of every tenant for an Operator key**, with a Tenant column
  and a tenant filter. The list is scoped to the caller's tenant, so after
  `scripts/tenant-assign-keys.py` gave each team a tenant of its own the page showed only the
  few keys left in the operator tenant. Edit, model access, revoke, archive, restore and delete
  work on a key in any tenant, and "Create key" can pick the tenant.
- **`X-33pol-Tenant: <tenant id>` names the tenant an admin request acts on.** It applies to the
  key, model-grant and usage endpoints and is honoured only for an Operator key; any other caller
  that sends it gets `403 operator_required`, an unknown id `404 tenant_not_found`. Without the
  header every endpoint behaves as before.
- Table column widths and three spacing overrides moved from `style` attributes into the
  stylesheet. The console's `style-src 'self'` policy logged a violation for each one, and
  `build/check-admin-assets.mjs` now fails a build that has one.

### Rate limiting — a tokens-per-minute limit

- **Every tier takes a `tpm`: tokens per minute, prompt and completion together.** It sits on the
  default tier, a plan or any scoped rule except `auth_failure`, alone or beside `rpm` and a stream
  cap. A request reserves an estimate on admission — body size over four, plus `max_tokens` — and
  the difference from the usage the response reports is settled when it ends. Zero, the default,
  means no token limit, and nothing changes for a gateway that sets none.
- **A token refusal is a `429 rate_limit_exceeded` with `X-33pol-RateLimit-Unit: tokens`**, so the
  limit and remaining headers are read as tokens. It is counted as `token_limit:<scope>` in
  `gateway_rate_limit_rejections_total` and `control="tokens"` in
  `gateway_rate_limit_decisions_total`; `GatewayRateLimitRefusing` and `GatewayTenantThrottled`
  both see it.
- **Database migration `AddRateLimitTpm`** adds the column to the three rate-limit tables.
- **Anything that writes `PUT /admin/api/rate-limits` must send `tpm` back.** The PUT replaces the
  whole configuration, so a client that drops the field removes the limit. The console carries it.
- A request with no `max_tokens` reserves `RateLimiting:TokenReservationDefaultMaxTokens` (4096).

### Operations — a tenant per team in one step, and a prune that no longer fails

- **`scripts/tenant-assign-keys.py` gives each team its own tenant.** It sorts the operator
  tenant's keys into teams by label, plans by default, and on `--apply` creates the missing
  tenants and moves the keys. Keys no team claims go to a shared `personal-keys` tenant.
- **The synthetic probe no longer reports a reasoning model as failing.** A model that spends the
  probe's 32 tokens reasoning answers 200 with `content` null; that now counts as an answer.
- **A deploy now makes Prometheus, Alertmanager and the probe read what it shipped.** Compose does
  not recreate them when only a mounted file changed, so new scrape jobs and alert rules stayed
  unread: gpu1 ran 19 of 30 alert rules and had no probe job a day after the release that added
  them. The deploy reloads the two with SIGHUP, and restarts a service whose own mounted file
  (`prometheus.yml`, the Alertmanager config, `gateway-probe.py`) differs from the one on disk,
  because a file mounted by itself keeps showing the copy the container started with.
- **`33pol-deploy.sh prune` no longer exits 1 on a host with fewer backups than it keeps.** The
  nightly backup timer ran the backup and then reported the unit as failed.

### Admin console — layout and data restored after the Solid rewrite

- **Logs, Errors, API keys, Routing, Usage & cost and Settings → Runtime are back on the original
  layout:** one-line toolbars with a search box, bordered buttons, icon row actions, severity-coloured
  rows, empty states and the structured detail panels.
- **Logs lists entries again.** The page read `items` from a response that carries `entries`, so it
  was always empty.
- **Usage & cost shows daily rollups and the summary tiles again.** The page read `rollup` from a
  response that carries `rollups`.
- **Overview no longer raises "Invalid JSON in request body".** The activity card requested
  `?limit=20?refresh=true`.
- Sidebar labels are "Usage & cost" and "API keys" again and the theme switch has "match system" back.

### Circuit breaker — one caller's failures no longer close a model for everyone

- **A proxied 500 is no longer counted against the breaker.** Only 502, 503 and 504 are, with
  timeouts, connection failures and broken response bodies as before. A model server answers 500
  for one caller's request shape while serving everyone else.
- **The breaker opens on failures from at least two callers** (API keys, or client address blocks
  for keyless traffic). When only one caller used the model in the window it opens as before.
  `Gateway:Resilience:CircuitBreakerMinFailingCallers` (default 2); 1 restores the old behaviour.
- **Operators:** a backend that answers 500 to every request no longer trips the breaker. The
  availability alerts and the synthetic probe below are what report it.

### Rate limits — buckets survive a restart

- **Spent token buckets are written to the database every 10 seconds and restored at startup**, so
  a deploy no longer hands every caller a full bucket. Adds the table
  `rate_limit_bucket_snapshots` (migration `AddRateLimitBucketSnapshots`).
  `RateLimiting:BucketSnapshotIntervalSeconds`; 0 turns it off.

### Observability — per-request log line, traces, more metrics, alerts and dashboards

- **One `inference_request` log line per request** with request id, tenant, key label, model,
  status, outcome, limit decision, refusing scope, upstream status and duration.
  `deploy/alloy/splunk.alloy.example` sends these lines to Splunk.
- **Request traces over OTLP**, off until `Gateway:Tracing:OtlpEndpoint` is set
  (`GATEWAY_TRACING_OTLP_ENDPOINT`). `traceparent` is accepted from callers and written on the
  forwarded request. The compose `tracing` profile adds Tempo and a Grafana datasource.
- **New series:** `upstream_status` on `gateway_forward_attempts_total`,
  `gateway_upstream_duration_seconds`, `gateway_bulkhead_queue_wait_seconds`,
  `gateway_rate_limit_utilization_ratio`, `gateway_process_start_time_seconds`,
  `gateway_build_info`, `gateway_config_version`.
- **New alerts:** `GatewayRetryStorm`, `GatewayNoisyNeighbour`, `GatewayModelNearCeiling`,
  `GatewayModelAvailabilityFastBurn` and `SlowBurn`, `GatewayTimeToFirstTokenHigh`,
  `GatewayRestarted`, `GatewayConfigChanged`. `GatewayCircuitBreakerOpen` lists the callers whose
  requests failed.
- **New dashboards:** **33pol Tenants** and **33pol Capacity**.
- **Console:** the rate-limit activity table has a **Peak req/min** column.
- **Operators:** every `gateway_forward_attempts_total` series gains a label, so a query that
  selects one without aggregating returns more rows. The Alloy container now loads every `*.alloy`
  file in `deploy/alloy/` and is recreated on the next deploy.

### Synthetic probe

- **`scripts/gateway-probe.py`** sends each model one real request a minute, a chat request with a
  `strict: true` tool included, and exports `gateway_probe_*` for Prometheus. The compose `probe`
  profile runs it; a second copy on another host reports that the gateway is unreachable, by
  webhook. Alerts `GatewayProbeFailing`, `GatewayProbeCannotReachGateway`, `GatewayProbeStale`.

### CI — every `main` pipeline on the internal GitLab remote is a release

- **A release no longer starts with a pushed tag.** Each `main` pipeline builds
  `…/33pol/prod:<major.minor>.<pipeline iid>` and offers the manual `deploy_gpu1` job; after a
  successful deploy the new `release` job creates the tag and the GitLab release. See
  [Releasing from GitLab](docs/release.md#releasing-from-gitlab-gitmofiddev).
- **Operators:** a `v*` tag pushed by hand to that remote no longer starts a pipeline.

### Fixed — "upstream credential cannot be decrypted" for a credential no model uses

- **`/health/live` and the Overview no longer report a stored upstream credential that no model
  points at.** Such an entry is never read, so it cannot fail a request, and no admin action could
  clear the alert. Startup logs the ignored entries by model id as a warning.
- The alert, the health description and the startup log now name the affected models.

### Admin API — create tenants and move keys between them

- **`/admin/api/tenants`** (Operator key) lists, creates and edits tenants. Until now the only
  tenant was the one the bootstrap created, so every key shared one rate-limit bucket.
- **`POST /admin/api/tenants/{id}/keys/move`** moves API keys into a tenant. The key keeps its
  secret, role, model grants and per-key rules; from its next request it draws on the new tenant's
  bucket, model ceiling and budget. Usage already billed stays with the old tenant.
- A key is not moved when it is the one making the request or its tenant's last active admin key;
  the response names each skipped key and the reason.
- **Operators:** a new tenant gets the default rate-limit tier. Set a plan or a `tenant` rule
  before moving a busy team into it. See
  [Giving a team its own tenant](docs/runbooks/rate-limit-admin.md#own-tenant).

### Deploy — releases without downtime

- **`33pol-deploy.sh deploy` and `rollback` no longer close the port.** The new gateway container
  starts beside the running one, takes traffic once `/health/ready` answers, and the old one is
  removed after its open requests finish. A release that does not become ready is discarded and
  the running one keeps serving. Before, a deploy cost about a minute: the snapshot stop, the
  recreate, and the wait for readiness.
- **A new `edge` service** (HAProxy, `deploy/haproxy/haproxy.cfg`) owns the published gateway
  port; the gateway container publishes none. The pre-deploy snapshot is now taken online.
- **Operators:** the first deploy onto an existing host closes the port for a moment while the
  edge takes it over; pick a quiet time for that one. The first deploy pulls `haproxy:3.0-alpine`
  (`EDGE_IMAGE` names a mirror). Keep migrations additive, or deploy a breaking one with
  `--recreate`. New flags: `--recreate`, `--cold-backup`, `--drain-timeout`. See
  [Zero-downtime deploys](deploy/docker/README.md#zero-downtime-deploys).

### Observability — searchable logs, and 60 days of logs and metrics

- **Logs in Grafana.** The observability profile now runs Loki and Alloy. Alloy reads the output of
  the project's containers from Docker and Loki stores it; the new **33pol Logs** dashboard
  searches it by service, level and text. The gateway's logging is unchanged.
- **A Logs link in the admin console**, in the rail's Monitoring group, opens that dashboard. It is
  set by `Gateway:Panels:LogsDashboard` (`GATEWAY_PANELS_LOGS_DASHBOARD`; compose sets it).
- **Retention.** `MONITORING_RETENTION` (default `60d`) sets how long Prometheus and Loki keep
  data, and both delete older data themselves. Prometheus was on its own default of 15 days.
  `PROMETHEUS_RETENTION_SIZE` adds an optional size limit.
- **Container output is capped** for every compose service at 5 files of `CONTAINER_LOG_MAX_SIZE`
  (default `50m`). It grew without limit before.
- **Operators:** Alloy mounts the Docker socket (`DOCKER_SOCKET`). Two new volumes, `loki-data`
  and `alloy-data`. The first deploy pulls `grafana/loki:3.4.2` and `grafana/alloy:v1.7.5`.

### Admin console — Grafana and Prometheus on the gateway's address

- **`/admin/grafana/` and `/admin/prometheus/`.** The gateway forwards both tools from its own port,
  for Operator keys, and the console's rail links to them under **Monitoring**. Until now they were
  reachable only on the host's loopback, which on a remote host meant an SSH tunnel.
- **A panel session cookie.** A browser tab cannot send the console's `X-API-Key` header, so the
  console trades its key for a cookie that only the panel routes accept
  (`POST /admin/api/panels/session`). The admin API still authenticates by header alone.
- **Compose:** Grafana now serves from the `/admin/grafana/` sub-path and Prometheus is told its
  external URL. Grafana pages on the published port moved to `http://localhost:3000/admin/grafana/`
  (old URLs redirect; the API, health check and datasource are unchanged). New variables:
  `GRAFANA_ROOT_URL`, `PROMETHEUS_EXTERNAL_URL`, `GRAFANA_ANONYMOUS_VIEWER`,
  `GATEWAY_PANELS_GRAFANA_URL`, `GATEWAY_PANELS_PROMETHEUS_URL`.

### Observability — per-key peaks and a per-tenant throttling alert

- **`gateway_key_open_streams` and `gateway_key_open_streams_peak`**, labelled `tenant` and `key`:
  the streaming responses a caller has open now, and the most it has had open at once since the
  gateway started. Nothing recorded a key's stream peak before, so a per-key stream cap could only
  be guessed, and a cap below the peak refuses traffic that is admitted today.
- **`peakRequestsInOneMinute` and `peakMinuteUtc`** on every row of
  `GET /admin/api/rate-limits/usage`. `requestsPerMinute` is an average over the window; the peak is
  what a rate cap has to clear. `scripts/rate-limit-cap-keys.py` prints it and names the keys a
  proposed cap would refuse at their busiest minute.
- **`GatewayTenantThrottled`.** Fires for one tenant when more than 10% of its rate-limit decisions
  over 5 minutes were refusals (at least 20 decisions, held 10 minutes). It carries the tenant slug
  as `team`, so an Alertmanager route can deliver it to that tenant's team.
  `GatewayRateLimitRefusing` is unchanged. Runbook:
  `docs/runbooks/rate-limit-admin.md#tenant-throttled`.

### Observability — metrics name the caller

- **`tenant` and `key` labels** on `gateway_inference_requests_total`,
  `gateway_inference_errors_total`, `gateway_inference_duration_seconds` and `gateway_tokens_total`.
  Prometheus could say a model was failing or slow but not for whom. `tenant` is the tenant slug
  and `key` is the label the API key was issued with, never the secret or its prefix. Queries that
  aggregate are unaffected; a query that selects one of these series without aggregating now
  returns one row per caller.
- **`gateway_rate_limit_decisions_total`** counts every decision of the inference limiter by
  `tenant`, `key`, `model`, `scope`, `control` and `outcome`, so a refusal ratio can be read per
  caller and per limit. `gateway_rate_limit_rejections_total` and the alert that reads it are
  unchanged.
- The number of callers with series of their own is bounded by
  `RateLimiting:UsageReportMaxKeys` (default 500). Past it a new caller is counted under
  `key="other"`. See `docs/observability.md#caller-labels`.

### Rate limits — refusals alert in Prometheus

- **`GatewayRateLimitRefusing`.** The console's `rate_limit_refusing` item had no Prometheus rule, so
  a gateway refusing most of its traffic alerted nobody who did not have the console open. The rule
  fires on the same numbers (10% of decisions over 5 minutes, at least 20 decisions, held 5 minutes),
  one alert per refusing limit kind. Runbook: `docs/runbooks/rate-limit-admin.md#refusals`.
- Alert rules now have `promtool test rules` cases under `deploy/prometheus/alerts/tests/`, run in CI.
- **`scripts/rate-limit-cap-keys.py`.** Every key of a tenant shares the tenant's bucket, so on a
  gateway with one tenant the busiest key decides who else is refused. The script plans an
  `api_key` rule for each key without one, as a share of the tenant tier, and applies it only on
  request, conditionally on the version it planned from.

### Observability — alerts are delivered, and the model servers are scraped

- **Alertmanager in the `observability` and `full` profiles.** The stack evaluated alert rules and
  sent the result nowhere. Prometheus now hands firing alerts to an Alertmanager that starts with
  it. Every alert goes to one receiver, `gateway-owner`, whose webhook URL is a one-line file,
  `deploy/docker/config/alertmanager-receivers/gateway-owner.url`. **Until that file exists nothing
  is delivered.** `ALERTMANAGER_CONFIG` points at your own config for a route per team
  (`alertmanager.teams.yml.example`). Published on loopback, port 9093.
- **A `vllm` scrape job** reads model servers from `deploy/docker/config/prometheus-targets/vllm*.yml`
  without a restart. With no file the job is empty.
- **`GatewayDown`** (no successful scrape for 2 minutes, or none ever) and
  **`GatewayBackendScrapeDown`** (a listed model server silent for 5 minutes), in
  `33pol-scrape.yml` with `promtool` tests. CI also loads the Prometheus and Alertmanager
  configuration the stack mounts.
- **`rate-limit-cap-keys.py --rate-only`** caps rpm and burst and leaves streams uncapped, for a
  gateway where no key's peak of open streams is known yet.
- `.env.example` and the runbook say how to turn on the deployment-level switch for load-aware
  enforcement. The console switch does nothing without it.

## [2.1.0] — 2026-09-28

### Usage & cost — filter by model, see each key's share

- **Model filter.** Usage & cost has a **Model** picker, and every usage endpoint (`/admin/api/usage`,
  `/events`, `/forecast`, `/export`) accepts `modelId` (exact match). Tiles, chart, rollups, ledger,
  forecast and exports all follow it.
- **Load by API key.** A new table shows, for the current filters, each key's requests, tokens and
  cost with its percentage of the total — pick a model to see which keys drive it. Requests sent
  without a key appear as one "anonymous" row. Backed by `GET /admin/api/usage/keys`, aggregated from
  the billing ledger.

### Rate limits — a switched-off rule is off, and a draft is never lost

- **A disabled `global`, `anonymous` or `auth_failure` rule no longer enforces its schedule windows.**
  A switched-off rule keeps its windows so the schedule survives the pause; the singleton scopes
  looked them up by identity alone, so an active window's tier became the live limit of a rule the
  console showed as off.
- **A weekly window lists each day at most once** (so at most seven). The list was unbounded and the
  overlap check quadratic in it: a 250 KB request cost minutes of CPU and was then accepted.
  **Note:** a stored window with a repeated day is now reported as invalid and its base tier applies
  until it is saved again.
- **Rate limits have their own configuration version.** They shared one with CORS, so saving a CORS
  origin made a pending rate-limit save fail as "changed by someone else". `PUT /admin/api/rate-limits`
  now answers with the version it produced (`ETag` and `version`).
- **The console never discards a draft on its own.** One save at a time; a save or a refresh that
  lands after a newer edit leaves that edit in place; on a `409` the draft is kept, the baseline is
  refreshed and the change list opens so saving again is a reviewed decision. What a refused save
  means is read from its HTTP status — a validation message quoting a key id containing "403" no
  longer locks the page read-only — and "unsaved" has one definition, which ignores plan and rule
  order.
- **Forms refuse what the server would refuse:** rpm 0 with a burst in every scope, a failed-sign-ins
  rule with no rate or a stream cap (the Streams input is gone there), `|` in a model id, over-long
  targets and plan slugs. An emptied numeric field is an error, not a zero.
- **The protective-limit warning describes replacement.** A configured `auth_failure` or `anonymous`
  tier replaces the default-tier fallback, so a higher number loosens it; the form said it "would not
  change what this scope allows". The "How much?" explainer (EN and FA) says the same.
- A refused save no longer surfaces as an Alpine expression error and a page error: the Save button
  consumes the rejection the page has already explained; `saveRateLimits` still rejects for callers
  that await it, and an unclassified error still surfaces.

### Admin console — rate limits explained, in English and Persian

- **The Rate limits page now carries its own help.** A guide drawer (ten sections: what rate
  limiting does here, the three numbers, tiers, the eight rule scopes, how rules combine, schedule
  windows, the calendar, saving, worked examples, troubleshooting) opens from the status card or
  from a `?` in the rule, tier, window and new-rule drawers, scrolled to the matching section. Every
  concept on the page and every field group in the forms has a collapsible explainer with a worked
  example, and the new-rule wizard explains the highlighted scope before the operator commits to it.
- **English or Persian**, switchable from the guide header, the status card and the foot of every
  explainer; the choice is remembered per browser. Persian renders right-to-left with a
  script-appropriate font fallback; the rest of the console is unchanged.
- Content lives in one module, `admin-rate-limit-help.js`; `scripts/check-rate-limit-help.mjs`
  asserts both languages carry the same keys and every scope, and
  `scripts/render-rate-limit-help.mjs` renders the guide to `docs/rate-limit-guide.{en,fa}.md`.

### Operability (breaking) — readiness means "proven reachable", and the demo registry no longer ships

Three related defects let a gateway that could serve nothing look perfectly healthy.

- **`/health/ready` no longer counts a backend it has never probed.** It asked
  `IsBackendHealthy`, which answers `!Gateway:HealthCheckStrictMode` — `true` by default — for a
  model the sweep has not reached a verdict on. A pod therefore passed its readiness gate and took
  traffic on every rolling restart before a single upstream had been contacted. Readiness now reads
  the stored probe result, so an unprobed backend is not ready. **Deployment note:** a pod is
  unready from boot until its first successful probe. The sweep runs immediately at startup, so that
  is about a second for a reachable upstream — but a pod whose upstreams are unreachable now stays
  out of its Service, which is the point. The Helm chart exposes `probes.readiness.*` to tune it.
  Routing is unchanged: `HealthCheckStrictMode` still governs whether the router will *use* an
  unprobed backend, which is a deliberately separate and more optimistic question.
- **The response gained `configuredBackends` and `probedBackends`** alongside `healthyBackends`, so
  a cold start is distinguishable from an outage. An empty registry deliberately stays *ready*: it
  is an install state, not an outage, and failing readiness there would pull a single-replica pod
  from its Service exactly when an operator needs the console to add the first route.
- **`config/models.json` is no longer published.** Its two routes point at the gateway's own listen
  address, answer their own health probe, and so reported healthy forever — a fresh install came up
  with two fictional working backends. It remains in the build output for local runs and tests, and
  is absent from every `dotnet publish`, so the container image and release tarball both ship
  without it. **A fresh install now starts with an empty registry**; seed it with
  `Gateway:ModelsConfigPath` or add routes through the admin API.
- **`gateway_models_configured` is a new gauge, and `GatewayNoHealthyBackends` gained
  `or absent(gateway_backend_health)`.** `max()` over an empty series returns no samples rather than
  0, so the outage alert silently never fired for a gateway with no routes at all. The new
  `GatewayNoModelsConfigured` alert distinguishes "no backends" from "backends are down".
- **A route pointing at the gateway's own listen address is now unhealthy** with an explanatory
  error instead of certifying itself, and it skips the failure grace period — it is a configuration
  fault, not a flap.

### Security (breaking) — a gateway with no database no longer serves its control plane

`appsettings.json` ships an empty `ConnectionStrings:GatewayDb`, and a container leaves
`ASPNETCORE_ENVIRONMENT` unset, which means Production. That combination started cleanly and served
the entire admin API — rate limits, CORS, the captured error stream, the traffic profile, config
reload — to anyone who could reach the port. The fail-closed guard that was meant to prevent it
existed, but lived inside a hosted service registered only on the branch taken when a connection
string *was* configured, so it could never run in the one configuration it was written for.

Two changes, both of which may affect an existing deployment:

- **A gateway with no connection string refuses to start outside Development.** It happens during
  service registration, before Kestrel binds a port. To run without a database deliberately, set
  `Gateway:Security:AllowAnonymous=true` (env `Gateway__Security__AllowAnonymous`). The security
  options — including the key-pepper strength check — are now validated in this configuration too,
  so a host that relied on the published `dev-pepper-change-me` default outside Development will
  also refuse to start.
- **Disabling authentication no longer authorizes the control plane.** It grants anonymous
  *inference*, which is what the mode is for. `Admin` and `Operator` are refused to an anonymous
  caller in every configuration, so on a gateway with no key store the admin console and admin API
  are unavailable rather than open, and `/stats` and `/metrics` answer `401` — set
  `Gateway:Metrics:AllowAnonymous=true` or configure a scrape token to keep scraping such a host.

Health and readiness probes, anonymous inference and `publicAccess` models are unchanged. See
[docs/security.md](docs/security.md#running-without-authentication).

### Scheduled rate-limit windows and a redesigned Rate limits page

- Scoped rules can carry **schedule windows**: `once` (from an instant, optionally until another; open-ended is a step change) and `weekly` (days, local start and end, IANA zone). The base tier applies whenever no window is active or a window cannot be evaluated; a `once` window outranks a `weekly` one unless a `priority` says otherwise; same-kind overlaps are refused at save time. Windows are projected into the live configuration lazily, with daylight-saving handled by the zone, and every plan cache misses when a window begins or ends.
- `GET /admin/api/rate-limits` carries `schedule` per rule (omitted on a `PUT` keeps the stored windows, `[]` removes them); `GET /admin/api/rate-limits/schedule` reports effective tiers, clipped occurrences and transitions for a range; `POST /admin/api/rate-limits/windows/preview` checks a window before it is saved.
- **Settings → Rate limits** is redesigned around *read first, edit on demand*: a status band with real enforcement and adaptive switches, tier cards, one rules table with an **In force now** column, a calendar with a current-time marker, past and clipped segments, **Preview at** and **Coming up**, and drawers for tiers, rules, windows and a four-step new-rule flow with target suggestions. A sticky bar appears only while there are unsaved changes (Discard, Review changes, Save); reload and read-only states are preserved.

### Security — credential guessing could still make the gateway pay for every guess

An address past its `auth_failure` budget is refused unless it can prove a credential, so a shared
address is not a lockout for the key-holders behind it. Proving one is not free, though: a key the
gateway has never seen misses the validator's caches and costs a database read, so an attacker
rotating random keys kept forcing that read on every guess and the limiter only shortened the reply.
The proving is now bounded too — an over-budget address may have `AuthFailureProbeMultiplier` times
the `auth_failure` rate validated per minute (10× by default), and past that everything is refused
with nothing looked up at all. A key that authenticates is answered from cache, so it hands its
token straight back and a real client behind a busy NAT never reaches the allowance.

Requests carrying **no** credential are out of this limiter entirely. They were being refused by a
budget they could never spend into: behind a NAT or an ingress without `ForwardedHeaders`, one
client retrying a stale key locked every anonymous caller of a `publicAccess` model out of the
gateway. Uncredentialed traffic is metered by the `anonymous` tier, which is the limit that applies
to it.

The auth-failure budget is also no longer switched off by the rate-limiting master switch. That
switch is how an operator stops shaping client traffic during an incident, and it was taking a
security control down with it. It has its own setting, `RateLimiting:AuthFailureProtectionEnabled`
(default `true`).

### Fixed — anonymous traffic could exhaust a public model's budget for paying tenants

A `model` rule is the model's gateway-wide capacity, shared by everyone who uses it. With a
`publicAccess` model, unauthenticated callers charged that same bucket — each one individually
inside its per-address `anonymous` tier, and the model's rule exhausted all the same, so every
granted tenant saw 429s for a model they pay for. Anonymous requests now count against a separate
bucket sized by the same rule; the model's exposure to the upstream is bounded by the per-model
bulkhead, which is the control that protects it.

### Fixed — an anonymous flood was buffered and JSON-parsed before any limiter saw it

Public-model detection has to run ahead of authentication, and it reads the request body to do its
job — so while any model was `publicAccess`, every inference POST was buffered and parsed before a
single limiter had looked at it. The cheapest thing a limiter does was happening after the most
expensive thing the gateway does on a refused request. An uncredentialed request whose address has
already spent its anonymous budget is now answered before any of that. It is a peek, not a debit:
the token is still taken by the limiter proper against the same partition, so nothing is charged
twice.

### Fixed — the admin API and model listing had no rate limit at all

`/admin/api/*` and `/v1/models` are requests the gateway answers itself, and nothing bounded them:
a key could poll an endpoint that reads the database as fast as it liked. They are now charged one
token against a per-caller bucket sized by the new `RateLimiting:ControlPlane` setting (600 rpm +
120 burst; `0`/`0` switches it off). It is deliberately not the caller's inference tier and not
editable from the console — a tenant tier is a decision about forwarded traffic, and applying it
here would mean an operator who tightened it could no longer reach the console to loosen it again.
The `global` rule is untouched for the same reason. The static console under `/admin` is files and
is not metered.

### Fixed — a shared limit escalated the wrong caller's backoff

The adaptive governor lengthens a partition's `Retry-After` the longer it keeps being refused, on
the premise that a client refused over and over is retrying too fast. That premise only holds for a
limit the caller alone can exhaust. Refusals from the `global` and `model` scopes — the gateway
being busy — were escalating the individual caller, so a tenant well inside its own tier, sending
one request a minute, was told to wait a minute for a limit it was never over. Only caller-scoped
refusals (`tenant`, `api_key`, and their model pairs) escalate now.

### Fixed — a stream-concurrency refusal told every client to retry in one second

The router recorded the refusal with the governor and then never read what the governor computed:
only the rate path consulted it, so a client pinned purely on a concurrency cap sat at
`Retry-After: 1` however long it had been pinned. That answer also carried none of the
`X-33pol-RateLimit-*` headers every rate refusal carries, so the client could not see which cap had
refused it or how many slots were left. Both are now the same as the rate path's.

### Fixed — the partition ceiling handed spent buckets a fresh one

Evicting a rate-limit partition resets its bucket, and the ceiling evicted strictly by last-seen —
so a caller half-way through its budget got a full one whenever a flood of new partitions pushed the
table over 50 000. Eviction now takes partitions sitting at capacity first, which have nothing to
win from a reset and, because a quiet bucket refills, are almost all of the idle end of the table.
If it still has to drop a spent one it says so with a warning naming the ceiling.

### Fixed — a client that stopped reading held the whole forward open

The write of response bytes to the client observed only the client's abort token, so nothing in the
application bounded it. A consumer that kept the socket open and stopped reading applied backpressure
through to the upstream read and held everything the forward owns with it: the upstream connection,
the per-model bulkhead slot, the stream-concurrency slot and the budget reservation. The only thing
ending such a request was Kestrel's `MinResponseDataRate`, a host default the gateway never configured
and one operators commonly relax for long-lived SSE clients.

Each write now carries its own deadline, `Gateway:Resilience:DownstreamWriteTimeoutSeconds` (default
120, no "off" value). It is measured per write, so a client that keeps consuming is unaffected however
long the response runs, and it is classified separately from the upstream deadlines: a breach is
`client_write_timeout`, never counted against the circuit breaker, and distinct from a clean
`client_canceled` — a disconnect still wins whenever both have happened. Unlike `client_canceled` it
is recorded in the Errors tab, because a consumer stalling mid-response is how one caller starves a
model's concurrency. Gateway correctness no longer depends on any host data-rate default.

### Changed — headers with no response body now counts against the circuit breaker

`stream_idle_timeout` covered two different faults and neither was counted. Headers followed by no
response byte at all is now its own outcome, `upstream_first_byte_timeout`, and it *is* counted as
backend ill health: an SSE upstream writes its headers on admission, before scheduling and before
prefill, so they are no evidence that anything works, and producing nothing for the whole first-byte
allowance (five minutes plus a minute per megabyte of prompt, by default) is. A stall after real
tokens keeps the `stream_idle_timeout` name and stays uncounted, because the backend demonstrably
produced output. The breaker requires both an absolute failure count and a failure ratio over its
window, so a backend that is merely busy and still serving other callers does not trip on these.

### Fixed — a streaming request had 120 s to produce its first token, whatever its prompt

An SSE upstream (vLLM, SGLang, TGI) returns response headers the moment it accepts a request, before
scheduling or prefill. The gateway's prompt-scaled header allowance (`ForwardTimeoutSeconds` plus
`ForwardTimeoutSecondsPerRequestMegabyte`) was therefore spent in milliseconds on every streaming
request, and the wait for the first token fell to `StreamIdleTimeoutSeconds` alone: a hard 120 s
time-to-first-token ceiling that a large model under load, or a long-context prompt, legitimately
exceeds. In one production window it accounted for 162 of 354 recorded errors, 134 of them on a single
397B model, every one ending 120–128 s after the request started with nothing forwarded. The first
response byte now gets the remainder of the header allowance (never less than the idle gap) in both
response modes; the idle gap applies from the first byte on, as before.

The idle deadline also covered the write to the client. A client that stopped reading blocked the
flush, the timer fired, and the event was recorded as an upstream stall. Only upstream reads are on
that clock now; the write has its own, above.

Each stall record now says which deadline ran out, and carries `isStreaming`, `timeToFirstTokenMs` and
`responseBytesForwarded` (new columns on `gateway_errors`, shown per occurrence in the Errors tab).
The two fault shapes group separately.

### Fixed — request-body failures were recorded blind

`request_incomplete` records (a client that hung up mid-upload, or trickled the body below Kestrel's
minimum data rate) had no duration and no byte counts. The message now states how many bytes arrived
against how many were declared, and over how long, which is what separates a client-side timeout
from a proxy that buffers in pieces from a batch job that pauses between inputs. The exception
handler records a duration for everything it captures.

Kestrel's minimum request-body data rate is exposed as `Gateway:Resilience:MinRequestBodyBytesPerSecond`
and `MinRequestBodyDataRateGraceSeconds` (defaults unchanged: 240 B/s after 5 s; 0 disables).

### Fixed — the errors export dropped the upstream's own error text

The gateway captured the first 2 KB of every upstream 4xx/5xx body and showed it in the console, but
the CSV export omitted the column, so an offline review of forty upstream 400s had only the gateway's
generic message to go on. The export now carries `upstreamBodySnippet`. The hint on an upstream 400
no longer asserts a single cause ("check the model's type") over that text; it points at it.

### Added — an anonymous rate-limit tier

Unauthenticated traffic to a `publicAccess` model was held, per client address, to the *default*
tenant tier: thousands of requests a minute per address under the shipped configuration, with no way
to configure anything smaller without also tightening every authenticated tenant on the default
tier. A new `anonymous` rule scope (target `*`, `RateLimiting:Anonymous` in appsettings) now sets the
tier for anonymous callers; a fresh install seeds it at 60 rpm + 20 burst + 2 concurrent streams per
address. It composes like a `tenant` rule: `rpm: 0` keeps the default rate and applies only the stream
cap, and applies only where a caller could have presented a key — a gateway with authentication off
keeps the default tier for everyone. Rule seeding is a one-shot per database, so an upgraded deployment keeps the default-tier
behaviour until an operator adds the rule under Settings → Rate limits; the gateway logs a warning at
startup when a public model is registered and no `anonymous` rule exists.

### Fixed — auth-failure rate limiting: a shared address was a lockout, and the wrong things were charged

Once a client address had spent its auth-failure budget, every request from it was refused before
authentication — a valid key included. Behind an ingress without `ForwardedHeaders`, or a corporate
NAT, that made one client retrying a stale key once a second a denial of service against every
other caller on that address and against the operator's admin access. A spent budget now refuses
only requests that cannot prove a credential: the limiter authenticates the request itself, a key
that validates passes (and spends nothing), and the security layer reuses the cached result.

The budget was also charged on any downstream `401` or `403`: the router's 403 for a model the key
was not granted, and the `401`/`403` the forwarder copies verbatim from an upstream provider. A valid
key could therefore lock its own address out by asking for the wrong model, and an expired upstream
credential charged every client address on every request. The security layer now marks the requests
it refuses (`GatewayAuthContextItems.CredentialRejected`), and only those are charged. A `403` for a
recognised key — no grant, wrong role, wrong tenant — is no longer charged at all, since nothing is
being guessed.

### Fixed — rate limiting: a tenant rule with `rpm: 0` was enforced as one request per minute

Every scoped rule reads `rpm: 0` as "this rule does not limit the rate", and the runbook says so. The
`tenant` scope did not: a per-tenant override replaced the plan tier wholesale and was then floored at
1 rpm, so a rule written to cap one tenant's streams throttled that tenant to roughly one request a
minute. An override with `rpm: 0` now keeps the rate of the tenant's plan (or the default tier) and
contributes only its stream cap. Validation additionally requires `burst: 0` beside that zero, and
rejects a negative `rpm` on any scope, which the range checks previously never saw. Rows already
saved with `rpm: 0` behave correctly on upgrade; no migration.

### Added — API key archiving, and deletion only for keys that were never used

Key management had one destructive verb: revoke. A revoked key stayed in the working set forever, so
the list only ever grew, and the pressure that produces is a request for a delete button — which, if
granted naively, would let an administrator erase the credential that a month of billing events point
at.

An API key is now in one of four states (`active`, `revoked`, `archived`, `deleted`), derived from
`api_keys.RevokedAt`, a new `api_keys.ArchivedAt`, and the presence of the row itself. Migration
`ApiKeyArchiveAndLifecycle`.

- **A key with recorded usage can never be permanently deleted.** `DELETE /admin/api/keys/{id}`
  answers `409 key_has_usage` with the billing-event count and last-used timestamp, and tells the
  caller to archive it instead. Usage is three independent signals OR-ed — `LastUsedAt`, any
  `billing_events` row **over all time**, any `gateway_errors` row — because each covers a gap in the
  others. In particular the check does not go through the usage summaries, which are month-to-date
  and would report "never used" for a key last used last year.
- **A key that has never been used can be deleted**, once it is revoked and the request echoes the
  key's prefix back as `confirmKeyPrefix`. Requiring the revoke first closes the window in which the
  key could serve its first request between the eligibility check and the click.
- **Archiving** (`POST …/{id}/archive`, `/unarchive`) files an already-revoked key out of the list
  while keeping every usage record it earned. `GET /admin/api/keys` now omits archived keys unless
  `?includeArchived=true` — the one observable change for existing clients.
- **`api_key_lifecycle_events`** records every transition with its actor and survives the key: it
  holds no foreign key to `api_keys`, and snapshots the prefix and label, so `GET
  …/{id}/lifecycle` still answers for a key that has been deleted. The migration backfills a
  `Created` row for every existing key and a `Revoked` row for every revoked one, so the history is
  not blank for the credentials an audit asks about first.
- **Two guards on revocation**, both covering mistakes that cannot be undone from the console: a key
  may not revoke or delete **itself**, and a tenant's **last active admin key** may not be revoked.
  Batch revoke skips protected keys rather than failing the whole batch. The last-admin count is
  re-read after the write as well as before it, so two admins racing for the last two admin keys cost
  each other a retry rather than locking the tenant out of its own control plane.
- Audit gains `api_key.archive`, `api_key.unarchive` and `api_key.delete`. The delete entry carries
  the key's prefix, label, assignee, cost centre and timestamps, because after the row is gone its id
  resolves to nothing.
- Deleting a key also clears rate-limit rules scoped to it (`api_key`, `api_key_model`). Those name
  their subject in free text with no foreign key, so nothing else would ever have removed them.
- The Overview's key count now reports archived keys separately instead of rolling them into the
  total, so filing keys away shrinks the headline rather than inflating it.
- Admin console: a four-way status filter (active / revoked / archived / all), an Archived status
  chip, per-state row actions, and a delete dialog that requires the operator to type the key's
  prefix. Revoke and delete now use distinct icons — one leaves the key and its history behind, the
  other does not. Fixes a pre-existing clipping bug where the Status cell was too narrow for its own
  "Revoked" chip. The delete dialog now stays open if the request is refused, so a key that picked up
  its first request since the list loaded does not cost the operator the prefix they just typed.
- The lifecycle members of `IApiKeyRepository` — archive, unarchive, delete, restore, and the active
  admin count — throw `NotSupportedException` when an implementation has not provided them, rather
  than defaulting to a silent no-op. A write that reports success without happening would let the
  caller append a lifecycle event and an audit entry over a key it never touched.

### Added — model-, user- and combination-scoped rate limits

Rate limiting had one dimension: the tenant. Every API key a tenant held drew on one bucket, there was no way to bound a single expensive model or a single runaway credential, and `TenantOverrides` — the only per-customer lever the resolver knew about — had no table behind it, so on any database-backed deployment (which is every real one) that code path was dead and the map was always empty.

There are now six scopes: `global`, `tenant`, `api_key`, `model`, `tenant_model` and `api_key_model`, configured as a flat rule list through `PUT /admin/api/rate-limits` or the `RateLimiting` section of appsettings, and persisted in a new `rate_limit_rules` table (migration `ScopedRateLimitRules`).

- **The scopes compose; they do not override one another.** A request is admitted only when every scope that applies to it admits it, so adding a narrower rule can only ever tighten what a caller may do — and the outcome does not depend on the order rules were configured in, because there is no "most specific wins" tie-break to reason about. Precedence survives in exactly one place, inside the tenant scope, where override → plan → default still applies.
- **Admission is all-or-nothing.** Tokens are taken from each applicable bucket in scope order, and a later refusal hands back the ones already taken. Without that, a caller pinned by a narrow per-model limit would still spend its tenant-wide and gateway-wide budget on every retry, and one throttled model would eventually rate-limit that tenant everywhere else.
- **Evaluation runs in two stages.** Learning the model means buffering and parsing the request body; a caller already over its tenant or key budget must not be able to make the gateway do that. The body-independent scopes are evaluated first and gate the parse. With no model-scoped rule configured anywhere — the default, and every existing deployment — the second stage is skipped entirely and nothing reads the body here at all, so the feature costs nothing to anyone not using it.
- **Per-model rules key on the canonical model id.** Matching the name the client typed would let any alias walk straight past the limit set for the model behind it.
- **Stream-concurrency caps compose the same way**, taken and released across every capping scope in one operation, so a model's slots and a tenant's slots cannot be admitted independently and then disagree.
- `X-33pol-RateLimit-Scope` names which limit the budget headers describe — the one that refused, or on a success the one closest to refusing. With several limits in play a bare `Remaining: 4` is ambiguous, and "my key", "my organisation" and "that model" call for three different client responses.

### Added — load-aware enforcement, off by default

`RateLimiting:Adaptive` plus a runtime `adaptiveEnabled` switch (both must agree). Two narrow levers, neither of which can block a caller outright:

- **Model factor.** While a model is saturated — read from its existing bulkhead occupancy and queue depth, and its circuit breaker — its per-model rules are scaled down by additive-increase / multiplicative-decrease with a hold band between the watermarks, so it converges instead of oscillating. Clamped to `[MinFactor, 1.0]` at the governor and again where it is applied: **adaptation can only ever enforce more strictly than configured, never more loosely.** Switching it off restores the configured limits on the next request rather than leaving models pinned at their last reduction.
- **Partition backoff.** A caller that keeps being refused is told to wait longer, geometrically to a ceiling, with jitter so a crowd refused together does not return together. A client in a retry storm is the most expensive rejected traffic there is — it pays the full admission cost, is refused, and immediately returns — and lengthening the wait is the only response that actually reduces load. It escalates only past a threshold and resets on that partition's first admitted request, so an ordinary burst never notices it.
- `X-33pol-RateLimit-Adaptive` is sent **only** while a scope is being held below its configured rate, so its absence answers "am I being enforced as configured?".
- Nonsense gains in appsettings (a high watermark under the low one, a decrease factor above 1, a floor above 1) are clamped into a stable range at startup rather than becoming an incident.

### Added — rate-limit usage reporting

`GET /admin/api/rate-limits/usage?minutes=60&take=25`, and a card under Settings → Rate limits: per-user-per-model request volume, the same numbers rolled up by user, model and API key, limit hits attributed to the identity the refusing scope actually counts, observed load against the limit in force, what the adaptive governor is doing and why, and partition-table occupancy against its ceiling.

Bounded per-minute rings in memory, not rows in the database: admission decisions arrive at request rate, and persisting one per decision would put a write on the hot path and make the busiest partition the most expensive one to meter. Past the key ceiling new keys are ignored rather than evicting existing ones, so a flood of one-off callers cannot blank out the tenants an operator is watching. Durable long-horizon usage already lives in the billing rollups; this answers what those cannot — how each caller sits against its *limits*, right now.

New metrics: `gateway_rate_limit_adaptive_factor{model}`, `gateway_rate_limit_partitions{dimension}`, `gateway_rate_limit_backed_off_partitions`. `gateway_rate_limit_rejections_total` now carries the scope in its `reason` label. Deliberately no tenant or partition label anywhere — the anonymous partition key is unbounded, and a per-partition time series is how a metrics backend is taken down.

### Fixed — scoped rate limits: configuration that was ignored, a shared bucket anyone could drain, and a report measuring the wrong number

- **Scoped rules written in `appsettings.json` were silently discarded on every database-backed deployment.** The bootstrap seeded the default tier and the plan tiers and nothing else, while the live config snapshot is loaded from the database — so `Global`, `Tenants`, `ApiKeys`, `Models`, `TenantModels`, `ApiKeyModels` and `AuthFailure` were bound from configuration, counted in the "seeded rate-limit settings" log line, documented in the runbook, and then never enforced. The auth-failure tier above was among them, which meant the credential-guessing budget it exists to impose did not apply unless someone re-entered it through the admin API. The bootstrap now seeds `rate_limit_rules` and `AdaptiveEnabled` too, stamped by a new `rate_limit_defaults.RulesSeededAt` so it happens exactly once: an operator who deletes every rule through the admin API has made a decision, and a restart must not quietly restore the appsettings set. A database created before the rules table existed is backfilled from configuration once on upgrade. A malformed entry is logged and skipped rather than refusing to boot.
- **An ungranted caller could deny a model to every tenant that was granted it.** The `model` scope's bucket is shared by all callers of that model, and model grants are enforced one middleware later — so any authenticated key could spend a model's entire gateway-wide budget on requests it was always going to be answered `403` for, at nothing more than its own request rate, and every legitimate tenant saw `429`s. Model-scoped buckets are now charged only to callers the model is granted to, from an in-memory cache lookup on the same conditions the router applies. The identity scopes are still charged, so the attempts are not free.
- **The usage report's rpm columns held bucket capacity, not the sustained rate.** Capacity is `rpm + burst`, so `utilization` compared an observed per-minute rate against a number inflated by the whole burst allowance and systematically understated how close a caller was to its limit — in the column an operator reads to decide whether a tier needs raising. Both `configuredRpm` and `effectiveRpm` now carry the rate the rule actually configures.
- **A streaming refusal corrupted that caller's limit columns.** The router recorded a concurrency rejection with `MaxConcurrentStreams` in both rpm fields, and the tier a key is held to is last-writer-wins — so one refused stream replaced a key's real limit with a number of streams until the next rate decision happened to overwrite it. A concurrency decision now reports no rate at all, and the tracker ignores a write that carries none.
- **`X-33pol-RateLimit-Adaptive` reconstructed the configured rate by dividing capacity by the adaptive factor**, which does not invert the scaling: rpm and burst are rounded independently and both floored. Both numbers are now read off the rule, and both are rates rather than one being a capacity.
- **`totals.rateRejected` and `totals.concurrencyRejected` were hard-coded zeros** in a published JSON contract, so the report stated that no concurrency refusals had happened whether or not any had. They are now counted, from the same single dimension the totals come from, and the split is shown in the admin UI.
- **Stream-concurrency refusals never reached the adaptive governor.** The rate limiter recorded a *provisional* admission a few frames before the router refused the request, and an admission clears a partition's backoff — so a client pinned on a concurrency cap sat at zero consecutive rejections forever and its `Retry-After` never escalated, however hard it retried. The governor now hears the request's final outcome, taken where the last gate is.
- **The backoff table had no ceiling.** One entry per refused partition, and anonymous traffic partitions by client address block, so a broad refusal storm grew it without bound between maintenance ticks — the exact failure the store's own partition table is capped against. It is now held to 20 000: past the ceiling a partition is untracked (it still gets the bucket's `Retry-After`, just not a lengthened one) rather than an existing entry being evicted, which would make a flood of one-off sources a way to clear the penalty on a repeat offender.

- **A stray space in an `appsettings.json` rate-limit key stopped the gateway starting.** The seed validated one rule at a time, so the duplicate check got a fresh set on every call and never fired, and it pre-trimmed the target, which hid the whitespace the validator would otherwise have rejected. `"gpt-4"` and `"gpt-4 "` are two configuration keys and one `(scope, target)`: the unique index refused the insert, the exception escaped `EnsureInitializedAsync`, and no rate-limit configuration was seeded at all. The set is now validated as a whole, duplicates and malformed entries are warned about and skipped, and ordering is fixed by scope and then target so two gateways booted from one file seed the same rows.
- **Configuration past the 2 000-rule ceiling is truncated rather than seeded.** Seeding past it left the database in a state the admin API then refused to accept back — and the admin UI always submits the full rule set, so an operator could not save *any* rate-limit change, including switching enforcement off, without deleting rows by hand.
- **A per-tenant rule may now name the tenant by slug as well as by id.** The `tenant` and `tenant_model` scopes matched only on the tenant id — a GUID — while every operator-facing surface invites the slug they know the customer by. A slug-targeted rule was accepted by validation, written to the database, listed by the admin API and shown in the UI, and then silently never matched anything. Both spellings are matched now, the id first; the bucket is keyed on the id either way, so which spelling a rule was found by never changes what it counts against.

### Changed — the wallboard is a display now, not a set of hidden elements

`#/dashboard?wall=1` was thirteen lines of CSS: hide the chrome, enlarge one figure, trim the tail to ten rows. Everything a wallboard actually has to do — stay legible from across a room, stay lit, stay honest about whether its numbers are current, and stay cheap enough to leave up for a month — it did not do.

- **One type lever instead of one big number.** Only `.vital-value` used to scale, so the labels beside a 52px figure, the whole live tail, the backend rows and the attention text all stayed at desk-reading size. Every size in the console is a `rem` against the token scale, so the mode now scales the root — `clamp(17px, 1.05vw, 30px)` — and the entire design system follows it at once. The handful of sizes fixed in px (status dots, icons, meter heights) are restated in `em`.
- **A header built for a room.** The page eyebrow, the `Overview` title and the two paragraphs explaining which tenants the figures cover are all things you can only read at a keyboard; they are replaced by a bar carrying the gateway, backend health, the trailing window, the live badge and a clock, at board scale.
- **It says when it is lying.** A rejected key, a failed refresh, or simply nothing arriving for 20s now drains the figures to grey and raises a band across them saying how old they are. A desk session gets a one-line notice for this, which nobody standing eight metres away can read; a board that keeps rendering last night's numbers in 100px type is worse than a blank screen.
- **A paused feed no longer freezes the board silently.** **Pause** lives in the filter row the wallboard hides, so a feed frozen at a desk and then thrown on a wall sat there with nothing saying it was frozen and no control able to release it. Entering resumes it and says so. Tail filters are *kept* — a board deliberately pinned to one model is a real setup — and the narrowing is now stated on the board rather than making a filtered tail read as the whole gateway.
- **Attention is not foldable and does not honour dismissals.** Both are gestures made by someone who could see the item; an unattended board that hides alerts because of a click made hours ago in the same browser profile is not a monitor. One critical item also rings the whole screen, which reads from further away than any text.
- **Fullscreen and Screen Wake Lock.** The **Wallboard** button takes fullscreen (it has the user gesture the API requires; a URL-driven board stays windowed and offers a button) and holds a screen wake lock, re-taken on every `visibilitychange` because the browser drops it whenever the document is hidden and never gives it back. The corner hint reports whether the lock actually took, which is not otherwise guessable. `Esc` still exits, but now behind every dialog in the shared handler rather than from a window listener that fired on every other tab.
- **Cheap enough to leave up.** Four of the five database-backed cards are hidden by the mode and were still being queried every 30s, for ever; only the policy card is now polled, and the full set is refetched on exit. The tail asks for twelve rows rather than fetching twenty-five and hiding fifteen.
- **Survives a deployment on one panel.** The cursor and the two remaining buttons fade after 8s of stillness, and the content shifts by one or two pixels between four positions over a quarter of an hour — held, never slid, and off entirely under `prefers-reduced-motion`.
- **Nothing destructive is left on screen.** "Clear errors" and the per-row actions leave the board with the rest of the keyboard-only controls; the policy card keeps its totals and its rejections-by-reason bars and drops the per-tenant, quota and unknown-model detail; the live tail keeps six of its twelve columns (time, model, status, tokens, cost, duration) and drops the fixed layout whose column shares were chosen for twelve.

### Fixed — rate limiting: an IPv6 bypass, a dead config path, and a sweep on the request thread

- **An IPv6 caller could mint unlimited buckets.** The anonymous partition keyed on the full 128-bit address, but a single subscriber is routinely handed a `/64` or shorter — so one client could take 2^64 distinct partitions, each with its own full bucket, and never be limited. Worse, the churn walked the partition table into its ceiling, and eviction resets a bucket, so legitimate callers had their limits reset as collateral. IPv6 now collapses to its `/64` prefix; IPv4 keeps the whole address, and an IPv4-mapped address is normalised so the same client does not land in a different bucket depending on how the listener was bound.
- **`TenantOverrides` never did anything on a database-backed deployment.** The resolver read it, the admin API had no field for it, and `GatewayConfigStore` never populated it — so the per-tenant lever was dead everywhere it mattered. Per-tenant rules are now first-class, persisted, and editable.
- **`RateLimitsConfigSection.Defaults` held nulls for every map.** `Defaults` was initialised above the `EmptyMap` field it referenced, and static field initialisers run in declaration order — so a snapshot falling back to defaults carried null `Plans` and `TenantOverrides`. Nothing enumerated them before, which is the only reason it had not surfaced.
- **Sweeping the partition table is off the request path.** It ran inline on whichever request tripped an operation counter, so one request in a few hundred paid an `O(live partitions)` scan and, past the ceiling, a copy-and-sort of up to 50 000 entries — invisible in a mean and very visible at p99. A background maintenance service now sweeps on a timer (`RateLimiting:MaintenanceIntervalSeconds`, default 10). `InMemoryCompactionEveryOperations` and `InMemoryCompactionMinIntervalSeconds` are gone with the mechanism they tuned.
- **`ConcurrentDictionary.Count` is off the hot path too.** It takes every bucket lock, and the ceiling check called it every 256 acquires. Live counts are now tracked alongside the dictionaries.
- **`LastSeenUtc` no longer takes the per-partition lock.** The sweep sorts by it, so ordering 50 000 partitions meant 50 000 lock acquisitions for a value whose staleness only decides which of two equally-idle partitions goes first.
- **Requests that fail authentication have their own tier** (`RateLimiting:AuthFailure`, default 60 rpm / 20 burst) rather than borrowing the default one. A default sized for legitimate traffic let one address make thousands of credential guesses a minute, which is not a limit on guessing in any useful sense. Left unset, the default tier is still used, so existing deployments behave exactly as before.
- **A scoped rule that enforces nothing is rejected** rather than silently accepted, as are duplicate `(scope, target)` pairs, malformed `subject|model` targets, and targets with surrounding whitespace — each of which produces a rule that looks configured and never fires.

### Fixed — rate limiting: two ways past it, and an unbounded partition table

- **A body the router would reject no longer buys a free request.** `RateLimitMiddleware` answered `invalid_json` / `missing_model` from the cached parse *before* debiting the bucket, so a tenant could send malformed payloads — up to `MaxRequestBodyBytes`, each fully buffered and parsed — at any rate it liked and never be limited. The debit now happens first; the early answer is still given, it just costs a token like every other request. (The bypass only existed while some model was `publicAccess`, since nothing else populates the parse cache — which is itself why it moved: the same deployment behaved differently depending on an unrelated model flag.)
- **Requests refused by authentication are now rate limited.** The limiter runs behind the security middleware because it needs the tenant a key resolves to, so everything the security middleware turned away — a wrong key, or none — reached no limiter at all and could be retried as fast as the network allowed. A new `AuthFailureRateLimitMiddleware` wraps the security middleware and charges the *outcome*: every request on an inference or `/admin/api` path peeks at a per-client-address budget on the way in and is refused `429` once it is empty, and only the ones answered `401` or `403` are charged a token. Traffic that authenticates is untouched and metered against its tenant as before. The budget is the default tier, in a partition of its own, and the rate-limit master switch governs it. Note the blast radius: once an address has spent its budget the next request from it is refused before authentication, good key included — so `Gateway:ForwardedHeaders` matters more than it did, since an unconfigured proxy makes every caller share one address.
- **A backwards clock step no longer grants a refill windfall.** The bucket wound its refill anchor *back* to the earlier reading whenever time arrived out of order, so the span between the two readings refilled a second time on the next call. Time arrives out of order routinely — two concurrent requests read the clock in one order and reach the lock in the other — so this leaked tokens continuously in proportion to thread interleaving. The anchor now only ever moves forwards.
- **The partition table has a ceiling** (`RateLimiting:InMemoryMaxPartitions`, default 50 000). Anonymous traffic partitions by client address, so a caller spread across an address range minted one entry per address and held it for the whole retention window. Passing the ceiling forces a sweep and then evicts least-recently-seen partitions down to it — a partition being actively rejected is touched on every rejection, so it sorts last and cannot be evicted (and handed a fresh bucket) by a caller flooding the table.
- **Compaction no longer scans on a fixed operation count alone.** A sweep walks every live partition on the request thread that triggered it, which under load meant a full scan several times a second. It is now also floored by wall-clock (`RateLimiting:InMemoryCompactionMinIntervalSeconds`, default 5) and serialised by a single-sweeper latch, and the count check that drives the ceiling sits behind the operation counter rather than on every acquire. Passing the ceiling overrides the floor.
- **Compaction can no longer drop the wrong entry.** Both sweeps checked the value and then removed by key, so an entry replaced between the two steps was dropped instead — discarding a freshly created bucket (a full-bucket reset for its partition) or a stream state holding slots (a lost release). Both now remove by value.
- **A rejected stream-slot acquire drives compaction**, as a rejected request already did; a gateway whose traffic is all refused streams never swept at all.
- **The router resolves its tier from the tenant slug, not the partition key.** They are the same string for authenticated traffic, but an anonymous partition is `anon:<address>` — passed as a tenant slug it looks for an override under a key no tenant can hold, and would disagree with the tier `RateLimitMiddleware` picked for the same request.

### Added — rate-limit budget headers

- Every answer on an inference path carries `X-33pol-RateLimit-Limit`, `-Remaining` and `-Reset`, so a client can pace itself instead of discovering the limit by being refused. Vendor-prefixed deliberately: the upstream provider's own `X-RateLimit-*` headers are copied onto the response afterwards and would silently replace an unprefixed name with a number about a different limit.

### Changed — rate-limit documentation

- `maxConcurrentStreams: 0` means **unlimited**, not "streaming denied" — an operator setting it to zero to stop streaming removed the cap instead. Now stated on `RateLimitPolicy`, in the validation reference, and on the Settings → Rate limits card. Likewise that a tier is a **tenant-wide** budget every one of that tenant's API keys draws on.
- `docs/runbooks/rate-limit-admin.md` described a `PUT` that merged into `appsettings.json` and reloaded via `IOptionsMonitor`. It has written database rows and refreshed the config snapshot since the migration, and the rollback steps were wrong as a result. Rewritten, with the in-memory store's tuning keys documented.

### Changed — request-path and Overview overheads

- **The Overview no longer aggregates the whole 24-hour ring on every read.** Each live-stream frame rebuilt four windows for the gateway and for every tracked model, and each window scanned all 1440 minute buckets and filtered — a 5-minute window cost 1440 bucket reads instead of 5. That ran under the same lock every request completion takes, so completions queued behind the console's rendering. Windows now walk only the minutes they cover, and the sum of the *completed* minutes is cached until the minute rolls over. Measured on a 64-model registry: **5.28 ms → 0.44 ms** per snapshot build. Only completed minutes are cached, never the minute in progress, so a read still reflects a write that landed microseconds earlier.
- **Inference request bodies stay in memory up to `Gateway:Resilience:RequestBufferThresholdBytes`** (new, default 256 KB) instead of ASP.NET's 30 KB default. The gateway reads each body two or three times — the routing parse, the length behind the forward allowance, and the send — so an ordinary long-context request was written to a temp file and read back from disk on each. Worst-case memory is the threshold times the per-model bulkhead.
- **Model resolution no longer takes a process-wide lock.** `TryGetModel` runs once per inference request and `GetAllModels` once per live-stream frame; both locked the registry and cloned. The routing table is only ever swapped wholesale, so readers now take a volatile snapshot with no lock. Callers still get a cloned `ModelConfig`, so nothing can edit the live table.
- The idle deadline on a response body is re-armed at most once a second rather than once per forwarded chunk — a token stream was rescheduling a timer several times a second. The effective idle gap can only shorten, never lengthen, and by at most that floor.
- The forwarder sends the request body through replayable content, matching what the aliased path already did, so both forward paths behave the same if `HttpClient` retries onto a fresh connection.
- Priced usage now finds its feed row in one pass instead of walking the recent-request queue twice per usage event.

### Fixed — a slow backend no longer degrades into a total outage

Two admission controls turned "the model server is slow" into "the model answers nothing at all". Both refuse requests wholesale, before anything reaches the upstream, so when they misfire the whole model is down for every caller.

- **A half-open circuit-breaker probe no longer holds the model shut for its whole duration.** A tripped breaker admits one probe and refuses everyone else until that probe reports back — but here a probe *is* an inference, which legitimately runs for minutes. A breaker that tripped during a slow patch therefore stayed shut for the probe's duration rather than for `CircuitBreakerBreakDurationSeconds`, and if the probe timed out it re-opened and did it again. The permit is now reclaimed after `Gateway:Resilience:CircuitBreakerHalfOpenProbeTimeoutSeconds` (new, default 30) so traffic resumes trickling through, and the reclaim is logged — the condition was previously invisible.
- **One failed health probe no longer takes a backend out of service.** An unhealthy backend is refused at admission, so a single slow sweep was a full outage for that model until the next successful one. The probe endpoint is served by the same process that is generating, so a saturated model server answers it slowly precisely when it is busiest: the probe failed *because* the model was loaded, and the gateway responded by refusing all of its traffic. A backend is now marked down only after `Gateway:HealthCheckUnhealthyThreshold` (new, default 2) consecutive failed sweeps, and one success restores it immediately — slow to condemn, fast to forgive. The observed status and error are stored throughout, so a degradation shows on the Backends card as it builds instead of appearing only once the backend is already refused.
- **The health probe's timeout is configurable** and now defaults to 15s rather than a hard-coded 10s (`Gateway:HealthCheckTimeoutSeconds`), and each backend's last working probe path is tried first on the next sweep — a backend without `/v1/models` previously walked the whole probe list, at the full timeout per miss, on every sweep.
- The startup log now states the breaker and health-sweep settings alongside the existing admission limits, since these are what decide how a slow model server degrades.
- The forwarder disarms its header deadline once response headers arrive. This is hygiene rather than a behaviour fix — verified against a real socket, `SocketsHttpHandler` does not tear a response body down when the send token is cancelled after headers are read — but it removes a pointless timer per in-flight request and the latent whole-exchange deadline it represented.


### Added — stop a model route from the admin panel

- **Model routes carry a state.** `ModelConfig.state` is `serving` or `stopped` (`ModelRouteStates`), persisted in a new `model_routes.State` column (migration `ModelRouteState`, existing rows backfilled to `serving`). A registry entry without the field — every `models.json` and every row written before this — loads as `serving`.
- **Stop / start endpoints.** `POST /admin/api/models/{id}/stop` and `POST /admin/api/models/{id}/start` (Operator-only, accept an id or an alias, idempotent, audited as `model.stop` / `model.start`). They are a dedicated mutation rather than a `PATCH`, so taking a model out of service cannot race with — or overwrite — a concurrent edit of its URL, aliases or credential. Saving the model drawer never changes state, so an unrelated edit cannot put a stopped route back into service.
- **A stopped route is not served.** It is excluded from `GET /v1/models` (every listing view, including the anonymous inventory) and answers `404` on `GET /v1/models/{id}` by id and by alias; inference for it is refused at admission with `404 model_not_found` naming the stop, so nothing reaches the upstream. Refusals are counted under a new `model_stopped` rejection reason.
- **A stopped route is not probed.** The health sweep skips it and forgets its last verdict, so it neither burns a connection per interval nor raises errors and attention items for a backend an operator deliberately took out of service. `GET /admin/api/backends` gains `state`, and the Backends table reads *Stopped* rather than a frozen verdict.
- **Admin panel.** Routing → Models gains a **State** column and per-row **Stop** (behind a confirm dialog) / **Start** actions. Stopping keeps the route's aliases, upstream credential, pricing and per-key grants — the reversible alternative to **Remove**.

### Added — admin Overview: windows, attention, health, FinOps, policy, wallboard

- **Trailing windows and percentiles.** The Overview's vitals now read from an in-memory windowed store (`1m`/`5m`/`1h`/`24h`, picker in the header, `#/dashboard?window=5m`): requests and throughput, error rate, **latency p95** (p50/p99) instead of the lifetime mean, and a new **TTFT p95** tile. Sparklines come from a server-side per-minute series (`summary.series`) so they survive a reload. Lifetime counters are unchanged; an older gateway falls back to them labelled *lifetime*. (`Gateway:Overview:WindowedStats`)
- **Attention list.** `summary.attention` ranks conditions an operator should act on — error rate, unhealthy backends, open circuits, saturated bulkheads, usage-writer backlog/drops, parse failures, reconciliation drift/stall, budgets, quotas, unpriced models, undecryptable secrets, stale backups, expiring/idle keys — with the same thresholds as the shipped Prometheus rules (`Gateway:Overview:Attention`), `for`-style hysteresis, and deep links into the console.
- **Backends & health card.** `summary.backends` carries probe result with *since when* (`BackendHealth.LastTransitionUtc`), circuit state with opened-at and failure counts (`CircuitBreakerModelState` widened), bulkhead in-flight/queued/ceilings (new `IBulkheadStateSource`), and 5-minute error rate and p95 per model. `GET /admin/api/backends` now includes `statusCode`, `error`, `lastCheckedUtc`, `lastTransitionUtc`.
- **Policy pressure.** Rejections are recorded with their reason, tenant and model (`IGatewayMetricsCollector` overloads with default bodies); grant denials and unknown model names are now counted too. `summary.policy` lists rejections by reason / tenant / model, unknown models and denied grants for the last hour; `GET /admin/api/overview/policy` adds monthly token quota consumption per tenant.
- **FinOps card** (`GET /admin/api/overview/finops`): today / month-to-date / projected spend, spend by model and cost centre, every budget's period spend with a projected exhaustion date (new `IBudgetRepository.GetAllAsync`), rate-card coverage, the last reconciliation sweep (new `BillingReconciliationState`), and usage-writer queue depth / drops / parse failures (`summary.pipeline`).
- **Control-plane strip and activity** (`GET /admin/api/overview/control-plane`, `/activity`): config last reload (now stamped by `ModelRegistryLoader`), upstream secret verification, last backup (recorded in a new `maintenance_state` table on every `POST /admin/api/maintenance/backup`, falling back to the newest file in `backups/`), database size and journal mode, process memory/GC/thread-pool, and the audit trail read back newest-first (new `IAuditLogReader`).
- **Tenants & keys** (`GET /admin/api/overview/tenants`): top consumers this month, keys expiring within 7 days, keys idle for 30 days, anonymous request share (new `IApiKeyRepository.ListExpiringAsync` / `ListIdleAsync` / `CountAsync`).
- **Per-model table** replaces the "Requests by model" bars; **live tail** gains model / tenant / status / slow filters, pause/resume, pinned rows and TTFT + tok/s columns (`RecentRequestEntry.TimeToFirstTokenMs`); **wallboard** mode (`?wall=1`, `Esc` to exit); a first-run panel with a copyable curl replaces empty cards on a gateway that has never routed a request.
- New endpoints are Operator-only and answer `204` when the gateway has no such data; sections are memoised for `Gateway:Overview:SlowSectionTtlSeconds` (15 s) and kept warm by a background refresher.

### Changed — error accounting: the Overview counter and the Errors tab count the same thing

- **Client disconnects are no longer errors.** A caller hanging up mid-response is counted as a request and under a new `summary.clientDisconnects` (topbar *disconnects* chip; persisted in `gateway_stats_snapshot.ClientDisconnects`), not in `totalErrors`, `errorsPerModel`, the windowed error rate or `gateway_inference_errors_total`. `gateway_inference_requests_total` gains `status="canceled"`. New `IInferenceRequestScope.SetClientCanceled()`.
- **An exception escaping the forward is now an error.** The inference scope used to default to *success* when disposed by an exception, so the client got a 502 and the Errors tab a record while the Overview counted a successful request. It now records `unhandled` (or a disconnect when the client had already gone).
- **Model-grant denials (`insufficient_scope`) are stored** in the Errors tab and the recent-request feed, not only counted.
- **Loss is reported, not logged away.** The error writer retries a failed batch once, then counts it; buffer overflow is counted too. `GET /admin/api/errors/groups` returns `droppedTotal`, `persistFailedTotal`, `prunedTotal`, `retainedSinceUtc` (from the retention pass, kept in `maintenance_state`) and `degraded` (archive unreachable, page served from memory). The Errors tab states these under its summary so a count reads as a floor, not as data going missing. *Clear all* rebases all of them.

### Changed — error diagnostics: root cause on the record, nothing lost silently

- **Proxy error records carry the upstream exception.** The forwarder stashes the `HttpRequestException` / body-read exception / timeout behind an outcome; the record shows its type, stack and the exception-derived hint ("Nothing is listening on the model's URL…") instead of only "Upstream returned 502".
- **Health failures become error records.** A backend probe transitioning to unhealthy records one `health` error (with the probe error), an undecryptable upstream credential records one Critical `health` error, and an admin model-test failure records a `modeltest` error alongside its log line. `POST /admin/api/maintenance/backup` now logs a failed state write instead of swallowing it.
- **Clear all resets everything it should.** Counters are reset before the store is cleared; the windowed error rate and rejection counts reset with them (so the Overview error-rate vital and the `error_rate_high` attention item clear too); an archive delete failure is reported as `archiveCleared: false` (HTTP 200) rather than thrown after the memory buffer was already wiped.
- **One meaning for a count.** The in-memory store now groups windowed queries from the occurrences inside the window, as the database does; filters compare ordinally in both; search covers hint and stack trace in both; group paging has a total order. A database-backed store that falls back to memory says `degraded: true` on both group and occurrence pages.
- **Attention items are dated from the real transition** (`BackendHealth.LastTransitionUtc`, breaker opened-at) rather than from first evaluation, so "since" survives restarts and a long-standing outage lists immediately.
- **Fingerprints keep digits that are part of a name** (`gpt-4o` and `gpt-5` no longer merge) and ignore compiler-generated frame names (`<Method>d__12`), which re-keyed every group whenever an `await` moved.
- `RequestIdMiddleware` runs before the exception handler, so the handler's log line and record carry the request id. Column widths are enforced before insert.
- Errors tab: an empty API response is an error, not "the gateway is clean"; a failed facet load says so; each occurrence can expand to its own stack trace and upstream body; "View in Logs" jumps to the Logs tab filtered by request id.

### Added — error diagnostics

- **Upstream error bodies are stored with the error record.** The first 2 KB of any upstream 4xx/5xx response body (uncompressed only) is captured, redacted and shown in the Errors tab, so an upstream `400` says *why* instead of "check your config". `Gateway:ErrorTracking:CaptureUpstreamBodySnippet` now defaults to `true`; set it to `false` to keep the old behaviour. Note that an upstream that echoes request text in its error message will have that text persisted (bearer tokens and API-key patterns are masked).
- **`request_incomplete` (400)** replaces `invalid_json` for a body that ended before its declared `Content-Length` or arrived below `MinRequestBodyDataRate` — a client connection problem, not a serialization one.
- **`/health/live` reports Degraded** when a stored upstream credential no longer decrypts under the configured `Gateway:Security:KeyPepper`, verified live on each probe, so the condition is visible to monitoring instead of only in the startup log.
- `scripts/verify-release.sh`: Release build, full test suite and a production-shaped smoke run of the built gateway.

### Fixed — admin Usage & cost

- **Anonymous public-model spend was invisible.** Requests to `publicAccess` models sent without an API key are priced and persisted with no tenant, and every query on the page filtered by tenant, so that spend appeared nowhere. All four usage endpoints now accept `includeAnonymous=true`; the console sends it by default (toggle on the page), tags those rows **public · no key** / **anonymous**, and reports `summary.anonymousRequests`.
- **`$0.00` no longer hides sub-cent or unpriced costs.** Amounts under a cent keep three significant digits; a null (unpriced) cost renders as `—`. The report lists `unpricedModelIds` and the page shows a warning linking to Routing → Models.
- **"Last 7 / 30 days" returned 8 / 31 days.** Presets are now inclusive UTC calendar days and show as selected.
- **Forecast** is `month-to-date + average of the last N complete UTC days × days remaining`, honours the page's filters, no longer dilutes the average with today's partial day, and sits in its own **Projected this month** tile instead of inside the range-scoped Cost tile.
- **Cost-centre filter** matches case-insensitively; `(none)` selects rows without one; a datalist offers known values.
- **API-key filter scopes everything** — tiles, chart, rollups, forecast and export — by aggregating the ledger for that key (`source: "events"`), not just the ledger table.
- **Export** honours the key filter, adds `dataset=events` (CSV/JSON, capped at 5,000 rows with `X-Export-Truncated`), and saves under the server's date-stamped filename.
- **`from > to` and spans over 366 days are `400`** on every route (`invalid_range` / `range_too_long`) instead of a silent empty result; the console validates inline.
- **Chart** gained a y-axis and one column per UTC day (missing days are no longer collapsed).
- **Pagination.** Events: `hasMore` + tie-safe keyset `nextCursor` and a **Load 50 more** button; rollups sortable, newest first, 100 at a time.
- **UTC labelling.** Date inputs are labelled UTC and ledger times render in UTC (local on hover), matching the rollup days.
- **Robustness.** Loading uses `Promise.allSettled` so a failing forecast does not blank the tables; fire-and-forget loads no longer leak unhandled rejections; billing-event enrichment does one batched key lookup instead of one query per key.

### Changed — admin Overview: cost, cost centre and a push feed

- **Recent requests carry the cost centre, tokens and cost.** Every feed row (`GET /admin/api/requests`) now includes `costCenter` (known from admission, so in-flight rows have it too), `promptTokens` / `completionTokens` / `totalTokens` / `tokenSource` at completion, and `inputCost` / `outputCost` / `totalCost` / `currency` once the usage writer has priced the request. `pricingStatus` says where the row stands: `pending` (queued for pricing), `priced`, `unpriced` (no rate card, or no billing store), or `null` when the request produced no usage. Token counts are stamped by the router at completion; costs are attached by the billing writer one flush interval later (`IRecentRequestStore.AttachUsage`) and merged onto the row on read, so the order the two land in does not matter. Pricing survives a restart with the stats snapshot (migration `RecentRequestUsage` adds the columns to `recent_requests`; applied automatically at startup).
- **`GET /admin/api/live` — server-sent events for the Overview.** Emits `event: update` frames of `{ version, summary, requests }` whenever the gateway's activity changes (admission, completion, rejection, pricing, resets), coalesced to at most one every 250 ms, with a comment heartbeat every 15 s. The console consumes it over `fetch` (the admin key travels in a header, which `EventSource` cannot send) and falls back to the 2 s poll if the stream cannot be established; the badge next to Refresh says which — **Streaming**, **Reconnecting** or **Polling**.
- **Overview UI.** Recent requests gained Cost center, Tokens (prompt → completion) and Cost columns; the expanded row shows input, output and total cost separately, token source, output tokens/s and the pricing state. In-flight rows tick locally between frames and always stay on top; new rows fade in. A strip above the table totals what is on screen — in flight, errors, priced spend, tokens and cost centres — and the error code now sits under the status code instead of in its own column.

### Changed — anonymous model discovery

- **`GET /v1/models` without an API key now includes a minimal `models` hint.** `data` still holds only the models the anonymous caller can use (`publicAccess: true`), so it is empty on a key-only gateway; a new sibling `models` array lists every healthy model as `{ "id": "…", "api_key_required": true|false }` so callers can see what exists and that they must obtain a key. Authenticated responses are unchanged (`models` is not emitted). Inference on an `api_key_required: true` model still requires a key.

### Changed — throughput and admission control

Investigation of "the gateway serves requests one at a time" reports. Measured on this branch with a deliberately concurrent slow mock (`perf/scripts/concurrent-mock-upstream.py`, 2 s per request): 64 simultaneous requests through the gateway complete in 2.05 s wall-clock, streaming and non-streaming alike, with the upstream observing all 64 at once — the request path itself does not serialize. What *did* make a busy gateway look serial were the admission limits and how rejections were reported:

- **Per-model bulkhead default raised from 64 to 256** (vLLM's own `--max-num-seqs` default) and given a **bounded wait queue** — `Gateway:Resilience:MaxQueuedForwardsPerModel` (256 in the shipped config, 0 = old refuse-immediately behaviour) with `BulkheadQueueTimeoutSeconds` (30). A burst above the ceiling now waits briefly for a slot instead of being answered 429 and left to the client SDK's exponential-backoff retry loop, which was slower for the caller and added load for everyone else. Queue depth is exported as `gateway_bulkhead_queued{model}`; a persistently non-zero value means the model server (or the ceiling) is the bottleneck.
- **Request-rate limiting is a token bucket, not a fixed per-minute window.** Capacity is still `Rpm + Burst` and a fresh partition still admits that as an instantaneous burst, but tokens refill continuously at `Rpm`/minute. Under the fixed window a partition that burst past its limit was told `Retry-After: <up to 59 s>` — and OpenAI-compatible SDKs honour that header by sleeping — so every further call from that tenant hung until the top of the next minute, which read as the gateway queueing them one by one. `Retry-After` is now `ceil(60 / Rpm)`, in practice 1 second.
- **`RateLimiting:Enabled=false` is honoured without a database.** The initial config snapshot copied every rate-limit field except `Enabled`, so a database-less gateway (and the window before the first DB load) enforced limits regardless.
- **Upstream connection pool configured explicitly** (`Gateway:Resilience:Upstream*`): connect timeout 10 s (was infinite — a down backend consumed the whole header allowance per request), pooled-connection lifetime 15 min / idle 5 min (was a full handler rotation every 2 min plus a 60 s idle reap, i.e. a burst of new TCP connections to the model server every two minutes under steady load), `MaxConnectionsPerServer` unlimited unless opted in, multiple HTTP/2 connections enabled.
- **Shipped default rate-limit tier raised** from 600 rpm / 100 burst / 50 concurrent streams to 3000 / 500 / 256 (streams now match the bulkhead). The default tier is applied per *partition*, and every API key issued from the admin console shares the operator tenant's partition, so the old numbers capped the whole deployment at 50 simultaneous streams and ~10 requests/s regardless of GPU. **Existing databases keep the values seeded on their first boot** — raise them under Admin → Rate limits; editing `appsettings.json` on an installed gateway changes nothing.
- **Startup logs the effective admission ceilings** — bulkhead, queue, rate-limit tier and where it was read from — and warns when the default tier's `MaxConcurrentStreams` is below the bulkhead, because every API key issued from the admin console shares one tenant partition and that number, not the GPU, then caps the whole deployment's simultaneous streams.

### Changed — hot-path efficiency

- Console logging is asynchronous (`Serilog.Sinks.Async`, bounded, drop-when-full). The console sink was writing inline on the request thread under one lock per completed request, so a slow log consumer stalled request completion.
- The in-flight request table no longer calls `ConcurrentDictionary.Count` per forwarded request; that call takes every internal lock of the dictionary and had become a global barrier between concurrent requests.
- `GatewayDbContext` is pooled. A context was built for every authenticated inference request — API-key validator, grant service and budget check all sit behind scoped repositories — even when all three answered from cache.
- The model-grant service is a singleton that opens a scope only on a cache miss, and coalesces concurrent misses for the same key into one query instead of a burst at every TTL expiry.
- Unknown API keys are remembered for 30 s in a bounded negative cache. Every request with an unrecognised key ran a database lookup — the normal case for `publicAccess` models, whose SDK callers must send *some* placeholder key.
- Billing events are inserted one batch per transaction (one existence probe, one `SaveChanges`) instead of one round trip and one WAL commit per event; the usage writer drained at ~900 events/s before, so this is capacity headroom rather than a fix for a current stall.
- The two latency histograms (`gateway_inference_duration_seconds`, `gateway_time_to_first_token_seconds`) get seconds-shaped bucket boundaries; the SDK defaults were millisecond-shaped and put every inference between 0.5 s and 60 s in two buckets, so `histogram_quantile()` could not distinguish a slow model from a queueing gateway.

### Added — perf tooling

- `perf/scripts/concurrent-mock-upstream.py`: asyncio mock backend with configurable latency that serves any number of requests at once and reports its peak observed concurrency at `/__stats`.
- `perf/scripts/concurrency-bench.py`: standard-library script that fires N requests simultaneously and prints whether the path is parallel or serialized, and which admission limit produced any 429s. Run it against the gateway and against the model server directly to attribute the bottleneck.
- `perf/scripts/mock-upstream.py` is now multi-threaded; the single-threaded server it used measured its own serialization and attributed it to the gateway.
- `perf/reports/concurrency-2026-08-16.md`: the measurements behind the changes above.

### Fixed — billing correctness

- Non-streaming responses larger than the capture buffer are now billed. The response tail is retained for non-streaming bodies too, and usage is recovered from it by fragment scan when the body outgrew the head. Previously any such response failed to parse and recorded **no usage at all** — which included essentially every batch embeddings response.
- `usage.daily` is now sent only by the scheduled end-of-day publisher, with the day's totals. It was also being fired inline on a tenant's first request of the day, reporting near-zero usage and consuming the shared dedup slot so the real end-of-day summary was never delivered.
- Webhook delivery is retried with backoff and hands its once-per-period dedup reservation back when it permanently fails. Delivery was previously a single un-retried attempt whose failure was logged and discarded, after the slot had already been consumed.
- Per-API-key usage totals are summed in memory. SQLite has no decimal type, so the previous server-side `SUM()` coerced every value to a double before adding.
- Dropped usage events no longer report as persisted, so a saturated usage queue can no longer leak budget reservations into phantom spend that hard-stops tenants.
- Per-request cost is stored at 10 decimal places instead of 6; small requests previously rounded to exactly zero.
- A rollup write failure now logs explicitly that the affected spend is in `billing_events` but not in `daily_usage_rollups`, and releases its reservations.
- Usage is attributed to the period it occurred in rather than the period it was drained in.

### Fixed — security

- Gateway-wide control-plane endpoints (model registry, upstream credentials, providers, CORS, rate limits, config reload, backups, `/stats`, and the cross-tenant request/log feeds) now require an Admin key belonging to the **operator tenant** (`Gateway:Security:OperatorTenantSlug`, defaulting to the bootstrap tenant) instead of any tenant's Admin key. The Admin role is per-tenant and any tenant admin can mint further admin keys for its own tenant, so role-only gating handed every tenant's admin the whole gateway. Per-tenant admin surfaces (own keys, grants, usage) are unchanged; single-tenant deployments are unaffected.
- A rejected duplicate "add model" no longer destroys the existing model's upstream credential. The secret store is keyed by model id, so the pre-add secret write was overwriting (or, with `clearApiKey`, deleting) the live credential of the model the add then collided with — and rollback deleted it outright. Rollback now restores the prior secret.
- Proxied upstream 5xx responses are recorded as backend failures for the circuit breaker, metrics, and the recent-requests feed. They previously counted as successes, so a backend that degraded into fast 500s closed a half-open breaker on its first probe and could never re-open it. 4xx responses still count as answered.
- Anonymous usage is committed to the same per-address quota partition the admission check reads. It previously accrued under a literal `anonymous` bucket that no check consulted, so keyless callers of `publicAccess` models were never held to the monthly token quota.
- Usage events accepted before shutdown are no longer lost: the batch persistence handler stops before the usage recorder drains its queue (reverse registration order), so the drain's final partial batch sat in a buffer with no flush loop. The recorder now explicitly flushes the handler after draining.
- Inference paths are matched exactly rather than by suffix. A prefixed path such as `/x/v1/chat/completions` was routable but matched no authorization policy, so key-role separation could be bypassed.
- Anonymous path matching is segment-anchored (`/metrics-internal` no longer counts as `/metrics`).
- A key the gateway recognises but will not honour — revoked, expired, or belonging to a deactivated tenant — now returns 401 on public models and `GET /v1/models` instead of silently downgrading to anonymous access. A key matching no stored record is still treated as no key at all on those routes: OpenAI-compatible SDKs refuse an empty `api_key`, so rejecting placeholder tokens left `publicAccess` reachable only by bare `curl`.
- The request body-size cap and drain check run before the middleware that buffers and parses the body, so an unauthenticated request is bounded before that work happens.
- Anonymous rate-limit, concurrency and quota buckets partition by client address instead of sharing one global bucket. Behind a proxy this needs the new `Gateway:ForwardedHeaders` section — off by default, since trusting `X-Forwarded-For` from an untrusted peer would let a caller mint unlimited partitions. Without it every anonymous caller shares the proxy's address, which is the shared bucket it was meant to remove.
- The upstream env-var policy is enforced where the credential is read, closing the file and database ingestion paths, not only the admin API.
- Provider discovery validates the address each connection is actually opened to (closing a DNS-rebinding gap), fails closed on unresolvable hosts, and blocks `100.64.0.0/10`.
- Explicit `Deny` model grants now deny. They were previously inert.
- Upstream secrets and SQLite backups are written to owner-only directories; backups are pruned to the last 7.
- The admin console's **Change key** field writes to a draft instead of the live credential. Bound straight to the session key, every keystroke replaced the key the 2-second poll and the connection watchdog were using, so typing a replacement 401'd the working session — and abandoning the panel left the in-memory key truncated until a reload.

### Fixed — admin console telemetry

- **A request in progress is now visible while it runs.** Every dashboard counter and every live-feed row was written at completion, and the only start-time signal — active streams — was recorded for streaming requests alone. A non-streaming completion or embedding taking a minute therefore moved nothing at all: the console reported an idle gateway for the whole call. `summary.activeRequests` and `activeRequestsPerModel` now count everything being forwarded (streams are the subset), the feed publishes an in-flight row when forwarding starts and retires it on every exit path, and Overview shows an **In flight** card, a top-bar chip, **Running now** chips per model, and tinted rows whose duration grows between polls. In-flight entries are in-memory only and never reach the durable stats snapshot. Exported as `gateway_active_requests`.
- **The "Recent requests" live tail actually refreshes.** The 2-second poll fetched only `/admin/api/summary`, so the feed was frozen until the tab was re-activated or **Refresh** clicked — while the page and the documentation both claimed it was live. The poll now refreshes the feed on Overview, and stops entirely while the admin key is rejected instead of retrying a 401 every two seconds into the audit trail.
- **Requests rejected at admission reach the dashboard.** An unhealthy backend, an open circuit, a full bulkhead or an exhausted stream slot answered the client with a 429/502/503 but reported only to Prometheus, so a saturated gateway turning every request away still rendered as "0 errors, 0.00% error rate". All four now count toward requests, errors and **Errors by model** and appear in the feed; the stream-slot case also counts as a rate-limit rejection, which the **Rate-limited** stat previously omitted. They contribute no latency — admission takes microseconds and would drag the mean toward zero.
- **A proxied upstream 4xx counts as an error on the dashboard**, while still not counting as a circuit-breaker failure. The two questions shared one outcome flag, so a model rejecting every call with 400 reported no errors beside a feed full of red rows. Recorded as `upstream_4xx`.
- Feed rows carry the status the gateway actually set. Admission rejections were reported as a generic 502 because the status was read only once the response had flushed.
- Overview and **Usage & cost** state which population they count: the former is gateway-wide across all tenants, the latter is tenant-scoped and derived from persisted billing events, so their request totals legitimately differ on a multi-tenant gateway.

### Fixed — resilience

- Backend health probes send the model's upstream credential and probe `/v1/models` first, and treat 401/403 as reachable. An upstream requiring authentication was previously marked permanently unhealthy, returning 502 for every request to it. Probe status codes and errors are retained instead of collapsed into a fixed string.
- The circuit breaker trips on failure rate over a rolling window instead of requiring consecutive failures, so a backend failing intermittently is now caught.
- Past `MaxTrackedResilienceModels` the breaker degrades to one shared breaker rather than silently becoming a no-op.
- Rollup increments use a genuinely immediate SQLite transaction.
- Bulkhead rejection returns 429 with `Retry-After` rather than 502 `backend_error`.

### Changed — breaking

- **Webhook signature format.** `X-33pol-Signature` is now `t=<unix>,v1=<hmac-sha256 of "<unix>.<body>">` instead of a bare body HMAC, and `X-33pol-Timestamp` / `X-33pol-Event` are sent alongside. Receivers must be updated. The previous format signed only the body, so every delivery was replayable indefinitely.
- **Clearing tenant model grants requires `allowAllModels: true`.** An empty tenant list removes the tenant ceiling (allowing every registered model) rather than revoking access; the confirmation flag makes that deliberate.
- Client request headers are forwarded upstream from an allowlist (`Accept`, `User-Agent`, `OpenAI-Beta`, `OpenAI-Organization`, provider version headers). Previously none were forwarded at all.
- `GET /` reports `documentation.readme` instead of `documentation.implementationPlan`, and `documentation.architecture` now points at `docs/architecture.md`. Both previous paths pointed at planning documents that have been removed.
- **`GET /stats` now requires an Admin API key.** The snapshot carries per-model request and error counts, average latency and active stream counts — the model inventory and traffic profile — which the console gates behind an Admin key at `/admin/api/summary` but this endpoint served anonymously. Monitoring that scrapes `/stats` must send `X-API-Key`; probes needing only up/down should use `/health`, `/health/live` or `/health/ready`, which stay anonymous, and `/metrics` is unchanged.

### Added

- **Billing reconciliation.** A background sweep compares the `billing_events` ledger against the `daily_usage_rollups` derived from it, reporting divergence to logs and to `gateway_billing_reconciliation_discrepancies` / `_cost_drift` / `_runs_total`, with Prometheus alerts for both drift and the sweep stalling. Everything an operator reads comes from the rollups while the ledger is what records a request, so every defect between the two — several of which are fixed above — produced plausible wrong numbers and no error. The sweep reports and never repairs: a discrepancy means one side is wrong and the job cannot tell which. Configured by `Billing:ReconciliationEnabled` (default on), `ReconciliationIntervalMinutes` (60) and `ReconciliationLookbackDays` (3, ending yesterday UTC, clamped inside retention).
- API keys support an optional `expiresAt` on create and update. The expiry column and `expired_api_key` error existed but were unreachable.
- `Gateway:Resilience:ShutdownDrainSeconds` keeps the gateway serving after readiness reports unhealthy, so load balancers can deregister before Kestrel stops. Defaults to 0; the Helm chart sets 15.
- `Gateway:Resilience:CircuitBreakerSamplingWindowSeconds` and `CircuitBreakerFailureRatioThreshold`.
- `Billing:BudgetSpendCacheTtlSeconds` caches persisted period spend off the inference hot path (in-flight cost is still tracked exactly by the reservation ledger, so hard stops cannot overshoot).
- Startup verification that stored upstream credentials decrypt with the configured pepper, so a rotated pepper is reported at boot rather than as opaque per-request failures.
- **Durable admin audit trail.** `FileAuditLogger` appends one JSON Lines record per admin mutation — key create/update/revoke, model and tenant grants, CORS, rate limits, config reload, database backup, upstream-secret lifecycle — alongside the structured log event that was previously the only record. Configured by `Gateway:Security:AuditLogPath` (default `config/audit-log.jsonl`, same writable volume as `models.json`) and `AuditLogMaxBytes` (8 MB, rolls to `.1`). Retention previously depended entirely on the deployed Serilog configuration, which ships a console sink and nothing else, and the console's Logs tab is an in-memory diagnostics ring rather than an audit trail. A write failure is warned once and never fails the admin action that produced it.

## [2.0.0] — 2026-05-28

### Added

- Multi-project gateway (Phases 1–5): OpenAI-compatible proxy, embedded SQLite persistence, rate limits, quotas, FinOps, operator admin UI.
- Docker Compose stack, Helm chart, host install script (`install-33pol.sh`), Prometheus/Grafana provisioning.
- CI: Release build, coverage gate, k6 smoke; GHCR images; tag-gated GitHub Releases with gateway tarball.

### Security

- Operator registry and upstream secrets are gitignored; see [docs/security.md](docs/security.md).

### Notes

- Verified on local Docker Compose (E2E + k6). Sustained-load validation against a production-like upstream is still recommended before a capacity commitment — see [perf/README.md](perf/README.md).
