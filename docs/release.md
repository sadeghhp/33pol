# Release process

This document describes how maintainers cut a **versioned** release of 33pol on GitHub.

## Prerequisites

| Requirement | Notes |
|-------------|--------|
| Merge rights on `main` | Release tags should point at commits on `main` |
| GitHub Actions enabled | Workflows: [ci.yml](../.github/workflows/ci.yml), [release.yml](../.github/workflows/release.yml), [docker-image.yml](../.github/workflows/docker-image.yml) |
| GHCR package access | Images publish to `ghcr.io/<owner>/33pol` using `GITHUB_TOKEN` (`packages: write`) |
| Public package (optional) | For anonymous `docker pull`, set the GHCR package visibility to **public** in GitHub Packages settings |

Recommended: enable branch protection on `main` requiring the **CI / build-test** check (from [ci-reusable.yml](../.github/workflows/ci-reusable.yml)).

## Version source of truth

- Default version in [Directory.Build.props](../Directory.Build.props): `Version` and `InformationalVersion` (currently aligned with GA **2.0.0**).
- **Tagged releases** override MSBuild version at publish time from the git tag (`v2.0.0` → `2.0.0`) so the container, tarball, and `GET /` JSON `version` field match.

## Cutting a release

1. **Bump version** in `Directory.Build.props` if the next release is not already reflected there.
2. **Update** [CHANGELOG.md](../CHANGELOG.md) under `## [x.y.z]` with user-facing changes.
3. Merge to `main` and confirm [CI](../.github/workflows/ci.yml) is green.
4. Create and push an annotated tag:
   ```bash
   git tag -a v2.0.0 -m "Release 2.0.0"
   git push origin v2.0.0
   ```
5. Watch the [Release workflow](../.github/workflows/release.yml) on GitHub Actions.

Tag format must match `vMAJOR.MINOR.PATCH` (optional prerelease suffix, e.g. `v2.0.0-rc.1`).

## What the Release workflow produces

| Artifact | Location |
|----------|----------|
| Container image | `ghcr.io/<owner>/33pol:2.0.0`, `:2.0`, and exact semver tag |
| Binary bundle | GitHub Release asset `33pol-gateway-2.0.0-linux-x64.tar.gz` (framework-dependent; requires [.NET 10 ASP.NET runtime](https://dotnet.microsoft.com/download) on the host — not self-contained) |
| Release notes | [CHANGELOG](../CHANGELOG.md) section for that version + generated notes |

**Rolling `main` builds** (not a formal release) publish `ghcr.io/<owner>/33pol:latest` via [docker-image.yml](../.github/workflows/docker-image.yml) only. Do not rely on `latest` in production; pin a semver tag.

## Releasing from GitLab (git.mofid.dev)

On the internal remote nobody pushes a tag. Every pipeline on `main` builds a release from
[.gitlab-ci.yml](../.gitlab-ci.yml) and offers to deploy it; the tag is created after the deploy. No
tarball is built, which stays on GitHub.

The version is `RELEASE_LINE` (a variable in `.gitlab-ci.yml`, currently `2.2`) with the pipeline IID
as the patch number, for example `2.2.41`. Raise `RELEASE_LINE` in a commit to start a new line.

| Job | What it does |
|-----|--------------|
| `frontend`, `build_test`, `integration_tests`, `coverage`, `prometheus_rules`, `install_scripts` | The same gate as a merge request |
| `release_version` | Works out the version and hands it to the jobs below |
| `build_prod` | Builds one image stamped with that version and pushes it as `docker.mofid.dev/trading-system/33pol/prod:<version>`, `stage:v<pipeline iid>` and `stage:latest` |
| `deploy_gpu1` | Manual. On the gpu1 runner, pulls that image and rolls it out with `33pol-deploy.sh deploy --image` (see [deploy/docker/README.md](../deploy/docker/README.md#deploying-an-image-ci-built)) |
| `release` | Runs by itself after a successful deploy: creates the tag `v<version>` and a GitLab release listing the commits since the previous tag |

A pipeline nobody deploys leaves an image and no tag, so the tags on this remote are the versions
that reached gpu1. Playing `deploy_gpu1` on an older pipeline rolls gpu1 back to that version.

Rolling images from `main` also go to `docker.mofid.dev/trading-system/33pol/stage` as
`v<pipeline iid>` and `latest`; the security scan reads `latest`.

A `v*` tag pushed by hand starts no pipeline on this remote.

One-time project settings the pipeline depends on:

- **Protected tags:** `v*` is protected for Maintainers, and `release` creates the tag with the rights
  of whoever played `deploy_gpu1`. A Developer can deploy, but their `release` job fails.
- **Pipeline schedule** on `main` with `DEVSECOPS_PIPELINE=true`: the security scans, which are also
  the only dependency audit on this remote.

## Verify a release

```bash
# Container
docker pull ghcr.io/<owner>/33pol:2.0.0
# A release image is Production, and a Production gateway refuses to start without a database:
# with no key store it can authenticate nobody. For a throwaway version check, say so explicitly —
# this serves inference anonymously and keeps the control plane closed. Never do this for a real
# deployment; mount a database instead (see deploy/docker/README.md).
docker run --rm -p 8080:8080 \
  -e Gateway__Security__AllowAnonymous=true \
  -e Gateway__Security__KeyPepper=release-verification-pepper \
  ghcr.io/<owner>/33pol:2.0.0
curl -s http://localhost:8080/ | jq .version

# Tarball (from GitHub Releases; install ASP.NET 10 runtime on host first)
tar -xzf 33pol-gateway-2.0.0-linux-x64.tar.gz
cd gateway
export ASPNETCORE_URLS=http://+:8080
export Gateway__ModelsConfigPath=/path/to/models.json
# Same rule as above: a version check opts in, a deployment configures a database instead.
export Gateway__Security__AllowAnonymous=true
export Gateway__Security__KeyPepper=release-verification-pepper
dotnet 33pol.App.dll
```

Helm:

```bash
helm upgrade --install 33pol deploy/helm/33pol \
  --set image.repository=ghcr.io/<owner>/33pol \
  --set image.tag=2.0.0 \
  --set gateway.existingSecret=33pol-gateway   # Secret with keyPepper + adminApiKey (required)
```

## Rollback

- Redeploy the previous semver image tag or reinstall from the prior GitHub Release asset.
- Database migrations are forward-only; rollback planning is operator-specific (restore backup or stay on new schema).

## Troubleshooting

| Symptom | Action |
|---------|--------|
| Release workflow failed on `ci` | Fix tests on `main`, delete the tag locally/remote, re-tag after green CI |
| GHCR 403 | Confirm `packages: write` and org policy allowing Actions to publish |
| Empty release notes body | Ensure `CHANGELOG.md` has a `## [x.y.z]` section matching the tag version |
| Duplicate image push on tag | Only `release.yml` should run on `v*` tags; `docker-image.yml` must not list tag triggers |
