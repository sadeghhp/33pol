# Fills the runner host's BuildKit NuGet cache before build_prod builds the image.
#
# The Dockerfile restores into a BuildKit cache mount (target /root/.nuget/packages).
# On a host where that cache is empty, the restore through the Artifactory mirror
# stalls about two minutes per level of the dependency graph: 8 minutes in
# pipeline 614448, against 3 seconds on a host whose cache is full.
#
# Every runner host already holds the packages in the pol33-ci-nuget volume that
# the toolbox jobs restore into. build_prod copies that volume out and builds this
# file with the copy as its context. A cache mount is shared by its target path
# across every build on the host, so the image build that follows finds the
# packages and skips the mirror for them.
#
# -n keeps a package that is already in the cache: a build running at the same
# time may be reading it.
ARG SDK_IMAGE=mcr.microsoft.com/dotnet/sdk:10.0
FROM ${SDK_IMAGE}
# A new value per job, so the copy runs even when the context is unchanged.
ARG SEED_RUN=
RUN --mount=type=cache,target=/root/.nuget/packages \
    --mount=type=bind,target=/seed \
    cp -rn /seed/. /root/.nuget/packages/ \
    && echo "nuget-seed ${SEED_RUN}: $(ls /root/.nuget/packages | wc -l) packages in the cache"
