#!/usr/bin/env bash
# Job: frontend. Runs inside the toolbox.
set -euo pipefail

root="$(pwd)"
web="${root}/src/33pol.Admin.Web"

# The Playwright suite is the e2e job (e2e.sh), split into shards that run side by side.
cd "${web}"
npm ci --ignore-scripts --registry "${NPM_REGISTRY}"
npm run typecheck
npm test
npm run build
node ../../scripts/check-rate-limit-help.mjs
node ../../build/check-admin-bundle-gates.mjs

cd "${root}"
node build/check-admin-perf-gates.mjs
