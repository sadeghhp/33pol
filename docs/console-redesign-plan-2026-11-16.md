# Admin console redesign: implementation plan

Written 2026-11-16. Design: the canvas "33pol console redesign — Autumn"
(<https://claude.ai/artifact/PqE7kAyb5VHcpLvcAHqZhW>, private until shared). It has a clickable
prototype and a board that maps every current feature to its new home.

## 1. What changes, in one paragraph

The console keeps its stack (SolidJS, Vite, the stores in `src/stores`, the domain helpers in
`src/domain`, the admin API) and gets a new shell, new colours and fewer, larger pages. Twelve
sections become seven: **Home**, **Logs and errors**, **Models and GPUs**, **Tenants and keys**,
**Limits**, **Usage and cost**, **Settings**. A search (Ctrl K) finds any key, tenant, model, GPU,
provider, setting or request ID. Every edit goes through one pattern: a drawer, a sentence saying
what the change will do, a tray of changes waiting for review, one save. Loki history and 40sotun's
GPU view show up inside the pages instead of being separate tabs.

Nothing is rewritten from scratch where a store or domain module already does the job. "From
scratch" applies to the layout and the look, not to the data layer, which is tested and correct.

## 2. Rules for the whole piece of work

- **No feature lost.** The feature map on the design canvas is the checklist. Each phase's merge
  request ticks off the rows it moves, and the old page is deleted only in the phase that replaces
  it.
- **Old addresses keep working.** Every old hash (`#/dashboard`, `#/routing?sub=backends`,
  `#/keys`, `#/access?q=…`, `#/errors?model=…`, `#/providers/:id`, `#/tenants/:id`, `#/ratelimits`,
  `#/limits`, `#/logs`, `#/settings?sub=…`) redirects to its new place, filters included, through
  `app/hashRedirect.ts`. Bookmarks and alert links stay valid.
- **One merge request per phase, each deployable.** The console works after every phase. There is
  no long-lived redesign branch.
- **Tests move with the pages.** Vitest suites for stores and domain stay as they are. Playwright
  specs are rewritten for the new pages in the same phase that changes those pages.
- **The tenant admin key keeps its limits.** It sees Tenants and keys (its own tenant only), Usage,
  and Limits (read-only). Home, Models and GPUs, Logs and Settings stay operator only, exactly as
  today's `operatorOnly` routes. (Open question 1 asks whether to give it a scoped Home.)
- **Security headers unchanged.** No new script sources and no `eval`. Fonts stay self-hosted.
  Search stays client-side.

## 3. Phases

| # | Phase | Frontend | Backend | Size | Done |
|---|---|---|---|---|---|
| 0 | Foundations | Autumn tokens, new shell and rail, redirects | none | M | [x] |
| 1 | Change tray | Global staged-changes store; Limits moved onto it | none | M | [x] |
| 2 | Tenants and keys | Tenants + API keys + Access grid in one page; key drawer | none | L | [x] |
| 3 | Models and GPUs | Routing + Providers in one page; model drawer | none | L | [x] |
| 4 | 40sotun in the console | GPUs tab, Home GPU strip, drift | none in 33pol; maybe a CORS-free read in the hub | M | [x] |
| 5 | Logs and errors + Loki | One search page; Loki history; request trace | Loki read route | L | [x] |
| 6 | Home | Attention with actions, "why refused", live tail | none | M | [x] |
| 7 | Search (Ctrl K) | Palette over the stores; actions | none | S | [x] |
| 8 | Usage, Settings, clean-up | Restyle; delete old CSS; update docs | none | M | [x] |

**Status (2026-11-16).** Every phase is built and merged into the local integration branch
`console-redesign` (one session per phase, then a clean-up branch), not yet into `main`, so the
"one merge request per phase" rule became one integration branch in practice. Only
`tsc --noEmit` and `npm run build` were run on it; the Vitest and Playwright suites are left to CI,
and nobody has opened the merged console in a browser yet. See "Clean-up" under Phase 8 for what the
last pass moved, deleted and left.

Phases 2 and 3 can run in parallel: they touch different pages and stores. Phase 4 needs phase 3,
phase 6 uses phases 4 and 5 when they are there, and phase 7 can go anywhere after 2 and 3.

### Phase 0: foundations

- `styles/tokens.css`: the Autumn and Autumn Ember variables from the canvas (ground, surface,
  surface 2, line, text, muted, accent, accent soft, on-accent, ok, warn, bad, info and their soft
  versions, shadow) on `[data-theme="light"]` and `[data-theme="dark"]`. `app/theme.ts` already
  sets `data-theme` and supports light, dark and system, so only the variable names change.
- Map the existing variables in `styles/app.css` (2,800 lines) onto the new tokens first, so the
  old pages repaint in Autumn on day one. Don't restyle them by hand yet.
- New `app/Shell.tsx`: top bar (search button, change-tray button, live badge, theme switch, key
  chip) and a grouped rail (Watch, Configure, Money, Gateway, Open in). The rail lists the new
  sections, but while a section is not built yet it points at the old page. For example,
  "Models and GPUs" opens `RoutingPage` until phase 3.
- `primitives`: add `Chip`, `Segmented`, `Switch` and `StatTile` beside the existing `Button`,
  `Drawer`, `Dialog`, `Tabs`, `Field`, `Select`, `Toast`.
- Update `e2e/tab-nav.spec.ts` and `e2e/smoke.spec.ts` for the new rail.

### Phase 1: change tray

- `stores/changes.ts`: a list of staged changes. Each change has an area, a title, a plain-language
  effect, before and after text, and an `apply()` that calls the existing endpoint. Saving runs
  them in order and stops at the first failure. Saved changes leave the list, and the failed one
  stays with its error. There is no cross-endpoint transaction, so the tray says which changes
  went through.
- Move the rate-limits save bar (`RateLimitSaveBar.tsx`, `stores/rateLimitsSave`) onto it. That
  page already stages edits; it becomes the first user of the shared tray instead of having its
  own. Its PUT replaces the whole rate-limit config, so all staged rate-limit edits still go out
  as one PUT built at save time.
- Leave the page when there are staged changes: the browser asks first. Staged changes are not kept
  across a reload (open question 4).
- Audit needs nothing new. Each endpoint already writes its own audit entry through `IAuditLogger`.

### Phase 2: tenants and keys

- One page at `#/tenants` with the tenant list on the left and the tenant on the right: summary
  (shared limit and where it comes from, current use, month to date, refusals), keys table, the
  tenant's model list, and limits naming the tenant or its keys.
- **Key drawer** replaces the separate key pages and drawers. It brings together the metadata edit,
  `KeyModelAccessDrawer`, `KeyRotateDrawer`, provider switches, revoke, archive, restore and
  permanent delete of a never-used key. Every edit stages a change.
- **Access grid** becomes a view toggle on the same page, with the same cells, filters and hash
  parameters. A cell opens the key drawer at the check that refused.
- `#/keys` and `#/access` redirect here. The operator still sees every tenant's keys (one
  `GET /admin/api/keys` per tenant with `X-33pol-Tenant`, as now). A tenant admin key sees only its
  own tenant and no tenant list.
