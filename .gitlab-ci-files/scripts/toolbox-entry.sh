#!/usr/bin/env bash
# Runs INSIDE the toolbox container, started by toolbox-run.sh.
#
# /src is the runner's checkout, read-only. The job works on a private copy in /work
# and returns files only through /out, exported to the job script as CI_OUT.
set -euo pipefail

job_script="${1:?usage: toolbox-entry.sh <script under .gitlab-ci-files/scripts>}"

export CI_OUT=/out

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
