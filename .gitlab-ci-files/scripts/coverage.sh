#!/usr/bin/env bash
# Job: coverage. Runs inside the toolbox.
#
# The per-assembly thresholds, over the coverage of build_test and every
# integration_tests shard together. The job moves those artifacts from ci-out/ to
# coverage-in/ before the toolbox starts, because toolbox-run.sh empties ci-out/.
set -euo pipefail

bash build/check-coverage.sh coverage-in
