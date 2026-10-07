#!/usr/bin/env bash
# Jobs: k6_smoke and k6_nightly. Runs inside the toolbox.
#
# perf/ci/run-smoke.sh starts the mock upstream and the gateway on the container's
# own loopback, so two of these on one runner host do not compete for a port.
set -euo pipefail

dotnet restore 33pol.sln
dotnet build src/33pol.App/33pol.App.csproj -c Release

SMOKE_DURATION="${SMOKE_DURATION:-30s}" bash perf/ci/run-smoke.sh