- Stores reused: `tenants`, `keys`, `keyGrants`, `tenantGrants`, `keyRotation`, `accessMatrix`,
  `tenantLimits`.

**Feature map, rows moved in phase 2** (from the canvas board; the old pages are deleted):

| Today | New home | Done |
|---|---|---|
| Tenants, tenant detail | Tenants and keys (`pages/tenants/TenantsKeysPage.tsx`, `TenantPanel.tsx`) | [x] list with search and traffic badge; summary (shared limit and source, current use bar, month to date, refusals); keys table; model list (`TenantModelAccess`); limits (rules table, rule drawer, add a limit, own tenant rule); new tenant; edit tenant; move keys |
| API keys | Tenants and keys › key drawer (`pages/tenants/KeyDrawer.tsx`) | [x] create (New key); edit details (staged); model access and provider switches with caps (staged, `components/KeyAccessEditor.tsx`); check a model; rotate (`components/KeyRotatePanel.tsx`, operator only); revoke and bulk revoke; archive and restore; delete a never-used key; view usage; limit this key. [x] Recent requests from Loki (phase 5) |
| Access grid | Tenants and keys › Access grid (`pages/tenants/AccessGridView.tsx`) | [x] same P / T / K / S cells, legend, summary rows, filters in the hash; a cell opens the key drawer at the check that refused |
| `#/keys`, `#/keys?tenant=`, `#/access?…` | redirects (`app/hashRedirect.ts`) | [x] filters kept |

Edits in the key drawer stage into the change tray (`stores/keyDrawer.ts`). Still saved on the spot,
as before: tenant edit, the tenant's model list and its provider switches, archive and restore,
rotation (it returns a secret), and the destructive revoke and delete behind their confirmations.

### Phase 3: models and GPUs

