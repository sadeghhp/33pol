#!/usr/bin/env bash
# `dotnet restore "$@"`, one at a time per runner host. Runs inside the toolbox.
#
#   bash .gitlab-ci-files/scripts/nuget-restore.sh 33pol.sln --source "${NUGET_SOURCE}"
#
# Every toolbox job on a host restores into the same pol33-ci-nuget volume. NuGet's
# own lock does not cover that: its lock files live in the container's temp dir, so
# two containers unpack the same package at once and one of them fails half-way
# (pipeline 615185: "Could not find file .../microsoft.codecoverage/17.14.0/0w3r4hyc.fqn").
# The lock below is a file IN the volume, so it is one lock across every container
# on the host. Only the restore waits; builds and tests still run side by side.
set -euo pipefail

cache="${NUGET_PACKAGES:-/root/.nuget/packages}"
lock="${cache}/.33pol-restore.lock"
# A cold restore through the mirror can take minutes; a holder that is stuck longer
# than this is a bug, and failing says so instead of hanging until the job timeout.
wait_seconds="${NUGET_RESTORE_LOCK_WAIT:-1200}"

mkdir -p "${cache}"
exec 9>>"${lock}"
echo "nuget-restore: waiting for the host restore lock"
if ! flock --wait "${wait_seconds}" 9; then
  echo "nuget-restore: no restore lock after ${wait_seconds}s (${lock})" >&2
  exit 1
fi
echo "nuget-restore: lock held, restoring"
dotnet restore "$@"
