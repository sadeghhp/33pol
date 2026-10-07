#!/usr/bin/env bash
# Job: npm_audit. Runs inside the toolbox.
#
# The npm mirror does not hold advisories; it forwards the audit request to
# registry.npmjs.org through an outbound proxy, and that hop fails on its own now
# and then (503 "Forwarding failure", pipeline 593717). So an endpoint error is
# retried, and a finding is not: a finding fails at once, an outage fails only
# after the last attempt, and the two say different things in the log.
set -euo pipefail

cd src/33pol.Admin.Web

attempts=6
for attempt in $(seq 1 "${attempts}"); do
  rc=0
  npm audit --audit-level=high > audit.log 2>&1 || rc=$?

  if ! grep -q "audit endpoint returned an error" audit.log; then
    cat audit.log
    exit "${rc}"
  fi

  echo "npm-audit: attempt ${attempt}/${attempts}: the audit endpoint returned an error" >&2
  grep -m 1 -E "npm warn audit|Forwarding failure" audit.log >&2 || true
  if [[ "${attempt}" -lt "${attempts}" ]]; then
    sleep 20
  fi
done

echo "npm-audit: the audit endpoint stayed unavailable, so NOTHING WAS AUDITED. Retry this job." >&2
exit 1