- One page with three tabs: **Models** (self-hosted and paid in one table: kind, where it runs,
  health, price, tenants allowed, today's requests), **Paid providers** (the Providers page as one
  card per provider: balance, cap, spend, standby, rates; the provider detail page becomes a drawer)
  and **GPUs** (phase 4; until then a link to 40sotun).
- **Model drawer**: backends with stop, start and test (from `RoutingPage` and the backends table),
  price, who can call it (computed from the access matrix), add and edit (from `ModelDrawer.tsx`).
- `#/routing`, `#/models`, `#/backends`, `#/providers` and `#/providers/:id` redirect here.
- Stores reused: `routing`, `routingModels`, `providers`, `modelOptions`, `accessMatrix`.

### Phase 4: 40sotun inside the console

The hub already has what the console needs to read, at `/admin/40sotun/api/*`, served by the same
edge:

| Console needs | Hub route |
|---|---|
| Sign in with the console's key | `POST /api/session` with `{ key }` and header `x-sotun40-request: 1` (cookie `sotun40_session`, path `/admin/40sotun`, `SameSite=Strict`) |
| GPUs per host: load, memory, temperature | `GET /api/nodes`, `GET /api/nodes/{id}/history` |
| What each model server is and whether it answers | `GET /api/serving` |
| What should run | `GET /api/inventory` |
| Open changes (merge requests) | `GET /api/changes` |
| Store, downloads, activity | `GET /api/store`, `/api/downloads`, `/api/audit` |

- `stores/sotun40.ts` grows from "sign out" into a client. It signs in once per console key with the
  key it already holds (the console already signs the hub out when the key changes), then polls
  `nodes` and `serving` every 15 s while the GPUs tab or Home is visible.
- **Drift** is computed in the console by joining three lists: 40sotun's inventory, 40sotun's
  serving list, and the gateway's backends (`GET /admin/api/backends`). For example: "inventory
  wants 2 servers of gemma-3-27b, 1 answers, the gateway routes to 2".
- **Writes stay in 40sotun.** Moving a model to another GPU still opens a merge request on the
  inventory. The console's buttons ("Model store", "Downloads", "Open the fix as a merge request")
  open the matching 40sotun page in a new tab. Bookings and research sandboxes stay 40sotun's only.
- If the hub is not deployed (`/admin/40sotun/healthz` is not 200), the tab and the Home strip are
  hidden, as the link is today.
- To check before starting: whether the gateway's CSP `connect-src 'self'` covers
  `/admin/40sotun/api/*` (same origin, so it should), and whether the hub's sign-in throttle counts a
  silent console sign-in.

### Phase 5: logs and errors, with Loki

