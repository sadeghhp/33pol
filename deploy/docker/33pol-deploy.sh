#!/usr/bin/env bash
# =============================================================================
# 33pol-deploy.sh — versioned Docker Compose deploy & instant rollback for 33pol
#
# Builds an immutable, version-tagged gateway image, snapshots the database
# before every deploy, and replaces the running gateway container with no
# downtime: the new container starts beside the old one, takes traffic at the
# edge once it is ready, and the old one is removed after its open requests
# finish. A release that does not become ready is discarded and the running
# one never stops serving. Rollback to a previously deployed version works
# the same way.
#
#   ./33pol-deploy.sh deploy                 # build + snapshot + roll out + verify
#   ./33pol-deploy.sh deploy --image <ref>   # same, with an image CI already built
#   ./33pol-deploy.sh deploy --recreate      # stop the old container first (downtime)
#   ./33pol-deploy.sh rollback              # instant swap to previous version
#   ./33pol-deploy.sh rollback --to <ver>    # swap to a specific version
#   ./33pol-deploy.sh status                 # current/previous version + health
#   ./33pol-deploy.sh versions               # locally built image versions
#   ./33pol-deploy.sh history                # deploy/rollback audit log
#   ./33pol-deploy.sh backup                 # database snapshot now
#   ./33pol-deploy.sh restore <file>         # restore database from snapshot
#   ./33pol-deploy.sh list-backups
#   ./33pol-deploy.sh logs [service]
#   ./33pol-deploy.sh prune [--keep N]       # trim old images + backups
#
# Run  ./33pol-deploy.sh help  for the full flag list.
# =============================================================================
set -Eeuo pipefail

# --- Locations --------------------------------------------------------------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
COMPOSE_FILE="${SCRIPT_DIR}/docker-compose.yml"
ENV_FILE="${SCRIPT_DIR}/.env"
STATE_DIR="${SCRIPT_DIR}/.deploy"
OVERRIDE_FILE="${STATE_DIR}/compose.image.yml"
STATE_FILE="${STATE_DIR}/state.env"
HISTORY_FILE="${STATE_DIR}/history.log"
BACKUP_DIR="${STATE_DIR}/backups"

IMAGE_REPO="33pol-gateway"        # versioned tags live under this repository
GATEWAY_SERVICE="gateway"
EDGE_SERVICE="edge"               # HAProxy; owns the published port (deploy/haproxy/haproxy.cfg)
EDGE_BACKEND="gateway"            # backend name in haproxy.cfg
EDGE_CONFIG="${SCRIPT_DIR}/../haproxy/haproxy.cfg"
# The embedded SQLite database lives on the gateway-data volume, mounted into the gateway
# container at this path (compose default GatewayDb=Data Source=/data/gateway.db).
DB_PATH="/data/gateway.db"

# --- Defaults (override via flags) ------------------------------------------
VERSION=""
IMAGE_REF=""     # --image: pull this pre-built image instead of building from the checkout
PROFILES=""
DO_BACKUP=true
HOT_BACKUP=false
COLD_BACKUP=false   # --cold-backup: pre-deploy snapshot by stopping the gateway (downtime)
RECREATE=false      # --recreate: stop the old container before starting the new one (downtime)
DRAIN_TIMEOUT=300   # longest wait for the old container's open requests before it is stopped
STOP_GRACE=45       # seconds docker gives a gateway container to stop; above the host's 30 s
EDGE_ID=""          # set by edge_attach
HEALTH_GATE=true
HEALTH_TIMEOUT=120
KEEP=5
ASSUME_YES=false
DRY_RUN=false
INTERACTIVE=false
ROLLBACK_TO=""
RESTORE_DB_FILE=""
CHOICE_INDEX=0   # set by choose() to the 1-based index of the selection

# --- Pretty logging ---------------------------------------------------------
if [[ -t 1 ]]; then
  C_RESET=$'\033[0m'; C_DIM=$'\033[2m'; C_RED=$'\033[31m'; C_GREEN=$'\033[32m'
  C_YELLOW=$'\033[33m'; C_BLUE=$'\033[34m'; C_BOLD=$'\033[1m'
else
  C_RESET=""; C_DIM=""; C_RED=""; C_GREEN=""; C_YELLOW=""; C_BLUE=""; C_BOLD=""
fi
# Diagnostics go to stderr so stdout stays clean for functions that return data
# via command substitution (e.g. backup_db prints the snapshot path).
log()   { printf '%s==>%s %s\n'  "${C_BLUE}"   "${C_RESET}" "$*" >&2; }
ok()    { printf '%s ✓ %s%s\n'   "${C_GREEN}"  "$*" "${C_RESET}" >&2; }
warn()  { printf '%s ! %s%s\n'   "${C_YELLOW}" "$*" "${C_RESET}" >&2; }
err()   { printf '%s ✗ %s%s\n'   "${C_RED}"    "$*" "${C_RESET}" >&2; }
die()   { err "$*"; exit 1; }
step()  { printf '\n%s%s%s\n' "${C_BOLD}" "$*" "${C_RESET}" >&2; }

trap 'err "Aborted at line ${LINENO}."' ERR

# --- Prerequisite + compose plumbing ----------------------------------------
require() { command -v "$1" >/dev/null 2>&1 || die "Required command not found: $1"; }

preflight() {
  require docker
  docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required (docker compose ...)."
  [[ -f "${COMPOSE_FILE}" ]] || die "Compose file not found: ${COMPOSE_FILE}"
  [[ -f "${ENV_FILE}" ]] || die "Missing ${ENV_FILE}. Copy .env.example to .env and set the required secrets."
  mkdir -p "${STATE_DIR}" "${BACKUP_DIR}"
  ensure_override
}

# Static override that pins the gateway to a pre-built, version-tagged image.
# `docker compose up` then uses that exact image instead of rebuilding in place,
# which is what makes an instant rollback (swap the tag, `up -d`) possible.
ensure_override() {
  cat >"${OVERRIDE_FILE}" <<'YAML'
# Auto-generated by 33pol-deploy.sh — do not edit.
# Pins the gateway to a versioned, pre-built image tag (GATEWAY_IMAGE_TAG).
services:
  gateway:
    image: "33pol-gateway:${GATEWAY_IMAGE_TAG:-latest}"
YAML
}

