#!/usr/bin/env bash
# Job: k6_ga_staging. Runs inside the toolbox.
set -euo pipefail

if [[ -z "${K6_BASE_URL:-}" ]]; then
  echo "k6-ga-staging: K6_BASE_URL is empty; set it when starting the pipeline." >&2
  exit 1
fi

# The k6 scripts read these three names.
export BASE_URL="${K6_BASE_URL}"
export MODEL="${K6_MODEL:-gpt-local}"
export API_KEY="${STAGING_INFERENCE_API_KEY:-}"

curl --silent --fail --max-time 30 "${BASE_URL}/health/live"
echo

k6 run perf/k6/scripts/inference-rps.js
STREAM_VUS=50 k6 run perf/k6/scripts/streaming-concurrent.js
k6 run perf/k6/scripts/rate-limit-storm.js
