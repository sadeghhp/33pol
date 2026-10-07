#!/usr/bin/env bash
# Runs on the RUNNER HOST (or a dev box): builds the toolbox image and runs one job
# script inside it. See ../.toolbox.yml for the design.
#
#   bash .gitlab-ci-files/scripts/toolbox-run.sh <script under .gitlab-ci-files/scripts>
set -euo pipefail

job_script="${1:?usage: toolbox-run.sh <script under .gitlab-ci-files/scripts>}"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="${CI_PROJECT_DIR:-$(cd "${here}/../.." && pwd)}"
ci_dir="${root}/.gitlab-ci-files"
registry="${MIRROR_REGISTRY:-docker.mofid.dev}"

if [[ ! -f "${ci_dir}/scripts/${job_script}" ]]; then
  echo "toolbox-run: no such job script: ${ci_dir}/scripts/${job_script}" >&2
  exit 1
fi

# The Playwright image tag has to match the locked @playwright/test exactly, or the
# browser the test runner looks for is not the one in the image.
lock="${root}/src/33pol.Admin.Web/package-lock.json"
pw_version="$(sed -n '/"node_modules\/@playwright\/test": {/,/}/s/.*"version": "\([^"]*\)".*/\1/p' "${lock}" | head -n 1)"
if [[ -z "${pw_version}" ]]; then
  echo "toolbox-run: could not read the @playwright/test version from ${lock}" >&2
  exit 1
fi

image="33pol-ci-toolbox:playwright-${pw_version}"
build_args=(--build-arg "REGISTRY=${registry}" --build-arg "PLAYWRIGHT_VERSION=${pw_version}")
if [[ -n "${NPM_REGISTRY:-}" ]]; then
  build_args+=(--build-arg "NPM_REGISTRY=${NPM_REGISTRY}")
fi
if [[ -n "${NUGET_SOURCE:-}" ]]; then
  build_args+=(--build-arg "NUGET_SOURCE=${NUGET_SOURCE}")
fi

echo "toolbox-run: building ${image}"
DOCKER_BUILDKIT=1 docker build --tag "${image}" "${build_args[@]}" \
  --file "${ci_dir}/toolbox.Dockerfile" "${ci_dir}"

out="${root}/ci-out"
rm -rf "${out}"
mkdir -p "${out}"

# A cancelled job kills this shell, not the container it started. The name lets the
# trap remove it either way.
name="33pol-ci-${CI_JOB_ID:-local-$$}"
cleanup() {
  docker rm --force "${name}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# Forwarded by NAME: `-e NAME` passes the variable through only when it is set, and
# a value never appears on a command line.
forward=()
for var in CI CI_API_V4_URL CI_COMMIT_SHA CI_COMMIT_TAG CI_JOB_TOKEN CI_PIPELINE_IID \
           CI_PROJECT_ID CI_PROJECT_NAMESPACE CI_PROJECT_URL \
           COVERAGE_THRESHOLDS K6_BASE_URL K6_MODEL PROJECT_DIR RELEASE_ASSEMBLY_VERSION \
           RELEASE_SEMVER REPO_DIR REPO_URL SMOKE_DURATION STAGING_INFERENCE_API_KEY; do
  forward+=(-e "${var}")
done

# The two named volumes keep the NuGet and npm download caches between jobs on a
# host; both tools lock their cache, so concurrent jobs can share them.
echo "toolbox-run: running ${job_script}"
docker run --rm --init --name "${name}" --shm-size=1g \
  -v "${root}:/src:ro" \
  -v "${out}:/out" \
  -v pol33-ci-nuget:/root/.nuget/packages \
  -v pol33-ci-npm:/root/.npm \
  -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
  "${forward[@]}" \
  "${image}" bash /src/.gitlab-ci-files/scripts/toolbox-entry.sh "${job_script}"
