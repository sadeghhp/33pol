# The image every containerised CI job runs in. Built on the runner by
# scripts/toolbox-run.sh; see .toolbox.yml for why one image and not several.
#
# The base is the Playwright image because its Chromium is the one part that cannot
# be added afterwards: the browser download host is not reachable from a runner. Its
# version comes from the admin console's package-lock.json, so a Playwright bump
# rebuilds this image with the matching browser instead of failing at launch.
ARG REGISTRY=docker.mofid.dev
ARG PLAYWRIGHT_VERSION
ARG DOTNET_SDK_TAG=10.0
ARG K6_TAG=1.3.0

FROM ${REGISTRY}/mcr.microsoft.com/dotnet/sdk:${DOTNET_SDK_TAG} AS dotnet
FROM ${REGISTRY}/grafana/k6:${K6_TAG} AS k6
FROM ${REGISTRY}/koalaman/shellcheck-alpine:stable AS shellcheck

FROM ${REGISTRY}/mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble

ARG APT_MIRROR=http://frepo.mofid.dc/repository/ubuntu
ARG NPM_REGISTRY=https://repo.mofid.dev/artifactory/api/npm/npm/
ARG NUGET_SOURCE=https://repo.mofid.dev/artifactory/api/nuget/v3/nuget/index.json

# python3 runs the coverage gate, the operator script tests and the k6 mock upstream;
# libicu is the one native library the copied SDK needs that is worth naming.
RUN rm -f /etc/apt/sources.list.d/* \
    && printf 'deb %s noble main\ndeb %s noble-updates main\ndeb %s noble-security main\n' \
         "${APT_MIRROR}" "${APT_MIRROR}" "${APT_MIRROR}" > /etc/apt/sources.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends python3 curl ca-certificates libicu74 \
    && rm -rf /var/lib/apt/lists/*

# The SDK is self-contained under /usr/share/dotnet, so it is copied, not installed:
# there is no .NET 10 package on the Ubuntu mirror.
COPY --from=dotnet /usr/share/dotnet /usr/share/dotnet
RUN ln -s /usr/share/dotnet/dotnet /usr/bin/dotnet
COPY --from=k6 /usr/bin/k6 /usr/local/bin/k6
COPY --from=shellcheck /bin/shellcheck /usr/local/bin/shellcheck

ENV DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1 \
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1 \
    NUGET_PACKAGES=/root/.nuget/packages \
    NUGET_CERT_REVOCATION_MODE=offline \
    npm_config_update_notifier=false

# Global, so that every npm and dotnet call a job makes -- including the `npm ci` the
# gateway's own build runs -- resolves through the mirrors without being told to.
RUN npm config set --global registry "${NPM_REGISTRY}" \
    && npm install --global bats@1.13.0 \
    && mkdir -p /root/.nuget/NuGet \
    && printf '%s\n' \
         '<?xml version="1.0" encoding="utf-8"?>' \
         '<configuration>' \
         '  <packageSources>' \
         '    <clear />' \
         "    <add key=\"mirror\" value=\"${NUGET_SOURCE}\" protocolVersion=\"3\" />" \
         '  </packageSources>' \
         '</configuration>' > /root/.nuget/NuGet/NuGet.Config
