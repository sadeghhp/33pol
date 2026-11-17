#!/usr/bin/env bats

setup() {
  root="$(cd "${BATS_TEST_DIRNAME}/../.." && pwd)"
  export CI_PROJECT_DIR="${root}" GPU1_DEPLOY_DIR="${BATS_TEST_TMPDIR}/installed"
  export RELEASE_SEMVER=2.2.123 REPO_URL=registry.test CI_PROJECT_NAMESPACE=team
  export REPO_USER=test REPO_PASSWORD=test
  export DOCKER_LOG="${BATS_TEST_TMPDIR}/docker.log"
  mkdir -p "${GPU1_DEPLOY_DIR}/deploy/haproxy" "${GPU1_DEPLOY_DIR}/deploy/docker/.deploy" "${BATS_TEST_TMPDIR}/bin"
  # Simulate an old installation, without either independent UI block.
  sed '/BEGIN independent admin UI routing/,/END independent admin UI routing/d; /BEGIN independent admin UI backend/,/END independent admin UI backend/d' \
    "${root}/deploy/haproxy/haproxy.cfg" > "${GPU1_DEPLOY_DIR}/deploy/haproxy/haproxy.cfg"
  printf 'CURRENT_VERSION=2.2.100\n' > "${GPU1_DEPLOY_DIR}/deploy/docker/.deploy/state.env"
  cp "${GPU1_DEPLOY_DIR}/deploy/haproxy/haproxy.cfg" "${BATS_TEST_TMPDIR}/before.cfg"
  export PATH="${BATS_TEST_TMPDIR}/bin:${PATH}"
  cat > "${BATS_TEST_TMPDIR}/bin/docker" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf '%s | %s\n' "${UI_IMAGE:-}" "$*" >> "${DOCKER_LOG}"
case "$1" in
  ps) echo edge-id ;;
  network) echo 33pol_default ;;
  inspect) echo registry.test/team/33pol/ui:2.2.122 ;;
  exec)
    if [[ "$*" == *'haproxy -c'* && "${FAIL_CONFIG:-}" == true ]]; then exit 1; fi
    if [[ "$*" == *'nc 127.0.0.1 9999'* ]]; then
      if [[ "${FAIL_EDGE:-}" == true ]]; then echo 'admin_ui,ui,,,,,,,,,,,,,,,,DOWN';
      else echo 'admin_ui,ui,,,,,,,,,,,,,,,,UP'; fi
    fi
    ;;
  compose)
    shift 5
    case "$1" in
      ps) if [[ "${EXISTING_UI:-}" == true ]]; then echo old-ui-id; fi ;;
      up) if [[ "${FAIL_UP:-}" == true && "${UI_IMAGE}" == *:2.2.123 ]]; then exit 1; fi ;;
    esac
    ;;
esac
SH
  printf '#!/usr/bin/env bash\nexit 0\n' > "${BATS_TEST_TMPDIR}/bin/sleep"
  # A UI deploy must not check out or change the backend repository.
  printf '#!/usr/bin/env bash\necho "unexpected git command" >&2\nexit 99\n' > "${BATS_TEST_TMPDIR}/bin/git"
  chmod +x "${BATS_TEST_TMPDIR}/bin/"*
}

@test "first UI deploy installs routes without touching gateway or version state" {
  run bash "${root}/.gitlab-ci-files/scripts/deploy-ui-gpu1.sh"
  [ "${status}" -eq 0 ]
  cmp "${root}/deploy/haproxy/haproxy.cfg" "${GPU1_DEPLOY_DIR}/deploy/haproxy/haproxy.cfg"
  [ "$(cat "${GPU1_DEPLOY_DIR}/deploy/docker/.deploy/state.env")" = CURRENT_VERSION=2.2.100 ]
  ! grep -E 'up .*gateway|33pol-deploy|--remove-orphans' "${DOCKER_LOG}"
  grep -q 'kill -s HUP edge-id' "${DOCKER_LOG}"
}

@test "repeated UI deploy keeps routing identical and does not reload edge" {
  cp "${root}/deploy/haproxy/haproxy.cfg" "${GPU1_DEPLOY_DIR}/deploy/haproxy/haproxy.cfg"
  run bash "${root}/.gitlab-ci-files/scripts/deploy-ui-gpu1.sh"
  [ "${status}" -eq 0 ]
  cmp "${root}/deploy/haproxy/haproxy.cfg" "${GPU1_DEPLOY_DIR}/deploy/haproxy/haproxy.cfg"
  ! grep -q 'kill -s HUP' "${DOCKER_LOG}"
}

@test "invalid edge candidate leaves installed config and UI untouched" {
  export FAIL_CONFIG=true
  run bash "${root}/.gitlab-ci-files/scripts/deploy-ui-gpu1.sh"
  [ "${status}" -ne 0 ]
  cmp "${BATS_TEST_TMPDIR}/before.cfg" "${GPU1_DEPLOY_DIR}/deploy/haproxy/haproxy.cfg"
  ! grep -q 'up -d' "${DOCKER_LOG}"
}

@test "failed UI startup restores the previously running image" {
  export EXISTING_UI=true FAIL_UP=true
  run bash "${root}/.gitlab-ci-files/scripts/deploy-ui-gpu1.sh"
  [ "${status}" -ne 0 ]
  grep -q 'ui:2.2.122 | compose .* up -d --no-deps --wait' "${DOCKER_LOG}"
  cmp "${BATS_TEST_TMPDIR}/before.cfg" "${GPU1_DEPLOY_DIR}/deploy/haproxy/haproxy.cfg"
}

@test "failed edge health restores original routing and removes first UI" {
  export FAIL_EDGE=true
  run bash "${root}/.gitlab-ci-files/scripts/deploy-ui-gpu1.sh"
  [ "${status}" -ne 0 ]
  cmp "${BATS_TEST_TMPDIR}/before.cfg" "${GPU1_DEPLOY_DIR}/deploy/haproxy/haproxy.cfg"
  grep -q 'rm -sf ui' "${DOCKER_LOG}"
}

@test "UI routing merge preserves other host-specific routes" {
  echo '# local host route retained' >> "${GPU1_DEPLOY_DIR}/deploy/haproxy/haproxy.cfg"
  run bash "${root}/.gitlab-ci-files/scripts/deploy-ui-gpu1.sh"
  [ "${status}" -eq 0 ]
  grep -q '# local host route retained' "${GPU1_DEPLOY_DIR}/deploy/haproxy/haproxy.cfg"
}