- One page with one search box and three sources: **Everything**, **Errors, grouped** (today's
  Errors tab, unchanged API), **History (Loki)**. The in-memory tail (today's Logs tab) is part of
  Everything.
- **Request trace**: a pasted request ID returns the error occurrence (`GET /admin/api/errors?requestId=`)
  and every Loki line with that ID, laid out as steps: key, access, limit, route, upstream, end.
  The steps are parsed from the `inference_request` line fields documented in
  `observability.md` ("One line per request").
- Key, tenant and model drawers get a "Recent requests" block that runs the same Loki query narrowed
  to that key, tenant or model.
- **Backend: Loki read route.** Loki has no published port and no auth of its own, so the gateway
  forwards to it the way it forwards to Grafana:
  - `GET /admin/api/logs/history?from=&to=&service=&level=&search=&tenant=&key=&model=&requestId=&limit=`,
    Operator only. The gateway builds the LogQL itself:
    `{service="…", level=~"…"} |= "inference_request" |= "tenant=\"…\""`. Searches use the
    `service`, `container` and `level` labels plus text filters; no new labels. It returns lines,
    the LogQL it ran (for "Copy LogQL") and a Grafana Explore deep link.
  - The console never sends raw LogQL in the first version. The limit is at most 1,000 lines, the
    range at most `MONITORING_RETENTION`, and there is a timeout.
  - Config `Gateway:Panels:LokiUrl` (compose `GATEWAY_PANELS_LOKI_URL`, default `http://loki:3100`).
    Unset means the History source is hidden. Reuse `PanelUpstreamClient` from
    `src/33pol.App/Panels/PanelForwarding.cs`.
  - Tests: endpoint tests with a stub Loki for the query built, the limits and the role check.
- **To check before starting:** whether Loki runs on gpu1 at all. The compose file has it only under
  the `observability`/`full` profiles. If it doesn't, phase 5 ships without History, and turning on
  the profile on gpu1 becomes a separate deploy step.

### Phase 6: home

- Attention list from `domain/attention.ts` (already tested), each item with one primary action
  that opens the right drawer or stages the right change.
- Vitals, sparklines, live tail, pause, pin and wallboard mode stay. They come from today's
  `OverviewPage` and the `realtime` SSE and poll code, unchanged.
- "Why was a request refused?" calls `GET /admin/api/access/check?keyId=&model=` (exists) and
  explains each check in words, with a button to where it is changed.
- GPU strip from phase 4, when the hub is there.
- The slow Overview cards (FinOps, policy, control plane, tenants) move to the page that owns each
  subject. Home links to them from the attention list.

### Phase 7: search (Ctrl K)

- Client-side index built from the stores already loaded: tenants, keys (label, prefix, assignee),
  models, providers, GPUs, settings, and a fixed list of actions.
- Text shaped like a request ID searches logs (phase 5). Results open the drawer, not just the page.
- Ctrl K and `/` open it; Esc closes it. A focus trap from `primitives/focusTrap.ts`.

### Phase 8: usage, settings and clean-up

- Usage and cost and Settings get the new layout (same stores and endpoints). Settings gains a health
  line per connected tool (Loki, Grafana, Prometheus, 40sotun).
- Delete the old page components and the CSS no page uses any more.
- Rewrite `docs/admin-ui.md` (information architecture, hashes, what a tenant admin key sees), and
  add a CHANGELOG entry per phase.

**Clean-up (done 2026-11-16).**

- *The Overview cards* went to the page that owns each subject (`components/overview/OverviewCards.tsx`;
  `stores/overviewSections.ts` now reads only the sections a mounted page shows, same endpoints and
  30 s beat): FinOps and top consumers → Usage and cost; policy pressure → Logs and errors (Errors,
  grouped, as "Refusals before routing"); rate-limit activity and monthly quotas → Rate limits;
  expiring and idle keys → Tenants and keys; control plane and recent activity → Settings.
  **Kept on Home** (under More), against the phase 6 note: backends and health, errors by model and
  traffic by model. They read the live summary, which is pushed only while Home is open, and the
  traffic table follows Home's window picker; moving them would have meant a slower, stale copy.
  The wallboard keeps policy pressure and the rate-limits headline.
- *Deleted*: 512 dead CSS selectors (old Tenants, Keys, Routing, Providers and Overview pages, the old
  rate-limit strip, calendar bands, history and help layouts), the one-to-one colour aliases in
  app.css, and unused exports (attentionRows, useHealthPolling, reloadTenant, clearRequests,
  clearSummary, asModelRow, DEFAULT_KEY_EDIT, EMPTY_CATALOG_FILTER, 17 icons, the settings and
  routing stores' sub-tab signals). Every module under `src` was already reachable: the phases had
  deleted their old pages.
- *Consistency*: no literal colour left outside tokens.css; `.tag` spans in pages became `Chip`;
  Home's window picker and the rate-limit activity toggles became `Segmented`.
- *Feature-map gaps fixed*: Ctrl K's request-ID result now opens the request trace
  (`?trace=`, it pointed at an address the new page ignored); Ctrl K's Settings entries open the
  right card (`/settings?sub=`); Copy ID and Copy URL, which the Routing rows had, are in the model
  drawer.
- *Left as they are*: writes that still save at once (tenant edit, the tenant's model list and
  provider switches, the provider drawer's tenant access, caps, key and alerts, add and remove a
  model, archive and restore, config reload) and the rate-limit page's own `rl-switch` and checkbox
  toggles (not the `Switch` primitive); domain helpers that still return `tag …` class strings
  (circuit state, rate-limit diff kinds), styled by app.css.

## 4. What is not in this plan

- No change to the admin API's shape, apart from the one Loki read route.
- No new writes into 40sotun from the console.
- No server-side staging or drafts. The tray lives in the browser.
- No Grafana dashboard changes, except tenant and model variables if the deep links need them.

## 5. Open questions

1. Should a tenant admin key get a Home scoped to its tenant, instead of landing on Usage?
2. Is a Loki read route on the gateway acceptable, or should history stay a link to Grafana
   Explore? (The plan assumes the route.)
3. Should the console sign into 40sotun silently with its key, or should the operator click
   "Connect 40sotun" once per session?
4. Should staged changes survive a page reload?
5. Keep wallboard mode on Home, or replace it with a Grafana dashboard on the TV?
