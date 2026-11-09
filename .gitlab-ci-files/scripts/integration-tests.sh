#!/usr/bin/env bash
# Job: integration_tests, one shard per INTEGRATION_SHARD. Runs inside the toolbox.
#
# Integration.Tests runs its tests one at a time (xunit.runner.json), so the suite
# is split across parallel jobs by namespace and class name instead. The shards are
# built so every test lands in exactly one of them:
#
#   admin-a  Admin rate-limit, overview, model and provider classes
#   admin-b  every other Admin class
#   rest     everything outside the Admin namespace
#
# A new Admin class goes to admin-b unless its name matches an admin-a prefix.
set -euo pipefail

shard="${INTEGRATION_SHARD:?INTEGRATION_SHARD is not set}"
ns="FullyQualifiedName~Pol33.Integration.Tests.Admin."
admin_a_prefixes=(AdminRateLimit AdminScopedRateLimit AdminScheduledRateLimit
                  AdminOverview AdminModel ConfiguredRateLimit Provider OpenRouter)

case "${shard}" in
  admin-a)
    any=""
    for p in "${admin_a_prefixes[@]}"; do any+="${any:+|}FullyQualifiedName~.Admin.${p}"; done
    filter="${ns}&(${any})"
    ;;
  admin-b)
    filter="${ns}"
    for p in "${admin_a_prefixes[@]}"; do filter+="&FullyQualifiedName!~.Admin.${p}"; done
    ;;
  rest)
    filter="FullyQualifiedName!~Pol33.Integration.Tests.Admin."
    ;;
  *)
    echo "integration-tests: unknown INTEGRATION_SHARD ${shard}" >&2
    exit 1
    ;;
esac

save_coverage() {
  if [[ -d TestResults ]]; then
    find TestResults -name coverage.cobertura.xml -exec cp --parents {} "${CI_OUT}/" \; || true
  fi
}
trap save_coverage EXIT

# shellcheck source=build-solution.sh
source .gitlab-ci-files/scripts/build-solution.sh

echo "integration-tests: shard ${shard}, filter ${filter}"
dotnet test tests/33pol.Integration.Tests/33pol.Integration.Tests.csproj -c Release --no-build \
  --filter "${filter}" \
  --collect:"XPlat Code Coverage" \
  --results-directory ./TestResults
