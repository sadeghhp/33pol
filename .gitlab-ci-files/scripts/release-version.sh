#!/usr/bin/env bash
# Job: release_version. Runs on the RUNNER HOST.
#
# Every main pipeline builds a release, so the version cannot come from a tag
# somebody pushes. It is RELEASE_LINE (MAJOR.MINOR, set in .gitlab-ci.yml) with the
# pipeline IID as the patch number: unique, increasing, and known before anything
# is built. Writes release.env, which the job publishes as a dotenv report.
set -euo pipefail

line="${RELEASE_LINE:?release-version: RELEASE_LINE is not set; it is a variable in .gitlab-ci.yml}"
iid="${CI_PIPELINE_IID:?release-version: CI_PIPELINE_IID is not set; this job runs in a pipeline only}"

if ! [[ "${line}" =~ ^[0-9]+\.[0-9]+$ ]]; then
  echo "release-version: RELEASE_LINE must be MAJOR.MINOR; got: ${line}" >&2
  exit 1
fi

semver="${line}.${iid}"

echo "RELEASE_SEMVER=${semver}" > release.env

echo "Release version: ${semver}"
