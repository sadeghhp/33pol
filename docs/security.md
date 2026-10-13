# 33pol Gateway — Security

## Authentication

| Surface | Credential | Notes |
|---------|------------|-------|
| Inference (`/v1/*` POST) | Inference API key | Required when keys configured in DB/bootstrap, except models with `publicAccess: true` |
| Inference (`GET /v1/models*`) | Optional | Callers with no key — or an unrecognised placeholder one — get `data` containing only `publicAccess` models plus a minimal `models` array listing every healthy model as `{ "id", "api_key_required" }` so they can see what exists and that they need a key. Authenticated callers see public + granted models in `data` and no `models` array. A revoked or expired key is still `401` |
| Admin, per-tenant (`/admin/api/keys*`, `model-grants`, `usage`) | Admin API key | Scoped to the caller's own tenant |
| Admin, gateway-wide (models, providers, CORS, rate limits, config, backup, tenants, `/stats`, requests/logs) | **Operator-tenant** Admin API key | Admin role alone is per-tenant; these surfaces additionally require the key to belong to the operator tenant (`Gateway:Security:OperatorTenantSlug`, defaulting to the bootstrap tenant). Never expose keys in browser URLs |
| Health / metrics | None / scrape token | `/health/live`, `/health/ready` public for probes; `/health` anonymous summary (backend URLs/errors only for Operator keys); `/metrics` requires `Gateway:Metrics:ScrapeToken` (Bearer) or an Operator key unless `Gateway:Metrics:AllowAnonymous=true` |

Keys are stored **hashed** (HMAC + pepper). Plaintext secrets are shown only once at creation.

## Running without authentication

A gateway with no `ConnectionStrings:GatewayDb` has no API key store. It cannot issue keys, and it
cannot validate one — every request is anonymous, whatever credential it carries.

**Outside Development this configuration refuses to start.** Booting anyway is how a deploy that
shipped the default empty connection string — or a mistyped secret — ended up serving its whole
admin API to anyone who could reach the port. The refusal happens while services are being
registered, before Kestrel binds, and names what to change:

```
Gateway requires a configured database connection string ('ConnectionStrings:GatewayDb')
outside Development: without one there is no API key store, so authentication is disabled and
every endpoint — including the admin control plane — would be reachable anonymously.
To intentionally run without authentication, set 'Gateway:Security:AllowAnonymous=true'.
```

Two ways to say you meant it: run in Development, or set `Gateway:Security:AllowAnonymous=true`.

### What the anonymous mode is, and is not

It is an **inference** mode. What it grants is the inference surface; it is not a way to reach the
control plane without a credential.

| Surface | Without authentication |
|---|---|
| `/v1/*` inference and model listing | Served anonymously — the point of the mode |
| `/health`, `/health/live`, `/health/ready` | Served anonymously, as always (`/health` gives the summary shape only; backend URLs and probe errors need an Operator key) |
| `/metrics` | **401** unless `Gateway:Metrics:AllowAnonymous=true` or a scrape token is configured |
| `/admin/api/*`, `/stats` | **401.** The `Admin` and `Operator` policies are never satisfied by an anonymous caller |

Because there is no key store, nothing can satisfy `Admin` or `Operator` on such a gateway, so the
admin console and every administrative API are unavailable in this mode — permanently, not until you
sign in. That is the intended trade: it is a deliberately limited mode, not a full deployment
missing a database. **An administrative gateway needs a database.**

This also applies to a Development gateway that has a database but no keys in it yet: authentication
is off, so the control plane is closed until the first key exists. `Gateway:Bootstrap:AdminApiKey`
seeds one on first boot.

## API key lifecycle

A key is in one of four stored states, derived from two nullable timestamps on `api_keys` plus the
absence of the row itself; **expired** is a fifth, derived from `ExpiresAt` rather than stored. There
is no status column: a status *and* timestamps would be two sources of truth that can disagree.

