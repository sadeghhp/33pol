# Admin UI (`/admin`)

Browser-based operator surface for the 33pol gateway. It shares the same **admin API** (`/admin/api/*`) as the Spectre operator console and automation scripts.

## Static assets

**Source** lives in `src/33pol.Admin.Web/` (SolidJS + Vite + TypeScript). **Build output** is emitted
to `src/33pol.App/wwwroot/admin/` (gitignored) and served at `/admin/`:

| Path | Role |
|------|------|
| `index.html` | Minimal SPA shell (`div#root`); references hashed bundles |
| `assets/index-*.js` | Main bundle (shell, auth, router, shared stores) |
| `assets/index-*.css` | Styles (ported from legacy `admin.css`) |
| `assets/*Page-*.js` | Lazy route chunks (Overview, Logs, Keys, …) |
| `assets/ratelimits-*.js` | Lazy rate-limits editor chunk |
| `vendor/fonts.css`, `vendor/fonts/` | Self-hosted IBM Plex / Space Grotesk |

Build: `cd src/33pol.Admin.Web && npm run build`. MSBuild runs this before publish unless
`-p:SkipFrontendBuild=true`. Content-hashed JS/CSS are cached `immutable` for one year; `index.html`
and `vendor/fonts.css` stay `no-store`.

The admin console is **Solid-only**. Legacy Alpine sources and VM tests have been removed; behavioral
regression is covered by Vitest (stores/domain) and Playwright E2E against a real gateway fixture.

### CSP

The console is a compiled SolidJS bundle under `script-src 'self'` (see `AdminSecurityHeaders.cs`).
Rate-limit help loads from static JSON (`admin-rate-limit-help.json`); no browser `eval`. Vendor
assets are self-hosted fonts only (Alpine is not published).

**Cache:** `/admin/*` static files are served with `Cache-Control: no-store`.

## Access

1. Open **`/admin`** (redirects to `/admin/index.html`).
2. Paste an **Admin** (or **Both**) API key on the sign-in screen. Click **Connect** (or Enter).
3. After connect, the header shows key prefix + **Connected** / **Invalid key**. Use **Change key** or **Sign out** as needed.
4. The key is persisted in **`localStorage`** under `33pol-admin-key` — only after the gateway has accepted it. A candidate key from **Connect** / **Change key** is verified first (`GET /admin/api/config/status` with the candidate in the header); a rejected candidate is reported and the previous working key stays in place.
5. **Invalid key** is set only by a `401`. A transient failure of the periodic session check (network blip, 5xx) marks the session *degraded* and keeps polling so the page recovers on its own.

