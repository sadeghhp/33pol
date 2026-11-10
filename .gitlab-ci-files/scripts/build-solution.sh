#!/usr/bin/env bash
# Sourced by build-test.sh and integration-tests.sh: the admin console assets, then
# a Release build of the solution. Runs inside the toolbox.
#
# The gateway serves the admin console from wwwroot, so the assets are built first
# and the solution build is told not to build them again.
(cd src/33pol.Admin.Web && npm ci --ignore-scripts --registry "${NPM_REGISTRY}" && npm run build)
node build/check-admin-assets.mjs

bash .gitlab-ci-files/scripts/nuget-restore.sh 33pol.sln --source "${NUGET_SOURCE}"
dotnet build 33pol.sln -c Release --no-restore -p:SkipFrontendBuild=true
