# ---- build stage ----
# The bundle is architecture-independent: build it once on the build host
# instead of once per target platform under emulation.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# The release tag, so the console links the docs of its own release (empty: main).
ARG VITE_KUBEAST_VERSION=
ENV VITE_KUBEAST_VERSION=$VITE_KUBEAST_VERSION
# Bundling monaco-editor exceeds Node's default heap.
RUN NODE_OPTIONS=--max-old-space-size=4096 npm run build
# The notices go with the image: public/licenses is in dist already, the npm packages' own are collected here.
RUN node scripts/collect-licenses.mjs

# ---- serve stage ----
# nginx-unprivileged: uid 101, pid/temp under /tmp, non-privileged port.
# Published as nginx/nginx-unprivileged from 1.31.7 on (nginxinc/ is archived);
# the same tag as the chart's images.gateway.
FROM nginx/nginx-unprivileged:1.31.11-alpine3.24
# Apply the OS package fixes published after the base image was built; the
# release gate fails on fixed CRITICAL/HIGH CVEs (pcre2 10.48 → 10.49, 2026-10).
USER root
RUN apk upgrade --no-cache
USER nginx
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 5173
