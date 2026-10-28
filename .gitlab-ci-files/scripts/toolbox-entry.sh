#!/usr/bin/env bash
# Runs INSIDE the toolbox container, started by toolbox-run.sh.
#
# /src is the runner's checkout, read-only. The job works on a private copy in /work
# and returns files only through /out, exported to the job script as CI_OUT.
set -euo pipefail

job_script="${1:?usage: toolbox-entry.sh <script under .gitlab-ci-files/scripts>}"

export CI_OUT=/out

# The Mofid mirrors every restore goes through. The image already has them as its
# global npm and NuGet config, but the job scripts also name them on each restore,
# so a toolbox image built without them still never reaches npmjs.org or nuget.org.
# The defaults match .gitlab-ci.yml, for a run on a dev box.
export NPM_REGISTRY="${NPM_REGISTRY:-https://repo.mofid.dev/artifactory/api/npm/npm/}"
export NUGET_SOURCE="${NUGET_SOURCE:-https://repo.mofid.dev/artifactory/api/nuget/v3/nuget/index.json}"
# Covers every npm call that does not pass --registry, including the `npm ci` that
# the gateway's MSBuild target runs.
export npm_config_registry="${NPM_REGISTRY}"

# /out is a bind mount of the runner's ci-out/. Whatever lands in it was written by
# root; hand it back, or the runner cannot clean its own workspace.
finish() {
  chown -R "${HOST_UID:-0}:${HOST_GID:-0}" /out 2>/dev/null || true
}
trap finish EXIT

mkdir -p /work
tar -C /src --exclude=./ci-out -cf - . | tar -C /work -xf -
cd /work

bash ".gitlab-ci-files/scripts/${job_script}"
