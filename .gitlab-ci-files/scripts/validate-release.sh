#!/usr/bin/env bash
# Job: validate_release. Runs on the RUNNER HOST.
#
# Writes release.env, which the job publishes as a dotenv report.
set -euo pipefail

ref="${CI_COMMIT_TAG:?validate-release: CI_COMMIT_TAG is not set; this job runs on tags only}"
semver="${ref#v}"

if ! [[ "${semver}" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$ ]]; then
  echo "validate-release: tag must be vMAJOR.MINOR.PATCH (optional -prerelease); got: ${ref}" >&2
  exit 1
fi

# MSBuild Version must be numeric x.y.z; prerelease and build metadata go in
# InformationalVersion only.
assembly_version="${semver%%-*}"
assembly_version="${assembly_version%%+*}"

# A docker tag cannot contain "+". A prerelease gets its exact tag only: moving the
# X.Y tag to a release candidate would hand it to everyone pinned to that line.
image_tags="${semver//+/-}"
if [[ "${semver}" == "${assembly_version}" ]]; then
  image_tags="${image_tags} ${assembly_version%.*}"
fi

{
  echo "RELEASE_SEMVER=${semver}"
  echo "RELEASE_ASSEMBLY_VERSION=${assembly_version}"
  echo "RELEASE_IMAGE_TAGS=${image_tags}"
} > release.env

echo "Release version: ${semver} (assembly ${assembly_version}); image tags: ${image_tags}"
