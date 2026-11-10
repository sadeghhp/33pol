#!/usr/bin/env bash
# Job: frontend. Runs inside the toolbox.
set -euo pipefail

root="$(pwd)"
web="${root}/src/33pol.Admin.Web"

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
npm run typecheck
npm test
npm run build
node ../../scripts/check-rate-limit-help.mjs
node ../../build/check-admin-bundle-gates.mjs

# Playwright starts the gateway through build/run-admin-e2e-gateway.sh. Chromium is
# already in the image, so there is no `playwright install` step.
bash "${root}/.gitlab-ci-files/scripts/nuget-restore.sh" ../../33pol.sln --source "${NUGET_SOURCE}"
ADMIN_E2E_PORT=5050 npm run test:e2e

cd "${root}"
node build/check-admin-perf-gates.mjs
