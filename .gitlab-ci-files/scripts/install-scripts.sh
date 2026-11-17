#!/usr/bin/env bash
# Job: install_scripts. Runs inside the toolbox.
set -euo pipefail

export SHELLCHECK_OPTS="-e SC1091 -e SC2034 -e SC2120 -e SC2119"
shellcheck -S error scripts/install-33pol.sh scripts/install/install-33pol.sh scripts/install/lib/*.sh \
  scripts/host-health/ubuntu-healthcheck.sh scripts/host-health/lib/*.sh \
  perf/ci/*.sh \
  .gitlab-ci-files/scripts/*.sh

bats tests/install/
bats tests/host-health/
bats tests/deploy/
