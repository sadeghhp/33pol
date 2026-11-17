#!/usr/bin/env bash
# Job: deploy_ui_gpu1. No gateway checkout, container replacement, DB backup or state change.
set -euo pipefail

root="${CI_PROJECT_DIR:?deploy-ui: CI_PROJECT_DIR is not set}"
deploy_dir="${GPU1_DEPLOY_DIR:-/opt/33pol}"
version="${RELEASE_SEMVER:?deploy-ui: this job needs release_version}"
export UI_IMAGE="${REPO_URL:?}/${CI_PROJECT_NAMESPACE:?}/33pol/ui:${version}"
compose="${root}/deploy/ui/docker-compose.yml"
edge_config="${deploy_dir}/deploy/haproxy/haproxy.cfg"
[[ -f "${edge_config}" ]] || { echo "deploy-ui: no installed edge config at ${edge_config}" >&2; exit 1; }

# Locate the existing edge and its network without reading or changing gateway version state.
edge="$(docker ps -q --filter label=com.docker.compose.project=33pol --filter label=com.docker.compose.service=edge)"
[[ -n "${edge}" && "${edge}" != *$'\n'* ]] || { echo "deploy-ui: expected one running 33pol edge" >&2; exit 1; }
export GATEWAY_NETWORK
GATEWAY_NETWORK="$(docker network ls --filter label=com.docker.compose.project=33pol --filter label=com.docker.compose.network=default --format '{{.Name}}')"
[[ -n "${GATEWAY_NETWORK}" && "${GATEWAY_NETWORK}" != *$'\n'* ]] || { echo "deploy-ui: expected one gateway network" >&2; exit 1; }
dc() { docker compose -p 33pol-ui -f "${compose}" "$@"; }
old_id="$(dc ps -q ui)"
old_image=""
if [[ -n "${old_id}" ]]; then old_image="$(docker inspect --format '{{.Config.Image}}' "${old_id}")"; fi

tmp="$(mktemp -d)"
cp "${edge_config}" "${tmp}/original.cfg"
config_written=false
ui_changed=false
success=false
cleanup() {
  local status=$?
  trap - EXIT
  if [[ "${success}" != true ]]; then
    echo "deploy-ui: failed; restoring previous UI and edge configuration" >&2
    if [[ "${config_written}" == true ]]; then
      cat "${tmp}/original.cfg" > "${edge_config}"
      docker kill -s HUP "${edge}" >/dev/null || true
    fi
    if [[ "${ui_changed}" == true ]]; then
      if [[ -n "${old_image}" ]]; then
        UI_IMAGE="${old_image}" dc up -d --no-deps --wait --wait-timeout 90 ui || true
      else
        dc rm -sf ui || true
      fi
    fi
  fi
  docker exec "${edge}" rm -f /tmp/33pol-ui-candidate.cfg >/dev/null 2>&1 || true
  rm -rf "${tmp}"
  exit "${status}"
}
trap cleanup EXIT

# On older installs add just the UI blocks, preserving custom host routes and the inode of the
# bind-mounted file. Check inside the existing edge before changing its mounted configuration.
awk -f "${root}/.gitlab-ci-files/scripts/ui-edge-routing.awk" \
  "${root}/deploy/haproxy/haproxy.cfg" "${edge_config}" > "${tmp}/candidate.cfg"
docker cp "${tmp}/candidate.cfg" "${edge}:/tmp/33pol-ui-candidate.cfg"
docker exec "${edge}" haproxy -c -q -f /tmp/33pol-ui-candidate.cfg

echo "${REPO_PASSWORD}" | docker login -u "${REPO_USER}" --password-stdin "${REPO_URL}"
dc pull ui
ui_changed=true
dc up -d --no-deps --wait --wait-timeout 90 ui

if ! cmp -s "${tmp}/candidate.cfg" "${edge_config}"; then
  config_written=true
  cat "${tmp}/candidate.cfg" > "${edge_config}"
  docker kill -s HUP "${edge}" >/dev/null
fi

# Wait for Docker DNS and HAProxy's health check, not only for nginx's local healthcheck.
ready=false
for ((attempt=0; attempt<45; attempt++)); do
  if printf 'show stat\n' | docker exec -i "${edge}" nc 127.0.0.1 9999 \
       | awk -F, '$1 == "admin_ui" && $2 == "ui" && $18 == "UP" { up=1 } END { exit !up }'; then
    ready=true
    break
  fi
  sleep 2
done
[[ "${ready}" == true ]] || { echo "deploy-ui: edge did not mark the UI healthy" >&2; exit 1; }
success=true
echo "Deployed UI ${version}; gateway containers and version state were not changed."
