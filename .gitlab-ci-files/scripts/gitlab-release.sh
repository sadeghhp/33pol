#!/usr/bin/env bash
# Job: gitlab_release. Runs inside the toolbox.
#
# Publishes the framework-dependent gateway bundle, uploads it to the project's
# generic package registry and creates the GitLab release for the tag.
set -euo pipefail

version="${RELEASE_SEMVER:?gitlab-release: RELEASE_SEMVER is not set; validate_release must run first}"
assembly="${RELEASE_ASSEMBLY_VERSION:?gitlab-release: RELEASE_ASSEMBLY_VERSION is not set}"
tag="${CI_COMMIT_TAG:?gitlab-release: CI_COMMIT_TAG is not set}"

dotnet publish src/33pol.App/33pol.App.csproj \
  -c Release \
  -o artifacts/gateway \
  -p:Version="${assembly}" \
  -p:InformationalVersion="${version}" \
  -p:UseAppHost=false

# The demo registry must never reach a release artefact. Its two routes point at the
# gateway's own listen address, answer their own health probe, and so report healthy
# forever -- a fresh install would come up with two fictional working backends. The
# csproj keeps it out of publish; this is the check that the csproj still does.
if [[ -e artifacts/gateway/config/models.json ]]; then
  echo "gitlab-release: config/models.json is present in the publish output; the development" \
       "registry must not ship in a release artefact" >&2
  exit 1
fi

bundle="33pol-gateway-${version}-linux-x64.tar.gz"
tar -czf "${CI_OUT}/${bundle}" -C artifacts gateway

# "+" is legal in semver and in a package version, but not bare in a URL path.
url_version="${version//+/%2B}"
package_url="${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/packages/generic/33pol-gateway/${url_version}/${bundle//+/%2B}"

echo "Uploading ${bundle}"
curl --fail --silent --show-error \
  --header "JOB-TOKEN: ${CI_JOB_TOKEN}" \
  --upload-file "${CI_OUT}/${bundle}" \
  "${package_url}"
echo

body=""
if [[ -f CHANGELOG.md ]]; then
  body="$(awk -v ver="${version}" '
    BEGIN { found=0 }
    $0 ~ "^## \\[" ver "\\]" || $0 ~ "^## " ver "($| )" { found=1; next }
    found && /^## / { exit }
    found { print }
  ' CHANGELOG.md)"
fi
if [[ -z "${body// }" ]]; then
  body="See repository CHANGELOG.md for release notes."
fi

image="${REPO_URL}/${CI_PROJECT_NAMESPACE}/${PROJECT_DIR}/${REPO_DIR}:${version//+/-}"
{
  printf '%s\n\n' "${body}"
  echo "**Container:**"
  echo '```'
  echo "docker pull ${image}"
  echo '```'
  echo ""
  echo "**Binary bundle:** \`${bundle}\` (framework-dependent; requires ASP.NET runtime 10 -- see docs/release.md)."
} > release-notes.md

# python builds the payload so that the notes are JSON-escaped by a JSON encoder.
python3 - "${tag}" "${bundle}" "${package_url}" <<'PY' > release-payload.json
import json
import sys

tag, bundle, package_url = sys.argv[1:4]
with open("release-notes.md", encoding="utf-8") as notes:
    description = notes.read()

json.dump({
    "name": tag,
    "tag_name": tag,
    "description": description,
    "assets": {"links": [{"name": bundle, "url": package_url, "link_type": "package"}]},
}, sys.stdout)
PY

echo "Creating release ${tag}"
curl --fail --silent --show-error \
  --header "JOB-TOKEN: ${CI_JOB_TOKEN}" \
  --header "Content-Type: application/json" \
  --data @release-payload.json \
  "${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/releases" > /dev/null

echo "Released ${tag}: ${CI_PROJECT_URL}/-/releases/${tag}"
