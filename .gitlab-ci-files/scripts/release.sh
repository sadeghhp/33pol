#!/usr/bin/env bash
# Job: release. Runs on the GPU1 HOST, after deploy_gateway_gpu1 succeeded.
#
# Creates the GitLab release v<version> on the deployed commit, which also creates
# the tag. So a v* tag on this remote means "this commit was rolled out to gpu1".
set -euo pipefail

semver="${RELEASE_SEMVER:?release: RELEASE_SEMVER is not set; this job needs release_version}"
tag="v${semver}"
api="${CI_API_V4_URL:?release: CI_API_V4_URL is not set}/projects/${CI_PROJECT_ID}/releases"

# Deploying the same pipeline again (a rollback to it, say) reaches this job a
# second time. The release is already there and still names the right commit.
status="$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
  --header "JOB-TOKEN: ${CI_JOB_TOKEN}" "${api}/${tag}")"
if [[ "${status}" == "200" ]]; then
  echo "Release ${tag} already exists; nothing to do."
  exit 0
fi

# Notes: what merged since the release before this one. The job sets GIT_DEPTH=0,
# so the history and the earlier tags are here.
previous="$(git describe --tags --abbrev=0 --match 'v[0-9]*' HEAD 2>/dev/null || true)"
{
  echo "Deployed to gpu1 by pipeline ${CI_PIPELINE_URL}."
  echo ""
  echo "**Container:** \`${REPO_URL}/${CI_PROJECT_NAMESPACE}/33pol/prod:${semver}\`"
  echo ""
  if [[ -n "${previous}" ]]; then
    echo "**Changes since ${previous}:**"
    echo ""
    git log --no-merges --format='- %s (%h)' "${previous}..HEAD"
  else
    echo "See CHANGELOG.md for what changed."
  fi
} > release-notes.md

# Form fields, not JSON: curl url-encodes the notes itself, so nothing here has to
# escape them.
echo "Creating release ${tag} on ${CI_COMMIT_SHA}"
curl --fail --silent --show-error --output /dev/null \
  --header "JOB-TOKEN: ${CI_JOB_TOKEN}" \
  --data-urlencode "name=${tag}" \
  --data-urlencode "tag_name=${tag}" \
  --data-urlencode "ref=${CI_COMMIT_SHA}" \
  --data-urlencode "description@release-notes.md" \
  "${api}"

echo "Released ${tag}: ${CI_PROJECT_URL}/-/releases/${tag}"
