# Rate limit admin

Operators can view and edit the **default** tier, the **plan** tiers, and the **scoped rules** — per model, per API key, per tenant, and the combinations — from the admin UI or API. All of it applies without a restart.

## Scopes and how they combine

There are six scopes a request can be subject to:

| Scope | Counts against | Configured as |
|-------|----------------|---------------|
| `global` | Every inference request through the gateway (not the admin API or model listing) | rule, target `*` |
| `tenant` | One tenant, or one client address block for anonymous traffic | default tier / plan tier / `tenant` rule (`rpm: 0` keeps the plan or default rate and caps streams only); for anonymous callers, the `anonymous` rule (target `*`), falling back to the default tier |
| `api_key` | One credential | rule, target = key id |
| `model` | One model, summed over every caller — anonymous callers in a bucket of their own | rule, target = canonical model id |
| `tenant_model` | One tenant's use of one model | rule, target = `tenant\|modelId` |
| `api_key_model` | One key's use of one model | rule, target = `keyId\|modelId` |

**Naming a tenant.** The `tenant` and `tenant_model` scopes accept the tenant **id** (the GUID the admin API returns) or its **slug** — whichever you write, the rule matches, and the bucket is keyed on the id either way. The id wins if both are configured. Key ids have no second spelling: use the `id` from `POST /admin/api/keys`.

Targets are **not** checked against anything that exists. A rule for a model, tenant or key that is not there is stored and simply never matches — which is what you want while provisioning, and a trap when it is a typo. `GET /admin/api/rate-limits/usage` is the check: a rule that is doing something appears under `violations` or moves a row's `effectiveRpm`.

**The scopes compose; they do not override one another.** A request is admitted only when *every* scope that applies to it admits it, so adding a narrower rule can only ever tighten what a caller may do. This is what makes the outcome deterministic regardless of the order rules were configured in — there is no "most specific wins" tie-break to reason about, because nothing ties.

Precedence exists in exactly one place: **inside the tenant scope**, where three sources can each name a tier for the same caller. A per-tenant override wins, then the tenant's plan, then the default. Every other scope has one source.

Admission is **all-or-nothing**. Tokens are taken from each applicable bucket in scope order, and if a later scope refuses, the tokens already taken are handed back. A caller blocked by a narrow per-model limit therefore does not also burn its tenant-wide budget on every retry.

Evaluation runs in **two stages**. The scopes that need no request body — global, tenant, key — are evaluated first and gate the parse; the model-dependent ones follow. A caller already over its budget is refused without the gateway paying to read what it sent. When no model-scoped rule is configured anywhere (the default), the second stage is skipped entirely and the body is never read here at all.

**Model scopes are charged only to callers granted the model.** The `model` bucket is shared by every caller of that model, so charging it for a request the router is going to answer 403 would let one key deny a model to every tenant that *is* granted it, at nothing more than its own request rate. A request for a model its key was never granted is still charged its identity scopes — the attempts are not free — but touches no model-scoped bucket. Public models and deployments with authentication switched off have no grants to consult, so their model scopes apply to everyone.

**Anonymous traffic gets its own model bucket.** A `model` rule is the model's gateway-wide capacity, shared by everyone using it — so with a `publicAccess` model, unauthenticated callers were spending the budget your tenants depend on: each one individually inside its per-address `anonymous` tier, and the model's rule exhausted all the same. Anonymous requests are now counted in a separate bucket under the same rule, so the two cannot starve each other. The model's total exposure to the upstream is bounded by the per-model bulkhead, which is the control that actually protects it. With authentication off nobody is anonymous in this sense and there is one shared bucket, as before.

**The control plane is metered too.** `/admin/api/*` and `/v1/models` are requests the gateway answers itself, and until now nothing bounded them — a key could poll an admin endpoint that reads the database as fast as it liked. They are charged one token against a bucket of the caller's own (per tenant, or per client address block when unauthenticated), sized by `RateLimiting:ControlPlane` in appsettings — 600 rpm + 120 burst by default, `0`/`0` to switch it off. Deliberately **not** the caller's inference tier and **not** editable from the console: a tenant tier is a decision about forwarded traffic, and applying it here would mean an operator who tightened it could no longer reach the console to loosen it again. The `global` rule is untouched for the same reason, so it stays what it says it is: a ceiling on inference. There is no body parse and no model scope. The static console under `/admin` is files and is not metered.

## What a tier controls

