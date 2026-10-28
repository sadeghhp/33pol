#!/usr/bin/env bash
# Job: build_test. Runs inside the toolbox.
set -euo pipefail

save_coverage() {
  if [[ -d TestResults ]]; then
    find TestResults -name coverage.cobertura.xml -exec cp --parents {} "${CI_OUT}/" \; || true
  fi
}
trap save_coverage EXIT

# The gateway serves the admin console from wwwroot, so the assets are built first
# and the solution build is told not to build them again.
(cd src/33pol.Admin.Web && npm ci --ignore-scripts --registry "${NPM_REGISTRY}" && npm run build)
node build/check-admin-assets.mjs
node scripts/check-rate-limit-help.mjs
node build/check-admin-bundle-gates.mjs

dotnet restore 33pol.sln --source "${NUGET_SOURCE}"
dotnet build 33pol.sln -c Release --no-restore -p:SkipFrontendBuild=true
dotnet test 33pol.sln -c Release --no-build \
  --collect:"XPlat Code Coverage" \
  --results-directory ./TestResults

bash build/check-coverage.sh TestResults

python3 -m unittest discover -s tests/scripts -p "test_*.py"
