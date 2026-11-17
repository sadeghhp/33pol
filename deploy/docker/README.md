# Docker Compose — local 33pol stack

Runs the **gateway** by default, with an embedded SQLite database persisted on the `gateway-data` volume (no external database service). Optional Compose profile **`full`** adds Prometheus, Alertmanager, Grafana, and a WireMock mock upstream.

## Compose profiles

| Profile | `COMPOSE_PROFILES` | Services |
|---------|----------------------|----------|
| **gpu-gateway** (default) | empty / unset | `gateway` (embedded SQLite) |
| **gpu-observability** | `observability` | above + `prometheus`, `alertmanager`, `grafana`, `loki`, `alloy` |
| **full-stack** (local demo) | `full` | above + `mock-upstream` |
| **tracing** (add-on) | `observability,tracing` | `tempo`, for [request traces](#request-traces) |
| **probe** (add-on) | `observability,probe` | `probe`, the [synthetic probe](#synthetic-probe) |

Set in `.env` (see `.env.example`). Use `observability` on GPU servers that need metrics dashboards without WireMock. Use `full` only for local demo stacks with a mock upstream.

Interactive install: [../../scripts/install-33pol.sh](../../scripts/install-33pol.sh) and [docs/deploy-remote-gpu.md](../../docs/deploy-remote-gpu.md).

## Prerequisites

- Docker Engine 24+ with Compose v2 (`docker compose`)
- No local .NET SDK required (gateway image is built by Compose)

## Gateway image rebuild time

The gateway `Dockerfile` restores NuGet packages in a layer that copies only `*.csproj` files, then copies full `src/` and publishes. That means:

- **First build** (or after `Directory.Packages.props` / project file changes): expect ~1–3 minutes for `dotnet restore` inside the image.
- **Code-only edits** (`.cs`, `wwwroot`, etc.): restore should show **CACHED**; only `publish` runs (~30–90s).
- **Interrupted builds** (`Ctrl+C` before publish finishes) discard progress — the next `--build` pays restore again. Let one full `docker compose build gateway` complete.

NuGet downloads are cached across builds via BuildKit (`--mount=type=cache` on `/root/.nuget/packages`). Do not use `docker compose build --no-cache` for routine dev unless you are debugging the image itself.

## Quick start (recommended — repo root)

From the repository root:

```bash
cp .env.example .env   # includes COMPOSE_PROFILES=full
docker compose up -d --build
bash perf/ci/verify-compose-health.sh
```

For **gpu-gateway only**, omit `COMPOSE_PROFILES` in `.env` (or leave it empty), then use `bash perf/ci/verify-compose-health-gpu.sh`.

| Service        | URL / port (defaults)        |
|----------------|------------------------------|
| Gateway        | http://localhost:8080        |
| Admin UI       | http://localhost:8080/admin (key from `GATEWAY_ADMIN_API_KEY`) |
| Mock upstream  | http://localhost:18080       |
| Prometheus     | http://localhost:9090        |
| Alertmanager   | http://localhost:9093        |
| Grafana        | http://localhost:3000 (admin / admin) — folder **33pol**: [33pol Gateway](http://localhost:3000/d/33pol-gateway/33pol-gateway), [Traffic & tokens](http://localhost:3000/d/33pol-gateway-traffic/33pol-gateway-traffic), [Models](http://localhost:3000/d/33pol-models/33pol-models), [Platform](http://localhost:3000/d/33pol-platform/33pol-platform), [Cost, tenants & keys](http://localhost:3000/d/33pol-finops/33pol-finops) — see [observability.md](../../docs/observability.md) |
| Database       | embedded SQLite at `/data/gateway.db` on the `gateway-data` volume |

All published ports bind to **127.0.0.1** by default (`GATEWAY_BIND`, `MOCK_UPSTREAM_BIND`, `PROMETHEUS_BIND`, `ALERTMANAGER_BIND`, `GRAFANA_BIND`); Prometheus, Alertmanager and WireMock have no authentication, so set the `*_BIND` variables to `0.0.0.0` only deliberately. Prometheus scrapes `/metrics` with the Bearer token from `GATEWAY_METRICS_SCRAPE_TOKEN` (compose secret → `authorization.credentials_file`); the dev stack also sets `GATEWAY_METRICS_ALLOW_ANONYMOUS=true` so `curl :8080/metrics` works — set it to `false` (and a strong token) for any non-loopback deploy.

### Alert delivery

Prometheus evaluates the rules in `../prometheus/alerts/` and hands what fires to Alertmanager, which notifies. Out of the box every alert goes to one receiver, `gateway-owner`, and that receiver has no address until you give it one:

```bash
printf '%s' 'https://hooks.example.com/services/...' > config/alertmanager-receivers/gateway-owner.url
```

The file is read on each notification, so it needs no restart. Without it, Alertmanager logs a failed notification for every alert and nobody is told. Prove the path end to end before relying on it:

```bash
docker compose exec alertmanager amtool alert add DeliveryTest severity=warning \
  --annotation=summary='Test alert, ignore' --alertmanager.url=http://localhost:9093
```

It should arrive at the webhook within about 30 seconds (`group_wait`).

For a route per team, or a receiver that is not a webhook (email, Slack), copy `config/alertmanager.teams.yml.example` to `config/alertmanager.local.yml`, edit it, set `ALERTMANAGER_CONFIG=./config/alertmanager.local.yml` in `.env` and recreate the `alertmanager` service.

A critical alert is sent after 10 seconds and repeated hourly while it fires; a warning is repeated every 12 hours; an info alert is sent once and has no "resolved". The `inhibit_rules` in the config hold back an alert that a firing one already explains: everything read from the gateway while `GatewayDown` fires, the per-model alerts while `GatewayNoHealthyBackends` fires, the slow burn of a model whose fast burn is firing.

#### Telegram

Copy `config/alertmanager.telegram.yml.example` to `config/alertmanager.local.yml`, set `chat_id` (both receivers), put the bot's token in `config/alertmanager-receivers/telegram.token`, and set in `.env`:

```bash
ALERTMANAGER_CONFIG=./config/alertmanager.local.yml
ALERTMANAGER_TZ=Asia/Tehran
```

The messages are laid out by `config/alertmanager-templates/33pol.tmpl`:

```text
🟡 WARNING · GatewayTimeToFirstTokenHigh
Time to first token for Qwen3.8-27B is well above its weekly baseline

The p95 time to first token for Qwen3.8-27B has been 9.675s for 15 minutes,
more than 50% above its p95 over the last 7 days (5.9s).
🏷 model=Qwen3.8-27B
🕐 since Oct 11 12:15

📈 Graph · 📕 Runbook
```

```text
✅ RESOLVED · GatewayTimeToFirstTokenHigh · was warning
Time to first token for Qwen3.8-27B is well above its weekly baseline

🏷 model=Qwen3.8-27B
🕐 Oct 11 12:15 → 12:24 · lasted 9m

📈 Graph · 📕 Runbook
```

A critical alert opens with 🔴 and an info alert with 🔵, which arrives without a sound. **Graph** opens the rule's expression in Prometheus, so `PROMETHEUS_EXTERNAL_URL` has to be an address the reader can reach. **Runbook** opens the rule's `runbook` annotation under the address defined as `33pol.runbook_base` at the top of the template; change it there for another repository host. Render the template against a sample group without sending anything:

```bash
docker compose exec alertmanager amtool template render \
  --template.glob='/etc/alertmanager/templates/*.tmpl' --template.type=html \
  --template.data=/etc/alertmanager/templates/tests/group.json \
  --template.text='{{ template "33pol.telegram.message" . }}'
```

### Logs, retention and housekeeping

With the observability profile, `alloy` reads the output of every container in this project from Docker and sends it to `loki`. Search it in Grafana on the **33pol Logs** dashboard (`/admin/grafana/d/33pol-logs` through the gateway): pick a service and level, and type text or a request id in **Search**. See [observability.md](../../docs/observability.md#logs).

Nothing here needs a cleanup job. Each store deletes its own old data:

| Data | Kept | Set by |
|------|------|--------|
| Metrics (`prometheus-data`) | 60 days | `MONITORING_RETENTION`; optional size limit `PROMETHEUS_RETENTION_SIZE` |
| Logs (`loki-data`) | 60 days | `MONITORING_RETENTION` (whole days) |
| Container output on the host (`docker logs`) | 5 files of 50 MB per container | `CONTAINER_LOG_MAX_SIZE` |
| Failures in the admin **Errors** tab (`gateway.db`) | 14 days, 100,000 rows | `Gateway:ErrorTracking` |

After changing a value in `.env`, recreate the services (`docker compose up -d`). Prometheus removes data in two-hour blocks, and Loki removes it about two hours after it passes the limit, so the disk shrinks a few hours after a change, not at once.

`alloy` mounts the Docker socket to find and read the containers. That is the Docker API, so treat the container as having the same access as a user in the `docker` group. It publishes no port. Loki publishes none either and is reached only through Grafana.

Dashboards and Grafana users are in `grafana-data`, which stays small and is not pruned. The dashboards in the **33pol** folder are files in `../grafana/dashboards/`, so they survive losing that volume.

### Request traces

Traces are off by default. To keep them on this host, add the `tracing` profile and point the gateway at Tempo in `.env`:

```bash
COMPOSE_PROFILES=observability,tracing
GATEWAY_TRACING_OTLP_ENDPOINT=http://tempo:4318
```

Recreate the gateway and start Tempo (`docker compose up -d`). In Grafana open **Explore**, pick the **Tempo** datasource and search for service `33pol-gateway`. Traces are kept for `TRACE_RETENTION` (7 days) on the `tempo-data` volume. `GATEWAY_TRACING_SAMPLE_RATIO` (default 1) lowers the share of requests traced. On a host without a route to Docker Hub set `TEMPO_IMAGE` to the image on your mirror. What a trace contains is in [observability.md](../../docs/observability.md#traces).

### Synthetic probe

The probe sends each model one real request a minute through the edge, a chat request with a `strict: true` tool included, and Prometheus alerts when a model stops answering it. It needs a key of its own:

1. In the admin console issue an inference key labelled `probe`, granted every model.
2. In `.env`: `COMPOSE_PROFILES=observability,probe` and `PROBE_API_KEY=<the key>`. On a host without a route to Docker Hub also set `PROBE_IMAGE` to a Python 3 image on your mirror.
3. `cp config/prometheus-targets/probe.yml.example config/prometheus-targets/probe.yml`, then `docker compose up -d`.

`docker compose logs probe` prints a line for every failed request. The probe guesses whether a model is chat, embeddings, rerank or OCR from its id; correct a wrong guess with `PROBE_MODEL_KINDS=model-a=rerank,model-b=embeddings`. An OCR model (`ocr` in the id, or `model=ocr`) is sent a 64 by 64 image to read and no tools. Each chat or OCR request asks for at most 32 tokens, so the cost is small, but it is one request per model per minute against the probe key's tenant.

A probe on the gateway's own host cannot tell you the host is unreachable. For that, run a second copy on another machine against the public address. It needs only Python 3:

```bash
PROBE_API_KEY=<the key> python3 gateway-probe.py --gateway https://gateway.example.com \
  --origin offhost --failure-webhook https://hooks.example.com/services/...
```

It posts to the webhook when every probe has failed for 3 rounds in a row, and again when one works. If this Prometheus can reach that machine, add its `host:9115` to `probe.yml` as well. Alerts and their meaning: [observability.md](../../docs/observability.md#synthetic-probe).

<a id="request-lines-to-splunk"></a>
### Request lines to Splunk

The gateway writes one `inference_request` line per request ([observability.md](../../docs/observability.md#one-line-per-request)). Loki keeps them with everything else. To also send them to Splunk over the HTTP Event Collector:

```bash
cp ../alloy/splunk.alloy.example ../alloy/splunk.alloy     # not committed
# in .env:
SPLUNK_HEC_URL=https://splunk.example.com:8088/services/collector
SPLUNK_HEC_TOKEN=<token>
SPLUNK_INDEX=<index>
docker compose up -d --force-recreate alloy
```

Only the `inference_request` lines are sent, with sourcetype `33pol:inference_request`. The fields are `name=value` pairs, which Splunk extracts at search time.

### Model-server metrics

The gateway reports what it forwarded; only the model servers report how full they are. To scrape them, copy `config/prometheus-targets/vllm.yml.example` to `vllm.yml` and list each server with the `model` id the gateway routes to it. Prometheus reads the file within a minute. `GatewayBackendScrapeDown` fires for a listed server that stops answering.

Test the mock:

```bash
curl -s http://localhost:18080/v1/models
curl -s -X POST http://localhost:18080/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d "{\"model\":\"mock-gpt\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"
```

Test the gateway (via registry → mock):

```bash
curl -s http://localhost:8080/health/live
curl -s http://localhost:8080/v1/models -H "Authorization: Bearer <api-key>"
```

`models.json` is **local operator config** (gitignored). Copy the committed template before first run:

```bash
cp deploy/docker/config/models.json.example deploy/docker/config/models.json
```

The default points at `http://mock-upstream:8080` (full-stack profile). Edit on the host for your upstreams — **do not commit** internal URLs or production topology.

`host.docker.internal` is configured so backends running on the host machine are reachable from the gateway container.

The whole `deploy/docker/config/` directory is mounted at `/app/config` (including `models.json`) so the Admin UI (**Models** tab) can persist registry changes. A single-file bind mount cannot be atomically replaced on Docker Desktop (EBUSY).

## First boot (fresh database)

33pol deploys **greenfield**: it starts from an empty SQLite database and there is no import
from any prior datastore. EF migrations create the schema only — they never carry data across.
On the first boot of an empty `gateway.db`, `GatewayDbBootstrap` seeds the intended starting
state, **once** (skipped forever after, so this is not a re-sync):

- **Model routes** ← `models.json` (if present at `Gateway:ModelsConfigPath`).
- **CORS origins, rate limits, quota scalars** ← `appsettings`.
- **One admin API key** ← `GATEWAY_ADMIN_API_KEY`, plus the default tenant.

There are **no pre-existing inference keys, tenants, model grants, or usage history** — you
issue inference keys through the Admin UI / `POST /admin/api/keys` after first boot. If you are
ever migrating from an external datastore instead of starting fresh, that is a separate one-off
import (not provided here); a plain redeploy never imports data.

## Versioned deploy & instant rollback

For managed deployments, use **[`33pol-deploy.sh`](33pol-deploy.sh)** instead of raw `docker compose up --build`. It builds an immutable, version-tagged gateway image (`33pol-gateway:<git-sha>-<utc>`), snapshots the database before every rollout, and replaces the gateway container **without closing the port** (next section). A release that does not become ready is discarded while the running one keeps serving. Rolling back to a prior version works the same way — no rebuild.

```bash
cd deploy/docker
./33pol-deploy.sh deploy                 # build tagged image → snapshot DB → roll out → verify
./33pol-deploy.sh status                 # current/previous version, health, edge slots
./33pol-deploy.sh rollback               # switch to the previous version, same no-downtime swap
./33pol-deploy.sh versions               # list built image versions
./33pol-deploy.sh history                # deploy/rollback audit log
./33pol-deploy.sh backup                 # database snapshot on demand
./33pol-deploy.sh restore <file>         # restore a database snapshot
./33pol-deploy.sh help                   # all commands and flags
```

Key flags: `--version <v>` (explicit tag, e.g. a release semver), `--image <ref>` (deploy an image CI built, see below), `--profiles observability|full`, `--to <v>` (rollback target), `--restore-db <file>` (restore DB during rollback), `--no-backup`, `--cold-backup`, `--recreate`, `--drain-timeout <sec>`, `--timeout <sec>`, `--yes`, `--dry-run`.

### Zero-downtime deploys

Callers reach the gateway through the **`edge`** service, an HAProxy container that owns the published port (`GATEWAY_BIND`/`GATEWAY_PORT`). The gateway container publishes no port of its own. That lets `deploy` and `rollback` run two gateway containers for a short time:

1. The database snapshot is taken online (`VACUUM INTO`); the gateway is not stopped for it.
2. The new container starts beside the running one. The edge holds it out of rotation.
3. The script waits for the new container's `/health/ready` (`--timeout`, default 120 s). If it never comes, the new container is removed and the deploy fails with the old one still serving.
4. The edge starts sending requests to the new container and stops sending new ones to the old.
5. The old container finishes the requests it has open (`--drain-timeout`, default 300 s), then it is stopped and removed.

The port stays open throughout and no request is cut. The edge finds gateway containers by the compose service name, so it needs no edit per release and picks the gateway up again after a host reboot. `status` shows what the edge has in its two slots.

What to know:

- **First deploy on a host installed before the edge existed.** The old container holds the port, and the edge cannot bind it until that container stops. The script makes the new container ready first, so the port is closed only for the moment between the two (about a second in testing; up to the 45 s stop grace if the old container has long requests open). Pick a quiet moment for that one deploy. Every later deploy is seamless.
- **Schema changes.** Both containers use the one SQLite file while they overlap, and the new one applies its migrations on startup. Keep migrations additive (new nullable columns, new tables) so the running release still works against the migrated schema. For a release that drops or renames something the running release reads, deploy with `--recreate`: the old container stops first, and the edge answers `503` with `Retry-After` in the gateway's JSON error shape until the new one is up.
- **Counters during the overlap.** Rate-limit buckets and the usage tracker are in memory per container, so the new container starts with empty ones, as after any restart. The monthly quota counters and dashboard stats are restored by the new container when it starts; what the old container serves after that moment (about a minute, plus the drain) is missing from them.
- **A console tab left open** holds a live-feed request on the old container, so the drain waits its full timeout before stopping it. Lower `--drain-timeout` if that is common.
- **Forwarded headers.** The gateway now sees the edge as its peer. The edge passes an existing `X-Forwarded-For` through unchanged and adds one only when there is none. If `Gateway__ForwardedHeaders__Enabled=true` is set, add the compose network to `Gateway__ForwardedHeaders__KnownNetworks`.
- **Hosts without a route to Docker Hub** set `EDGE_IMAGE` in `.env` to the same image on a mirror.
- **Changing `deploy/haproxy/haproxy.cfg`.** The next deploy checks the file and reloads the edge in place (HAProxy keeps the socket and open requests). A change to the edge's compose definition (image, port) recreates it, which closes the port for a second or two; the script warns before it does.

**Rollback and the database:** the app image rolls back without downtime, but EF Core migrations auto-apply on startup and are **not** auto-reverted. The pre-deploy snapshot is your schema rollback — for a release that changed the schema, roll back with `./33pol-deploy.sh rollback --to <prev> --restore-db <pre-deploy-snapshot>`. Keeping migrations backward-compatible (add nullable columns; avoid drop/rename in the same release the code needs) lets an image-only rollback always be safe.

Runtime state (versions, snapshots, the generated image-pin override) lives in the gitignored `deploy/docker/.deploy/` directory.

### Deploying an image CI built

`deploy` builds from the checkout unless it is given an image. With `--image` it pulls that image, names it `33pol-gateway:<version>` locally (the version is the image's tag unless `--version` says otherwise) and carries on as usual, so snapshot, health gate, rollback, `versions` and `prune` behave the same for both kinds:

```bash
docker login <registry>          # once per host
./33pol-deploy.sh deploy --image <registry>/trading-system/33pol/prod:2.1.0 --yes
```

The checkout still supplies the compose file, alert rules and dashboards, so move it to the release's commit before deploying its image.

On the internal GitLab remote this is the `deploy_gateway_gpu1` job ([.deploy.yml](../../.gitlab-ci-files/.deploy.yml)): a manual job on every `main` pipeline that runs on a runner registered on the host itself (tag `gpu1-shell-33pol`). It moves the checkout named by the `GPU1_DEPLOY_DIR` CI variable (default `/opt/33pol`) to the pipeline's commit and runs the command above with that pipeline's image. Once it succeeds, the `release` job tags the commit `v<version>`. The runner's user needs to be in the `docker` group and to own that checkout, and the job refuses to run while a tracked file there has been edited on the host.

To deploy only the admin console, play **`deploy_ui_gpu1`** after `build_ui` passes. It needs neither `build_prod` nor a gateway deployment: the versioned `33pol/ui:<version>` image runs in its own `33pol-ui` Compose project on the existing gateway network. The gateway container, database, rate-limit buckets and deployment version state stay untouched. Both deploy jobs share the `gpu1` lock. UI-only deploys do not create a gateway release tag.

The first UI deploy also adds the console's static routes to the installed HAProxy config, validates it, and reloads the edge without replacing the gateway. APIs, Grafana, Prometheus and 40sotun retain their existing routing. No preparatory gateway deploy is needed. If no UI container is healthy, the edge serves the gateway's bundled console. A failed UI deploy restores the previous image and edge config; replaying an older `deploy_ui_gpu1` job rolls the UI back independently. Once a UI is deployed, later gateway deploys keep serving that UI version; deploy both jobs when a change needs matching UI and API versions.

The initial UI setup changes only `deploy/haproxy/haproxy.cfg` in the host checkout. Before a later gateway deploy, that job accepts this generated routing only when it exactly matches the pipeline's tracked config; other host edits are still refused.

### OpenRouter (cloud)

**Recommended (no provider key in `.env`):**

1. Open http://localhost:8080/admin → sign in with `GATEWAY_ADMIN_API_KEY`.
2. **Routing → Add model** — model name (e.g. `anthropic/claude-3.5-sonnet`), URL `https://openrouter.ai/api`, paste your OpenRouter API key.
3. **API keys → Create** an inference key for clients.

The gateway writes `config/upstream-secrets.enc` on the mounted `config/` volume (writable). Restart preserves secrets. **`upstream-secrets.enc` is gitignored** — copy from `upstream-secrets.enc.example` on first run; Admin UI creates encrypted entries at runtime. **Never commit** this file (historical ciphertext + default dev pepper = weak protection).

**Optional GitOps:** set provider keys in `.env` (see `.env.example` for `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `TOGETHER_API_KEY`, `GROQ_API_KEY`, `DEEPSEEK_API_KEY`, `MISTRAL_API_KEY`, `FIREWORKS_API_KEY`, `DASHSCOPE_API_KEY`) and reference the matching `upstreamAuth.envVar` in `models.json` instead of the admin API key field. Provider discovery HTTP API is still available for automation (not exposed in the UI).

See [docs/integrations.md](../../docs/integrations.md#openrouter).

### LM Studio (host LLM)

Full walkthrough (LM Studio setup, admin UI, inference keys, curl + Python, troubleshooting):

**[docs/lm-studio-with-33pol.md](../../docs/lm-studio-with-33pol.md)**

**Operator console:** Disabled in the gateway container (`Gateway:OperatorConsole:Enabled=false`). Use HTTP `/admin` and Grafana. For a TTY-only local experiment, see [docs/operator-console.md](../../docs/operator-console.md).

## Alternate path (this directory)

Equivalent stack when you prefer to run Compose from `deploy/docker/`:

```bash
cd deploy/docker
cp .env.example .env
cp config/models.json.example config/models.json
cp config/upstream-secrets.enc.example config/upstream-secrets.enc
docker compose up -d --build
```

## Layout

| Path | Purpose |
|------|---------|
| `docker-compose.yml` | Service definitions (also included from repo root) |
| `config/upstream-secrets.enc.example` | Empty encrypted store template (copy locally; gitignored at runtime) |
| `config/models.json.example` | Registry template (copy to `models.json` locally) |
| `config/models.json` | Operator registry (gitignored; volume-mounted into gateway) |
| `config/prometheus.yml` | Scrape config (gateway job, model-server job) and the Alertmanager address |
| `config/prometheus-targets/` | Model servers to scrape: copy `vllm.yml.example` to `vllm.yml` (gitignored) |
| `config/alertmanager.yml` | Where alerts go: every alert to `gateway-owner` |
| `config/alertmanager.teams.yml.example` | A route per team; copy, edit, and set `ALERTMANAGER_CONFIG` |
| `config/alertmanager.telegram.yml.example` | Alerts to a Telegram chat; copy, edit, and set `ALERTMANAGER_CONFIG` |
| `config/alertmanager-templates/` | The Telegram message layout, and a sample group to render it with |
| `config/alertmanager-receivers/` | One `<receiver>.url` file per webhook receiver, and `telegram.token` (gitignored) |
| `wiremock/` | Mock upstream mappings |
| `../grafana/` | Provisioning + dashboard JSON (Phase 4+) |
| `../loki/config.yml` | Log store: single process on the `loki-data` volume, retention |
| `../alloy/config.alloy` | Log shipper: which containers are read and how lines are labelled |
| `../prometheus/alerts/` | Alert rules for `promtool` / Prometheus |
| `../../docker-compose.yml` | Root entry point (`include` of this file) |

## Browser applications (CORS)

| `ASPNETCORE_ENVIRONMENT` | Configuration |
|--------------------------|---------------|
| **Development** (default in `.env.example`) | Any browser origin allowed; no origin list needed. |
| **Production** | Allowlist exact SPA origins (no path, no trailing slash). `localhost` ≠ `127.0.0.1`. |

**Preferred:** Admin UI **Settings → CORS**, or `GET`/`PUT` `/admin/api/cors` (writes `Gateway:Cors:AllowedOrigins` in appsettings and hot-reloads).

**`.env` (Docker):** Add origins directly in repo-root `.env` — any number, no Compose mapping:

```bash
ASPNETCORE_ENVIRONMENT=Production
GATEWAY_CORS_ALLOWED_ORIGIN_0=https://sadeghhp.github.io
GATEWAY_CORS_ALLOWED_ORIGIN_1=http://localhost:5173
GATEWAY_CORS_ALLOWED_ORIGIN_2=http://localhost
# or: GATEWAY_CORS_ALLOWED_ORIGINS=https://sadeghhp.github.io,http://localhost:5173
docker compose up -d --force-recreate gateway
```

The gateway loads `.env` via `env_file` and reads `GATEWAY_CORS_ALLOWED_ORIGIN_*` / `GATEWAY_CORS_ALLOWED_ORIGINS` at startup.

Verify after changing config / restarting the gateway:

```bash
docker compose up -d gateway
curl -i -X OPTIONS "http://localhost:${GATEWAY_PORT:-8080}/v1/chat/completions" \
  -H "Origin: https://sadeghhp.github.io" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: authorization,content-type"
```

Production with a configured origin should return `Access-Control-Allow-Origin`. See [docs/security.md](../../docs/security.md) and [docs/runbooks/cors-admin.md](../../docs/runbooks/cors-admin.md).

## Stop and reset

```bash
docker compose down
docker compose down -v   # also removes volumes
```

Run from repo root or `deploy/docker/` depending on where you started the stack.