| State | Stored as | Authenticates | Where it shows |
|-------|-----------|---------------|----------------|
| Active | `RevokedAt IS NULL AND ArchivedAt IS NULL` | Yes | Default list |
| Expired | derived — active row with `ExpiresAt <= now` | No (`expired_api_key`) | Default list |
| Revoked | `RevokedAt IS NOT NULL AND ArchivedAt IS NULL` | No (`invalid_api_key`, credential recognised) | Default list |
| Archived | `ArchivedAt IS NOT NULL` (implies revoked) | No | Only under `?includeArchived=true` |
| Deleted | row absent; `api_key_lifecycle_events` keeps the tombstone | No — indistinguishable from a key never issued | Only in the key's history |

```
ACTIVE ──revoke──▶ REVOKED ──archive──▶ ARCHIVED
                      │    ◀─unarchive──┘
                      └──delete──▶ DELETED   (only if the key has never been used)
```

Every transition requires an Admin key for the owning tenant. No transition returns a key to Active:
revocation is terminal for the credential.

### What a tenant's own admin key can read about itself

Two routes sit behind the **Admin** policy so that a tenant's admin can use the console:

| Method | Path | Answers |
|--------|------|---------|
| `GET` | `/admin/api/session` | The key's own tenant (id, slug, name) and `operator`: whether it holds the Operator policy |
| `GET` | `/admin/api/tenant/rate-limits` | The tenant's part of the rate-limit configuration, read-only |

The second leaves out everything that is another tenant's: other plans, other tenants' rules and
other tenants' keys' rules. It also leaves out the rules on a model for everyone and on the whole
gateway, although those limit this tenant too; they describe the gateway and stay the operator's
to show. The default tier is included, because it is the tier a tenant with no plan runs on. An
operator may name a tenant with `X-33pol-Tenant`, as on the key routes.

### Tenants and moving keys between them

A tenant is the unit that shares one rate-limit bucket, one model ceiling and one budget. These
endpoints need an **Operator** key, because they act across tenants:

| Method | Path | Does |
|--------|------|------|
| `GET` | `/admin/api/tenants` | Lists every tenant with its key counts |
| `POST` | `/admin/api/tenants` | Creates a tenant: `slug`, `name`, optional `planSlug` and `costCenter` |
| `PUT` | `/admin/api/tenants/{id}` | Replaces `name`, `planSlug` and `costCenter`; an omitted `planSlug` or `costCenter` is cleared |
| `POST` | `/admin/api/tenants/{id}/keys/move` | Moves the keys in `keyIds` (at most 500) into that tenant |

The slug is 1 to 64 lowercase letters, digits and hyphens, and cannot be changed afterwards:
`tenant` rate-limit rules and the `tenant` metric label are keyed on it. A taken slug answers
`409 tenant_slug_taken`. A `planSlug` that is not a configured rate-limit plan answers `400`;
without that check the tenant would run on the default tier with no sign of the typo.