# Build the `--profile` args from a comma list.
profile_args() {
  local out=() p
  if [[ -n "${PROFILES}" ]]; then
    IFS=',' read -ra _ps <<<"${PROFILES}"
    for p in "${_ps[@]}"; do [[ -n "${p}" ]] && out+=(--profile "${p}"); done
  fi
  # Emit nothing when there are no profiles. `"${out[@]:-}"` would print a single empty line, which
  # mapfile turns into a stray "" argument to docker compose (compose then prints usage and exits 1).
  # An `if`, not `(( )) && printf`: the bare form returns 1 with no profiles, which fires the ERR
  # trap in the caller's subshell and prints a false "Aborted" line on every such deploy.
  if ((${#out[@]})); then printf '%s\n' "${out[@]}"; fi
}

# Run docker compose with base + override, the resolved image tag, and profiles.
dc() {
  local tag="${1:?tag}"; shift
  mapfile -t _profiles < <(profile_args)
  if [[ "${DRY_RUN}" == true ]]; then
    printf '%s[dry-run]%s GATEWAY_IMAGE_TAG=%s docker compose ... %s\n' \
      "${C_DIM}" "${C_RESET}" "${tag}" "$*" >&2
    return 0
  fi
  GATEWAY_IMAGE_TAG="${tag}" docker compose \
    --env-file "${ENV_FILE}" \
    -f "${COMPOSE_FILE}" -f "${OVERRIDE_FILE}" \
    "${_profiles[@]}" "$@"
}

# --- State helpers ----------------------------------------------------------
state_get() { [[ -f "${STATE_FILE}" ]] && (grep -E "^$1=" "${STATE_FILE}" | tail -1 | cut -d= -f2-) || true; }

state_set() {
  local key="$1" val="$2" tmp
  # A dry run must not record a version that was never rolled out.
  [[ "${DRY_RUN}" == true ]] && return 0
  mkdir -p "${STATE_DIR}"; touch "${STATE_FILE}"
  tmp="$(mktemp)"
  grep -vE "^${key}=" "${STATE_FILE}" >"${tmp}" 2>/dev/null || true
  printf '%s=%s\n' "${key}" "${val}" >>"${tmp}"
  mv "${tmp}" "${STATE_FILE}"
}

history_add() {
  [[ "${DRY_RUN}" == true ]] && return 0
  mkdir -p "${STATE_DIR}"
  printf '%s | %-10s | %-28s | %s\n' \
    "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$1" "$2" "$3" >>"${HISTORY_FILE}"
}

# Read a non-secret value from .env (safe: exact key match, no shell sourcing).
# Read one KEY=value from the env file without sourcing it. Strips one pair of surrounding quotes
# (install_env_line writes values with special characters as KEY="..." with \" and \\ escaped inside).
env_get() {
  local v
  v="$(grep -E "^$1=" "${ENV_FILE}" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r' || true)"
  if [[ ${#v} -ge 2 && "${v}" == \"*\" ]]; then
    v="${v:1:${#v}-2}"; v="${v//\\\"/\"}"; v="${v//\\\\/\\}"
  elif [[ ${#v} -ge 2 && "${v}" == \'*\' ]]; then
    v="${v:1:${#v}-2}"
  fi
  printf '%s' "${v}"
}

# --- Version computation ----------------------------------------------------
compute_version() {
  [[ -n "${VERSION}" ]] && { printf '%s' "${VERSION}"; return; }
  # A pulled image is already versioned by its registry tag (2.3.0, v412). A digest reference has
  # no tag, so it falls through to the checkout-derived version below.
  if [[ -n "${IMAGE_REF}" && "${IMAGE_REF}" != *@* && "${IMAGE_REF##*/}" == *:* ]]; then
    printf '%s' "${IMAGE_REF##*:}"; return
  fi
  local sha stamp dirty=""
  if git -C "${SCRIPT_DIR}" rev-parse --git-dir >/dev/null 2>&1; then
    sha="$(git -C "${SCRIPT_DIR}" rev-parse --short=10 HEAD 2>/dev/null || echo nogit)"
    git -C "${SCRIPT_DIR}" diff --quiet 2>/dev/null || dirty="-dirty"
  else
    sha="nogit"
  fi
  stamp="$(date -u '+%Y%m%d%H%M%S')"
  printf '%s-%s%s' "${sha}" "${stamp}" "${dirty}"
}

image_exists() { docker image inspect "${IMAGE_REPO}:$1" >/dev/null 2>&1; }

# Pull a pre-built image and give it the local ${IMAGE_REPO}:<version> name every other command
# works with, so rollback, versions and prune treat it exactly like an image built here.
pull_image() {
  local version="$1"
  if [[ "${DRY_RUN}" == true ]]; then
    log "[dry-run] would pull ${IMAGE_REF} and tag it ${IMAGE_REPO}:${version}"; return 0
  fi
  log "Pulling ${IMAGE_REF}"
  docker pull "${IMAGE_REF}" >&2 || die "Could not pull ${IMAGE_REF} (is this host logged in to the registry?)."
  docker tag "${IMAGE_REF}" "${IMAGE_REPO}:${version}"
  ok "Image pulled and tagged ${IMAGE_REPO}:${version}."
}

confirm() {
  [[ "${ASSUME_YES}" == true ]] && return 0
  local reply
  printf '%s%s%s [y/N] ' "${C_YELLOW}" "$1" "${C_RESET}"
  read -r reply || true
  [[ "${reply}" =~ ^[Yy]$ ]]
}

# --- Database backup / restore (embedded SQLite on the gateway-data volume) --
# The database is a single file (gateway.db + WAL/SHM sidecars) inside the gateway
# container at ${DB_PATH}. A WAL-consistent copy needs no active writer, so a snapshot
# briefly stops the gateway, copies the file set out of the volume, and starts it again —
# no sqlite3 in the image and no sidecar image to pull (works air-gapped). A snapshot is a
# directory (db-<label>-<ts>/) holding gateway.db plus any -wal/-shm captured with it.

# The container image tag for ephemeral ops (cp/run against the existing container). Uses the
# deployed version, whose image is guaranteed present; falls back to latest before first deploy.
gateway_tag() { local t; t="$(state_get CURRENT_VERSION)"; printf '%s' "${t:-latest}"; }
gateway_present() { [[ -n "$(dc "$(gateway_tag)" ps -aq "${GATEWAY_SERVICE}" 2>/dev/null)" ]]; }
gateway_running() { [[ -n "$(dc "$(gateway_tag)" ps -q --status running "${GATEWAY_SERVICE}" 2>/dev/null)" ]]; }

backup_db() {
  local label="${1:-manual}" dir tag
  dir="${BACKUP_DIR}/db-${label}-$(date -u '+%Y%m%d%H%M%S')"
  if [[ "${DRY_RUN}" == true ]]; then log "[dry-run] would snapshot SQLite database -> ${dir}"; printf '%s' "${dir}"; return 0; fi
  if ! gateway_present; then warn "Gateway container not present; skipping snapshot."; return 0; fi
  tag="$(gateway_tag)"
  log "Snapshotting SQLite database -> $(basename "${dir}") (brief gateway stop for a WAL-consistent copy)"
  local was_running=false
  if gateway_running; then was_running=true; dc "${tag}" stop "${GATEWAY_SERVICE}" >/dev/null 2>&1 || true; fi
  mkdir -p "${dir}"
  if ! dc "${tag}" cp "${GATEWAY_SERVICE}:${DB_PATH}" "${dir}/gateway.db" >/dev/null 2>&1; then
    rm -rf "${dir}"
    [[ "${was_running}" == true ]] && dc "${tag}" start "${GATEWAY_SERVICE}" >/dev/null 2>&1 || true
    die "Database snapshot failed (is the stack deployed?)."
  fi
  # WAL/SHM may be absent (checkpointed); capture them when present so the set stays consistent.
  dc "${tag}" cp "${GATEWAY_SERVICE}:${DB_PATH}-wal" "${dir}/gateway.db-wal" >/dev/null 2>&1 || true
  dc "${tag}" cp "${GATEWAY_SERVICE}:${DB_PATH}-shm" "${dir}/gateway.db-shm" >/dev/null 2>&1 || true
  [[ "${was_running}" == true ]] && dc "${tag}" start "${GATEWAY_SERVICE}" >/dev/null 2>&1 || true
  ok "Snapshot saved: ${dir} ($(du -sh "${dir}" | cut -f1))"
  printf '%s' "${dir}"
}

# Online (no-downtime) backup: ask the running gateway to VACUUM INTO a consistent copy inside the
# volume, verify integrity, then copy that single file out to ${BACKUP_DIR}. Unlike backup_db this
# never stops the gateway, so it is safe to schedule on a timer. Falls back to the cold snapshot if
# the gateway is not running. Produces the same db-<label>-<ts>/gateway.db layout restore_db expects.
backup_db_hot() {
  local label="${1:-hot}" port key resp path dir tag
  if ! gateway_running; then
    warn "Gateway not running; falling back to a cold snapshot."
    backup_db "${label}"
    return $?
  fi
  if [[ "${DRY_RUN}" == true ]]; then log "[dry-run] would request an online VACUUM INTO backup"; printf '%s' "${BACKUP_DIR}/db-${label}-dryrun"; return 0; fi
  command -v curl >/dev/null 2>&1 || die "curl is required for hot backups; use plain 'backup' for a cold snapshot."
  port="$(env_get GATEWAY_PORT)"; port="${port:-8080}"
  key="$(env_get GATEWAY_ADMIN_API_KEY)"
  [[ -n "${key}" ]] || die "GATEWAY_ADMIN_API_KEY not set in ${ENV_FILE}; cannot authenticate a hot backup."
  log "Requesting online backup (VACUUM INTO, no downtime) ..."
  # The admin key is handed to curl through a header file (process substitution), never on the
  # command line, so it does not show up in `ps` / /proc/*/cmdline for the duration of the request.
  resp="$(curl -fsS --max-time 900 -X POST -H @<(printf 'Authorization: Bearer %s\n' "${key}") \
    "http://127.0.0.1:${port}/admin/api/maintenance/backup" 2>/dev/null)" \
    || die "Hot backup request failed (is the gateway healthy on :${port}?)."
  path="$(printf '%s' "${resp}" | sed -n 's/.*"path":"\([^"]*\)".*/\1/p')"
  [[ "${resp}" == *'"succeeded":true'* && -n "${path}" ]] \
    || die "Hot backup did not succeed: ${resp}"
  tag="$(gateway_tag)"
  dir="${BACKUP_DIR}/db-${label}-$(date -u '+%Y%m%d%H%M%S')"
  mkdir -p "${dir}"
  if ! dc "${tag}" cp "${GATEWAY_SERVICE}:${path}" "${dir}/gateway.db" >/dev/null 2>&1; then
    rm -rf "${dir}"; die "Failed to copy hot backup out of the container."
  fi
  # Reclaim the in-volume copy; the durable artifact now lives on the host.
  dc "${tag}" exec -T "${GATEWAY_SERVICE}" rm -f "${path}" >/dev/null 2>&1 || true
  ok "Hot backup saved: ${dir} ($(du -sh "${dir}" | cut -f1)); integrity_check ok"
  printf '%s' "${dir}"
}

restore_db() {
  local src="$1" srcdir dbname tag
  [[ -e "${src}" ]] || die "Backup not found: ${src}"
  # Accept a snapshot directory (current format) or a bare gateway.db file.
  if [[ -d "${src}" ]]; then
    srcdir="$(cd "${src}" && pwd)"; dbname="gateway.db"
  else
    srcdir="$(cd "$(dirname "${src}")" && pwd)"; dbname="$(basename "${src}")"
  fi
  [[ -f "${srcdir}/${dbname}" ]] || die "No ${dbname} found in ${srcdir}"
  gateway_present || die "Gateway container not present; deploy the stack before restoring."
  warn "This OVERWRITES the live SQLite database with ${src}."
  confirm "Proceed with database restore?" || die "Restore cancelled."
  if [[ "${DRY_RUN}" == true ]]; then log "[dry-run] would restore ${srcdir}/${dbname} -> ${GATEWAY_SERVICE}:${DB_PATH}"; return 0; fi
  tag="$(gateway_tag)"
  log "Restoring SQLite database from $(basename "${src}") (gateway will restart) ..."
  dc "${tag}" stop "${GATEWAY_SERVICE}" >/dev/null 2>&1 || true
  # Replace the DB file set inside the volume in one privileged throwaway container: drop any stale
  # WAL/SHM (so a leftover WAL cannot replay over the restored file), copy the snapshot in via a
  # read-only bind mount, and hand the files to the gateway's runtime uid ($APP_UID from the base
  # image) so the non-root gateway can open the restored database read-write. The gateway is stopped,
  # so exec is unavailable; a run container mounts the same gateway-data volume.
  dc "${tag}" run --rm --no-deps --user 0 -v "${srcdir}:/restore:ro" \
    --entrypoint sh "${GATEWAY_SERVICE}" -c '
      set -e
      rm -f /data/gateway.db /data/gateway.db-wal /data/gateway.db-shm
      cp "/restore/'"${dbname}"'" /data/gateway.db
      [ -f /restore/gateway.db-wal ] && cp /restore/gateway.db-wal /data/gateway.db-wal || true
      [ -f /restore/gateway.db-shm ] && cp /restore/gateway.db-shm /data/gateway.db-shm || true
      uid="${APP_UID:-1654}"
      chown "${uid}:${uid}" /data/gateway.db /data/gateway.db-wal /data/gateway.db-shm 2>/dev/null || true
      chmod 644 /data/gateway.db
    ' >/dev/null 2>&1 || die "Database restore failed."
  dc "${tag}" start "${GATEWAY_SERVICE}" >/dev/null 2>&1 || dc "${tag}" up -d --no-build "${GATEWAY_SERVICE}"
  ok "Database restored; gateway restarting."
}

# --- Edge + rolling replacement ---------------------------------------------
# The edge container owns the published port and sends requests to whatever containers the compose
# service name "gateway" resolves to; it has two slots for them. A rollout starts a second gateway
# container, waits until it is ready, lets it take traffic, then drains and removes the first.
# The commands below go to HAProxy's runtime API, on loopback inside the edge container.

gateway_ids() { dc "$(gateway_tag)" ps -q --status running "${GATEWAY_SERVICE}" 2>/dev/null || true; }

edge_attach() {
  EDGE_ID="$(dc "$(gateway_tag)" ps -q --status running "${EDGE_SERVICE}" 2>/dev/null | head -1 || true)"
  [[ -n "${EDGE_ID}" ]]
}

edge_cli() { printf '%s\n' "$1" | docker exec -i "${EDGE_ID}" nc 127.0.0.1 9999 2>/dev/null; }

# Columns of "show servers state": 4 slot name, 5 address ("-" when empty), 6 state (2 = up).
edge_slot_field() { # $1 column to match, $2 value, $3 column to print
  edge_cli "show servers state ${EDGE_BACKEND}" \
    | awk -v b="${EDGE_BACKEND}" -v c="$1" -v v="$2" -v o="$3" '$2 == b && $c == v { print $o; exit }'
}
edge_slot_of()   { edge_slot_field 5 "$1" 4; }
edge_slot_up()   { [[ "$(edge_slot_field 4 "$1" 6)" == "2" ]]; }
edge_spare_slot() { # the slot that does not hold address $1
  edge_cli "show servers state ${EDGE_BACKEND}" \
    | awk -v b="${EDGE_BACKEND}" -v ip="$1" '$2 == b && $5 != ip { print $4; exit }'
}
edge_set() { edge_cli "set server ${EDGE_BACKEND}/$1 state $2" >/dev/null; }
# Requests the edge has open on a slot right now ("show stat" CSV: 1 backend, 2 slot, 5 current).
edge_slot_open() {
  edge_cli "show stat" | awk -F, -v b="${EDGE_BACKEND}" -v s="$1" '$1 == b && $2 == s { print $5; exit }'
}

# Hand a slot back once its container's address has left it (the edge drops the address about ten
# seconds after the container leaves DNS). Clearing the drain or maintenance flag earlier would let
# the edge try the dead address until its health check caught up.
edge_release_slot() {
  local slot="$1" waited=0
  while [[ "$(edge_slot_field 4 "${slot}" 5)" != "-" ]] && (( waited < 40 )); do sleep 2; waited=$((waited + 2)); done
  edge_set "${slot}" ready
}

# A slot left in drain or maintenance takes no requests even when it is the one a container lands
# in, so no flag may outlive the rollout that set it. Run on every exit, an interrupted run
# included: it removes a new container that never took traffic and clears every slot flag.
ROLLOUT_NEW=""   # the new container, until the edge sends it requests
rollout_cleanup() {
  if [[ -n "${ROLLOUT_NEW}" ]]; then docker rm -f "${ROLLOUT_NEW}" >/dev/null 2>&1 || true; ROLLOUT_NEW=""; fi
  edge_clear_flags
}
edge_clear_flags() {
  local slot
  [[ -n "${EDGE_ID}" ]] || return 0
  for slot in $(edge_cli "show servers state ${EDGE_BACKEND}" | awk -v b="${EDGE_BACKEND}" '$2 == b { print $4 }'); do
    edge_set "${slot}" ready || true
  done
}

container_ip() {
  docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$1" 2>/dev/null | awk '{ print $1 }'
}

# GET a gateway path from inside its own container (bash /dev/tcp, like the image healthcheck), so
# it works for a container that has no published port and before the edge knows about it.
container_http_ok() { # $1 container, $2 path
  docker exec "$1" bash -c '
    exec 3<>/dev/tcp/127.0.0.1/8080 || exit 1
    printf "GET %s HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n" "$1" >&3
    read -r line <&3
    [[ "${line}" == *" 200 "* ]]' _ "$2" >/dev/null 2>&1
}

# Wait for a new container's /health/ready. $2 is the container serving now, if there is one.
wait_container_ready() {
  local id="$1" reference="${2:-}" waited=0
  log "Waiting for the new container to be ready (/health/ready, timeout ${HEALTH_TIMEOUT}s) ..."
  while (( waited < HEALTH_TIMEOUT )); do
    if [[ "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "${id}" 2>/dev/null)" != "true 0" ]]; then
      err "The new container exited while starting."
      return 1
    fi
    if container_http_ok "${id}" /health/ready; then ok "New container is ready after ${waited}s."; return 0; fi
    sleep 3; waited=$((waited + 3))
  done
  # Ready also means "at least one model backend answers". When the running release is not ready
  # either, the backends are the cause, and holding this release back would change nothing.
  if [[ -n "${reference}" ]] && container_http_ok "${id}" /health/live \
      && ! container_http_ok "${reference}" /health/ready; then
    warn "Not ready after ${HEALTH_TIMEOUT}s, and neither is the running release: no model backend is answering. Continuing on liveness."
    return 0
  fi
  return 1
}

# Start one more gateway container from image tag $1, beside those running. Prints its id.
start_extra_gateway() {
  local version="$1" before after id
  before="$(dc "${version}" ps -aq "${GATEWAY_SERVICE}" 2>/dev/null | sort)"
  dc "${version}" up -d --no-deps --no-recreate --no-build \
    --scale "${GATEWAY_SERVICE}=$(( $(printf '%s\n' "${before}" | grep -c . || true) + 1 ))" \
    "${GATEWAY_SERVICE}" >&2 || return 1
  after="$(dc "${version}" ps -aq "${GATEWAY_SERVICE}" 2>/dev/null | sort)"
  id="$(comm -13 <(printf '%s\n' "${before}") <(printf '%s\n' "${after}") | head -1)"
  [[ -n "${id}" ]] || return 1
  printf '%s' "${id}"
}

# Remove a new container that did not make it, and give its slot ($2) back.
discard_container() {
  docker logs --tail 40 "$1" >&2 2>&1 || true
  docker rm -f "$1" >/dev/null 2>&1 || true
  ROLLOUT_NEW=""
  if [[ -n "${2:-}" ]]; then edge_release_slot "$2"; fi
}

# Take a gateway container out of service: no new requests from the edge, wait for the open ones,
# then stop and remove it.
retire_gateway_container() {
  local id="$1" ip slot="" waited=0 open=0 idle=0
  ip="$(container_ip "${id}")"
  if [[ -n "${EDGE_ID}" && -n "${ip}" ]]; then slot="$(edge_slot_of "${ip}")"; fi
  if [[ -n "${slot}" ]]; then
    edge_set "${slot}" drain
    log "Old container gets no new requests. Waiting for its open ones (up to ${DRAIN_TIMEOUT}s) ..."
    # Two idle readings in a row: a request picked for this slot just before the drain may not
    # have been counted on the first.
    while (( waited < DRAIN_TIMEOUT )); do
      open="$(edge_slot_open "${slot}")"; open="${open:-0}"
      if [[ "${open}" == "0" ]]; then idle=$((idle + 1)); else idle=0; fi
      if (( idle >= 2 )); then break; fi
      sleep 2; waited=$((waited + 2))
    done
    if (( idle >= 2 )); then
      ok "Old container is idle after ${waited}s."
    else
      warn "${open} request(s) still open after ${DRAIN_TIMEOUT}s (a console tab left open counts); they end with the container."
    fi
  fi
  docker stop -t "${STOP_GRACE}" "${id}" >/dev/null 2>&1 || true
  docker rm -f "${id}" >/dev/null 2>&1 || true
  if [[ -n "${slot}" ]]; then edge_release_slot "${slot}"; fi
}

# More than one gateway container at the start of a rollout is what an interrupted run leaves
# behind. Keep the one running the recorded version (else the newest) and retire the rest.
settle_gateway_containers() {
  local ids keep="" id cur
  mapfile -t ids < <(gateway_ids)
  if (( ${#ids[@]} <= 1 )); then return 0; fi
  cur="$(state_get CURRENT_VERSION)"
  for id in "${ids[@]}"; do
    if [[ "$(docker inspect -f '{{.Config.Image}}' "${id}" 2>/dev/null)" == "${IMAGE_REPO}:${cur}" ]]; then keep="${id}"; break; fi
  done
  if [[ -z "${keep}" ]]; then
    keep="$(docker inspect -f '{{.Created}} {{.Id}}' "${ids[@]}" | sort | tail -1 | awk '{ print $2 }')"
  fi
  warn "Found ${#ids[@]} gateway containers (an interrupted rollout); keeping ${keep:0:12}."
  for id in "${ids[@]}"; do
    if [[ "${id}" != "${keep}" ]]; then retire_gateway_container "${id}"; fi
  done
}

# The edge reads haproxy.cfg when it starts. After a release changed the file, check it and load
# it with HAProxy's own reload, which keeps the listening socket and open requests.
edge_reload_if_changed() {
  local sum known
  if [[ "${DRY_RUN}" == true || -z "${EDGE_ID}" || ! -f "${EDGE_CONFIG}" ]]; then return 0; fi
  sum="$(cksum <"${EDGE_CONFIG}" | tr ' ' '-')"
  known="$(state_get EDGE_CONFIG_SUM)"
  if [[ "${known}" == "${sum}" ]]; then return 0; fi
  # No recorded sum: the edge was created by this run and has already read this file.
  if [[ -n "${known}" ]]; then
    if ! docker exec "${EDGE_ID}" haproxy -c -q -f /usr/local/etc/haproxy/haproxy.cfg >&2; then
      warn "The new haproxy.cfg does not load; the edge keeps running the previous one."
      return 0
    fi
    docker kill -s HUP "${EDGE_ID}" >/dev/null
    ok "Edge reloaded its configuration (no connection dropped)."
  fi
  state_set EDGE_CONFIG_SUM "${sum}"
}

# Prometheus, Alertmanager and the probe read files this checkout mounts into them, and compose
# does not recreate a container because a mounted file changed, so a release that adds a scrape
# job, an alert rule or a probe fix would otherwise sit unread on disk.
#
# A file mounted by itself is the harder case. `git checkout` replaces the file, the container
# keeps the one it was started with, and SIGHUP re-reads that old copy. So each service's
# single-file mount is compared with the file on disk: a difference means the container must be
# restarted to see it. Otherwise SIGHUP is enough for the two that reload on it (the rule files
# and target lists are directory mounts, which do follow the checkout).
monitoring_reload() {
  local version="$1" entry service host_file container_file id
  if [[ "${DRY_RUN}" == true ]]; then return 0; fi
  local alertmanager_config; alertmanager_config="$(env_get ALERTMANAGER_CONFIG)"
  for entry in \
    "prometheus|config/prometheus.yml|/etc/prometheus/prometheus.yml" \
    "alertmanager|${alertmanager_config:-config/alertmanager.yml}|/etc/alertmanager/alertmanager.yml" \
    "probe|../../scripts/gateway-probe.py|/probe/gateway-probe.py"; do
    IFS='|' read -r service host_file container_file <<<"${entry}"
    id="$(dc "${version}" ps -q --status running "${service}" 2>/dev/null | head -1 || true)"
    if [[ -z "${id}" || ! -f "${SCRIPT_DIR}/${host_file}" ]]; then continue; fi
    if [[ "$(docker exec "${id}" cat "${container_file}" 2>/dev/null | cksum)" != "$(cksum <"${SCRIPT_DIR}/${host_file}")" ]]; then
      if docker restart "${id}" >/dev/null 2>&1; then log "Restarted ${service}: this release changed ${host_file##*/}."; fi
    elif [[ "${service}" != probe ]] && docker kill -s HUP "${id}" >/dev/null 2>&1; then
      log "Told ${service} to reload its configuration."
    fi
  done
}

# Replace the running gateway container with image tag $1 with the port never closed.
# Returns 1 with the old container still serving when the new one does not make it.
rollout_rolling() {
  local version="$1" old new ip spare slot="" waited=0
  trap rollout_cleanup EXIT
  trap 'exit 130' INT TERM   # a cancelled job still runs the cleanup above
  edge_clear_flags
  settle_gateway_containers
  old="$(gateway_ids | head -1)"
  ip="$(container_ip "${old}")"
  spare="$(edge_spare_slot "${ip}")"
  if [[ -z "${spare}" ]]; then err "The edge reports no spare slot for a second container."; return 1; fi
  # Held out of rotation until the new container is ready, not merely listening.
  edge_set "${spare}" maint

  log "Starting ${IMAGE_REPO}:${version} beside the running container ..."
  if ! new="$(start_extra_gateway "${version}")"; then
    err "Could not start the new container."
    edge_set "${spare}" ready
    return 1
  fi
  ROLLOUT_NEW="${new}"
  if ! wait_container_ready "${new}" "${old}"; then
    err "The new container did not become ready; its last log lines are above. Removing it."
    discard_container "${new}" "${spare}"
    return 1
  fi

  ip="$(container_ip "${new}")"
  while [[ -z "${slot}" ]] && (( waited < 30 )); do
    slot="$(edge_slot_of "${ip}")"
    if [[ -z "${slot}" ]]; then sleep 1; waited=$((waited + 1)); fi
  done
  if [[ -z "${slot}" ]]; then
    err "The edge did not pick up the new container (${ip})."
    discard_container "${new}" "${spare}"
    return 1
  fi
  edge_set "${slot}" ready
  waited=0
  until edge_slot_up "${slot}"; do
    if (( waited >= 30 )); then
      err "The edge's health check never passed for the new container."
      edge_set "${slot}" maint
      discard_container "${new}" "${slot}"
      return 1
    fi
    sleep 1; waited=$((waited + 1))
  done
  ROLLOUT_NEW=""
  ok "The edge is sending requests to ${version}."

  retire_gateway_container "${old}"
}

# First deploy onto a host whose gateway container still publishes the port itself: there is no
# edge to move traffic at yet, and the edge cannot bind the port until that container lets go of
# it. The new container is made ready first, so what is left is the gap between the old one
# stopping and the edge starting. Every later deploy goes through rollout_rolling.
rollout_edge_cutover() {
  local version="$1" old new
  old="$(gateway_ids | head -1)"
  warn "One-time switch to the edge: the port closes for the few seconds between the old container stopping and the edge starting."
  dc "${version}" pull --quiet "${EDGE_SERVICE}" >&2 \
    || die "Could not pull the edge image; nothing was changed. Set EDGE_IMAGE in ${ENV_FILE} to a registry this host can reach."
  dc "${version}" create --no-recreate "${EDGE_SERVICE}" >&2
  log "Starting ${IMAGE_REPO}:${version} beside the running container ..."
  if ! new="$(start_extra_gateway "${version}")"; then
    err "Could not start the new container."
    return 1
  fi
  if ! wait_container_ready "${new}" "${old}"; then
    err "The new container did not become ready; its last log lines are above. Removing it."
    discard_container "${new}"
    return 1
  fi
  docker stop -t "${STOP_GRACE}" "${old}" >/dev/null 2>&1 || true
  docker rm -f "${old}" >/dev/null 2>&1 || true
  dc "${version}" up -d --no-deps --no-build "${EDGE_SERVICE}" >&2
  ok "Edge started on the gateway port."
}

# Decide how the gateway container gets replaced, and do it. 0 = the new version is serving.
rollout_gateway() {
  local version="$1" old
  if [[ "${DRY_RUN}" == true ]]; then
    log "[dry-run] would start ${IMAGE_REPO}:${version} beside the running container, wait for /health/ready, move traffic at the edge, then drain and remove the old container"
    return 0
  fi
  old="$(gateway_ids | head -1)"
  if [[ "${RECREATE}" == true || -z "${old}" ]]; then
    if [[ "${RECREATE}" == true ]]; then warn "--recreate: the gateway is down while its container is replaced."; fi
    dc "${version}" up -d --no-build --scale "${GATEWAY_SERVICE}=1" "${GATEWAY_SERVICE}"
    if edge_attach; then edge_clear_flags; fi
    return 0
  fi
  if edge_attach; then
    rollout_rolling "${version}"
  else
    rollout_edge_cutover "${version}"
  fi
}

# --- Health gate ------------------------------------------------------------
http_ok() { # $1 url -> returns 0 if HTTP 200
  local url="$1"
  if command -v curl >/dev/null 2>&1; then
    curl -fsS -o /dev/null --max-time 4 "${url}" 2>/dev/null
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O /dev/null -T 4 "${url}" 2>/dev/null
  else
    local host port; host="${url#http://}"; host="${host%%/*}"
    port="${host##*:}"; host="${host%%:*}"
    exec 9<>"/dev/tcp/${host}/${port}" 2>/dev/null || return 1
    printf 'GET /health/live HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n' "${host}" >&9
    local line; read -r line <&9; exec 9<&- 9>&-
    [[ "${line}" == *" 200 "* ]]
  fi
}

wait_healthy() {
  local port url waited=0
  port="$(env_get GATEWAY_PORT)"; port="${port:-8080}"
  url="http://127.0.0.1:${port}/health/live"
  [[ "${DRY_RUN}" == true ]] && { log "[dry-run] would health-gate ${url}"; return 0; }
  log "Waiting for gateway health (${url}, timeout ${HEALTH_TIMEOUT}s) ..."
  while (( waited < HEALTH_TIMEOUT )); do
    if http_ok "${url}"; then ok "Gateway is live."; return 0; fi
    sleep 3; waited=$((waited + 3))
    printf '%s   ... %ss%s\r' "${C_DIM}" "${waited}" "${C_RESET}"
  done
  printf '\n'; return 1
}

# --- Commands ---------------------------------------------------------------
cmd_deploy() {
  preflight
  local new_version prev_version backup_file=""
  new_version="$(compute_version)"
  prev_version="$(state_get CURRENT_VERSION)"

  # A real deploy must run in Production so the gateway's secret-strength validators fire.
  # The compose default is Development (a convenience for bare `docker compose up`), which
  # disables those validators and would let the dev-sentinel admin key / pepper through.
  local aspnet_env; aspnet_env="$(env_get ASPNETCORE_ENVIRONMENT)"; aspnet_env="${aspnet_env:-Development}"

  step "Deploying 33pol gateway"
  printf '  version:  %s%s%s\n' "${C_BOLD}" "${new_version}" "${C_RESET}"
  printf '  previous: %s\n' "${prev_version:-<none>}"
  printf '  env:      %s\n' "${aspnet_env}"
  [[ -n "${PROFILES}" ]] && printf '  profiles: %s\n' "${PROFILES}"
  if [[ "${aspnet_env}" != "Production" ]]; then
    warn "ASPNETCORE_ENVIRONMENT=${aspnet_env}: secret-strength validation is DISABLED (not a production configuration)."
    warn "For production set ASPNETCORE_ENVIRONMENT=Production in ${ENV_FILE} plus strong GATEWAY_ADMIN_API_KEY and GATEWAY_KEY_PEPPER."
    confirm "Continue deploying in ${aspnet_env} mode anyway?" || die "Deploy cancelled; set ASPNETCORE_ENVIRONMENT=Production for a production deploy."
  fi
  confirm "Continue?" || die "Deploy cancelled."

  # Render the compose file with this host's .env before anything is pulled, stopped or
  # recreated: a release whose compose file needs a variable .env lacks should fail here.
  dc "${new_version}" config --quiet \
    || die "The compose file does not render with ${ENV_FILE}; nothing was changed. Run 'docker compose config' to see why."

  # 1) Get the immutable, version-tagged image: pull the one CI built, or build it here. This
  #    comes before the snapshot because the snapshot stops the gateway for a moment, and a pull
  #    or build that fails should cost no restart.
  if [[ -n "${IMAGE_REF}" ]]; then
    step "1/4 Pull image ${IMAGE_REF}"
    pull_image "${new_version}"
  else
    step "1/4 Build image ${IMAGE_REPO}:${new_version}"
    dc "${new_version}" build "${GATEWAY_SERVICE}"
    ok "Image built."
  fi

  # 2) Snapshot the database — this is the real rollback insurance because
  #    EF Core migrations auto-apply on startup and are not auto-reverted. Taken online: the cold
  #    snapshot stops the gateway, which is the downtime this script exists to avoid.
  if [[ "${DO_BACKUP}" == true ]]; then
    step "2/4 Database snapshot"
    if [[ "${COLD_BACKUP}" == true ]]; then
      backup_file="$(backup_db "predeploy-${new_version}")"
    else
      backup_file="$(backup_db_hot "predeploy-${new_version}")" \
        || die "Online snapshot failed; nothing was changed. Fix it, or rerun with --cold-backup (stops the gateway for the copy) or --no-backup."
    fi
  else
    warn "Skipping database snapshot (--no-backup); rollback will be image-only."
  fi

  # 3) Roll out. Both containers use the SQLite file on the gateway-data volume while they overlap.
  step "3/4 Roll out"
  if ! rollout_gateway "${new_version}"; then
    history_add DEPLOY "${new_version}" "FAILED — ${prev_version:-previous version} kept serving"
    if [[ -n "${backup_file}" ]]; then
      warn "If the failed release changed the schema before it stopped, restore the pre-deploy database:"
      printf '     %s restore %s\n' "$0" "${backup_file}"
    fi
    die "Deploy failed. ${prev_version:-The previous version} is still serving; nothing was switched."
  fi
  # Re-running a deploy of the version already live (a retried CI job) must not overwrite the
  # rollback target with that same version.
  if [[ "${prev_version}" != "${new_version}" ]]; then state_set PREVIOUS_VERSION "${prev_version}"; fi
  state_set CURRENT_VERSION "${new_version}"

  # The rest of the stack. The gateway container already matches, so compose leaves it alone; the
  # edge is recreated only when its own definition changed, which closes the port for a moment.
  if [[ "${DRY_RUN}" != true ]] && edge_attach \
      && [[ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "${EDGE_ID}" 2>/dev/null)" \
            != "$(dc "${new_version}" config --hash "${EDGE_SERVICE}" 2>/dev/null | awk '{ print $2 }')" ]]; then
    warn "This release changes the edge container itself; the port closes for a second or two while it is recreated."
  fi
  dc "${new_version}" up -d --no-build --remove-orphans --scale "${GATEWAY_SERVICE}=1"
  if edge_attach; then edge_reload_if_changed; fi
  monitoring_reload "${new_version}"

  # 4) Verify through the published port; roll back on failure.
  step "4/4 Verify"
  if [[ "${HEALTH_GATE}" == true ]] && ! wait_healthy; then
    err "Gateway is not answering on the published port — rolling back."
    history_add DEPLOY "${new_version}" "FAILED — auto-rollback"
    if [[ -n "${prev_version}" ]] && image_exists "${prev_version}"; then
      rollback_to "${prev_version}" "auto"
    else
      err "No previous image to roll back to. Inspect logs:  $0 logs ${GATEWAY_SERVICE}"
    fi
    if [[ -n "${backup_file}" ]]; then
      warn "If the failed release changed the schema, restore the pre-deploy database:"
      printf '     %s restore %s\n' "$0" "${backup_file}"
    fi
    die "Deploy failed and was rolled back."
  fi

  history_add DEPLOY "${new_version}" "OK (prev ${prev_version:-none})"
  ok "Deployed ${new_version} successfully."
  prune_images_quiet
}

rollback_to() {
  local target="$1" reason="${2:-manual}"
  image_exists "${target}" || die "Image ${IMAGE_REPO}:${target} not found. Run '$0 versions' to list options."
  local current; current="$(state_get CURRENT_VERSION)"
  step "Rolling back gateway -> ${target}  (${reason})"
  # The same no-downtime replacement as a deploy. If the target cannot be brought up beside the
  # running container, replace the container outright: a rollback has to end on the target.
  if ! rollout_gateway "${target}"; then
    warn "Rolling replacement failed; recreating the gateway container."
    dc "${target}" up -d --no-build --force-recreate --scale "${GATEWAY_SERVICE}=1" "${GATEWAY_SERVICE}"
  fi
  state_set PREVIOUS_VERSION "${current}"
  state_set CURRENT_VERSION "${target}"
  if [[ "${HEALTH_GATE}" == true ]] && ! wait_healthy; then
    history_add ROLLBACK "${target}" "UNHEALTHY after rollback (${reason})"
    die "Rolled back to ${target} but it is not healthy — inspect:  $0 logs ${GATEWAY_SERVICE}"
  fi
  history_add ROLLBACK "${target}" "OK (${reason}, from ${current:-none})"
  ok "Now running ${target}."
}

cmd_rollback() {
  preflight
  local target="${ROLLBACK_TO}"
  [[ -z "${target}" ]] && target="$(state_get PREVIOUS_VERSION)"
  [[ -n "${target}" ]] || die "No previous version recorded. Specify one:  $0 rollback --to <version>   (see '$0 versions')"
  confirm "Roll back to ${target}?" || die "Rollback cancelled."
  [[ -n "${RESTORE_DB_FILE}" ]] && restore_db "${RESTORE_DB_FILE}"
  rollback_to "${target}" "manual"
}

cmd_status() {
  preflight
  local cur prev port
  cur="$(state_get CURRENT_VERSION)"; prev="$(state_get PREVIOUS_VERSION)"
  port="$(env_get GATEWAY_PORT)"; port="${port:-8080}"
  step "33pol deployment status"
  printf '  current version : %s%s%s\n' "${C_BOLD}" "${cur:-<unknown>}" "${C_RESET}"
  printf '  previous version: %s\n' "${prev:-<none>}"
  printf '  gateway port    : %s\n\n' "${port}"
  dc "${cur:-latest}" ps || true
  printf '\n'
  if http_ok "http://127.0.0.1:${port}/health/live"; then ok "Health: live"; else warn "Health: not responding on :${port}"; fi
  if edge_attach; then
    printf '\n  edge slots:\n'
    edge_cli "show stat" | awk -F, -v b="${EDGE_BACKEND}" \
      '$1 == b && $2 != "BACKEND" { printf "    %-4s %-18s %-12s open requests: %s\n", $2, ($74 == "" ? "(empty)" : $74), $18, $5 }'
  else
    warn "No edge container: the gateway container still publishes the port itself. The next deploy adds the edge."
  fi
}

cmd_versions() {
  preflight
  step "Locally built ${IMAGE_REPO} images (newest first)"
  local cur; cur="$(state_get CURRENT_VERSION)"
  docker image ls "${IMAGE_REPO}" --format '{{.Tag}}\t{{.CreatedSince}}\t{{.Size}}' \
    | grep -v '^latest' | sort -r \
    | while IFS=$'\t' read -r tag created size; do
        local marker="  "; [[ "${tag}" == "${cur}" ]] && marker="${C_GREEN}=>${C_RESET}"
        printf '%s %-30s %s%-16s%s %s\n' "${marker}" "${tag}" "${C_DIM}" "${created}" "${C_RESET}" "${size}"
      done
}

cmd_history() {
  preflight
  [[ -f "${HISTORY_FILE}" ]] || { warn "No deploy history yet."; return 0; }
  step "Deploy / rollback history"
  printf '%-20s | %-10s | %-28s | %s\n' "TIMESTAMP (UTC)" "ACTION" "VERSION" "RESULT"
  cat "${HISTORY_FILE}"
}

cmd_backup()  {
  preflight
  if [[ "${HOT_BACKUP:-false}" == true ]]; then backup_db_hot "manual" >/dev/null; else backup_db "manual" >/dev/null; fi
}
cmd_restore() { preflight; [[ -n "${1:-}" ]] || die "Usage: $0 restore <backup-file>"; restore_db "$1"; }

cmd_list_backups() {
  preflight
  step "Database snapshots in ${BACKUP_DIR}"
  if compgen -G "${BACKUP_DIR}/db-*" >/dev/null; then
    ls -1dt "${BACKUP_DIR}"/db-* | while read -r d; do
      printf '  %-45s %s%s%s\n' "$(basename "${d}")" "${C_DIM}" "$(du -sh "${d}" | cut -f1)" "${C_RESET}"
    done
  else
    warn "No snapshots found."
  fi
}

# gateway_tag falls back to "latest" before the first deploy (state_get returns "" with status 0, so
# `state_get X || echo latest` never falls back and dc would abort on its ${1:?tag} guard).
cmd_logs() { preflight; dc "$(gateway_tag)" logs -f --tail 200 "${1:-}"; }

prune_images_quiet() { KEEP="${KEEP}" prune_images >/dev/null 2>&1 || true; }
prune_images() {
  local cur prev keep_tags all removed=0
  cur="$(state_get CURRENT_VERSION)"; prev="$(state_get PREVIOUS_VERSION)"
  mapfile -t all < <(docker image ls "${IMAGE_REPO}" --format '{{.Tag}}' | grep -v '^latest' | sort -r)
  local kept=0
  for tag in "${all[@]}"; do
    # Always keep the current and previous versions regardless of position.
    if [[ "${tag}" == "${cur}" || "${tag}" == "${prev}" ]]; then continue; fi
    kept=$((kept + 1))
    if (( kept > KEEP )); then
      docker image rm "${IMAGE_REPO}:${tag}" >/dev/null 2>&1 && removed=$((removed + 1)) || true
    fi
  done
  (( removed > 0 )) && log "Pruned ${removed} old image(s)."
  return 0
}

cmd_prune() {
  preflight
  step "Pruning old images (keeping ${KEEP} most recent + current/previous) and backups"
  prune_images
  # Keep the newest KEEP backups.
  if compgen -G "${BACKUP_DIR}/db-*" >/dev/null; then
    local n=0
    ls -1dt "${BACKUP_DIR}"/db-* | while read -r d; do
      # An `if`, not `(( )) &&`: the bare form leaves the loop, and so the pipeline, with status 1
      # whenever the oldest backup is kept, and `set -e` then fails every prune of a young host.
      n=$((n + 1))
      if (( n > KEEP )); then rm -rf "${d}"; log "Removed old backup $(basename "${d}")"; fi
    done
  fi
  ok "Prune complete."
}

usage() {
  cat <<EOF
${C_BOLD}33pol-deploy.sh${C_RESET} — versioned Docker Compose deploy & instant rollback

${C_BOLD}COMMANDS${C_RESET}
  deploy                 Build (or with --image, pull) a version-tagged image,
                         snapshot DB, then replace the gateway container with
                         no downtime: the new one starts beside the old, takes
                         traffic when ready, and the old one drains. A release
                         that doesn't become ready is discarded.
  rollback               Switch to the previous version the same way.
  status                 Show current/previous version, container state, health.
  versions               List locally built gateway image versions.
  history                Show the deploy/rollback audit log.
  backup [--hot]         Take a database snapshot now. Default briefly restarts the
                         gateway for a WAL-consistent copy; --hot uses an online
                         VACUUM INTO with no downtime (safe to run on a timer).
  restore <snapshot>     Restore the database from a snapshot directory.
  list-backups           List database snapshots.
  logs [service]         Follow logs (default: all services).
  prune                  Remove old image versions and backups.
  help                   This help.

${C_BOLD}FLAGS${C_RESET}
  --version <v>          Explicit image version (default: <git-sha>-<utc>).
  --image <ref>          Deploy this pre-built registry image instead of building
                         (version defaults to the image's tag).
  --to <v>              Rollback target version (default: previous).
  --profiles <a,b>       Compose profiles: mock, observability, full.
  --restore-db <snapshot> Also restore this DB snapshot during rollback.
  --timeout <sec>        Health-gate timeout (default: ${HEALTH_TIMEOUT}).
  --keep <n>             Versions/backups to keep on prune (default: ${KEEP}).
  --no-backup            Skip the pre-deploy database snapshot.
  --cold-backup          Take the pre-deploy snapshot by stopping the gateway
                         (downtime) instead of online.
  --recreate             Stop the old container before starting the new one
                         (downtime). For a release whose schema change the
                         running version cannot work with.
  --drain-timeout <sec>  Longest wait for the old container's open requests
                         (default: ${DRAIN_TIMEOUT}).
  --no-health-gate       Don't wait for health / don't auto-rollback.
  --yes, -y              Don't prompt for confirmation.
  --dry-run              Print actions without executing.

${C_BOLD}EXAMPLES${C_RESET}
  ./33pol-deploy.sh deploy --profiles observability --yes
  ./33pol-deploy.sh deploy --version v2.1.0
  ./33pol-deploy.sh deploy --image registry.example.com/team/33pol/prod:2.1.0 --yes
  ./33pol-deploy.sh rollback                       # to previous version
  ./33pol-deploy.sh rollback --to a1b2c3d4-2026... --restore-db .deploy/backups/db-predeploy-...
  ./33pol-deploy.sh status
EOF
}

# --- Arg parsing ------------------------------------------------------------
COMMAND="${1:-help}"; shift || true
POSITIONAL=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --version)      VERSION="${2:?}"; shift 2 ;;
    --image)        IMAGE_REF="${2:?}"; shift 2 ;;
    --to)         ROLLBACK_TO="${2:?}"; shift 2 ;;
    --profiles)     PROFILES="${2:?}"; shift 2 ;;
    --restore-db)   RESTORE_DB_FILE="${2:?}"; shift 2 ;;
    --timeout)      HEALTH_TIMEOUT="${2:?}"; shift 2 ;;
    --keep)         KEEP="${2:?}"; shift 2 ;;
    --no-backup)    DO_BACKUP=false; shift ;;
    --cold-backup)  COLD_BACKUP=true; shift ;;
    --recreate)     RECREATE=true; shift ;;
    --drain-timeout) DRAIN_TIMEOUT="${2:?}"; shift 2 ;;
    --hot)          HOT_BACKUP=true; shift ;;
    --no-health-gate) HEALTH_GATE=false; shift ;;
    -y|--yes)       ASSUME_YES=true; shift ;;
    --dry-run)      DRY_RUN=true; shift ;;
    -h|--help)      COMMAND="help"; shift ;;
    --) shift; while [[ $# -gt 0 ]]; do POSITIONAL+=("$1"); shift; done ;;
    -*) die "Unknown flag: $1  (see '$0 help')" ;;
    *)  POSITIONAL+=("$1"); shift ;;
  esac
done

case "${COMMAND}" in
  deploy)        cmd_deploy ;;
  rollback)      cmd_rollback ;;
  status)        cmd_status ;;
  versions)      cmd_versions ;;
  history)       cmd_history ;;
  backup)        cmd_backup ;;
  restore)       cmd_restore "${POSITIONAL[0]:-}" ;;
  list-backups)  cmd_list_backups ;;
  logs)          cmd_logs "${POSITIONAL[0]:-}" ;;
  prune)         cmd_prune ;;
  help|"")       usage ;;
  *)             err "Unknown command: ${COMMAND}"; usage; exit 1 ;;
esac
