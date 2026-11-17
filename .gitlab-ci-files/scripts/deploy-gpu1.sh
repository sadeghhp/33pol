#!/usr/bin/env bash
# Job: deploy_gateway_gpu1. Runs on the GPU1 HOST, as the runner's user.
#
# The runner's own clone is only where the commit comes from. The deployment lives
# in a fixed checkout (GPU1_DEPLOY_DIR) that also holds what git does not: .env,
# config/models.json, the encrypted upstream keys, and the .deploy state that
# rollback reads. So this moves that checkout to the pipeline's commit and runs the
# deploy script there, with the image build_prod pushed.
set -euo pipefail

deploy_dir="${GPU1_DEPLOY_DIR:-/opt/33pol}"
version="${RELEASE_SEMVER:?deploy-gpu1: RELEASE_SEMVER is not set; this job needs release_version}"
image="${REPO_URL:?deploy-gpu1: REPO_URL is not set}/${CI_PROJECT_NAMESPACE}/33pol/prod:${version}"

if [[ ! -f "${deploy_dir}/deploy/docker/.env" ]]; then
  echo "deploy-gpu1: ${deploy_dir} is not an installed checkout (no deploy/docker/.env)." >&2
  echo "deploy-gpu1: set GPU1_DEPLOY_DIR to the directory the gateway was installed from." >&2
  exit 1
fi

# The compose file, alert rules and dashboards are read from the checkout, so they
# have to match the image. A tracked file edited on the host would be overwritten
# by the checkout; stop and show it instead.
dirty="$(git -C "${deploy_dir}" status --porcelain --untracked-files=no)"
# The first independent UI deploy installs the routing before this checkout is advanced.
# Accept that one generated change only when it is exactly the config being deployed now.
if cmp -s "${deploy_dir}/deploy/haproxy/haproxy.cfg" "${CI_PROJECT_DIR}/deploy/haproxy/haproxy.cfg"; then
  dirty="$(git -C "${deploy_dir}" status --porcelain --untracked-files=no -- . ':(exclude)deploy/haproxy/haproxy.cfg')"
fi
if [[ -n "${dirty}" ]]; then
  echo "deploy-gpu1: tracked files in ${deploy_dir} were changed on the host:" >&2
  echo "${dirty}" >&2
  echo "deploy-gpu1: commit them upstream or discard them, then retry the job." >&2
  exit 1
fi

# Fetched from the runner's clone, so the checkout needs no GitLab credential of
# its own. The job sets GIT_DEPTH=0: a shallow source can refuse this fetch.
git -C "${deploy_dir}" fetch --quiet "${CI_PROJECT_DIR}" HEAD
# Git refuses to switch commits with an unstaged config change even if its bytes match the
# target. Stage only that already-verified generated file; checkout then preserves its inode
# (and the running edge's bind mount) because the index already matches the target commit.
if cmp -s "${deploy_dir}/deploy/haproxy/haproxy.cfg" "${CI_PROJECT_DIR}/deploy/haproxy/haproxy.cfg"; then
  git -C "${deploy_dir}" add -- deploy/haproxy/haproxy.cfg
fi
git -C "${deploy_dir}" checkout --quiet --detach FETCH_HEAD

echo "${REPO_PASSWORD}" | docker login -u "${REPO_USER}" --password-stdin "${REPO_URL}"

"${deploy_dir}/deploy/docker/33pol-deploy.sh" deploy --image "${image}" --version "${version}" --yes
"${deploy_dir}/deploy/docker/33pol-deploy.sh" status
