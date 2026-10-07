#!/usr/bin/env bash
# Job: dependency_audit. Runs inside the toolbox.
#
# Exit 75 means "the vulnerability feed could not be reached, nothing was checked";
# the job maps it to a warning. Any other failure is a real one.
set -euo pipefail

feed="https://api.nuget.org/v3/index.json"

if ! curl --silent --fail --max-time 20 --output /dev/null "${feed}"; then
  echo "dependency-audit: ${feed} is not reachable from this runner." >&2
  echo "dependency-audit: the internal mirror carries no vulnerability data, so NOTHING WAS AUDITED." >&2
  exit 75
fi

# Restored from the mirror like every other job; only the vulnerability lookup
# below goes to nuget.org.
dotnet restore 33pol.sln

report="${CI_OUT}/vulnerability-audit.txt"
dotnet list 33pol.sln package --vulnerable --include-transitive --source "${feed}" 2>&1 | tee "${report}"

if grep -q "has the following vulnerable" "${report}"; then
  echo "dependency-audit: vulnerable packages reported -- see docs/security.md and vulnerability-audit.txt" >&2
  exit 1
fi
