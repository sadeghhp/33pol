#!/usr/bin/env bash
# Job: k6_smoke. Runs inside the toolbox.
#
# perf/ci/run-smoke.sh starts the mock upstream and the gateway on the container's
# own loopback, so two of these on one runner host do not compete for a port.
set -euo pipefail

bash .gitlab-ci-files/scripts/nuget-restore.sh 33pol.sln --source "${NUGET_SOURCE}"
dotnet build src/33pol.App/33pol.App.csproj -c Release --no-restore

SMOKE_DURATION="${SMOKE_DURATION:-30s}" bash perf/ci/run-smoke.sh
