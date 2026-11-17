# Independent admin console image; no .NET restore, publish or gateway restart.
ARG NODE_IMAGE=node:20-alpine
ARG UI_RUNTIME_IMAGE=nginx:1.28-alpine
FROM ${NODE_IMAGE} AS build
ARG NPM_REGISTRY=
WORKDIR /src
COPY src/33pol.Admin.Web/package*.json src/33pol.Admin.Web/
RUN cd src/33pol.Admin.Web && npm ci --ignore-scripts ${NPM_REGISTRY:+--registry "$NPM_REGISTRY"}
COPY src/33pol.Admin.Web/ src/33pol.Admin.Web/
RUN cd src/33pol.Admin.Web && npm run build

FROM ${UI_RUNTIME_IMAGE}
COPY deploy/ui/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/src/33pol.App/wwwroot/admin/ /usr/share/nginx/html/admin/
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=6 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/admin/index.html || exit 1