**Rail and top bar (console redesign, phase 0, 2026-11-16).** The rail groups seven sections: **Watch** (Home, Logs and errors), **Configure** (Models and GPUs, Tenants and keys, Limits), **Money** (Usage and cost), **Gateway** (Settings), then **Open in** (Grafana, Prometheus, Logs dashboard, 40sotun, each shown under the rules below). Until a section's own page is built it opens today's pages, and a row of tabs over the page lists them when there is more than one: Home has its own page (phase 6); Logs and errors is Errors and Logs; Models and GPUs has its own page (phase 3); Tenants and keys is Tenants, API keys and Access grid; Limits is Rate limits (a tenant's own admin key gets its read-only Limits instead). Each section also has an address that leads there, query kept: `#/home`, `#/logs-and-errors`, `#/models-and-gpus`, `#/tenants-and-keys`, `#/all-limits` (`#/usage` and `#/settings` are already the section's page). Every older hash below still opens its page. The top bar holds a search button (Ctrl K, see [Search](#search-ctrl-k)), the change tray's place, the live badge and vitals, the theme switch (Light, the default; Dark; Match system) and a key chip with the key prefix and "Operator" or the tenant's name. Colours come from `src/styles/tokens.css` (Autumn and Autumn Ember); the older CSS variables are mapped onto them.

**Tenants and keys (console redesign, phase 2, 2026-11-16).** The section is now one page, for an operator and for a tenant's own admin key alike (see the table below); it has no tabs over it. `#/tenants-and-keys` opens it. The old addresses redirect into it with their filters kept: `#/keys` → `#/tenants`, `#/keys?tenant=<id>` → `#/tenants/<id>`, `#/access?…` → `#/tenants?view=grid&…`.

**Navigation:** Sidebar sections use URL hash (`#/dashboard`, `#/usage`, `#/routing`, `#/keys`, `#/access`, `#/logs`, `#/errors`, `#/settings`) and `sessionStorage` for the last tab. Legacy hashes `#/routing`, `#/models`, `#/backends`, `#/providers` and `#/providers/<id>` redirect to **Models and GPUs** (`#/models-and-gpus`, the provider's drawer for the last). The errors also accept filters in the hash — `#/errors?model=gpt-4o&status=502&code=upstream_error&range=24h` — which is how Home and the errors-by-model bars deep-link into them; since phase 5 `#/errors?…` leads to `#/logs-and-errors?source=errors&…` and `#/logs` to `?source=everything`, filters kept. Home carries its own state in the hash too — `#/dashboard?window=5m&wall=1&more=1` (trailing window, wallboard mode, More open; `#/home` leads there with the query kept) — so a view can be bookmarked and survives back/forward.

## Information architecture

| Section | Hash | Content |
|---------|------|---------|
| Home | `#/dashboard` (`#/home`) | "N things need you" (the gateway's attention items, 40sotun drift, low provider credit), each with a primary and a secondary action; windowed vitals (requests, errors, latency p95, TTFT p95, in flight) with server-side sparklines; GPU strip from 40sotun; live tail with filters/pause/pin, in-flight rows and request detail — pushed over SSE, 2s poll as fallback; "Why was a request refused?"; the old Overview cards under **More**, slow cards polled every 30s |
| Usage and cost | `#/usage` | Range presets (Today, 7 days, 30 days, This month, Custom), tenant (operator) / API key / model / cost center filters, unpriced banner, cost and projection tiles, cost or requests per day, who uses it most, sortable daily rollups, billing ledger, exports. See "Usage & cost" below |
| Models and GPUs | `#/models-and-gpus` | Three tabs: **Models** (every self-hosted and paid model in one table, with its model drawer), **Paid providers** (one card per provider, with its drawer) and **GPUs** (from 40sotun). See "Models and GPUs" below. `#/routing`, `#/models`, `#/backends`, `#/providers` and `#/providers/<id>` lead here, filters kept. Operator only |
| Tenants and keys | `#/tenants`, `#/tenants/<id>`, `?key=<id>`, `?view=grid` | One page since the redesign's phase 2 (2026-11-16); the old **Tenants**, **API keys** and **Access grid** pages are gone and their addresses lead here (see below). **By tenant** (the default view): the tenant list on the left (search by name, slug, plan or cost center; the operator tenant first; a badge per tenant with its requests and refusals in the live usage window; **New tenant**), and the tenant on the right. The tenant shows a summary (the shared limit and where it comes from, current use with a bar of the busiest minute against the shared rate, month to date requests and cost added up over its keys, refusals by a limit), its **keys** (label and prefix, assignee and cost center, how many models each may call from the access grid, its own limit, this month, last used; show Active, Revoked, Archived or All; search; tick keys to **Revoke selected** or **Move to another tenant**; **New key**), its **model list** (all self-hosted models or chosen ones, and the paid providers opened for it) and its **limits** (the shared limit, **Give this tenant its own limit**, **Add a limit** for the tenant or one key, and every rule naming the tenant or its keys, edited in the Rate limits drawers; a link to Rate limits). Old links with `?tab=keys`, `?tab=limits` or `?tab=access` scroll to that part. A key opens in the **key drawer**: its details (label, assignee, cost center, description), model access and provider switches with caps, a check of one model, its own limit, **View usage**, **Rotate** (operator only), **Revoke**, **Archive** / **Restore**, and **Delete permanently** for a key that never served a request. Edits to the details and the access are staged in the change tray as they are typed, each with a sentence of what saving does ("After saving, bv-analytics can call 4 chosen models."); the drawer says how many of the key's changes wait in the tray. Revoke and delete happen at once, behind a confirmation in the drawer (delete asks for the key's prefix). The open key is in the address as `?key=<id>`. **Access grid** (`?view=grid`): every key against every model, as the gateway would answer each pair now: ✓ allowed, or the first check that refused it (**P** provider closed, **T** not on the tenant's list, **K** not on the key's list, **S** model stopped), with a summary row per tenant. A cell opens the key drawer at that pair: the checks in the order the gateway runs them, the list entry that decided, and the part of the drawer that changes the answer (the key's providers or models, highlighted), or a button to the tenant's model list or Routing. Search a tenant, key, assignee or model (a model narrows the columns), filter by provider and outcome, show revoked and expired keys; the filters live in the hash (`#/tenants?view=grid&q=gpt&only=refused&provider=openrouter&inactive=1`). An Operator key sees every tenant: one `GET /admin/api/keys` and one `GET /admin/api/access/matrix` per tenant, each with `X-33pol-Tenant` |
| Rate limits | `#/ratelimits` | Every limit on the gateway: enforcement and adaptive switches, all scoped rules with scheduled windows, live activity, and the default and plan tiers. Keys and tenants are shown by label and name; the stored target is the tooltip |
| Limits | `#/limits` | Only for a tenant's own admin key, in place of Rate limits: the tenant's shared limit and where it comes from, and the limits on the tenant and its keys. Read-only |
| Logs and errors | `#/logs-and-errors?source=&q=&range=&trace=` | One page since the redesign's phase 5 (2026-11-16): one search box, one time range (Last hour to All time) and a source switch. **Everything** (`source=everything`): the in-memory diagnostic tail (warning and above), severity filter, auto-refresh, expandable detail with hint and request ID, clear buffer. **Errors, grouped** (`source=errors`, the default): persisted, grouped failures with model / status / code facets (`model=`, `status=`, `code=`), occurrence drill-down with stack trace, request-ID cross-link, JSON+CSV export, clear all. **History (Loki)** (`source=history`, offered only when `GET /admin/api/panels` says `logsHistory.configured`): lines from Loki searched with structured filters (`tenant=`, `key=`, `model=`, level, the search box), a count-over-time bar, **Copy LogQL** and **Open in Grafana Explore**. A request ID pasted into the search box (or clicked on a line or occurrence) opens the **request trace** (`trace=<id>`). `#/logs` and `#/errors?…` lead here, filters kept. Operator only |
| Settings | `#/settings` | Gateway-wide only, four cards on one page: **Configuration** (status, reload from disk at once), **CORS origins** (staged in the change tray), **Connected tools** (a health line each for Loki, Grafana, Prometheus and 40sotun, plus the raw `/metrics` and `/health*` links) and **Your session** (key, change key, sign out). `#/settings?sub=cors` and `?sub=observability` scroll to their card; `?sub=ratelimits` and `?sub=access` redirect to Rate limits and Tenants. See "Settings" below |

### What a tenant's own admin key sees

An Admin key of the operator tenant gets every section. An Admin key of any other tenant gets
**Tenants and keys**, **Limits** and **Usage and cost**, all scoped to its tenant; the other sections are left out
of the menu, and opening one by its address leads back to Usage. On **Tenants and keys** it sees its
own tenant only: no tenant list, no **New tenant**, **Edit tenant**, **Move to another tenant** or
**Rotate**, its limits read-only with a link to its **Limits** page, and the access grid of its own
tenant without links to tenant pages. Its keys, their drawer and the tenant's model list work as for
an operator. The tenant's name is shown beside
the key in the top bar, and the **40sotun** link is not offered. The console learns which of the two a key is from `GET /admin/api/session`
at sign-in and keeps the answer in the browser beside the key, so a reload draws the right menu at
once.

Such a key is not read-only: it can create, revoke and delete keys in its tenant and change model
access there. It cannot read or change any limit but its own, and it cannot read another tenant.

### Monitoring panels (Grafana, Prometheus)

The rail has an **Open in** group with a link per panel the gateway is configured to serve. Each
opens in a new tab on the gateway's own address:

| Panel | Path | Upstream setting (compose variable) |
|-------|------|-------------------------------------|
| Grafana | `/admin/grafana/` | `Gateway:Panels:GrafanaUrl` (`GATEWAY_PANELS_GRAFANA_URL`, default `http://grafana:3000`) |
| Prometheus | `/admin/prometheus/` | `Gateway:Panels:PrometheusUrl` (`GATEWAY_PANELS_PROMETHEUS_URL`, default `http://prometheus:9090`) |
| Logs | `/admin/grafana/d/33pol-logs/33pol-logs` | `Gateway:Panels:LogsDashboard` (`GATEWAY_PANELS_LOGS_DASHBOARD`, default `d/33pol-logs/33pol-logs` in compose, unset elsewhere) |

**Logs** is not a third tool. It opens the log search dashboard inside Grafana
([observability.md](observability.md#logs)), so it is listed only when Grafana is, and it is offline
when Grafana is.

Both tools stay published on loopback only. The gateway forwards to them over the compose network,
so the one port that is already reachable is the only one that has to be.

- **Who gets in.** An **Operator** key, the same check as `/metrics`: both panels show every tenant's
  traffic. The group is hidden for a key without that role, and a panel that does not answer the
  gateway is marked **offline**.
- **How the tab is authenticated.** The console sends its key as a header, which a tab opened on
  Grafana cannot do. Clicking a link calls `POST /admin/api/panels/session`, and the gateway sets a
  cookie (`33pol_panels`: `HttpOnly`, `SameSite=Strict`, scoped to the panel's path, 8 hours by
  default — `Gateway:Panels:SessionMinutes`). Only the panel routes accept it; `/admin/api` still
  requires the header. A request carrying the cookie is refused when the browser reports that a page
  on another origin started it. **Sign out** removes the cookie, and a gateway restart ends every
  panel session; open the panel from the console again.
- **Scripts** can skip the cookie and send the key: `curl -H "X-API-Key: …" https://<gateway>/admin/prometheus/api/v1/query?query=up`.
- **Grafana's own sign-in still applies** after the gateway's, unless `GRAFANA_ANONYMOUS_VIEWER=true`
  lets anyone who reaches Grafana read the dashboards.
- **Public address.** Set `GRAFANA_ROOT_URL` and `PROMETHEUS_EXTERNAL_URL` to the gateway's address
  (ending in `/admin/grafana/` and `/admin/prometheus/`) so redirects, Grafana Live and the links in
  alerts are right. See [deploy/docker/.env.example](../deploy/docker/.env.example).

The panels are other people's applications served from the console's origin, so they are outside
the console's CSP: see the threat model below.

### 40sotun (GPUs and models)

The rail shows a **40sotun** link, under **Open in**, to an operator key when the GPU and
model console is deployed beside the gateway. It opens `/admin/40sotun/` in a new tab.

40sotun is not a panel. The gateway does not forward to it and holds no setting for it: the edge
sends that path to a separate deployment ([deploy/haproxy/haproxy.cfg](../deploy/haproxy/haproxy.cfg)),
and the hub signs people in itself with an admin key (by default only the operator tenant's). So
there is no panel session. The console decides whether to show it from the key's session (an
operator) and by asking
`GET /admin/40sotun/healthz` once per sign-in, without its key. With no hub on the host the edge
answers 503, with no edge the gateway answers 404, and either way there is no link.

The hub's session is a cookie of its own and outlives the console's key. Whenever the console's key
changes (sign-in, another key, sign-out) it sends `DELETE /admin/40sotun/api/session`, so the next
40sotun tab signs in as the key now in use rather than the one before.

### Logs vs Errors vs History

The Logs and errors page has three sources, deliberately different, and the distinction is what
keeps each useful:

| | Everything (in-memory tail) | Errors, grouped | History (Loki) |
|---|---|---|---|
| Holds | Every `ILogger` warning and above | Failures only, grouped by fingerprint | Every line the gateway writes, info included, with one `inference_request` line per request |
| Survives restart | No — a bounded in-process ring | Yes, when a database is configured | Yes, for Loki's retention (`MONITORING_RETENTION`, 60 days) |
| Shape | Flat, newest first | One row per distinct fault, with occurrence count and first/last seen | Flat, newest first, with a count-over-time bar; at most 200 lines per search |
| Search | Search box and severity | Search box, time range, model / status / code, severity | Search box (plain substring), time range (cut to what Loki keeps), level, tenant / key / model |
| Clearing | `DELETE /admin/api/logs` empties the ring | `DELETE /admin/api/errors?confirm=true` also zeroes the error counters and rewrites the persisted snapshot | Not from the console |

None of them touches the durable logs written by the gateway's configured log providers. The
console never sends LogQL: History sends structured filters to `GET /admin/api/logs/history`,
which builds the query and returns it for **Copy LogQL**. History is hidden when the panels answer
says Loki isn't configured, and warns when Loki failed its health probe.

**Request trace.** A drawer for one request ID: the error recorded for it
(`GET /admin/api/errors?requestId=`), and every Loki line with that ID (last 7 days, then
**Search everything Loki keeps**), oldest first. The `inference_request` line is laid out as steps
(key, access, limit, route, upstream, end) from its `outcome`, `limit_decision`, `limit_scope`,
`upstream_status` and `status`; the step that stopped the request offers the place to fix it: the
key (Tenants and keys, `?key=<id>`, or `?keyLabel=&tenantSlug=` from the line), the tenant, Rate
limits, or the model in Models and GPUs. Without a request line the steps are read from the
recorded error. The drawer's ID is in the address as `trace=<id>`.

**Recent requests.** The key drawer (Tenants and keys) and the model drawer (Models and GPUs) end
with the last 10 request lines Loki holds for that key (its label and tenant slug, as on the
request line) or model over the last 24 hours, each opening its trace, and a link to History with
the same filters. Hidden when Loki isn't configured.

Two consequences worth knowing before they read as bugs:

- **The Errors tab can show fewer errors than the Overview counter.** Client disconnects
  (`client_canceled`) are counted as errors by the aggregate counter but deliberately not recorded:
  the caller walked away, and filling the error store with disconnects buries the real faults.
- **Clearing errors leaves total requests and average latency alone.** The error rate therefore
  reads 0% against a non-zero request total until new traffic arrives. Clearing errors must not
  silently rewrite the throughput history alongside them; `scope=all` is the explicit opt-in that
  resets the whole counter snapshot.

**Polling and push:** on the Overview the console opens `GET /admin/api/live`, a server-sent-event
stream that delivers `{ version, summary, requests }` the moment activity changes; while it is
delivering, the 2s summary/requests poll is skipped. If the stream cannot be established (a
buffering proxy, a dropped connection) the poll takes over and the badge beside **Refresh** reads
**Polling** or **Reconnecting** instead of **Streaming**; reconnects back off from 1s to 15s. The
vitals bar still polls every 2s on other tabs. Logs and Errors quiet-poll every 10s, only while
their tab is on screen and auto-refresh is on. All polling and streaming stops when the tab is
hidden or the key has been rejected. A staleness watchdog aborts and reopens the stream when no
bytes (frames or the server's 15s heartbeat comments) arrive for 45s, so a half-open connection
cannot leave the Overview frozen on **Streaming**.

## Errors and feedback

| Situation | Where shown |
|-----------|-------------|
| Invalid admin key (401) | Header chip + inline hint (no duplicate global banner) |
| Network / gateway unreachable | Global banner |
| Model save validation | Inline in model drawer |
| Success actions | Toast (top-right, auto-dismiss) |
| Unhandled 5xx / HTML errors | Global banner; stack/detail under **Technical details** |

### Gateway inference errors (Overview)

| Data | Where shown |
|------|-------------|
| Aggregate error count | **Errors** metric card (red when &gt; 0) |
| Per-model error counts | **Errors by model** table (from `summary.errorsPerModel`; hidden when zero) |
| Recent failed forwards | **Recent requests** — **Error** column (`errorCode` from `X-33pol-Error-Code`) |
| Request correlation | **Request ID** column (copy button; click row for full ID, tenant, streaming flag) |
| Filter failures | **Errors only** checkbox on Recent requests |

Overview is **pushed** while the tab is visible (see *Polling and push* above), with a 2s poll as
the fallback. Both pause while the key is rejected (`connectionStatus === 'fail'`), so a stale tab
does not retry a 401 forever.

### Cost, tokens and cost centre on the feed

| Data | Where shown |
|------|-------------|
| Cost centre the request bills to (the key's own, else the tenant default) | **Cost center** column, and the detail panel; present on in-flight rows too |
| Prompt → completion tokens (or the combined total when the upstream reported no split) | **Tokens** column; detail panel lists prompt, completion, total, source and output tokens/s |
| Input cost, output cost, total | **Cost** column (total); detail panel splits **Input cost** / **Output cost** / **Total cost** |
| Pricing state | Cost cell reads `pricing…` while the usage event is queued, an amount once priced, `unpriced` when the model has no rate card (or the gateway has no billing store), `—` when the request produced no usage |
| What the visible tail adds up to | Strip above the table: in flight, shown, errors, priced spend (and how many rows are still pricing), tokens, distinct cost centres |

Token counts are stamped on the row when the response finishes; the cost arrives one usage-writer
flush later (`Billing:UsageWriterFlushIntervalMs`, 1s by default) and the row updates in place —
over the push stream that is the next frame, over polling the next 2s tick.

### In-flight requests

Requests appear on the console as soon as forwarding starts, not only once they finish:

| Data | Where shown |
|------|-------------|
| Requests being forwarded right now | **In flight** metric card and the top-bar `in flight` chip (`summary.activeRequests`) |
| Streaming subset | Card sub-line and the `streams` chip (`summary.activeStreams`) |
| What is running, per model | **Running now** chips under the vitals (`summary.activeRequestsPerModel`) |
| The individual calls | **Recent requests** — in-flight rows are tinted, show `···` for status and a live-growing duration |

`activeStreams` is the streaming subset of `activeRequests`, so a non-streaming completion or
embedding in progress moves the latter only. In-flight entries live in memory, are ordered ahead of
completed ones, and are never written to the durable stats snapshot.

**Counted populations:** Overview counters are **gateway-wide across all tenants** (the endpoints
require the `Operator` policy); **Usage & cost** is scoped to the caller's tenant and derived from
persisted billing events. On a multi-tenant gateway the two request totals legitimately differ, and
both pages say so.

**Error accounting:** a proxied upstream 4xx counts as an error on the dashboard (the client got an
error) but *not* as a circuit-breaker failure (the backend answered). Requests rejected at admission
— unhealthy backend, open circuit, full bulkhead, exhausted stream slot — count toward requests,
errors and **Errors by model**, and appear in the feed. They contribute no latency, since admission
takes microseconds and would drag the mean toward zero.

**Limitation:** middleware-only failures that never reach the router (rate limit, quota, invalid API
key, `model_not_found`) still do **not** appear in the recent-requests ring buffer — use the
**Errors** tab, the **Rate-limited** and **Quota-blocked** stats, Grafana, or structured logs with
`X-Request-Id`. Unhandled exceptions on any route, including admin routes, are captured by the
terminal handler and do reach the Errors tab with their stack trace.

If the gateway error body was not written (e.g. forward failed after the upstream response already started), **Error** may be empty even when **Status** is 4xx/5xx.

GET requests retry once on network failure. Usage export uses `downloadBlob` with the same error mapping as JSON APIs and saves under the server's `Content-Disposition` filename.

### Usage & cost

Redesigned in phase 8 (2026-11-16): one column of cards under a filter bar; the endpoints are the ones it had.

- **Scope.** Tiles, chart, keys, rollups, ledger and exports all honour the same filter: the UTC date
  range, **Tenant** (an operator on a gateway with more than one tenant; sent as `X-33pol-Tenant`, and
  the key list narrows to that tenant's keys), **API key**, **Model** (exact id; the picker offers
  registry models and models seen in reports), **Cost center** (case-insensitive; `(none)` = rows
  without one; a datalist offers the values seen on rollups and keys), and, for an operator,
  **Include anonymous usage**: requests to public models sent without a key, which are priced but
  belong to no tenant. The switch defaults on and is remembered per browser
  (`localStorage['33pol-usage-anon']`); a tenant's own key does not see it, since the gateway ignores
  it for such a key. With a key selected the whole page is aggregated from the ledger for that key.
  The line under the title says what the loaded report covers.
  `#/usage?apiKeyId=…&modelId=…&costCenter=…&tenant=…` opens it filtered (the key drawer's
  **View usage** uses it).
- **Presets** (Today, 7 days, 30 days, This month) are inclusive UTC calendar days and load at once;
  **Custom** shows From and To, applied with **Apply** (or Enter in the cost center box). `From > To`
  (or more than 366 days) is flagged inline and disables Apply and every export.
- **Unpriced banner.** Models with usage in the range but no rate card are named in a banner; their
  cost shows as `—` in the rollups. With one such model an operator gets **Open model** (its drawer
  on Models and GPUs).
- **Paid providers** (operator): this month's spend per paid provider, each a link to its drawer.
- **Tiles.** Cost for the range; **Projected this month** (month to date plus the average of the last 7
  complete UTC days for each remaining day, same filters; `—` when the gateway has no forecast);
  Requests (with how many were anonymous); Tokens (prompt and completion). Large numbers are
  shortened, the exact figure on hover. Money renders sub-cent amounts with three significant digits.
- **Chart.** Cost or Requests per UTC day (a switch over the chart), one column per day of the range,
  zero days included (a hairline), a y-axis with round ticks and a few day labels; a column's tooltip
  has the day's cost, requests and tokens.
- **Who uses it most** lists each key's requests, tokens and cost under the current filters with its
  share, largest first, and the key's tenant when the report spans tenants. Requests without a key form
  one "anonymous" row; the cost share is `—` when nothing was priced. Aggregated from the ledger
  (`GET /admin/api/usage/keys`).
- **Daily rollups** are sortable by any column (newest day first by default; each header is a button,
  `aria-sort` says the order), with a Tenant column for an operator, 100 rows at a time with **Show
  more**. The **Billing ledger** shows UTC timestamps (local time on hover), pages 50 at a time with
  **Load 50 more**, tags anonymous rows, and dims unpriced costs.
- **Exports** (top right): rollups or events, CSV or JSON, for the loaded filters; events are capped at
  5,000 with a toast when the export was truncated.

### Settings

Redesigned in phase 8 (2026-11-16): four cards, no tabs.

- **Configuration**: hot reload and file watch, models in the file, last reload. **Reload config from
  disk** asks once and then reloads at once (it is not a staged change); **Refresh status**.
- **Browser origins allowed (CORS)**: the origins as chips, each with a remove button, and a box to add
  one. An origin is checked as a browser sends it (`https://host[:port]`; no path, query, wildcard or
  user info; a trailing slash is dropped). Edits are staged in the change tray as one change with a
  sentence such as "After saving, browser apps at https://app.example.com may call /v1/*. 3 origins are
  allowed, applied without a restart."; the card shows when an edit waits there, with **Review and
  save** and **Undo**. The tray's save sends the whole list (`PUT /admin/api/cors`) and reads it back.
- **Connected tools**: a line each for **Loki** (from `logsHistory` in `GET /admin/api/panels`:
  online; offline when Loki's `/ready` does not answer; not set up without `Gateway:Panels:LokiUrl`),
  **Grafana** and **Prometheus** (the panels' probes; not set up without their `Gateway:Panels` URL)
  and **40sotun** (not deployed when `/admin/40sotun/healthz` fails, otherwise the console's sign-in
  state: online, signing in, refused, throttled, error). **Check again** reads the panels again. The
  raw `/metrics`, `/health`, `/health/live` and `/health/ready` links sit under the lines.
- **Your session**: the key prefix and who it is (operator, or the tenant), **Change key** (checked
  with the gateway before it replaces the current key, as in the top bar) and **Sign out**.

### Limits pages

Rate limits (`#/ratelimits`) and a tenant's own Limits (`#/limits`) take the redesign's look in phase 8
(chips for states and tags, the shared line and surface colours, the switches in the Switch
colours); what they show and do is unchanged.

## API surface (by section)

| Section | Endpoints |
|---------|-----------|
| Home | `GET /admin/api/live?limit=25` (SSE; falls back to `GET /admin/api/summary` + `GET /admin/api/requests?limit=25`), `GET /health/live`, `GET /health/ready`; slow sections every 30s: `GET /admin/api/overview/finops`, `/policy`, `/control-plane`, `/activity?limit=20`, `/tenants`, `/rate-limits` (all Operator; `?refresh=true` bypasses the 15s server memo; `204` when the gateway has no such data — for `/rate-limits`, only when it has no usage tracker); `GET /admin/api/providers` (low credit, every 5 min); `GET /admin/api/access/check?keyId=&model=` with `X-33pol-Tenant` (the refusal check); 40sotun `nodes`, `serving`, `inventory` and `GET /admin/api/backends` (GPU strip and drift, only when 40sotun is shown) |
| Usage | `GET /admin/api/usage?from=&to=&costCenter=&apiKeyId=&modelId=&includeAnonymous=&allTenants=true` (rollups, summary, `unpricedModelIds`), `/usage/events?…&limit=50&cursor=`, `/usage/keys?…` (per-key share), `/usage/forecast?…` (no from/to: month to date plus the last 7 complete days), `GET /usage/export?…&dataset=rollups\|events&format=csv\|json` (`X-Export-Truncated`). An operator's tenant filter sends `X-33pol-Tenant: <tenant id>` on each, which wins over `allTenants` |
| Models and GPUs — Models | `GET/POST/PATCH/DELETE /admin/api/models` (write body: `{ model, apiKey?, clearApiKey? }`; GET returns `{ model, hasUpstreamCredential }`), `POST /admin/api/models/{id}/stop` and `/start` (take a route out of service / put it back), `POST /admin/api/models/{id}/test` (type-specific health check) |
| Models and GPUs — Backends | `GET /admin/api/backends` (one row per backend of each model, with `backend`, `priority`, `provider`, `maxContextLength`, `inFlight`), `POST /admin/api/models/{id}/backends/{name}/stop`, `/start` and `/test`; requests per model from `GET /admin/api/summary` (`windows[24h].perModel`); GPUs from 40sotun (`/admin/40sotun/api/nodes`, `/serving`, `/inventory`, read only). See `docs/multi-backend-models.md` |
| API keys | `GET/POST /admin/api/keys` (`?includeArchived=true` to see filed-away keys), `PATCH …/keys/{id}`, `GET …/keys/{id}/usage`, `GET …/keys/{id}/lifecycle`, `POST …/revoke`, `POST …/keys/{id}/archive` and `/unarchive`, `DELETE …/keys/{id}` (body `{ confirmKeyPrefix }`), `GET/PUT …/keys/{id}/model-grants` |
| Tenant model access | `GET/PUT /admin/api/tenant/model-grants` (optional ceiling; empty = all self-hosted models) |
| Sign-in | `GET /admin/api/session` (Admin): `tenantId`, `tenantSlug`, `tenantName`, `operator`. Also the periodic session check |
| Limits | `GET /admin/api/tenant/rate-limits` (Admin): `tenant`, `enabled`, `default`, the tenant's plan under `plans`, and the `rules` on the tenant and its keys; `GET /admin/api/keys` for the key labels |
| Paid providers | `GET /admin/api/tenant/provider-access`, `PUT …/tenant/provider-access/{provider}` (Operator), `GET/PUT …/keys/{id}/provider-access[/{provider}]`, `GET /admin/api/access/check?keyId=&model=`. See `docs/security.md`, "Paid providers" |
| Logs | `GET /admin/api/logs?limit=&level=&search=` (response carries `count`, `total`, `capacity`), `DELETE /admin/api/logs` (audited) |
| Log history (Loki) | `GET /admin/api/logs/history?from=&to=&service=&level=&search=&tenant=&key=&model=&requestId=&limit=` (Operator). The gateway builds the LogQL; raw LogQL is never accepted. Answers `{ lines, logql, from, to, limit, truncated, exploreUrl }`, `400 invalid_request`, `404 logs_history_not_configured`, `502 loki_error` / `loki_unreachable`, `504 loki_timeout`. `GET /admin/api/panels` carries `logsHistory: { configured, reachable, path, maxRangeDays, maxLimit }` so the console knows whether to offer it. See [observability.md](observability.md#log-history-through-the-gateway) |
| Errors | `GET /admin/api/errors/groups`, `GET /admin/api/errors` (occurrences; `?fingerprint=`, `?requestId=`), `GET /admin/api/errors/{id}`, `GET /admin/api/errors/facets`, `GET /admin/api/errors/export?format=json\|csv`, `DELETE /admin/api/errors?confirm=true[&scope=all]` (audited) |

**Per-key model access:** Inference keys start with **no models** allowed. Open **Model access** on a key, tick the models it may call in the menu, and save. The editor reads top to bottom in the order the gateway checks: the provider switches, the models (ticked ids, prefixes, "all models of a provider", and models held back), then a box that asks the gateway what it answers this key for one model. A model of a paid provider carries a **Paid** tag and cannot be ticked while the key's switch for that provider is off. `GET /v1/models` and inference only expose models in that allowlist (intersected with tenant policy when the tenant is restricted).

The menu is read from the gateway each time the drawer opens (`GET /admin/api/models`, `/admin/api/backends`, and the tenant's own `model-grants`), so it follows the registry:

- It lists the models **in service**. One whose backend is failing its health check is marked **down** and can still be ticked: access is a decision, and it outlasts an outage.
- A **stopped** model is listed only while the key holds it, so it can be taken away but not handed out.
- A model outside the tenant's chosen models is listed and cannot be ticked; the gateway refuses that write.
- A model the key holds that is no longer registered is marked **removed**, and its grant is left out of the save. Deleting a model does not delete the grants on it, and the gateway refuses a write that names an unregistered model, so one such grant would otherwise block every later change to the key.
- The registry is the operator's. For any other admin key the menu shows only what the key already holds, to untick.

**API key metadata:** Create or **Edit** keys with **Label**, **Assignee**, **Cost center**, and **Description**. Assignee is for ownership display; cost center is independent and drives FinOps rollups when set (overrides tenant default on inference). List with `GET /admin/api/keys?includeUsageSummary=true` for month-to-date cost/request counts and **Last used**.

**Usage filters:** Usage tab supports **Cost center** and **API key** filters on rollups (cost center) and billing events (both). Use **Usage** on a key row to jump here filtered to that key.
| Monitoring panels | `GET /admin/api/panels` (configured panels and whether each answers), `POST` / `DELETE /admin/api/panels/session` (all Operator); the panels themselves at `/admin/grafana/*` and `/admin/prometheus/*` |
| Access grid (Tenants and keys, `?view=grid`) | `GET /admin/api/access/matrix` (the tenant in scope, or the one in `X-33pol-Tenant`): `models` (id, provider, paid, serving), `keys` (inference keys, archived ones left out, each with one `cells` entry per model: `allowed`, `reason` as for `/access/check`, `rule`), `tenantRestricted`, `tenantOpenProviders`. The By tenant view reads it for the tenant on screen only, for the keys table's Models column |
| Tenants and keys | `GET` / `POST /admin/api/tenants`, `PUT /admin/api/tenants/{id}`, `POST /admin/api/tenants/{id}/keys/move` (all Operator); `GET` / `PUT /admin/api/tenant/model-grants` and the key endpoints with `X-33pol-Tenant: <tenant id>`; `GET /admin/api/rate-limits` and `/rate-limits/usage` for the limits and traffic shown to an operator, `GET /admin/api/tenant/rate-limits` for a tenant's own admin key. Key drawer: `PATCH …/keys/{id}` (details) and `PUT …/keys/{id}/provider-access/{provider}` then `PUT …/keys/{id}/model-grants` (access), each sent when the change tray is saved; revoke, archive, unarchive, delete and rotate as before, on the spot |
| Settings | `GET /admin/api/config/status`, `POST /admin/api/config/reload` (at once), `GET` / `PUT /admin/api/cors` (the PUT sent when the change tray is saved), `GET /admin/api/panels` (Grafana and Prometheus probed, `logsHistory` for Loki), `/admin/40sotun/healthz` and the 40sotun client's sign-in state, `GET /admin/api/session` for a new key |
| Rate limits | `GET/PUT /admin/api/rate-limits`, `GET /admin/api/rate-limits/schedule`, `POST /admin/api/rate-limits/schedule/preview`, `POST /admin/api/rate-limits/windows/preview`, `GET /admin/api/rate-limits/usage` |

**Errors query parameters** (shared by groups, occurrences and export): `from`, `to` (ISO-8601),
`level`, `modelId`, `status`, `code`, `tenantId`, `requestId`, `fingerprint`, `search`,
`sort=lastSeen|firstSeen|count`, `limit` (max 200; 10,000 for export), `offset` (max 10,000).
Both list responses report `total` as the count matched **before** paging, plus `source`
(`database` or `memory`) and `persisted`, so the console can say when errors are in-memory only.

Rate limit changes are written to the gateway database and applied without a restart; the page stages edits in drawers and saves them from a sticky bar (see [rate-limit-admin.md](./runbooks/rate-limit-admin.md)).

The Rate limits page carries its own **help**, in English and Persian: a guide drawer (the **Rate limits, explained** button in the status card, or the `?` in any rate-limit drawer, which opens the guide at the matching section) and collapsible explainers under every concept and next to every field in the tier, rule, window and new-rule forms, each with a worked example. The **EN / فا** switch appears in the guide header, the status card and at the foot of every explainer; the choice is remembered in `localStorage['33pol-admin-help-lang']`. Persian blocks render right-to-left. The words live in `wwwroot/admin/admin-rate-limit-help.js`; `node scripts/check-rate-limit-help.mjs` asserts the two languages carry the same keys, and `node scripts/render-rate-limit-help.mjs` renders the guide to [rate-limit-guide.en.md](./rate-limit-guide.en.md) and [rate-limit-guide.fa.md](./rate-limit-guide.fa.md).

After adding or editing a model, verify **`GET /v1/models`** (link on Models and GPUs → Models).

## Models and GPUs

One page (`#/models-and-gpus`, operator only, console redesign phases 3 and 4) for what callers can
ask for, where it runs and who pays for it. It replaced the Routing and Providers pages. The tab,
the filters and the open drawer live in the hash: `?tab=providers|gpus`, `?q=`, `?source=self-hosted|paid`,
`?state=serving|stopped|unhealthy`, `?model=<id>`, `?provider=<id>`.

- **Models.** Self-hosted and paid models in one table: id, source (self-hosted, or the provider,
  marked paid), kind (the model type), where it runs (per backend: the 40sotun host and GPUs, else
  the URL's host; a paid backend names its provider, `(standby)` for a standby), health from the
  backends (`1 of 2 healthy`; standbys count only when no primary serves), price, the tenants with
  an active key the access grid allows, and requests in the last 24 h (the summary's `24h`
  window). Filters for source and state, a search, **+ Add a model** (the model drawer from
  before) and a link to `/v1/models`. A row's **Stop** / **Start** asks for confirmation, as
  before.
- **Model drawer** (click a row). Its facts (price, context, aliases, listing, credential), its
  backends with **Stop**, **Start** and **Test** each (a test of a paid backend says it costs money
  first), the GPU each self-hosted backend runs on with its load, memory and temperature (joined
  with 40sotun through the drift report), who can call it (per tenant, how many of its active keys
  are allowed, from `GET /admin/api/access/matrix`), and the model's own Stop, Start, Test, Edit
  and Remove.
- **Paid providers.** One card per provider: the connection (a key that works but may not read
  billing, the 403 case, is a warning, "Key works · no credit", not a dead key), credit left,
  spent this month, who can spend, the **monthly cap** (the open tenants' caps added up; one open
  tenant without a cap leaves the provider uncapped) with a spend bar, the **standby** switch, and
  its models' rates. The standby switch starts or stops every backend of that provider with
  `priority: standby` (a paid fallback behind a self-hosted model); a provider with none says so.
  **Caps, access and models** opens the provider's drawer, which is the old provider page: models
  and catalogue, tenant access and caps, spend and reconciliation, company key and alerts.
- **GPUs** (shown only when the 40sotun tab would be: hub deployed and an operator key). Per host,
  one card per GPU: load, memory, temperature, the model servers on it and whether they answer,
  inventory files that want it and do not run, other processes. Above them, one **Drift** banner
  per model whose inventory, serving list and gateway backends disagree ("inventory wants 2, 1
  answers, the gateway routes to 2"). Read every 15 s while the page is open. **Writes stay in
  40sotun:** Model store, Downloads, Activity and **Open the fix as a merge request** open its
  pages in a new tab.

**Staged, not saved at once:** stopping or starting a model or a backend, the standby switch, and an
edit of an existing model (price, aliases, URL, type, listing, credential) go to the change tray
with one sentence on their effect; **Save all** there applies them. Adding a model, removing one,
tests, and the provider drawer's writes (tenant access and caps, key, alerts, catalogue adds) save
at once, as they did on the Providers page.

`components/GpuStrip.tsx` ("GPUs right now", one bar per GPU) is ready for Home and not mounted yet.

## Search (Ctrl K)

Console redesign, phase 7 (2026-11-16). The top bar's search button, **Ctrl K** (⌘K on a Mac) or
**/** (when the focus is not in a text field) open the search palette; Esc, a second Ctrl K or a
click outside close it. ↑ and ↓ move the highlight, Enter or a click opens it. The focus stays in
the palette while it is open, and goes back where it was when it closes. It does not open over
another dialog or drawer.

The index is built in the browser from what the stores already hold; the first open reads what is
missing once (tenants, keys, models, providers). It covers:

| Kind | Found by | Opens |
| --- | --- | --- |
| Tenant | name, slug, plan, cost center | `#/tenants/<id>` |
| Key | label, prefix, assignee, cost center, description, tenant | the key drawer, `#/tenants/<tenant>?key=<id>` |
| Model | id, aliases | the model drawer, `#/models-and-gpus?model=<id>` |
| Provider | name, id | the provider drawer, `#/models-and-gpus?tab=providers&provider=<id>` |
| GPU | host, card name, what it serves (only while 40sotun is offered) | `#/models-and-gpus?tab=gpus` |
| Page | section and page names; the Settings parts (Runtime configuration, CORS allowed origins, Observability) | the page, Settings on that part |
| Action | **New key** (`?new=key`), **New tenant** (`?new=tenant`), **Add a model** (`#/models-and-gpus?new=model`), **Reload configuration** (Settings, Runtime configuration: the reload button is there, behind its own confirmation), **Raise a tenant's limit** (`?tab=limits`; type a tenant's name for "Raise *name*'s limit"), **Search logs** | the drawer or part named |
| Request | text shaped like a request ID (`req_` and 32 hex digits, a GUID, or one long word with letters and digits) | **Search logs for *id***: `#/logs?requestId=<id>` |

Every word typed must match somewhere; a match in the title counts more than one in the details,
the start of a word more than its middle. A gateway request ID puts the logs search first; a looser
shape puts it last. The ranking is `src/domain/search.ts` (tested in `search.test.ts`); the palette
is `src/components/SearchPalette.tsx`.

A tenant's own admin key is offered its own tenant's keys, the pages it may open (Tenants and keys,
Limits, Usage and cost) and **New key** and **Raise a tenant's limit**; no tenants, models,
providers, GPUs, settings or logs search.

## Quick-add model (name + URL + API key)

1. **Models and GPUs → + Add a model** (or open a model and **Edit**; an edit is staged in the change tray).
2. Enter **model name**, **upstream URL**, and optionally an **API key** (password field). Leave the key empty for local upstreams with no auth.
3. **Save**. The gateway stores the key in an encrypted file (`config/upstream-secrets.enc` by default) and sets `upstreamAuth.secretRef` in the registry — **never** the raw key in `models.json`.
4. On edit, **Credential stored** means a secret exists; enter a **new API key** to rotate, or check **Remove stored API key** to clear it.

**URL presets** in the drawer only fill the upstream URL (OpenRouter, Together, Groq, LM Studio, vLLM).

## Stopping a model (taking a route out of service)

Each route carries a **state** — `serving` or `stopped` (`state` in the registry) — shown in its own
column on Models and GPUs → Models. The row's **Stop** button (behind a confirm dialog) stages moving
a route to `stopped` in the change tray; **Start** puts it back. Either applies on **Save all**.

While a route is stopped:

- it is **absent from `GET /v1/models`** and from `GET /v1/models/{id}` (404), by id and by alias;
- inference for it is **refused at admission** with `404 model_not_found` and a message naming the
  stop, so nothing reaches the upstream;
- it is **not health-probed**, and its backends in the model drawer read **Stopped** rather than a
  frozen verdict from the last sweep;
- everything else about it — aliases, upstream credential, pricing and per-key grants — is **kept**.

That last point is the difference from **Remove**: stopping is reversible without re-provisioning,
deleting is not. Both are audited (`model.stop` / `model.start` / `model.delete`) with the operator's
identity.

State moves **only** through Stop/Start. Saving the model drawer never changes it, so an unrelated
edit (a URL fix, a new alias) cannot quietly put a stopped route back into service.

### Model type and the Test button

Each model carries a **model type** (`modelType` in the registry) that decides which health check the
**Test** button runs. Set it in the model drawer; the Models table shows it per row (Kind).

| Model type | Test probes | Passes when |
|------------|-------------|-------------|
| Text generation | `POST /v1/chat/completions` | response has `choices` |
| Embedding | `POST /v1/embeddings` with `{ model, input: [<two test sentences>] }` | response has `data[].embedding` vectors of equal length |
| Rerank | `POST /v1/rerank` | response has `results` |
| OCR | `POST /v1/chat/completions` (OCR models are served as vision chat models) | response has `choices` |
| Image / video generation, audio transcription | *nothing* — the dialog reports **Not available** rather than a false failure | — |

The response records the type and endpoint it used (`modelType`, `endpoint`), so the dialog states
which upstream route was actually called. A `2xx` whose body does not match the expected shape is
reported as a failure — an embeddings upstream answering a chat probe is not a healthy model.

`modelType` is optional. When unset, the gateway infers it from a single-purpose `capabilities` list
(so models registered before the field existed still classify) and otherwise treats the model as
text generation. An unrecognised value is rejected with `400` on save.

**GitOps / env-var auth:** Existing entries with `upstreamAuth.envVar` still work. Set secrets in Docker `.env` and use the variable name in JSON — no UI discover flow required.

**Provider discovery API** (`POST /admin/api/providers/...`) remains for scripts/automation (env-based only); there is no discover panel in the UI.

### Upstream secrets file

| Setting | Default |
|---------|---------|
| Path | `Gateway:UpstreamSecretsPath` → `config/upstream-secrets.enc` |
| Encryption key | Derived from `Gateway:Security:KeyPepper` |

Rotating **KeyPepper** invalidates stored upstream secrets — re-enter API keys in admin. Back up the writable `config/` volume in Docker (same mount as `models.json`).

### Troubleshooting

| Symptom | Cause | Fix |
|---------|--------|-----|
| 400 on save with `envVar` in JSON | Secret pasted as env var name | Use quick-add **API key** field, or a valid name like `OPENROUTER_API_KEY` in the model route's `envVar` |
| Upstream 401 | Missing or wrong stored key | Edit model → set new API key; verify `hasUpstreamCredential` on GET |
| Test fails on an embedding model | Model type left as text generation, so the probe hit `/v1/chat/completions` | Edit model → set **Model type** to *Embedding* |
| Stale UI after upgrade | Cached admin assets | Hard refresh; every local asset carries `?v=N`, enforced by `AdminAssetSecurityTests.AdminIndex_CacheBustsEveryLocalAsset` |
| Docker local LLM fails | Used `localhost` in URL | Use `http://host.docker.internal:<port>` |

## Security audit (strict)

| # | Area | Verdict | Notes |
|---|------|---------|--------|
| 1 | Model write transport | **PASS** | API keys in **POST/PATCH JSON body** only (`apiKey`); not in query strings |
| 2 | Provider discovery API | **PASS** | GET on discovery paths returns **405**; POST + `EnvVarNameValidator` (automation) |
| 3 | Registry `upstreamAuth.envVar` | **PASS** | Server rejects secret-like env var names on model write |
| 4 | Upstream secrets at rest | **PASS** | Encrypted file store; GET models never returns `apiKey` |
| 5 | Admin API key in URL | **PASS** | **`X-API-Key` header** only |
| 6 | Admin key storage | **ACCEPTED RISK** | `localStorage` — XSS can exfiltrate |
| 7 | New inference key display | **ACCEPTED** | Secret shown once in create drawer |
| 8 | Usage export | **LOW RISK** | Dates/format in query; key in header only |
| 9 | Usage/events query | **LOW RISK** | Optional `tenantId`, dates — no secrets |
| 10 | Alpine.js CDN | **PASS** | Self-hosted CSP build; `script-src 'self'`, no `unsafe-eval` |
| 11 | Static asset caching | **PASS** | `/admin/*` → `no-store` |
| 12 | Proxy/access logs | **NOTE** | Legacy GET with secrets in query may still be logged |

**Automated checks:** `AdminUiSecurityTests`, `AdminUiIntegrationTests` (JS/HTML contracts).

## Threat model (localStorage)

| Risk | Mitigation |
|------|------------|
| **XSS** on `/admin` steals the admin key | Trusted network; CSP; short-lived admin keys |
| **Shared workstation** | **Sign out** or private browser profile |
| **Key in URL/history** | Model `apiKey` in POST body only; admin key in header only |
| **A script running in Grafana or Prometheus** reads the admin key: both are served from the console's origin and share its `localStorage` | Operator keys only reach the panels; keep Grafana editors and plugins to people who already hold an admin key; set `GATEWAY_PANELS_GRAFANA_URL=` / `GATEWAY_PANELS_PROMETHEUS_URL=` to turn a panel off |

## Docker + host LLM (LM Studio)

When the gateway runs in Docker, upstream URLs must use `http://host.docker.internal:<port>` (not `localhost`). Use **Templates** in the model drawer or see **[lm-studio-with-33pol.md](./lm-studio-with-33pol.md)**.

## Manual test checklist

- [ ] Connect with admin API key → **Connected**; Overview metrics load automatically
- [ ] Overview **Errors by model** appears when any model has errors since process start
- [ ] Overview **Recent requests** shows Request ID and Error columns; **Errors only** filter works
- [ ] `#/models-and-gpus` — Models, Paid providers and (with 40sotun) GPUs tabs; legacy `#/routing`, `#/models`, `#/backends`, `#/providers`, `#/providers/<id>` still work
- [ ] **Usage:** presets → **Apply range** → rollups + events; export JSON/CSV
- [ ] **Models:** Add model (name + URL + API key) → save → `GET /v1/models` lists id
- [ ] **Models:** Edit → rotate API key → stage → Save all → upstream still works
- [ ] **Models:** Edit → remove stored key → Save all → `hasUpstreamCredential` false
- [ ] **Models:** remove uses confirm dialog (not `confirm()`)
- [ ] **Models:** Stop a model → Save all in the tray → health reads **Stopped**, `GET /v1/models` drops it, inference 404s
- [ ] **Models:** Start it again → Save all → it serves and both come back
- [ ] **Model drawer:** backend Stop / Start stage in the tray; Test runs at once (paid asks first)
- [ ] **Tenants and keys → New key:** create drawer → copy → acknowledge saved
- [ ] **Key drawer:** edit the label → the drawer says one change waits in the tray and nothing is
      saved; the tray shows "After saving, … is listed as …"; **Save all** → the row shows the new
      label. Tick a model under Model access → the tray's sentence names the models; discard it
      from the tray → the drawer's ticks go back. Close and reopen a key with a staged access change
      → the staged ticks are shown
- [ ] **Key drawer:** revoke a key that has served traffic (confirmation in the drawer) →
      **Archive** appears, **Delete** does not; archive it → it leaves the default list and returns
      under **Show → Archived** with its MTD usage intact; **Restore** brings it back still marked
      Revoked
- [ ] **Key drawer:** revoke a key that has never been used → **Delete key permanently** appears;
      its confirm button stays disabled until the key's prefix is typed exactly; after deleting,
      the drawer closes, the row is gone and the toast reads "Its history is kept"
- [ ] **Access grid view:** a **P** cell opens the key drawer with the checks and the Providers
      part highlighted; a **T** cell offers "Edit the tenant's model list" (operator); `#/access?only=refused`
      opens the grid with that filter
- [ ] **Settings:** config status; reload with confirm; only Runtime, CORS and Observability tabs
- [ ] **Tenants and keys:** the list shows each tenant with its traffic badge; the summary shows the
      shared limit and its source; **New tenant** opens the tenant it created; tick two keys →
      **Move to another tenant** → they appear under the other tenant and both key counts change
- [ ] **Tenants and keys → Limits:** **Give this tenant its own limit** stages a tenant rule and
      opens it; after **Save** the shared limit reads "its own tenant rule" and the rule is in the
      list on the Rate limits page too
- [ ] **Tenants and keys → model list:** *Only chosen models* with nothing ticked cannot be saved;
      with models ticked and saved, reloading the page shows the same ticks
- [ ] **Tenants and keys, tenant admin key:** no tenant list, no New tenant / Edit tenant / Move /
      Rotate; limits read-only; the grid shows only its tenant
- [ ] **Rate limits:** after **Save** the rules and tiers stay on screen (they used to empty until Reload)
- [ ] **Rate limits:** **New rule** → *Failed sign-ins* seeds 20/10 and *Anonymous callers* 30/10/2,
      not the generic 600/60; *Whole gateway* leaves RPM blank and **Create rule** refuses until it
      is named
- [ ] **Rate limits:** type over the seeded numbers, then step **Back** and pick another scope →
      your numbers survive; pick another scope without typing → the seed follows the scope
- [ ] **Rate limits:** step 3 states what the scope enforces today, and warns (without blocking)
      when the number entered is no tighter than that
- [ ] **Rate limits:** RPM above 1,000,000 or Streams above 10,000 is refused by the drawer that
      owns the field, before Save
- [ ] **Rate limits:** toggling **Enforce rate limits** off asks first, naming the rule and window
      counts; Cancel *and* Escape both put the switch back
- [ ] **Rate limits:** a save the server refuses offers a link back to the rule, plan or default
      tier the message names
- [ ] **Rate limits:** the status card states that an exceeded limit returns `429` with
      `Retry-After` and that nothing is queued
- [ ] **Rate limits:** **Rate limits, explained** opens the guide; **فا** switches every help block
      and the guide to Persian, right-to-left, and the choice survives a reload; the `?` in the rule
      drawer opens the guide scrolled to *Schedule windows*, and Esc closes the guide but leaves the
      rule drawer open
- [ ] **Rate limits:** New rule → step 1 → picking a scope card changes the explanation under the
      cards; every explainer on the page and in the drawers opens to a text and an example
- [ ] **Rate limits:** window form → tick **Pause this rule instead** → the tier heading disappears
      with its inputs, not just the inputs
- [ ] **Rate limits:** add a window to a rule but do not save → the **Calendar** heading shows a
      **draft** tag, its subtitle says it is drawn from the unsaved draft, and the new window is on
      the timeline; **Discard** puts both back to the saved configuration
- [ ] **Rate limits:** with a draft staged, **Preview at** answers for the draft too — it and the
      calendar never describe different configurations
- [ ] **Rate limits:** open a rule with a staged change → the drawer's week strip reads
      **as drafted**, and **as saved** once there is no draft
- [ ] **Rate limits:** switch a rule off in the **On** column → the row dims and reads **off · &lt;tier&gt;
      kept**, the save bar says "switched off rule …", and clicking the switch does not open the drawer
- [ ] **Rate limits:** save it, then send traffic that rule would have refused → it is admitted; the
      rule is still listed with its tier and windows, and the calendar no longer draws them
- [ ] **Rate limits:** switch it back on and save → enforced again, with the tier and windows it had
- [ ] **Rate limits:** **Delete permanently** names how many windows go with the rule and points at
      switching it off instead
- [ ] **Rate limits:** stage an edit, then switch to **CORS** → the **Rate limits** sub-tab carries an
      unsaved count; discard or save it and the badge clears
- [ ] **Rate limits:** stage an edit and press reload → the browser asks before discarding it; with
      nothing staged, reload is silent
- [ ] **Rate limits:** type a value, then type the saved value back → the badge clears and reload is
      silent again (dirtiness is a comparison, not a record that a key was pressed)
- [ ] **Rate limits:** open a rule, change a number, and press reload *without* pressing **Done** →
      the browser still asks; the same for the plan tier drawer, a half-filled window form and the
      **New rule** wizard, none of which have reached the draft yet
- [ ] **Rate limits:** stage an edit, press reload and choose **Stay on page** → the Overview's live
      indicator is still live (teardown happens on pagehide, not on the question)
- [ ] **Rate limits:** open a rule, change a number, then press Escape or click the backdrop → the
      console asks before discarding; **Cancel** and the close button discard straight away
- [ ] **Rate limits (screen reader):** with an edit staged, the **Rate limits** sub-tab announces
      "Rate limits 2 unsaved rate-limit changes", not a bare "Rate limits 2"
- [ ] **Rate limits (keyboard):** in **New rule**, Tab reaches the scope group once, then the arrow
      keys move and select between the eight cards
- [ ] **Rate limits (screen reader):** the scope filter chips, the **Every week / One time** toggle
      and the weekday picker each report their pressed state
- [ ] **Logs:** typing in search neither flashes the skeleton nor raises the global banner; the
      truncation hint reads "Showing N of M matching entries"; Request ID is populated
- [ ] **Errors:** repeated failures collapse into one row with an occurrence count and first/last seen
- [ ] **Errors:** range chips and the model / status / code facets filter; **Clear filters** resets them
- [ ] **Errors:** expanding a row shows the hint, endpoint, upstream, stack trace and recent occurrences
- [ ] **Errors:** **View in Recent requests** lands on the matching row, or toasts when it has aged out
- [ ] **Errors:** JSON and CSV export download
- [ ] Overview **Errors** tile and each errors-by-model bar deep-link into `#/errors` pre-filtered
- [ ] **Clear errors** (Overview or Errors tab) zeroes the tile, the by-model bars and the tab, with
      no phantom spike on the error-rate sparkline, and the counts stay zero after a gateway restart
- [ ] Sign out clears session; Escape closes drawer/modal

## Home

Home (console redesign, phase 6; `src/pages/home/HomePage.tsx`, replacing the Overview page) is the operator's first stop, so it answers "is something wrong *now*?" before "how much has happened?". Its address is `#/dashboard`; `#/home` leads there with its query kept. Operator only: a tenant's own admin key is sent to Usage and cost. Top to bottom:

1. **"N things need you"** (below).
2. The **vitals** with their sparklines and the window picker.
3. **GPUs right now**, one bar per GPU from 40sotun, coloured by health; any bar opens **Models and GPUs › GPUs**. Hidden when 40sotun is not deployed, or the key is not an operator's, or the hub refused it.
4. The **live tail** (below), unchanged.
5. **Why was a request refused?** (below).
6. **More**: every card of the old Overview, closed by default (`?more=1` opens it; the wallboard always shows it). See *Cards* for where each should end up.

Everything on it is tolerant of an older gateway: a summary without the new sections falls back to the lifetime counters, labelled **lifetime**, and hides the cards it cannot fill.

### Time windows

The picker in the page header selects a trailing window (`1m`, `5m`, `1h`, `24h`; default `5m`, persisted in `sessionStorage` and mirrored in the hash). The vitals, the per-model table and the backends card's error-rate/p95 columns read from that window. The **sparklines never change shape with the picker**: they are the server's last 60 minutes at one point per minute (`summary.series`), so every operator sees the same trend and it survives a reload. Windowed statistics are in-memory (`Gateway:Overview:WindowedStats`) and reset with the process — unlike the lifetime counters, which are persisted.

Latency is shown as **p95** (p50/p99 in the foot) rather than the lifetime mean, and **TTFT p95** (time to first token, streaming responses only) has its own tile.

### Attention ("N things need you")

The card under the header lists what needs the operator, ranked critical → warning → info, with a per-session **Dismiss** (`sessionStorage`). It joins three lists (`homeAttention` in `src/domain/attention.ts`):

- **The gateway's own items** (`summary.attention`). Each gets a primary and a secondary action: the backend items open the model's drawer and the model's errors; budgets and quotas open Usage and the tenant; unpriced models open Models and GPUs and Usage; an item with no link offers Dismiss and Errors. Old links to Routing and Keys open Models and GPUs and Tenants and keys.
- **Drift** between 40sotun and the gateway's routing (`domain/drift.ts`), only while 40sotun is shown: a model whose inventory, servers and routes disagree (critical when a route reaches nothing), a host that did not answer the hub, inventory files the hub could not read. Primary: the model's drawer (or the GPUs tab). Secondary: **Stage start** when the gateway's backend is stopped (staged in the change tray, saved from there), else the GPUs tab or 40sotun in a new tab. "Routes elsewhere" is information and is not listed.
- **Low provider credit**: a paid provider whose remaining balance is under its warning level (`lowBalanceUsd`); critical at zero. Primary: the provider's drawer. Secondary: Usage and cost. Read from `GET /admin/api/providers` on load and every 5 minutes.

On the wallboard every row is shown, dismissed or not, with no buttons.

The gateway's rules and thresholds mirror the Prometheus rules in `deploy/prometheus/alerts/` (see [observability.md](observability.md#alerts)) and are configured under `Gateway:Overview:Attention`. A condition is listed only after it has held for the rule's `for` duration, and `since` is the first observation. Items derived from the slow sections (budgets, reconciliation, keys) can lag by the 15s memo.

### Cards

All of these sit under **More** on Home for now (`components/overview/OverviewDetail.tsx`, unchanged). The last column is the page each should move to; those pages belong to other phases, so the move is theirs.

| Card | Source | What it answers | Should end up on |
|---|---|---|---|
| Control-plane strip | summary `controlPlane` + `/overview/control-plane` | uptime, config last reload, secret verification, last backup, DB size, process memory, usage-writer backlog | Settings (health of the gateway) |
| Backends & health | summary `backends` | probe result and *since when*, circuit state (closed / half-open / OPEN), bulkhead occupancy, 5-minute error rate and p95 per model | Models and GPUs (Models tab; unhealthy ones already surface in Attention) |
| Policy pressure | summary `policy` + `/overview/policy` | rejections by reason / tenant / model (last hour), unknown model names clients asked for, keys denied a model, monthly token quota per tenant | Logs and errors (refusals), quota part to Limits |
| FinOps | `/overview/finops` | today / month-to-date / projected spend, tokens today, spend by model and cost centre, budgets with breach projection, rate-card coverage, reconciliation and pipeline health | Usage and cost |
| Models | summary `windows[].perModel` | requests, share, error rate, p95, TTFT p95 and priced cost per model in the selected window | Models and GPUs (per-model figures beside each model) |
| Errors by model | summary | errors per model since start | Logs and errors |
| Recent activity | `/overview/activity` | the audit trail's last admin actions (who, what, when) | Settings (audit) or Logs and errors |
| Tenants & keys | `/overview/tenants` | top consumers this month, keys expiring soon, idle keys, anonymous share | Tenants and keys (expiring and idle keys); top consumers to Usage and cost |
| Rate limits | `/overview/rate-limits` | whether limits are enforced, refusals in the last hour (and last 5 minutes), the limits that refused or ran near their rate, refused tenants and keys, protective budgets, adaptive load shedding, partition-table fill, tracker completeness, windows in force and the next scheduled change | Limits (Rate limits page) |

FinOps and tenant figures are **gateway-wide** (every tenant, anonymous included); the Usage page stays tenant-scoped.

### Why was a request refused?

Pick a key (every tenant's keys, archived ones left out) and type or pick a model, then **Check**. The console asks `GET /admin/api/access/check?keyId=&model=` with the key's tenant in `X-33pol-Tenant` and lays out every check in the gateway's order (`domain/refusalCheck.ts`): the key is active (from the key's own row; the check endpoint does not look at revocation, inference does), the model is registered, for a paid model its provider is open for the tenant and then for the key, the model is on the tenant's list, it is on the key's list, it is serving. Each says **Passed**, the gateway's own sentence where it refused, or **Not reached**. Every step has a button to where it is changed: the key drawer (`#/tenants/<tenant>?key=<key>`), the tenant's access (`#/tenants/<tenant>?tab=access`), the model's drawer, or Models and GPUs for an unknown name. Nothing is changed from Home. A reason this console does not know yet is shown as one more refused step with the gateway's message.

### Rate limits

The **Rate limits** card sits beside Policy → Pressure, with a matching tile in the glance grid (Refused · 1h, Refused subjects, Limits refusing, Windows active, Next change). Pressure counts rejections by *reason*; this card says which *limit* refused and whom.

- **Two clocks.** Headline figures are the last **hour**. The last **5 minutes** is shown under the lists and is what the `rate_limit_refusing` Attention rule judges. Neither is durable history.
- **Process-local, about 3 hours.** The counters come from the in-memory usage tracker: per-minute rings holding 180 minutes, in this gateway process only. They restart with the process (or a stats reset) and are not shared between replicas. The card says when counting began.
- **Refusing and near-limit limits.** A limit is listed when it refused in the last hour, or when it refused nothing but its busiest minute reached 80 % of its rate. A near-limit row is tagged **near limit · 0 refused** and is not counted in "Limits refusing". Attribution is the tracker's own: only the first limit to refuse a request is counted. A **percentage is shown only when the gateway sends `peakUtilization`**, which it does only for a limit that drains a single bucket (a rule naming one key, model, tenant or pair, or the global rule). Plan tiers and the default tier give every caller its own bucket, so they carry a refused count and no percentage. The console never computes a percentage itself, and never uses the per-subject `utilization`, which only reflects whichever limit was tightest on that subject's latest request.
- **Opening a limit.** A rule row opens **Rate limits** with that rule's drawer, found by its stable `scope:target` identity (`limitId`), never by the name shown. A plan-tier or default-tier row opens the Baselines section. If the rule has since been deleted, the list is filtered to its target.
- **Refused subjects.** The tenants and API keys with at least one refusal in the last hour, top five each. Tenants are shown by slug and keys by label (or public prefix). A subject the gateway cannot resolve is shown as "unknown tenant" or "unknown key", never by its id. Anonymous callers are shown as "anonymous"; their client address block is not included in this section. A key-scoped limit is named the same way (key label or prefix, then the model). A count followed by `+` means the report hit its row cap, so it is a lower bound.
- **Tracker saturation.** The tracker holds at most `RateLimiting:UsageReportMaxKeys` keys per dimension (default 500). Once a decision about a new key is dropped, the card raises "Activity is incomplete" with the gateway's own count. Totals stay exact, but a missing row is unknown, not zero. Enforcement is unaffected.
- **Adaptive shedding, store, protective budgets.** One line each: how many models the governor is holding below their configured rate (and the lowest factor); the partition table's fill against its ceiling, calculated exactly as the Prometheus alert calculates it; and refusals by the failed-credential and anonymous budgets.
- **Schedule.** "Windows active" and "Next change" come from the same schedule report as the rate-limits calendar (`IRateLimitConfigAdminService.GetSchedule`). If that report cannot be read they show "—" (unknown), not 0.
- **States.** A gateway without the usage tracker answers `204` and both the card and the tile are hidden. Zero traffic is a quiet card ("No rate-limit decisions in the last hour"). Traffic with no refusals says "Nothing refused in the last hour". Rules configured with enforcement switched off say so in the title and in a notice. A failed refresh keeps the last result on screen with the error beneath it. A failed first load shows the card with only the error.

### Live tail

Filters (model, tenant, status class, slow, errors only) compose. **Pause** freezes the rows — new requests are counted in the strip and applied on **Resume** — and the pin on each row keeps that request at the top even after the 25-row feed has evicted it. New columns: **TTFT** (streaming responses) and **tok/s**.

### Wallboard

`#/dashboard?wall=1`, or the **Wallboard** button. Meant for a NOC panel: read from three to eight metres, unattended, for weeks.

**What it shows.** The attention list, the five vitals, the GPU strip (when 40sotun is shown), "running now", backends & health, policy pressure (totals and rejections by reason), the rate-limits headline (title, refused in the last hour, windows active, next change — no lists, labels or tenant/key names), the per-model table (top eight) and ten rows of the live tail. Its own header bar carries the gateway, backend health, the trailing window, the live badge and a clock.

**What it drops.** Everything that can only be acted on at a keyboard: the rail, the page header and its actions, tail filters, per-row actions and pins, request detail, and anything destructive (**Clear errors**). The FinOps, recent-activity and tenants cards go too — they move on a scale of days. The policy card keeps its totals and reason bars and drops the per-tenant, quota and unknown-model detail. The live tail keeps six of twelve columns: time, model, status, tokens, cost, duration.

**Legibility.** The mode scales the *root* font size — `clamp(17px, 1.05vw, 30px)` — not one figure. Every size in the console is a `rem` against the token scale, so labels, tables, chips and meters all follow. Adding a size in `px` is what breaks this; the exceptions already fixed in px (status dots, icons, meter heights) are restated in `em` in the wallboard block.

**Honesty.** A rejected key, a failed refresh, or nothing arriving for 20s drains the figures to grey and raises a band saying how old they are (`html.wallboard-stale`). One critical attention item rings the screen (`html.wallboard-critical`). Both classes are set from the 500ms tick, because they gate CSS no binding inside the panel can reach. Attention is always expanded on a board and ignores this session's dismissals.

**Entering.** A paused live tail is resumed — **Pause** lives in the row the wallboard hides — and the console says so. Tail filters are kept and declared in the header bar, so a board pinned to one model never reads as the whole gateway.

**Staying up.** The button takes fullscreen (the API needs a user gesture, so a board entered from `?wall=1` on load stays windowed and offers a button) and holds a Screen Wake Lock, re-taken on every `visibilitychange`. The corner hint reports whether the lock took; Firefox and pre-16.4 Safari have no `wakeLock` and it says so. The cursor and the two remaining buttons fade after 8s of stillness, and the content shifts a pixel or two between four positions over fifteen minutes for burn-in — off under `prefers-reduced-motion`.

**Cost.** Only the policy and rate-limits sections are polled while the board is up (the other four database-backed queries are for hidden cards; rate limits is an in-memory read), at the same 30s cadence; the full set is refetched on exit. The tail asks for twelve rows instead of twenty-five. The push stream sizes its own frames, so the ten-row trim is enforced in CSS as well.

`Esc` exits, behind every dialog — a confirm opened over a board closes on the first press and the board drops on the second.

### First run

A gateway that has never routed a request shows a curl snippet (with **Copy curl**) and links to add a model or create an inference key instead of empty cards.

### Home checklist

- Window picker `1m`/`5m`/`1h`/`24h` changes the tile numbers but not the sparkline shape; the selection survives a reload and is in the hash.
- Against an older gateway (no `windows` in the summary) the tiles show lifetime totals labelled **lifetime** and the picker is disabled.
- Stop the upstream: the backend row flips to unhealthy with a "since", the circuit shows **OPEN** after enough failures, and an Attention item appears once its `for` window has elapsed; **Open model** opens that model's drawer in Models and GPUs, **Errors for this model** opens Errors filtered to it; **Dismiss** hides it for the session and "Show them" restores it.
- FinOps tiles agree with Usage & cost → month to date / projected for the same day; a model with no rate card is listed under "no rate card".
- Hammer a key past its RPM: the Policy card's "Rate limit" bar rises and the tenant appears under "By tenant"; asking for an unknown model lists it under "Unknown models requested".
- `POST /admin/api/maintenance/backup`: the **Backup** chip updates; `POST /admin/api/config/reload`: the **Config** chip shows "loaded just now"; both appear in Recent activity.
- Per-model table is sorted by requests, error % colours above 1 % / 5 %, and the row actions open Errors / Routing.
- Live tail: model / tenant / status / slow filters compose with **Errors only**; **Pause** freezes rows and counts new ones; **Resume** applies them; a pinned row stays on top across frames.
- **Wallboard** (button or `?wall=1`): the chrome goes, the type scales with the window, the button takes fullscreen and the corner hint says whether the screen is being held awake. `Esc` exits; with a dialog open, the first `Esc` closes the dialog and the second leaves the board.
- Pause the tail, filter it to one model, then enter the wallboard: the feed resumes with a toast and the header bar declares the filter.
- Stop the gateway process with a wallboard up: within 20s the figures grey out and a **STALE** band gives the age. Restart it and the band clears on the next frame.
- Trigger a critical attention item on a wallboard: the screen gains a red border and the banner is expanded even if it was collapsed — and stays visible even if that item was dismissed this session.
- On a wallboard, `/admin/api/overview/{finops,activity,tenants,control-plane}` stop being requested and `/policy` and `/rate-limits` continue; leaving re-requests all six.
- A fresh database shows the onboarding curl; **Copy curl** copies; one request replaces it with the dashboard.
- Hammer a key past its RPM: within 30s the Rate limits card lists that rule with its refused count (and a peak % because it is a single bucket), the key appears under "Refused API keys" by label, the glance tile turns amber, and after 5 minutes at ≥ 10 % refused (≥ 20 decisions) `rate_limit_refusing` appears under Attention. **Open** on the item, or clicking the row, lands on Rate limits. Clicking the row also opens that rule's drawer.
- A plan tier refusing is listed with a count and no percentage. Clicking it lands on Baselines.
- Switch enforcement off with rules configured: the card title reads "Not enforced — N rules configured" and, after 60s, `rate_limit_not_enforced` is listed. Switch it back on and both clear.
- Restart the gateway: the Rate limits card starts from zero, with "Counted in this gateway process since …" showing the new start time.
- On a wallboard the Rate limits card shows only its title and three head figures.
- `#/home?window=1h` lands on `#/dashboard?window=1h`; a tenant admin key opening either lands on Usage and cost.
- With nothing wrong the attention card reads **Nothing needs you**; with items it reads **N things need you** and each row has two buttons.
- Set a provider's low-balance level above its balance: within 5 minutes (or on reload) "*Provider* credit is low" appears; **Open provider** opens its drawer.
- With 40sotun shown, stop a gateway backend of a self-hosted model that answers on a GPU: a drift row appears with **Stage start**; pressing it puts "Start model …" in the change tray, and saving it clears the row on the next poll.
- With 40sotun hidden (not deployed, or a non-operator key) the GPU strip and the drift rows are absent.
- Refusal check: a revoked key fails at "The key … is active"; an unknown model at "A model named … is registered"; a paid model on a key not opened for its provider at "… is open for the key", and **Open the key's providers** opens the key drawer.
- **More** opens the old cards and puts `more=1` in the address; a reload keeps it open.
- Every changed asset URL carries a bumped `?v=`.

## E2E tests (Playwright)

Behavioral regression runs against a **real gateway** (not mocked API):

```bash
cd src/33pol.Admin.Web
npm run build
npm run test:e2e
```

The harness [`build/run-admin-e2e-gateway.sh`](../build/run-admin-e2e-gateway.sh) starts `33pol.App`
with an in-memory database and bootstrap admin key `sk-33pol-integration-admin-key` (same as integration
tests). CI runs it in the `e2e` job, split into three shards (`parallel: 3`, Playwright `--shard`) that
each build the console and start their own gateway, so they run side by side without sharing state.
Within a shard the suite stays on one worker, because its specs change the gateway they share.
To run one shard locally: `npm run test:e2e -- --shard=2/3`.

Help parity: `node scripts/check-rate-limit-help.mjs` (also in CI).

## Deferred (post-GA)

- SSE live dashboard (`GET /admin/api/events/stream`, G-12)

## Related

- [operator-console.md](./operator-console.md) — CLI equivalent
- [finops.md](./finops.md) — usage, forecast, webhooks
- Taiga: **US-admin-quick-model** / **#613** — admin UI + file-backed upstream secrets