A moved key keeps its secret, role, per-key model grants and per-key rate-limit rules, so its
holder changes nothing. Its switch for a paid provider does not move: the key starts closed in the
new tenant (see [Paid providers](#paid-providers)). From its next request it draws on the new tenant's bucket, model ceiling
and budget. What does not move:

- **Usage already billed** stays with the tenant that incurred it. The key's usage in its new
  tenant starts at the move.
- **The key's earlier history.** Lifecycle events are read by `(tenantId, apiKeyId)`, so the move
  writes `MovedOut` under the old tenant and `MovedIn` under the new one, and each tenant sees its
  own half.
- **Operator access.** An admin key moved out of the operator tenant can no longer reach the
  gateway-wide surfaces; one moved into it can.

The response lists the keys that moved and, under `skipped`, each key that did not with a `code`:
`not_found`, `already_in_tenant`, `self_action` (the key making the request) or `last_admin_key`
(the key is its tenant's last active admin key). A skipped key does not fail the others. Moving
keys into an inactive tenant answers `409 tenant_inactive`, since they would stop authenticating.

**Keys with usage history are never permanently deleted.** A key counts as used if any of three
independent signals says so, because each covers a gap in the others:

1. `api_keys.LastUsedAt` is set — written the first time a request of the key's is billed.
2. Any `billing_events` row names it, **over all time**. The month-to-date usage summary is not a
   substitute: it reports "no usage" for a key last used last year, and acting on that would destroy
   the ledger's only reference to it.
3. Any `gateway_errors` row names it — a key whose only trace is a failed request still left an
   auditable record.

`daily_usage_rollups` carries no key id, so deletion can never orphan a rollup.

Deleting also requires the key to be **revoked first**. That is not bureaucracy: it closes the window
between reading the key list and clicking delete, in which the key could serve its first request.
Once `RevokedAt` is set the validator rejects the credential, so no new usage can appear after the
eligibility check. The request must additionally echo the key's prefix back as `confirmKeyPrefix`, so
an irreversible action is not reachable from a mis-routed click or a replayed id.

One residual window is accepted rather than locked: billing events are written asynchronously, so a
request already in flight when the key was revoked can flush its row *after* the eligibility check
returns "never used". The key is then deleted and that row names an id nothing resolves to. The
ledger keeps the money and the tombstone keeps the history, so nothing is lost — but a
`billing_events` row with an unresolvable `ApiKeyId` is expected and is not corruption.

Two further guards apply to revocation, both covering mistakes an admin cannot undo from the console:
a key may not act on **itself** (the credential the caller is authenticating with), and the tenant's
**last active admin key** may not be revoked. Batch revoke skips protected keys rather than failing
the whole batch — the response's `revokedCount` reports how many actually went.

The last-admin guard checks twice. The pre-flight count and the revoke are separate statements, so
two admins revoking a tenant's last two admin keys at the same moment could both pass the first
check; the count is therefore re-read after the write, and whoever now sees zero puts their key back
and is told to try again. The cost of the race is a retry, never a tenant locked out of its own
control plane.

`api_key_lifecycle_events` records every transition with its actor, and deliberately holds **no
foreign key** to `api_keys`: the record of a credential that once existed has to outlive the
credential. It stores the prefix and label as snapshots for the same reason. `GET
/admin/api/keys/{id}/lifecycle` reads it, and resolves for deleted keys too — scoped by
`(tenantId, apiKeyId)` together, since a deleted key has no row left to check ownership against.

Because it is the only record of keys that no longer exist, rolling the `ApiKeyArchiveAndLifecycle`
migration back destroys history that cannot be reconstructed. Copy the table first on anything but a
scratch database.

Permanent deletion also clears rate-limit rules scoped to the key (`api_key` and `api_key_model`).
Those name their subject in free text with no foreign key, so nothing else would ever remove them.

## Transport

- Terminate TLS at ingress (Kubernetes Ingress, reverse proxy).
- Upstream backend TLS validation is configurable (`Gateway:Resilience:ValidateUpstreamTls`); enable in production.

## CORS

Cross-Origin Resource Sharing applies only to **browser** clients calling the gateway from a **different origin** (scheme, host, or port) than the API. Server-side SDKs, `curl`, and mobile native HTTP are not affected.

| Environment | Policy |
|-------------|--------|
| **Development** | `AllowAnyOrigin` — browser SPAs need no origin list. |
| **Production / Staging** | Only origins in `Gateway:Cors:AllowedOrigins` are allowed. Empty list blocks all cross-origin browser traffic (startup logs a warning). Preflight responses include `Access-Control-Max-Age: 86400`. |

Do not use `AllowAnyOrigin` in production. The built-in admin UI (`/admin`) is same-origin and does not need CORS configuration.

### Browser / SPA clients

1. Set **exact** SPA origins (no path, no trailing slash), e.g. `https://app.example.com`, `http://localhost:5173`.
2. `http://localhost:5173` and `http://127.0.0.1:5173` are different origins — list both if needed.
3. Call inference with `Authorization: Bearer <inference-key>` (or `X-API-Key`). Do not rely on `credentials: 'include'`; the gateway does not enable `AllowCredentials` for CORS.

**Configuration**

| Mechanism | Example |
|-----------|---------|
| Admin UI | **Settings → CORS allowed origins** |
| Admin API | `GET` / `PUT` `/admin/api/cors` — see [runbooks/cors-admin.md](runbooks/cors-admin.md) |
| `appsettings` | `Gateway:Cors:AllowedOrigins: ["https://sadeghhp.github.io"]` |
| Environment | `Gateway__Cors__AllowedOrigins__0=https://sadeghhp.github.io` |
| Docker `.env` | `GATEWAY_CORS_ALLOWED_ORIGIN_0=https://sadeghhp.github.io` (any index; no Compose edits) or `GATEWAY_CORS_ALLOWED_ORIGINS=…` comma-separated |
| Helm | `gateway.cors.allowedOrigins` in `values.yaml` |

Changes via admin UI/API write appsettings and **hot-reload** the CORS policy (no restart).

**Verify preflight**

```bash
curl -i -X OPTIONS 'http://localhost:8080/v1/chat/completions' \
  -H 'Origin: https://sadeghhp.github.io' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: authorization,content-type'
```

Expect `Access-Control-Allow-Origin: https://sadeghhp.github.io` when that origin is configured (or `*` in Development).

**Alternative:** serve the SPA behind the same host as the gateway (reverse proxy) so requests are same-origin and CORS is unnecessary.

## Secrets

- Do not commit API keys, peppers, or connection strings (see root `.gitignore`: `.env*`, `appsettings.*.local.json`, `*.pem`, `api-keys.json`, operator `config/` files).
- **`deploy/docker/config/models.json` is gitignored** — copy from `models.json.example` locally; never commit internal upstream URLs or production model topology.
- **`deploy/docker/config/upstream-secrets.enc` is gitignored** — copy from `upstream-secrets.enc.example`; never commit encrypted upstream API keys. Rotate provider keys if they ever appeared in Git history.
- Use `Gateway:Security:KeyPepper` from environment or secret store.
- Bootstrap admin key (`Gateway:Bootstrap`) is for first-run only; rotate after provisioning.

### Going public (checklist)

**Repository (Git):**

- Operator paths are gitignored: `models.json`, `upstream-secrets.enc`, `.env`.
- Committed templates only: `models.json.example`, `upstream-secrets.enc.example`.
- History must not contain operator registry or encrypted upstream files (verify with `git log origin/main -- deploy/docker/config/models.json` and `upstream-secrets.enc` — both empty).

**Operators (each deployment):**

1. Copy examples: `models.json.example` → `models.json`, `upstream-secrets.enc.example` → `upstream-secrets.enc`.
2. **Rotate** any provider keys that ever lived in old Git history; prefer `OPENROUTER_API_KEY` in `.env` with `upstreamAuth.envVar` in `models.json`.
3. Replace dev defaults: admin API key, `KeyPepper`.
4. Reapply or restart gateway after secret changes.

**Collaborators after a history rewrite:** `git fetch && git reset --hard origin/main` or re-clone.

## Admin UI

The static admin UI (`/admin`) stores the API key in **localStorage**. Treat the workstation as trusted; prefer short-lived keys and network isolation.

## Public models (`publicAccess`)

Operators may mark individual registry models with `"publicAccess": true` (admin UI: **Allow use without 33pol API key**). For those models only:

- Clients may call inference with **no** API key, or with any placeholder `Authorization: Bearer` value the gateway does not recognise (`lm-studio`, `not-needed`, …). This matters in practice: OpenAI-compatible SDKs refuse to construct a client with an empty `api_key`, so most callers of a public model send a dummy one.
- `GET /v1/models` without a key (or with a placeholder) keeps `data` public-only but adds a `models` array — `[{ "id": "…", "api_key_required": true|false }]` — covering **every** healthy model. This is discovery only — inference on an `api_key_required: true` model still gets `401`. Model *names* are therefore visible to anonymous callers; do not encode secrets in model ids.
- A key the gateway **does** recognise but will not honour — revoked, expired, or belonging to a deactivated tenant — is still rejected with `401`, on public models and on `GET /v1/models` alike. Serving those anonymously would answer `200` to a caller whose credential had been withdrawn, leaving no signal anywhere that it had stopped working.
- A **valid** inference key still works and attributes usage to the tenant (rate limits, quotas, budgets).
- Model grants are **not** enforced for public models.
- Anonymous callers are partitioned for rate limits and quotas by client IP, not pooled into one bucket, and each address is held to the `anonymous` rate-limit tier (60 rpm + 20 burst + 2 streams on a fresh install; see the [rate-limit runbook](runbooks/rate-limit-admin.md)). Without an `anonymous` rule they fall back to the default tier, and the gateway warns at startup. With authentication off entirely, every caller keeps the default tier. Behind a proxy this requires `Gateway:ForwardedHeaders` (below) — without it every anonymous caller shares the proxy's address and one client can exhaust the limit for all of them.
- The `auth_failure` budget (see the [rate-limit runbook](runbooks/rate-limit-admin.md)) covers only requests that **present** a credential, so a flood of bad keys from one address never blocks anonymous access to public models from the same address — that is bounded by the `anonymous` tier instead. Keys that validate are unaffected in either direction.
- Anonymous traffic is counted against a **separate** bucket for each `model` rule, so unauthenticated callers cannot exhaust a public model's gateway-wide budget and leave your granted tenants seeing `429`.
- An uncredentialed request whose address is already over its anonymous budget is refused **before** the body is buffered and parsed, so a flood costs the gateway two dictionary lookups rather than a full JSON parse per request.

**Operational guidance:** Use public access only for local or internal upstreams (e.g. LM Studio). Do not mark paid cloud models public without network isolation and a strict `anonymous` rate-limit rule.

## Client IP behind a proxy (`Gateway:ForwardedHeaders`)

Anonymous rate limits, quotas and stream slots are counted per client address. Behind an ingress, a load balancer, or docker's userland proxy, every request arrives from the proxy, so all anonymous traffic collapses into a single partition unless the gateway is told to read `X-Forwarded-For`.

This is **off by default and never inferred**. The header is written by whoever sent the request, so trusting it from an untrusted peer is worse than ignoring it — a caller could put a fresh fake address on every request and mint unlimited partitions, bypassing anonymous rate limiting entirely rather than merely sharing it.

| Setting | Default | Notes |
|---------|---------|-------|
| `Gateway:ForwardedHeaders:Enabled` | `false` | Honours `X-Forwarded-For` and `X-Forwarded-Proto` from trusted peers. |
| `Gateway:ForwardedHeaders:KnownProxies` | `[]` | Proxy IP addresses to trust. Loopback is always trusted, which covers a reverse proxy on the same host. |
| `Gateway:ForwardedHeaders:KnownNetworks` | `[]` | Proxy networks in CIDR form, e.g. `10.0.0.0/8`. Host bits are masked off. |
| `Gateway:ForwardedHeaders:ForwardLimit` | `1` | Number of trusted proxies in front of the gateway. Do not set it higher than the real chain — each hop consumes one entry from the right, so an inflated limit lets the client's own spoofed entries be read as the origin. |
| `Gateway:ForwardedHeaders:TrustAllProxies` | `false` | Trusts any peer. Only safe when nothing but the proxy can reach the gateway's port. Logs a warning at startup. |

Enabling it without naming a proxy trusts loopback only, so an ingress on another host is still ignored; startup logs a warning when that combination is configured. Invalid addresses or CIDR entries fail startup rather than being skipped silently.

## Audit

Every admin mutation calls `IAuditLogger`, implemented by `FileAuditLogger`, which writes **two** records:

1. A structured `ILogger` event, so whatever Serilog sinks are configured keep collecting what they do today.
2. An append-only **JSON Lines** trail on disk — one object per action, with `timestampUtc`, `action`, `tenantId`, `apiKeyId` and the action's `details`.

| Setting | Default | Notes |
|---------|---------|-------|
| `Gateway:Security:AuditLogPath` | `config/audit-log.jsonl` | Relative paths resolve against the app base directory. Same writable volume as `models.json` and `upstream-secrets.enc` — back it up with them. |
| `Gateway:Security:AuditLogMaxBytes` | `8388608` (8 MB) | At the cap the file rolls to `<path>.1`, keeping one generation. Floor: 64 KB. |

## Paid providers

Every model belongs to a provider: `self-hosted`, or one of `openrouter`, `openai`, `deepseek`,
`deepgram` and `elevenlabs`, read from the address of its primary backends (`openrouter.ai`,
`api.openai.com`, `api.deepseek.com`, `api.deepgram.com`, `api.elevenlabs.io`). An operator can
set `provider` on the model to correct that reading. Any other upstream is read as self-hosted.
The rules below are the same for every paid provider; OpenRouter is the example.

A key reaches an OpenRouter model only when all of these hold, checked in this order:

1. The tenant is opened for OpenRouter. Operator only: `PUT /admin/api/tenant/provider-access/openrouter`
   with `{ "open": true }`.
2. The key is opened for OpenRouter. The tenant's admin:
   `PUT /admin/api/keys/{id}/provider-access/openrouter`. Refused while the tenant is closed.
3. The model is on the tenant's list, when the tenant has one.
4. The model is on the key's list.

Both switches start closed, so registering an OpenRouter model opens it to nobody, and a tenant
left on "all models" does not include it. A self-hosted model has no switch and starts at step 3.

The key's list (`PUT /admin/api/keys/{id}/model-grants`) takes three kinds of entry:

| Field | Entry | Covers |
|-------|-------|--------|
| `modelIds` | a registered model id | that model |
| `patterns` | `qwen/*` | every model whose id starts with `qwen/`, now and later |
| `patterns` | `openrouter:*` | every model of that provider, now and later |
| `deniedModelIds` | a registered model id | holds that model back even when a pattern covers it |

Only a trailing `*` is accepted, and a bare `*` is refused.

`GET /admin/api/access/check?keyId=&model=` answers what the gateway would say to that key for
that model now, with the reason and the list entry that decided.

### Monthly caps

Both provider-access routes take `monthlyCapUsd` beside `open` (`clearCap: true` removes it; left
out, it stays). The tenant's cap is across all of its keys; a key's cap cannot exceed it. Spend is
counted per calendar month in UTC from what each request cost, and a request reserves its
estimated cost before it is forwarded. At the cap the answer is 403 `spend_cap_reached`. No cap
means no limit of the gateway's own: the provider account's credit is then the only one.

An operator sets a tenant's switch and cap for any tenant on Providers › Access
(`PUT /admin/api/providers/{provider}/access/{tenantId}`).

### The company key

One key per provider, read from the provider's variable (`OPENROUTER_API_KEY`, `OPENAI_API_KEY`,
`DEEPSEEK_API_KEY`, `DEEPGRAM_API_KEY`, `ELEVENLABS_API_KEY`) or stored encrypted from
Providers › Settings, which takes precedence. A backend that names the provider's variable gets
that key; no model holds a copy. Replacing it is audited as `provider.key.set` without the key.

### Standby

A backend with `priority: "standby"` is used only when no primary backend of its model can take
the request. When it is at a paid provider, only a key whose tenant and key are both opened for
that provider is carried, and the cost counts against its cap. Other keys get the model's own
"backend unhealthy" answer. See [the providers runbook](runbooks/providers.md#standby).

Actions recorded: `api_key.create`, `api_key.update`, `api_key.revoke`, `api_key.revoke_batch`,
`api_key.archive`, `api_key.unarchive`, `api_key.delete`, `api_key.model_grants.replace`,
`tenant.model_grants.replace`, `tenant.provider_access.set` and `api_key.provider_access.set` (both with the previous value), `tenant.provider_cap.set` and `api_key.provider_cap.set` (likewise), `provider.settings.set`, `provider.key.set`, `provider.key.clear`, `provider.models.add`, `tenant.create`, `tenant.update`, `tenant.keys.move`, `cors.update`, `rate_limits.update`, `config.reload`,
`maintenance.backup`, `model.renamed`, `model.pricing.update`, and the `upstream_secret.*`
lifecycle events.

`api_key.delete` additionally carries the key's prefix, label, assignee, cost centre, role and
timestamps: once the row is gone its id resolves to nothing, so an entry naming only the id would
record that *a* key was destroyed without recording *which*.

Call sites pass key **ids and prefixes**, model ids and counts — never a secret — which is what makes
the file safe to retain and ship to a log collector. A write failure (read-only `config/` mount) is
logged once as a warning and never fails the admin action that produced it, so a deployment with an
unwritable volume degrades to structured logs only rather than rejecting valid changes.

**Reading the trail:** `jq -c 'select(.action | startswith("api_key"))' config/audit-log.jsonl`. It is
deliberately not exposed over the admin API — the console's Logs tab is an in-memory diagnostics ring
(warnings and errors, 500 entries), not the audit trail.

## OWASP API Security Top 10 (mapping)

| # | Risk | 33pol control |
|---|------|----------------|
| API1 | Broken object level authorization | Tenant-scoped API keys; admin APIs require admin role |
| API2 | Broken authentication | Hashed keys, pepper, expiry/revoke |
| API3 | Broken object property level authorization | Tenant ceiling + per-key allowlist (`IModelGrantService`; empty key grants = deny all); admin vs inference roles |
| API4 | Unrestricted resource consumption | Rate limits, concurrency, quotas, request body size cap |
| API5 | Broken function level authorization | `GatewayAuthPolicies.Admin` on `/admin/api/**` |
| API6 | Unrestricted access to sensitive business flows | Admin UI/console documented; audit logs on mutations |
| API7 | Server side request forgery | Upstream URLs from operator-controlled registry only |
| API8 | Security misconfiguration | `GatewayOptions` validation; console off in K8s defaults |
| API9 | Improper inventory management | `/v1/models` + admin registry APIs |
| API10 | Unsafe consumption of APIs | Stable error JSON; no stack traces on inference path |

## Dependency audit

CI runs `dotnet list package --vulnerable --include-transitive` on every PR/main build.

`CentralPackageTransitivePinningEnabled` is on in `Directory.Packages.props`, so transitive packages can be pinned to patched versions without waiting for the parent to update. Current advisory-driven pins live there with the GHSA id in a comment beside each — read that file rather than a copy here, which drifts:

| Package | Reason |
|---------|--------|
| `OpenTelemetry.Api` | GHSA-g94r-2vxg-569j |
| `System.Security.Cryptography.Xml` | EF transitive XML crypto advisories |
| `SQLitePCLRaw.*` | GHSA-2m69-gcr7-jv3q (native SQLite library) |
| `Microsoft.OpenApi` | GHSA-v5pm-xwqc-g5wc |

## Optional penetration test (external)

Engage a third party on an annual cadence, or before first exposing the gateway to untrusted traffic. Suggested scope:

| In scope | Out of scope (unless agreed) |
|----------|------------------------------|
| Inference API auth bypass, tenant/model grant enforcement | Physical datacenter / network perimeter |
| Admin API authorization (`/admin/api/**`) | Social engineering |
| SSRF via operator-controlled registry upstream URLs | Sustained DDoS (use staging k6 instead) |
| Rate limit, quota, and budget hard-stop bypass | Supply-chain audit beyond dependency scan |
| Secret leakage in logs, metrics, traces, and error JSON | |

Deliverables: written report with severity ratings and remediation tickets; retest after fixes.

## Reporting

Report vulnerabilities privately to the maintainers; do not open public issues with exploit details.

**Reading it back.** `IAuditLogReader` (`FileAuditLogReader`) tails the trail newest-first for the admin Overview's *Recent activity* card and `GET /admin/api/overview/activity` (Operator only, up to 200 entries, spanning the `.1` rollover). Malformed lines are skipped and counted, never raised. Entries are shown with the tenant slug and key label resolved from the database; the trail itself still stores only ids.
