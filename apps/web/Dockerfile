# syntax=docker/dockerfile:1
# Build from the repository root:
#   docker build -f apps/web/Dockerfile -t ghcr.io/ez4puljin/bto-web:local .
ARG NODE_IMAGE=node:26-trixie-slim
ARG CADDY_IMAGE=caddy:2.11-alpine
# 1: the image also serves the staff app's browser copy under /m/ (ADR-0301, the iPhones' app) and
# the stores' app «Оргил»'s under /orgil/ (ADR-0303; /bto300/ before 2026-12-10); the centre's compose sets it. 0: the
# office's pages alone (the till server's kiosk, CI's images).
ARG STAFF_WEB=0
ARG PNPM_VERSION=11.28.2

FROM ${NODE_IMAGE} AS build
ARG PNPM_VERSION
ENV CI=true pnpm_config_verify_deps_before_run=false
RUN npm install --global --no-audit --no-fund "pnpm@${PNPM_VERSION}"
WORKDIR /repo
# Dependencies first, from the manifests alone (2026-11-27): this layer is reused while no
# package.json or the lockfile changes, so an update of the code downloads nothing (the npm registry
# timed out for 10-20 minutes a build). Every workspace package.json is listed here
# (deploy/store/auto-deploy.test.sh checks it); node_modules never enters the context (.dockerignore).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
COPY packages/api-client/package.json packages/api-client/
COPY packages/fin-contract/package.json packages/fin-contract/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prefer-offline --store-dir /pnpm/store --filter "@tugeel/web..."
COPY . .
RUN pnpm --filter "@tugeel/web..." run build

# The staff app built for the browser (Expo's web export, about half a minute), in its own stage
# beside the office's build so neither waits for the other; its dependencies are their own layer.
FROM ${NODE_IMAGE} AS staff-web-1
ARG PNPM_VERSION
ENV CI=true pnpm_config_verify_deps_before_run=false
RUN npm install --global --no-audit --no-fund "pnpm@${PNPM_VERSION}"
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
COPY packages/api-client/package.json packages/api-client/
COPY packages/fin-contract/package.json packages/fin-contract/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prefer-offline --store-dir /pnpm/store --filter "@tugeel/mobile..."
COPY . .
RUN pnpm --filter @tugeel/mobile run web:export && mv apps/mobile/dist-web /staff-web \
 && cd apps/mobile && node scripts/web-export.mjs --variant customer && mv dist-web-bto300 /store-web

# Without the copy: an empty folder, so the last stage reads the same either way.
FROM ${CADDY_IMAGE} AS staff-web-0
RUN mkdir /staff-web /store-web

FROM staff-web-${STAFF_WEB} AS staff-web

FROM ${CADDY_IMAGE}
LABEL org.opencontainers.image.source="https://github.com/ez4puljin/Bto"
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
RUN caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
COPY --from=build /repo/apps/web/dist /srv
COPY --from=staff-web /staff-web /srv/m
COPY --from=staff-web /store-web /srv/orgil
EXPOSE 8080
# --start-period/--start-interval: looked at every second while it starts, so an update that waits
# for the door to be healthy goes on at once instead of after the first 30-second tick (2026-12-16).
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --start-interval=1s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
