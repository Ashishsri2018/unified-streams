# syntax=docker/dockerfile:1

# Stage 1: Dependencies
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# Stage 2: Build
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build

# Stage 3: Production dependencies
FROM build AS prod-deps
RUN npm prune --omit=dev --no-audit --no-fund

# Stage 4: Runtime
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=7000 \
    DATA_DIR=/data \
    SNAPSHOT_DIR=/tmp/unified-streams \
    HOME=/tmp/unified-streams \
    TMPDIR=/tmp/unified-streams/tmp \
    MALLOC_ARENA_MAX=1 \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright

RUN mkdir -p /tmp/unified-streams/tmp \
    && apt-get update \
    && apt-get install -y --no-install-recommends dumb-init gosu ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
RUN npx playwright install --with-deps chromium \
    && npm cache clean --force \
    && chown -R node:node /opt/ms-playwright \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/dist ./dist
COPY config ./config
COPY assets ./assets
COPY scripts ./scripts
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# Copy vendored files and snapshots needed at runtime
COPY src/fleets/sa7 ./dist/fleets/sa7
COPY src/fleets/nuvio/snapshot ./dist/fleets/nuvio/snapshot
COPY src/fleets/vega/providers-baseline ./dist/fleets/vega/providers-baseline

# Baked per image build; scopes persisted stats history on platforms without
# a deployment ID (Railway provides RAILWAY_DEPLOYMENT_ID instead).
RUN date -u +%Y%m%dT%H%M%SZ > build-id.txt

RUN chmod 755 /usr/local/bin/docker-entrypoint.sh \
    && mkdir -p /data /tmp/unified-streams/sa7 /tmp/unified-streams/nuvio /tmp/unified-streams/vega /tmp/unified-streams/tmp \
    && chown -R node:node /data /tmp/unified-streams

# Entrypoint starts as root so it can prepare the (root-owned) volume mount
# at /data, then drops to node via gosu. See docker-entrypoint.sh.
EXPOSE 7000

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "scripts/healthcheck.mjs"]

ENTRYPOINT ["dumb-init", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "dist/index.js"]
