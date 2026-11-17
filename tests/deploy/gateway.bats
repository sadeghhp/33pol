#!/usr/bin/env bats

setup() {
  root="$(cd "${BATS_TEST_DIRNAME}/../.." && pwd)"
  export CI_PROJECT_DIR="${BATS_TEST_TMPDIR}/runner" GPU1_DEPLOY_DIR="${BATS_TEST_TMPDIR}/installed"
  export RELEASE_SEMVER=2.2.123 REPO_URL=registry.test CI_PROJECT_NAMESPACE=team REPO_USER=test REPO_PASSWORD=test
  export DEPLOY_CALLS="${BATS_TEST_TMPDIR}/deploy-calls"
  mkdir -p "${CI_PROJECT_DIR}/deploy/haproxy" "${CI_PROJECT_DIR}/deploy/docker" "${BATS_TEST_TMPDIR}/bin"
  git -C "${CI_PROJECT_DIR}" init -q
  git -C "${CI_PROJECT_DIR}" config user.name Test
  git -C "${CI_PROJECT_DIR}" config user.email test@example.invalid
  sed '/BEGIN independent admin UI routing/,/END independent admin UI routing/d; /BEGIN independent admin UI backend/,/END independent admin UI backend/d' \
    "${root}/deploy/haproxy/haproxy.cfg" > "${CI_PROJECT_DIR}/deploy/haproxy/haproxy.cfg"
  cat > "${CI_PROJECT_DIR}/deploy/docker/33pol-deploy.sh" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "${DEPLOY_CALLS}"
SH
  chmod +x "${CI_PROJECT_DIR}/deploy/docker/33pol-deploy.sh"
  git -C "${CI_PROJECT_DIR}" add .
  git -C "${CI_PROJECT_DIR}" commit -qm old
  git clone -q "${CI_PROJECT_DIR}" "${GPU1_DEPLOY_DIR}"
  touch "${GPU1_DEPLOY_DIR}/deploy/docker/.env"
  cp "${root}/deploy/haproxy/haproxy.cfg" "${CI_PROJECT_DIR}/deploy/haproxy/haproxy.cfg"
  git -C "${CI_PROJECT_DIR}" commit -qam new
  # The UI job installed this routing while the host was still at the old commit.
  cp "${root}/deploy/haproxy/haproxy.cfg" "${GPU1_DEPLOY_DIR}/deploy/haproxy/haproxy.cfg"
  printf '#!/usr/bin/env bash\nexit 0\n' > "${BATS_TEST_TMPDIR}/bin/docker"
  chmod +x "${BATS_TEST_TMPDIR}/bin/docker"
  export PATH="${BATS_TEST_TMPDIR}/bin:${PATH}"
}

@test "gateway deploy accepts first UI routing and advances checkout without replacing config inode" {
  before="$(stat -c %i "${GPU1_DEPLOY_DIR}/deploy/haproxy/haproxy.cfg")"
  run bash "${root}/.gitlab-ci-files/scripts/deploy-gpu1.sh"
  [ "${status}" -eq 0 ]
  [ "$(git -C "${GPU1_DEPLOY_DIR}" rev-parse HEAD)" = "$(git -C "${CI_PROJECT_DIR}" rev-parse HEAD)" ]
  [ -z "$(git -C "${GPU1_DEPLOY_DIR}" status --porcelain --untracked-files=no)" ]
  [ "${before}" = "$(stat -c %i "${GPU1_DEPLOY_DIR}/deploy/haproxy/haproxy.cfg")" ]
  grep -q 'deploy --image registry.test/team/33pol/prod:2.2.123' "${DEPLOY_CALLS}"
}

@test "gateway still refuses other tracked host edits after first UI deploy" {
  echo '# host edit' >> "${GPU1_DEPLOY_DIR}/deploy/docker/33pol-deploy.sh"
  before="$(git -C "${GPU1_DEPLOY_DIR}" rev-parse HEAD)"
  run bash "${root}/.gitlab-ci-files/scripts/deploy-gpu1.sh"
  [ "${status}" -ne 0 ]
  [ "${before}" = "$(git -C "${GPU1_DEPLOY_DIR}" rev-parse HEAD)" ]
  [ ! -e "${DEPLOY_CALLS}" ]
}