| Field | Meaning |
|-------|---------|
| `rpm` | Sustained requests per minute. The token bucket refills at `rpm / 60` per second. |
| `burst` | Extra tokens above `rpm`, so bucket capacity is `rpm + burst`. This is what an idle partition may spend at once. |
| `maxConcurrentStreams` | Streaming responses open at once. **`0` means unlimited, not "streaming denied".** |
| `tpm` | Tokens per minute, prompt and completion together. **`0` means no token limit**, which is what every tier written before the field existed has. See [Token limits](#token-limits). |

A tier is a **per-partition** budget. In the tenant scope a partition is a *tenant* — every API key a tenant holds draws on the same bucket unless you add an `api_key` rule to bound one of them separately. Unauthenticated callers (only possible while some model is `publicAccess`) partition by client **address block** instead: the full address for IPv4, the `/64` prefix for IPv6. Each such address is held to the **`anonymous`** tier (a rule with scope `anonymous` and target `*`; 60 rpm + 20 burst + 2 streams on a fresh install), never to the default tier, unless no `anonymous` rule exists — then it falls back to the default tier, which is what deployments upgraded from before the tier existed get, and the gateway logs a warning at startup while a public model is registered. An `anonymous` rule with `rpm: 0` keeps the default rate and applies only its stream cap. The tier applies only where a caller *could* have presented a key: on a gateway with authentication off (no database, no keys), every caller is metered by the default tier as before. IPv6 is collapsed because a single subscriber is routinely handed a `/64` or shorter, and keying on the full 128-bit address would let one client mint 2^64 buckets — the limit would never bind, and the churn would walk the partition table into its ceiling. See [`ForwardedHeaders`](../integrations.md) for making that address the caller's rather than your ingress's.

Requests **that present a credential** and are refused by authentication are counted separately, per client address block, against the **`auth_failure`** tier (falling back to the default tier when none is configured), on inference and `/admin/api` paths. A request carrying no key at all is out of scope entirely — it is not guessing at a credential, and it is metered by the `anonymous` tier instead. Only a `401` written by authentication itself — an unknown, expired or revoked key, or a deactivated tenant — is charged. A `403` (a recognised key without a grant or a role) and any status copied from an upstream provider are not: neither is a guessed credential, and charging them let a valid key lock its own address out, or an expired upstream credential lock out every address at once. Traffic that authenticates never spends this budget, and it is independent of a tenant's own limit in both directions.

Once an address has spent it, credentialed requests from that address that **cannot prove a credential** are refused `429`: a key the gateway does not recognise, or one it recognises but will not honour. A key that validates still passes — the gateway authenticates it on the spot and the security layer reuses that result — and is metered by its tenant tier as usual, so one client retrying a stale key behind a shared address (an ingress without `ForwardedHeaders`, a corporate NAT) cannot lock out the other callers behind it, or the operator's admin access. Anonymous access to public models from that address is unaffected: it is bounded by the `anonymous` tier, not this one. The address still has to be the caller's rather than your ingress's for the budget to be fair: configure the trusted proxy. With the shipped `auth_failure` tier (60 rpm + 20 burst) an address is refused after 80 rejected credentials inside a minute; only if that tier is removed does the budget fall back to the default tier.

Proving a credential is not free — an unknown key misses the validator's caches and costs a database read — so the proving itself is bounded. Past its budget an address may have `AuthFailureProbeMultiplier` × the `auth_failure` rate validated per minute (10× by default, so 600 rpm with the shipped tier); beyond that everything is refused with nothing looked up at all. A key that authenticates is answered from cache and never spends the allowance, so only failed lookups count against it and a real client behind a busy NAT does not hit it. Set the multiplier to `1` to restore a hard lockout at the `auth_failure` rate.

Unlike every other limit here, this one is **not** governed by the `enabled` master switch — the switch is how you stop shaping client traffic during an incident, and that must not also switch off a security control. It has its own appsettings flag, `RateLimiting:AuthFailureProtectionEnabled` (default `true`), for the deployment that deliberately sends bad keys, such as a load test.

Every answer on an inference path carries the partition's budget:

```
X-33pol-RateLimit-Limit: 3500        # rpm + burst
X-33pol-RateLimit-Remaining: 3499    # whole requests left
X-33pol-RateLimit-Reset: 1           # seconds until the bucket is full again
X-33pol-RateLimit-Scope: model       # which scope the numbers above describe
X-33pol-RateLimit-Adaptive: 420/600  # only while load-aware enforcement is holding it down
```

A refusal by a token limit carries one more header, and its `Limit` and `Remaining` then count tokens:

```
X-33pol-RateLimit-Unit: tokens
```

They are vendor-prefixed on purpose — the upstream provider's own `X-RateLimit-*` headers are copied onto the response after the gateway's, and would otherwise silently replace these.

`Scope` matters once more than one limit can apply: a bare `Remaining: 4` is ambiguous, because a client cannot tell whether it is its own key, its whole organisation, or the model it chose that is nearly exhausted — and those call for three different responses. On a rejection the header names the scope that refused; on a success, the one closest to refusing. `Adaptive` is present **only** while the load-aware governor is holding that scope below its configured rate, so its absence is the answer to "am I being enforced as configured?".

## Token limits

`tpm` limits what a partition spends in tokens per minute, prompt and completion together. It can sit on the default tier, a plan, or any scoped rule except `auth_failure`, alone or beside `rpm` and a stream cap. A request needs room in every scope that sets one, the same way it needs a request token from every scope.

```json
{ "scope": "model",        "target": "gpt-4",      "rpm": 0,  "burst": 0, "maxConcurrentStreams": 0, "tpm": 900000 },
{ "scope": "tenant_model", "target": "acme|gpt-4", "rpm": 60, "burst": 0, "maxConcurrentStreams": 0, "tpm": 200000 }
```

How a request is charged:

1. **On admission it reserves an estimate:** the request body's size divided by four, plus `max_tokens`. A request with no `max_tokens` reserves `RateLimiting:TokenReservationDefaultMaxTokens` (4096) for the completion; an embeddings request reserves none. The estimate is held to the model's context length where the route sets one, so an image in the body or a very large `max_tokens` does not reserve more than the backend can spend.
2. **When the response ends it is settled** from the usage the gateway reads off the response: the unused part comes back, an overrun is taken. A stream the client cut off settles from the same frame estimate it is billed from.
3. **A request that was never served** — refused further down, or failed upstream — gets the whole reservation back. A response that was served but whose usage could not be read keeps the reservation as its charge.

What follows from that:

- The bucket holds one minute's worth (`tpm`) and refills continuously. `Retry-After` on a refusal is the time until *this* request fits, not until the next token.
- A request larger than a whole minute's allowance is admitted only when the bucket is full. It then leaves the bucket in debt, bounded at one minute, which is refilled away before anything else is admitted.
- An overrun also goes into debt. A caller that sends a 30,000-token prompt with `max_tokens: 1` is charged what the backend reports, not what it declared.
- A refusal by a token limit hands back the request tokens the same request took, so it does not also count against `rpm`.
- The body is read for this only when some tier sets a `tpm`. With none configured the limiter does what it did before.
- A tenant rule with `rpm: 0` and a `tpm` keeps its plan's rate and replaces only the token limit. One with an `rpm` of its own is the whole tier, so its `tpm` — zero included — is the tenant's.
- A schedule window is the whole tier for its span: a window that leaves `tpm` at zero lifts the rule's token limit while it is active.
- Token buckets are written to the bucket snapshot like request buckets, so a restart does not refill them.

The refusal is a `429` with code `rate_limit_exceeded`, the same as a request-rate refusal, so a client that already backs off needs no change. The message and `X-33pol-RateLimit-Unit: tokens` say which budget ran out; waiting helps, and so does a smaller prompt or a lower `max_tokens`.

Clients should **set `max_tokens` on every request**. Without it each request reserves the 4096-token default until it finishes, and a team running many long requests at once is refused with budget it never uses.

`PUT /admin/api/rate-limits` replaces the whole configuration. A script or client that reads the rules and writes them back must carry `tpm`, or the write removes the limit. To set a `tpm` on one rule without that risk, write that rule alone ([Writing one rule](#one-rule)).

## Scheduled windows

A scoped rule keeps a **base tier** and may carry up to 16 **windows**: a different tier for a span of time. The base tier applies whenever no window is active, and whenever a window cannot be evaluated. Nothing about a window ever means "unlimited" by accident: a window that enforces nothing is refused unless it is explicitly marked `suspend`, which pauses the rule for the span (other scopes still apply).

A suspended rule is treated as **absent** while its window runs, not as a rule with every number at zero. The distinction matters in the `tenant` and `anonymous` scopes, which compose with the plan or default tier rather than replacing it: an all-zero override there reads as "keep the plan's rate and cap streams at zero", and zero streams means *unlimited*. So pausing a tenant rule used to remove that tenant's stream cap rather than restore the plan's — letting it hold open every slot in the per-model bulkhead exactly while an operator believed a restriction had been lifted. Absence has no second reading: no entry is no override, in every scope.

Two windows that can be active at once with no clear winner are refused at save time. That now includes a `once` and a `weekly` window carrying the **same explicit `priority`**: the kinds were previously never compared, which is safe only while their default ranks differ (`once` outranks `weekly`), and an equal explicit rank left the winner to be decided by start time and then by name.

| Kind | Fields | Meaning |
|------|--------|---------|
| `once` | `from`, optional `until` | One span. No `until` is an open-ended step change: the tier from that instant on, for good. |
| `weekly` | `days` (`mon`…`sun`, the days it *starts*), `start`, `end` (`HH:mm`, `24:00` allowed), `timeZone` (IANA) | Recurs each listed day. An end at or before the start runs into the next day. |

Both kinds accept `name` (unique per rule), the tier (`rpm`, `burst`, `maxConcurrentStreams`, same rules as the base tier), `suspend`, an optional `priority` (0–1000) and optional `validFrom` / `validUntil` bounds.

**Precedence.** When several windows are active at once, the highest `priority` wins; without priorities a `once` window outranks a `weekly` one. Two windows of the same kind that can be active at the same instant are refused at save time (a same-kind overlap is an ambiguity, not a tie-break), unless their priorities differ — the same explicit priority on both, or one set to the kind's default, is still a tie and is refused. A schedule stored in the database that can no longer be read is logged at startup and ignored, so the rule falls back to its base tier rather than failing the whole configuration load. Every weekly window on a rule must use the same time zone, so that overlap check stays a static question.

**Time zones and daylight saving.** Weekly windows are read in their zone with that zone's rules: a start inside a spring gap moves to the first valid instant; a window across the autumn repeat lasts an hour longer. A zone the host cannot resolve makes the window invalid: it never applies, the base tier does, the schedule report says why, and the console marks the rule.

**At a boundary.** Tightening applies on the partition's next request (the bucket clamps to the new capacity). A raised limit does not refill the bucket to the new capacity at once; it refills at the new rate. Lowering a stream cap never aborts open streams. The adaptive governor scales whatever tier the schedule put in force. With the master switch off, nothing is enforced, windows included.

**How it runs.** The stored configuration (base tiers plus windows) is projected into the effective configuration lazily, on the next read after a window boundary passes, with a new effective version so cached plans miss. There is no timer to keep alive and nothing persisted about "the current window": a restart recomputes it from the stored windows and the clock.

Windows are stored with their rule (`rate_limit_rules.ScheduleJson`), replaced with the rule set on every `PUT`, and travel on each rule as `schedule`. **`schedule` on a rule is optional, and omitting it is not the same as sending `[]`:** omitted keeps the windows stored for that rule, an empty array removes them, so a client written against the older contract cannot delete windows it cannot see.

Two read-only endpoints serve the console's calendar:

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/admin/api/rate-limits/schedule?at=&atLocal=&timeZone=&from=&to=&take=` | What every rule enforces at `at` (or the wall-clock `atLocal` in `timeZone`), every window occurrence in `[from, to)` clipped to the range, and the moments a rule's tier changes; `transitionsTotal`/`transitionsTruncated` say whether `take` cut the list. |
| `POST` | `/admin/api/rate-limits/windows/preview` | The rule as it would be with a candidate window, plus `candidate`: whether it is valid, its next occurrence, which windows it overlaps, outranks or is outranked by. Persists nothing. |

## API

| Method | Path | Auth |
|--------|------|------|
| `GET` | `/admin/api/rate-limits` | Admin |
| `PUT` | `/admin/api/rate-limits` | Admin |
| `PUT` | `/admin/api/rate-limits/rules` | Admin |
| `DELETE` | `/admin/api/rate-limits/rules?scope=…&target=…` | Admin |
| `GET` | `/admin/api/rate-limits/usage?minutes=60&take=25` | Admin |

Body shape (camelCase JSON):

```json
{
  "enabled": true,
  "adaptiveEnabled": false,
  "default": { "rpm": 60, "burst": 10, "maxConcurrentStreams": 5 },
  "plans": {
    "standard": { "rpm": 120, "burst": 20, "maxConcurrentStreams": 10 }
  },
  "rules": [
    { "scope": "model",         "target": "gpt-4",              "rpm": 600, "burst": 60, "maxConcurrentStreams": 40,
      "schedule": [
        { "name": "off-peak", "kind": "weekly", "days": ["mon","tue","wed","thu","fri"], "start": "19:00", "end": "07:00", "timeZone": "Europe/Berlin", "rpm": 1200, "burst": 200, "maxConcurrentStreams": 80 },
        { "name": "launch",   "kind": "once",   "from": "2026-10-01T00:00:00Z", "until": "2026-10-03T00:00:00Z", "rpm": 3000, "burst": 500, "maxConcurrentStreams": 120 }
      ] },
    { "scope": "tenant_model",  "target": "acme|gpt-4",         "rpm": 60,  "burst": 10, "maxConcurrentStreams": 4 },
    { "scope": "api_key",       "target": "6f1c…",              "rpm": 30,  "burst": 0,  "maxConcurrentStreams": 2 },
    { "scope": "model",         "target": "llama-70b",          "rpm": 0,   "burst": 0,  "maxConcurrentStreams": 8 },
    { "scope": "auth_failure",  "target": "*",                  "rpm": 60,  "burst": 20, "maxConcurrentStreams": 0 },
    { "scope": "anonymous",     "target": "*",                  "rpm": 60,  "burst": 20, "maxConcurrentStreams": 2 }
  ]
}
```

The fourth rule caps concurrency only: a scoped rule may leave `rpm` at `0`, which means "this rule does not limit the request rate" — the rate control is off for that scope entirely, and the bucket is not consulted. **A rule with `rpm: 0` must also have `burst: 0`, in every scope**: a burst is extra tokens above the rate, so without a rate there is nothing to refill it. The pair used to be accepted outside the `tenant` scope and stored a bucket of `burst` tokens refilling at the engine's floor of one token a minute, which held the scope to *one request per minute* once that burst was spent — on a `model` rule, that is the whole gateway's throughput for that model. It is refused at save time now, and a stored rule still in that shape is reported at startup.

For a `tenant` rule, `rpm: 0` means the tenant keeps the rate — `rpm` and `burst` — of its plan or the default tier and takes only the rule's `maxConcurrentStreams`; the `anonymous` rule composes the same way against the default tier. (The *default* tier is still floored at 1 — a zero there would silently disable the gateway's only universal limit.)

`auth_failure` is a **rate-only** scope: it is metered by a limiter that only ever debits a token bucket, so it needs `rpm` above zero and `maxConcurrentStreams: 0`. A rule there with only a stream cap enforced nothing and quietly left credential guessing on the default tier, so both shapes are refused.

**`rules` is optional, and omitting it is not the same as sending `[]`.** Omitted means "I do not manage rules", and the stored set is carried through untouched — so a client written against the older contract cannot delete rules it cannot see. An empty array is a deliberate "there are no rules" and does delete them.

`enabled` is the gateway-wide master switch. With it off, neither request-rate nor stream-concurrency limits are enforced for any tier. The numbers stay saved and apply again when it is re-enabled. Quotas and budgets are unaffected by it, and so is the per-address auth-failure budget — see above.

Validation (HTTP 400, `{ "message": "…" }`):

- `rpm`: 1 … 1_000_000 — there is no "unlimited" value; use `enabled: false`
- `burst`: 0 … 1_000_000
- `maxConcurrentStreams`: 0 … 10_000, where `0` is unlimited
- `tpm`: 0 … 1_000_000_000, where `0` is unlimited; not allowed on an `auth_failure` rule
- Plan slugs: non-empty, start with a letter, alphanumeric/`_`/`-`, max 64 chars
- Rule `scope`: one of `global`, `tenant`, `api_key`, `model`, `tenant_model`, `api_key_model`, `auth_failure`, `anonymous`
- Rule `target`: non-empty, no surrounding whitespace, max 256 chars; exactly one `|` for the pair scopes and none for the others; `*` for `global`, `auth_failure` and `anonymous`
- `rpm` on a rule may be `0` ("this rule does not limit the rate") but never negative
- A rule with `rpm: 0` must have `burst: 0`, in every scope — there is no rate for a burst to refill against
- A `tenant` or `anonymous` rule with `rpm: 0` inherits its rate from the plan or default tier and contributes only its stream cap
- An `auth_failure` rule needs `rpm` above zero and `maxConcurrentStreams: 0`: the scope limits the request rate only
- Scope names are case-insensitive and stored canonically, so `Anonymous` and `anonymous` are the same rule and both are held to that scope's target shape
- A rule must enforce something — `rpm`, `maxConcurrentStreams` and `tpm` all zero is rejected rather than accepted as a limit that never fires
- No two rules may share a (scope, target); duplicates are rejected rather than last-one-wins, so the applied configuration never depends on serialisation order
- At most 2 000 rules

Tiers are validated even when `enabled` is false, so re-enabling can never restore numbers that were never checked.

<a id="one-rule"></a>
### Writing one rule

`PUT /admin/api/rate-limits/rules` takes one rule, in the shape of an entry of `rules`, and adds it or replaces the rule with the same scope and target. `DELETE /admin/api/rate-limits/rules?scope=…&target=…` removes one; the rule is named in the query string because a target may hold a slash or a bar, so URL-encode it. The master switch, the tiers and every other rule stay as stored.

```bash
curl -X PUT "$GATEWAY/admin/api/rate-limits/rules" -H "Authorization: Bearer $POL33_ADMIN_KEY" \n  -H 'Content-Type: application/json' \n  -d '{"scope":"tenant","target":"acme","rpm":0,"burst":0,"maxConcurrentStreams":0,"tpm":2000000}'
```

- The answer carries the new `version` (also the `ETag`) and `change`: `kind` (`added`, `changed` or `removed`), `ruleId`, and the tier `before` and `after`.
- A rule sent with no `schedule` keeps its stored windows; `"schedule": []` removes them.
- Sending the values a rule already has writes nothing and answers with the current version.
- The rule set that results is validated as a whole, so a refusal reads the same as on the whole-set `PUT`.
- `DELETE` of a rule that does not exist is `404`.
- `If-Match` works as on the whole-set `PUT`. Without it the write is conditional on the version read while handling the request, so two single-rule writes that race end in one `409`, never a lost rule.
- Both are recorded in the audit log, as `rate_limits.rule_update` and `rate_limits.rule_delete` (`…_refused` for a refusal), and appear under History like any other save.

## Persistence and apply

1. `PUT` writes the `rate_limit_defaults` (single row), `rate_limit_plans` and `rate_limit_rules` tables in the gateway database, replacing the plan and rule sets wholesale, and bumps the config version in the same transaction.
2. The admin service then forces an in-process config-snapshot refresh, so the new tiers are live on the next request — no restart.
3. `RateLimiting` in `appsettings.json` is **seed-only**: it populates a fresh database and is ignored thereafter. Editing it on a seeded deployment changes nothing.

What gets seeded, and when:

| Configuration | Seeded into | Seeded when |
|---------------|-------------|-------------|
| `Default`, `Plans` | `rate_limit_defaults`, `rate_limit_plans` | the defaults row does not exist |
| `Adaptive:Enabled` | `rate_limit_defaults.AdaptiveEnabled` | same |
| `Global`, `Tenants`, `ApiKeys`, `Models`, `TenantModels`, `ApiKeyModels`, `AuthFailure`, `Anonymous` | `rate_limit_rules` | once per database, stamped by `rate_limit_defaults.RulesSeededAt` |

The rule seed is a **one-shot**, not a top-up. Deleting every rule through the admin API is a configuration decision, and a restart must not quietly restore the appsettings set — so the stamp, not an empty table, is what decides. A database created before the rules table existed carries a null stamp and is backfilled from configuration exactly once on upgrade, without disturbing the tiers already in it.

A malformed entry (a `tenant_model` target missing its `|`, say) is logged as a warning and skipped rather than refusing to start; the admin API rejects the same rule outright, because there a caller is waiting and can fix it. The same applies to two configuration keys that collapse to one rule — `"gpt-4"` and `"gpt-4 "` are distinct JSON keys but one `(scope, target)` — and to configuration past the 2 000-rule ceiling, which is truncated in scope-then-target order with a warning naming how many were dropped. Nothing in this path can stop the gateway starting.

Without a configured database, rate limits are read-only and `PUT` answers **503**.

`POST /admin/api/config/reload` reloads **models.json** only; it does not touch rate limits.

## Admin UI

**Rate limits** (its own item in the console's menu; it was a tab under Settings until October 2026) is a summary you read first and edit on demand. One tenant's limits — its shared limit and the rules on it and on its keys — are also on that tenant's page under **Tenants → Limits**, and edits made there are staged in the same draft and saved by the same bar. The header card carries the enforcement and load-aware switches, four numbers (rules, windows, windows active now, next scheduled change) and the page actions: the guide with its English/Persian switch, a jump to Activity, and Reload. **Rules** come first: one sortable table read by the same two questions a rule is created with — **Who** (an API key by name, a tenant, or Everyone) and **Model** (one model, or All models) — then the **Limit** (rpm · burst · streams), a **Now** cell that speaks only when something differs from those numbers (a window active, paused, off, unsaved, a skipped window, or the count of scheduled windows), and **Refused · since restart**. Filters follow the same model (Who, Model, Scheduled, Off) beside the text search; stored scope names are never shown. A rule opens from the button at the end of its row. **Protective limits** — anonymous callers and failed sign-ins — are stored as rules like any other but listed in their own section, always both: a configured one opens its rule, an unset one offers **Configure**. **Tenant tiers** (default and plans) follow as cards. **New rule** is one form that asks who is limited and on which model, and derives the stored scope and target from the answers; keys and models are picked from keyboard-operable lists, a sentence restates the rule exactly as it will be stored, and the other limits on the same requests are listed beneath it. **Limit this key…** on the API keys page opens the same form with the key already chosen. Windows are added from the rule drawer, with a live sentence restating the window, its next occurrence, and the overlap and precedence check before it is committed. **Activity** is the live report, and names the time basis of everything it shows: totals and **Traffic by subject** (tenant, API key, model, or tenant × model) cover the selected window and are subject-level — all traffic from that subject, whichever limit decided it; **Refusals by limit — since restart** is cumulative, ignores the window, and counts only the first limit to refuse a request. The Refused column in the rules list is that same count for the rule's own bucket; for a tenant rule it is the tenant's whole allowance (plan tier and rule together), and “—” means unknown, never zero. A failed refresh keeps the last report and marks it stale. The **Calendar** draws the next 7, 14 or 30 days in a chosen zone, lists what is coming up, and answers **Preview at** for any instant. Edits are staged; a sticky bar appears while anything is unsaved with **Discard**, **Review changes** and **Save**. Reload (in the header card, or **Reload all**) refetches the saved configuration. With read-only access every rule and tier still opens for inspection, with the editing controls disabled and a Close-only footer.

## Rollback

1. **UI/API:** Restore known-good numbers via **Rate limits** or `PUT /admin/api/rate-limits` with the previous payload. This is the only path that applies without a restart.
2. **Emergency:** `PUT` with `"enabled": false` stops all rate-limit enforcement immediately while you work out the right numbers. Quotas and budgets keep applying.
3. **Database:** the values live in `rate_limit_defaults` / `rate_limit_plans` / `rate_limit_rules`. Restoring a database backup requires a restart (or a subsequent `PUT`) for the snapshot to pick the rows up.

After rollback, confirm:

- `GET /admin/api/rate-limits` shows expected values.
- A test inference call respects the tier (e.g. temporarily set `default.rpm` to `1`, `burst` to `0`, and verify a second request returns 429 with `Retry-After`).

## In-memory store tuning

These live in `appsettings.json` under `RateLimiting` and are read at startup only.

| Key | Default | Purpose |
|-----|---------|---------|
| `InMemoryPartitionRetentionSeconds` | 3600 | How long an untouched partition is kept before it is swept. |
| `MaintenanceIntervalSeconds` | 10 | How often the background sweeper runs. Sweeping no longer happens on a request thread at all. |
| `InMemoryMaxPartitions` | 50000 | Ceiling on live partitions per dimension. The sweeper evicts least-recently-seen partitions down to the ceiling. |
| `UsageReportMaxKeys` | 500 | Distinct keys the usage report tracks per section. Past it, new keys are ignored rather than evicting existing ones. |
| `BucketSnapshotIntervalSeconds` | 10 | How often the spent buckets are written to the database, so a restart carries on from them. 0 turns it off. Needs a database. |
| `BucketSnapshotMaxBuckets` | 5000 | Most buckets written per snapshot. Full buckets are never written. |

Raise `InMemoryMaxPartitions` if you legitimately serve more than 50 000 distinct partitions (tenants plus anonymous client addresses) within the retention window; evicting a partition resets its bucket. Two things keep that from being a way around a limit: partitions currently being rejected are touched on every rejection, so they sort last, and the ceiling drops partitions sitting at full capacity — which have nothing to win from a reset — before it touches one with budget already spent. If it ever has to evict a spent partition, it says so with a warning naming the ceiling; that is the signal to raise it.

## Load-aware enforcement

Off by default. Two switches turn it on, and both must agree: `RateLimiting:Adaptive:Enabled` in `appsettings.json` ("was this deployment built to adapt") and `adaptiveEnabled` in the admin API ("should it be adapting right now"). The second is the one you can reach at three in the morning without a restart.

The console sets only the second switch, so a deployment can look switched on and be adapting nothing. On a compose deployment the first is `RateLimiting__Adaptive__Enabled=true` in `.env`, followed by recreating the gateway; that restart empties every bucket, so pick a quiet moment. To check both from outside: `GET /admin/api/rate-limits/usage` reports what the governor is doing, and a caller refused more than `BackoffAfterConsecutiveRejections` times in a row sees `Retry-After` climb above a second.

It moves two levers, and neither can block a caller outright:

**Model factor.** While a model is saturated, its per-model rules are scaled down. Saturation is read from the model's own bulkhead — in-flight against its ceiling, and queue occupancy — and from its circuit breaker; an open breaker counts as fully saturated whatever the occupancy says. The factor moves by additive-increase / multiplicative-decrease with a hold band between the watermarks, so it converges rather than oscillating. It is clamped to `[MinFactor, 1.0]`: **adaptation can only ever enforce more strictly than you configured. There is no path by which it raises a limit.**

**Partition backoff.** A caller that keeps being refused is told to wait longer, geometrically, up to `MaxRetryAfterSeconds`, with jitter so a crowd refused together does not return together. It escalates only past `BackoffAfterConsecutiveRejections` and resets on that partition's first admitted request, so an ordinary burst never notices it.

| Key | Default | Purpose |
|-----|---------|---------|
| `Adaptive:Enabled` | `false` | Deployment-level switch. |
| `Adaptive:MinFactor` | 0.25 | Floor on the model factor. A saturated model still admits a quarter of its configured rate. |
| `Adaptive:HighWatermark` | 0.85 | Saturation at or above which the factor is cut. |
| `Adaptive:LowWatermark` | 0.5 | Saturation at or below which it recovers. Between the two it holds. |
| `Adaptive:DecreaseFactor` | 0.8 | Multiplicative cut per evaluation under pressure. |
| `Adaptive:IncreaseStep` | 0.05 | Additive recovery per evaluation. |
| `Adaptive:BackoffAfterConsecutiveRejections` | 5 | Refusals before `Retry-After` starts escalating. |
| `Adaptive:BackoffGrowthFactor` | 1.6 | Compounding per rejection past the threshold. |
| `Adaptive:MaxRetryAfterSeconds` | 60 | Hard ceiling on `Retry-After`. Clients sleep for this header. |
| `Adaptive:RetryAfterJitter` | 0.2 | Share of the wait spread randomly, downwards only. |

Nonsense gains (a high watermark under the low one, a decrease factor above 1) are clamped into a stable range at startup, so a typo degrades rather than becoming an incident.

Switching it off resets every factor immediately — the configured limits are back on the next request, not after a recovery ramp.

Both levers are driven by the request's **final** admission outcome, taken where the last gate is — so a streaming request refused by a concurrency cap escalates its partition's backoff, and only a request that clears every gate clears it.

The backoff table holds at most 20 000 partitions. Anonymous traffic partitions by client address block, so a broad refusal storm would otherwise grow it without bound between maintenance ticks. Past the ceiling a new partition is simply not tracked — it still gets the bucket's own `Retry-After`, just not a lengthened one — rather than an existing entry being evicted, which would make a flood of one-off sources a way to clear the penalty on a repeat offender. `gateway_rate_limit_backed_off_partitions` is the gauge to watch.

## Usage reporting

`GET /admin/api/rate-limits/usage?minutes=60&take=25` answers "who is using what, against which limits, and where are they hitting them":

- `totals` — decisions, admissions, refusals split into `rateRejected` and `concurrencyRejected`, and the rejection rate over the window
- `byTenantModel` — the per-user-per-model grid
- `byTenant`, `byModel`, `byApiKey` — the same numbers rolled up each way
- `violations` — limit hits, attributed to the identity the refusing scope actually counts (a `model`-scope hit is attributed to the model, not to the hundred tenants that met it)
- `adaptive` — the current factor, saturation and a sentence explaining each model's last move
- `store` — live partitions against the ceiling

Each row carries `requestsPerMinute` (observed load), `configuredRpm`, `effectiveRpm` and `utilization`. Both rpm columns are **sustained rates**, not bucket capacity — capacity is `rpm + burst`, and comparing an observed per-minute rate against it understates utilisation by the whole burst allowance. Utilization above 1 is normal for a row being refused: the numerator counts attempts, not admissions.

Each row also carries `peakRequestsInOneMinute` and `peakMinuteUtc`: the most decisions the row saw in any one UTC calendar minute of the window, and when. `requestsPerMinute` is an average over the whole window, and a caller that sends in bursts sits far above it at its busiest. A cap has to clear the peak, so this is the number to hold a new `api_key` rule against: a bucket lets through about its `rpm` plus its `burst` in one minute. Like the other columns it counts attempts, so for a row that was being refused it includes the retries.

A refusal from a concurrency cap carries no rate at all: it was decided against a slot count. Those decisions are counted in `concurrencyRejected` and in `violations`, and leave the rpm columns alone.

The counters are **in-memory and bounded** — three hours of per-minute rings per tracked key, reset by a restart. That is deliberate: admission decisions arrive at request rate, and persisting one row per decision would put a write on the hot path and make the busiest partition the most expensive one to meter. Durable, long-horizon usage (tokens and cost per tenant and model, over months) already lives in the billing rollups; this answers the question those cannot.

## Metrics

| Metric | Type | Labels |
|--------|------|--------|
| `gateway_rate_limit_rejections_total` | counter | `reason` = `rate_limit:<scope>` / `token_limit:<scope>` / `stream_concurrency:<scope>` / `auth_failure` |
| `gateway_rate_limit_decisions_total` | counter | `tenant`, `key`, `model`, `scope`, `control`, `outcome` |
| `gateway_key_open_streams` | gauge | `tenant`, `key` |
| `gateway_key_open_streams_peak` | gauge | `tenant`, `key` |
| `gateway_rate_limit_adaptive_factor` | gauge | `model` |
| `gateway_rate_limit_partitions` | gauge | `dimension` = `request` / `stream` / `ceiling` |
| `gateway_rate_limit_backed_off_partitions` | gauge | — |

The caller appears as `tenant` (the slug) and `key` (the key's label), on a bounded number of callers: see [observability.md](../observability.md#caller-labels). The partition key never appears. For anonymous traffic it is a client address block, which is unbounded, and a per-partition time series is how a metrics backend is taken down.

Worth alerting on:

- `gateway_rate_limit_partitions{dimension="request"} / gateway_rate_limit_partitions{dimension="ceiling"} > 0.8` — approaching the ceiling means evictions, and an evicted partition gets a fresh bucket.
- `gateway_rate_limit_adaptive_factor < 1` sustained for a model — that model is saturated, and callers are being held below their configured rate.
- A sharp rise in `gateway_rate_limit_rejections_total{reason=~"rate_limit:model.*"}` — a model limit is binding, which is either correct or too tight.

## Risks

- **Single-instance:** counters are in-process. The gateway is a single writer against one embedded SQLite file and scales vertically only, so there is no cross-replica fan-out to coordinate — but running two replicas would enforce each tier twice over.
- **In-memory store:** buckets already partly spent are not reset when tiers change; new limits apply from the next acquire. A restart resets every bucket to full.
- **Composed scopes are ANDed:** a rule you add to bound one caller applies to every request that matches it. A `model` rule with a small `rpm` throttles *all* tenants on that model, which is usually what you want but is not a per-tenant limit — use `tenant_model` for that.
- **Adaptive enforcement is bounded but not free:** it can hold a model at `MinFactor` of its configured rate for as long as the model stays saturated. The floor is what keeps that a degradation rather than an outage; check `gateway_rate_limit_adaptive_factor` before concluding a tier is misconfigured.
- **The usage report is in-memory:** it resets with the process and reaches back three hours. It is an operational view, not an audit trail — the billing rollups are the durable record.

## Concurrent edits

`GET /admin/api/rate-limits` returns the configuration version as a weak `ETag`, and repeats it as
`version` in the body. Send it back as `If-Match` on the `PUT` and a write based on a version that is
no longer current is refused with `409` instead of going through. That matters because the rule set is
replaced **wholesale** by that route, so a save based on a
stale read does not merge with whatever landed in between, it erases it. Two operators with the page
open would each save their own complete set and the second would silently win, including for
`auth_failure` and `anonymous`. A client that sends no `If-Match` (or `*`) still gets an unconditional
write.

The version is the rate-limit configuration's own: saving CORS or the route table does not move it, so
it is not a reason for a `409`. A successful `PUT` answers with the version it produced, as `ETag` and
as `version` in the body, so the next write can be based on it without another `GET`.

On `409` the console keeps the operator's draft, fetches the current configuration as the new
baseline, and opens the change list so the draft is reviewed against what somebody else saved; Save
then goes through on the refreshed version, and Discard drops the draft instead. It never reloads over
unsaved work.

<a id="refusals"></a>
## Refusals

`GatewayRateLimitRefusing` fires when at least 10% of rate-limit decisions over 5 minutes were refused
(20 decisions minimum, held 5 minutes). There is one alert per `reason`, and the reason names the
scope that refused: `rate_limit:tenant`, `rate_limit:api_key`, `rate_limit:model`,
`rate_limit:global`, or the same with `stream_concurrency:` for a stream cap and `token_limit:`
for a tokens-per-minute limit.

Read the reason first, because it says whose problem this is.

- **`rate_limit:tenant`** — a tenant bucket is empty. Every key of a tenant draws on that one bucket,
  so this is as often one busy key refusing its siblings as it is the tenant outgrowing its tier. A
  gateway whose keys were all issued from the console has one tenant, and then this reason means the
  whole deployment is sharing one allowance.
- **`rate_limit:api_key`** or **`:api_key_model`** — one credential is over a rule written for it.
  The limit is doing its job; the question is whether that client is retrying into it.
- **`rate_limit:model`** or **`:global`** — the gateway is at a capacity ceiling. Nobody is
  misbehaving; either the ceiling is too low or the backend is too small.

The metric carries no caller label, so the admin API is what names the caller:

```bash
# Who is refused, and which limit refused them, over the last hour and the last five minutes.
curl -s -H "Authorization: Bearer $ADMIN_KEY" "$GATEWAY/admin/api/overview/rate-limits"
# The same by tenant, key and model, with observed rate against configured rate.
curl -s -H "Authorization: Bearer $ADMIN_KEY" "$GATEWAY/admin/api/rate-limits/usage?minutes=60&take=25"
```

In the second answer compare `byApiKey`: a key whose `requestsPerMinute` is near or above the
tenant's `configuredRpm` is the one draining the bucket, and a key with a high rejected count and a
modest rate is one of the keys it is starving. Both read from the in-memory tracker, so they cover
at most the last three hours and start empty after a restart.

What to change:

- One key draining a shared tenant bucket: give that key an `api_key` rule below the tenant tier.
  Rules only tighten, so this bounds it without touching the others.
  `scripts/rate-limit-cap-keys.py` does this for every key that has no rule yet: it prints the
  cap each key would get beside what it sent recently, changes nothing until told to apply the
  plan it wrote, and saves the current configuration as a rollback first. Run it with an
  Operator key: it then covers every tenant, caps each key at a share of its own tenant's tier,
  and leaves a tenant's only key alone. With another admin key it sees that key's tenant only.
- The tenant has outgrown its tier: raise the tenant rule or move it to a larger plan.
- A model ceiling is binding: raise it only if the backend has the room, which
  `gateway_bulkhead_queued` and the backend's own queue will tell you.
- A client retrying into a limit it will not clear is ignoring `Retry-After`. Load-aware
  enforcement (above) lengthens `Retry-After` for a caller that keeps coming back.

To change one rule, use `PUT /admin/api/rate-limits/rules` ([Writing one rule](#one-rule)); it leaves
the rest of the configuration alone. `PUT /admin/api/rate-limits` replaces the whole configuration:
fetch it, change it, and send it back with the version it was read at.

<a id="own-tenant"></a>
## Giving a team its own tenant

All keys in one tenant share one bucket, so one team's burst refuses every other team in it. To
separate a team, create a tenant for it and move its keys there. Both calls need an Operator key.

```bash
# 1. Create the tenant. The slug is permanent; it becomes the `tenant` metric label.
curl -sS -X POST "$GATEWAY/admin/api/tenants" -H "Authorization: Bearer $OPERATOR_KEY"   -H "Content-Type: application/json" -d '{"slug":"fanus","name":"Fanus"}'

# 2. Move the team's keys into it, using the tenant id from step 1 and key ids from GET /admin/api/keys.
curl -sS -X POST "$GATEWAY/admin/api/tenants/$TENANT_ID/keys/move" -H "Authorization: Bearer $OPERATOR_KEY"   -H "Content-Type: application/json" -d '{"keyIds":["<key id>","<key id>"]}'
```

Read `skipped` in the second response: a key listed there did not move, and its `code` says why.

The key endpoints act on the caller's own tenant, so after a move `GET /admin/api/keys` no longer
lists that key for the operator. Name the tenant to see or manage it; only an Operator key may:

```bash
curl -sS "$GATEWAY/admin/api/keys" -H "Authorization: Bearer $OPERATOR_KEY" -H "X-33pol-Tenant: $TENANT_ID"
```

The console's API keys page does this for every tenant and shows them in one list.

To separate every team at once, `scripts/tenant-assign-keys.py` sorts the operator tenant's keys
into teams by their label (the `TEAMS` table at the top of the script), sends a key no team
claims to a shared `personal-keys` tenant, and leaves admin, revoked and archived keys alone. It
prints the plan and changes nothing until told to apply the plan file it wrote.

Before moving keys, check three things:

- **The new tenant's limit.** It gets the default tier unless it has a `planSlug` or a `tenant`
  rule. If the team's normal peak is above the default tier, add the rule first, or the move
  starts refusing a team that was not refused before.
- **The model ceiling.** A new tenant has no tenant model grants, which means no ceiling: each key
  is held only to its own grants, which move with it. A tenant that already has grants limits
  every key moved into it.
- **Dashboards and alerts by tenant.** The key's series change their `tenant` label at the move,
  and `GatewayTenantThrottled` routes on that label.

The move takes effect on the key's next request. There is no restart, and the key's holder changes
nothing. The new tenant's bucket is separate from the old one; a rule on the key itself keeps its
own bucket.
To undo it, move the key back the same way.

<a id="tenant-throttled"></a>
## Tenant throttled

`GatewayTenantThrottled` fires for one tenant when more than 10% of its rate-limit decisions over 5
minutes were refusals (20 decisions minimum, held 10 minutes). The share is of that tenant's own
decisions, so one team storming into its bucket does not raise the alert for the team beside it.

The alert carries the tenant slug twice, as `tenant` and as `team`. An Alertmanager route that
matches `team` sends it to that tenant's team (`deploy/docker/config/alertmanager.teams.yml.example`);
an alert no route claims goes to the gateway owner. On a gateway whose keys all sit in one tenant
there is one `tenant` value, and this alert says the same as `GatewayRateLimitRefusing`.

Which limit is refusing, and which of the tenant's keys it is refusing:

```promql
sum by (scope, control) (rate(gateway_rate_limit_decisions_total{tenant="<slug>",outcome="refused"}[5m]))
sum by (key) (rate(gateway_rate_limit_decisions_total{tenant="<slug>",outcome="refused"}[5m]))
sum by (key) (rate(gateway_rate_limit_decisions_total{tenant="<slug>"}[5m]))
```

Read the scope as under [Refusals](#refusals). The third query against the second separates the two
cases a `tenant` scope hides: the key with most of the decisions is draining the bucket, and a key
with a high refused share and few decisions is one it is starving.

- `scope="tenant"` or `"tenant_model"`: the tenant's own allowance is spent. If one key is draining
  it, give that key an `api_key` rule; if the keys are all modest, the tenant has outgrown its tier.
- `scope="api_key"` or `"api_key_model"`: a rule written for one key is binding. Check whether
  that client honours `Retry-After`: a refused share near 100% with a rising attempt rate is a
  retry loop, not demand.
- `scope="model"` or `"global"`: a capacity ceiling, shared with every other tenant. Expect the
  alert for several tenants at once; it is the gateway owner's to act on, not the team's.
- `control="concurrency"`: a stream cap. Compare the cap with
  `gateway_key_open_streams_peak` for that tenant's keys before raising it.

<a id="retry-storm"></a>
## Retry storm

`GatewayRetryStorm` fires for one key when more than 80% of its rate-limit decisions over 5 minutes
were refusals (20 decisions minimum) and it is sending no slower than it was 5 minutes earlier, held
5 minutes. A client that honours `Retry-After` slows down when it is refused; this one has not. The
alert carries the tenant slug as `team`, so it goes to that tenant's team when a route claims it.

```promql
sum by (scope, control) (rate(gateway_rate_limit_decisions_total{tenant="<slug>",key="<label>",outcome="refused"}[5m]))
sum by (key) (rate(gateway_rate_limit_decisions_total{tenant="<slug>",key="<label>"}[1m]))
```

The first says which limit the key is hitting. The second is its attempt rate; compare it with the
rate the limit allows.

- Ask the team to fix the client: wait for `Retry-After`, back off exponentially, and cap retries.
- Until they do, turn on load-aware enforcement ([above](#load-aware-enforcement)). It lengthens
  `Retry-After` for a caller that keeps coming back, up to `MaxRetryAfterSeconds`.
- If the key shares a tenant bucket with others, give it an `api_key` rule so its retries spend
  its own bucket and not theirs.

Refused attempts are cheap for the gateway, so a storm is rarely an outage by itself. It matters
because it hides the key's real demand and, on a shared bucket, refuses everybody else.

<a id="noisy-neighbour"></a>
## Noisy neighbour

`GatewayNoisyNeighbour` fires when one key sends more than half of a model's requests over 5
minutes (50 requests minimum) while a tenant other than that key's own is being rate limited, held
5 minutes. It stays with the gateway owner: the team being refused did nothing, and the busy team
may be inside its own limits.

The two halves are joined loosely. Tenant, key and global limits are decided before the request
body is parsed, so a refusal seldom names the model it was for, and the alert cannot prove the
refused tenant wanted the same model. Check before acting:

```promql
sum by (tenant, key) (rate(gateway_inference_requests_total{model="<model>"}[5m]))
sum by (tenant, scope) (rate(gateway_rate_limit_decisions_total{outcome="refused"}[5m]))
```

- Refusals with `scope="model"` or `"global"`: the busy key is filling a ceiling the others share.
  Give the busy key's tenant a `tenant_model` rule for that model, below the model's ceiling.
- Refusals with `scope="tenant"` on the other tenant: that tenant spent its own allowance, and the
  two facts are unrelated. This is [Tenant throttled](#tenant-throttled) for that tenant.
- Both tenants are one tenant in practice (keys not yet split by team): see
  [Giving a team its own tenant](#own-tenant).

<a id="key-spike"></a>
## Key spike

`GatewayKeyRequestSpike` fires for one key when it has averaged at least 120 requests a minute over
5 minutes and at least twice its own rate over the hour before, held 2 minutes. `GatewayKeyTokenSpike`
is the same in tokens (`direction="total"`), with a floor of 4 million a minute. Both name the key
and list its models, and both stay with the gateway owner. Nobody need be refused: the key may be
inside every limit it has, while the model's concurrency fills and its other callers wait. On
2026-10-12 `bv-dev` sent 419 requests a minute to DeepSeek-V4.1-Flash, and a third of them were
answered `bulkhead_full`.

```promql
sum by (model, status) (rate(gateway_inference_requests_total{tenant="<slug>",key="<label>"}[5m])) * 60
sum by (model, direction) (rate(gateway_tokens_total{tenant="<slug>",key="<label>"}[5m])) * 60
gateway_bulkhead_inflight
```

The first two say what the key is sending and how much of it fails; the third says whether the
model's concurrency is full.

- A one-off batch job: ask the owner to pace it, or to run it outside working hours.
- A key that will keep doing this: give it an `api_key` rule (or an `api_key_model` rule for the model
  it loads) with an RPM, a TPM and a concurrent-streams cap, so its bursts spend its own budget.
- Several of a team's keys at once: a `tenant_model` rule caps them together.

<a id="model-near-ceiling"></a>
## Model near ceiling

`GatewayModelNearCeiling` fires when the requests admitted under a `model` rule have averaged more
than 85% of its rate for 15 minutes. It carries `team: capacity`. Nobody is refused yet; past 100%
every caller of the model is, whatever their own tier.

```promql
gateway_rate_limit_utilization_ratio{limit_id="model:<id>"}
sum by (tenant) (rate(gateway_inference_requests_total{model="<id>"}[5m]))
```

A ceiling is a statement about the backend, so the backend decides what to do. If the model server
has room (its queue is empty and time to first token is at its baseline), the ceiling is too low:
raise the `model` rule. If it does not, the ceiling is right and demand has to change: move load
to another model, add a backend, or give the largest tenant a `tenant_model` rule so the others
keep their share. The **33pol Capacity** dashboard has the utilization beside the queue and the
upstream duration.

The alert cannot fire until a `model` rule exists. Set one per backend from its measured capacity.

<a id="after-a-restart"></a>
## After a restart

`GatewayRestarted` (info) fires for 15 minutes after the gateway process starts again. What a
restart changes for rate limiting:

| State | After a restart |
|-------|-----------------|
| Token buckets | Restored from the last snapshot when a database is configured, then refilled for the time the gateway was down. At most `BucketSnapshotIntervalSeconds` (10 s) of spending is forgiven after a kill; a graceful stop writes a final snapshot. With the snapshot off, or no database, every bucket starts full. |
| Open streams and their slots | Gone. Streaming clients were disconnected and reconnect into empty stream caps. |
| Escalated `Retry-After`, adaptive factors | Start again from the configured values. |
| Usage report, per-limit activity, `gateway_rate_limit_utilization_ratio` | Start empty. Wait for a normal busy period before planning caps from them. |
| `gateway_key_open_streams_peak` | Starts from zero. |

A release replaces the container without closing the port, and it is still a restart for all of the
above. If refusals jump right after one, this table is why.

<a id="partition-ceiling"></a>
## Partition ceiling

Every partition — a tenant, an API key, a model, a client address block — holds one bucket, capped at
`RateLimiting:InMemoryMaxPartitions` (50,000). Past the ceiling the maintenance sweep evicts
least-recently-seen partitions, preferring ones already at capacity because resetting those costs
nothing. When there are not enough of those it has to evict buckets with budget still spent, and each
of those **starts full again on its next request** — so the callers being evicted are, for that
moment, not limited.

`gateway_rate_limit_forced_evictions_total` counts them and `GatewayRateLimitsNotEnforced` alerts on
the rate. `gateway_rate_limit_partitions` against its `dimension="ceiling"` series is the early
warning (`GatewayRateLimitPartitionsNearCeiling` at 80%). The fix is to raise
`InMemoryMaxPartitions` or shorten `InMemoryPartitionRetentionSeconds`; a sustained flood of distinct
client addresses is the usual cause, and `ForwardedHeaders` being misconfigured is the usual reason
one client looks like many.

<a id="credential-guessing"></a>
## Credential guessing

`GatewayCredentialGuessing` fires on a sustained rate of `auth_failure` refusals, which is what a
credential-stuffing run looks like from the gateway. Check which address blocks are involved before
widening anything: the budget is per address block, and an ingress without `ForwardedHeaders` collapses
every caller into one.

Admission here is decided from a peek and charged once the security layer has said whether the
credential was rejected, so a caller with many requests in flight gets one round through on a single
token. That round is charged for — the bucket carries the debt, bounded at one window — so the
sustained rate is the configured one rather than the configured one times the concurrency.

<a id="control-plane-budget"></a>
## Control-plane budget

`/admin/api/*` and `GET /v1/models` are metered per **credential** (per client address block when
unauthenticated), sized by `RateLimiting:ControlPlane`. Per credential rather than per tenant because
every operator key belongs to the one operator tenant: a shared bucket meant a handful of open console
tabs polling twice a second could reach it together and lock every operator out of the console — and
the tier is read once at startup from appsettings, so there is no way to widen it from inside a running
process. `GatewayControlPlaneThrottled` alerts when one is over its budget.
