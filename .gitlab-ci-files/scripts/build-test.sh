#!/usr/bin/env bash
# Job: build_test. Runs inside the toolbox.
#
# Every test project except Integration.Tests, which runs one test at a time and so
# gets its own sharded job (integration-tests.sh). The coverage gate reads the
# results of both, in the coverage job.
set -euo pipefail

save_coverage() {
  if [[ -d TestResults ]]; then
    find TestResults -name coverage.cobertura.xml -exec cp --parents {} "${CI_OUT}/" \; || true
  fi
}
trap save_coverage EXIT

# shellcheck source=build-solution.sh
source .gitlab-ci-files/scripts/build-solution.sh
node scripts/check-rate-limit-help.mjs
node build/check-admin-bundle-gates.mjs

# One solution-wide run keeps the test projects running side by side. The filter
# leaves Integration.Tests with nothing to run.
dotnet test 33pol.sln -c Release --no-build \
  --filter "FullyQualifiedName!~Pol33.Integration.Tests." \
  --collect:"XPlat Code Coverage" \
  --results-directory ./TestResults

python3 -m unittest discover -s tests/scripts -p "test_*.py"
