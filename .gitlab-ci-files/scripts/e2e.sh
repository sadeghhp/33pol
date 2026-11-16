#!/usr/bin/env bash
# Job: e2e, one shard of the Playwright suite. Runs inside the toolbox.
#
# The suite shares one gateway's state (keys, tenants, CORS, limits) inside a run, so
# within a shard it stays on one worker. Speed comes from shards instead: each job of
# `parallel:` starts its own gateway in its own container and runs a slice of the spec
# files (--shard=<CI_NODE_INDEX>/<CI_NODE_TOTAL>).
set -euo pipefail

root="$(pwd)"
web="${root}/src/33pol.Admin.Web"
index="${CI_NODE_INDEX:-1}"
total="${CI_NODE_TOTAL:-1}"

# The Playwright report and traces are the only way to read an e2e failure, and
# they exist only when something failed.
save_reports() {
  local dir
  for dir in playwright-report test-results; do
    if [[ -d "${web}/${dir}" ]]; then
      cp -r "${web}/${dir}" "${CI_OUT}/" || true
    fi
  done
}
trap save_reports EXIT

cd "${web}"
npm ci --ignore-scripts --registry "${NPM_REGISTRY}"
# The gateway serves the built console from wwwroot/admin.
npm run build

# Playwright starts the gateway through build/run-admin-e2e-gateway.sh. Chromium is
# already in the image, so there is no `playwright install` step.
bash "${root}/.gitlab-ci-files/scripts/nuget-restore.sh" ../../33pol.sln --source "${NUGET_SOURCE}"
echo "e2e: shard ${index} of ${total}"
ADMIN_E2E_PORT=5050 npm run test:e2e -- --shard="${index}/${total}"
