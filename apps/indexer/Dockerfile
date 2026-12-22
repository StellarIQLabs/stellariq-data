# stellariq-data: indexer service image.
FROM node:20-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/indexer/package.json apps/indexer/
COPY packages/core/package.json packages/core/
COPY packages/models/package.json packages/models/
COPY packages/protocols/package.json packages/protocols/
COPY packages/prices/package.json packages/prices/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json tsconfig.build.json ./
COPY apps apps
COPY packages packages
COPY database database
RUN npm run build

FROM node:20-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN useradd --create-home --uid 10001 stellariq
COPY package.json package-lock.json ./
COPY apps/indexer/package.json apps/indexer/
COPY packages/core/package.json packages/core/
COPY packages/models/package.json packages/models/
COPY packages/protocols/package.json packages/protocols/
COPY packages/prices/package.json packages/prices/
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY --from=build /app/dist ./dist
COPY --from=build /app/database/migrations ./database/migrations
# Non-root user. The indexer writes nothing to disk, so the image also runs
# with `docker run --read-only --tmpfs /tmp`.
USER stellariq
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.INDEXER_PORT || 4101) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "dist/apps/indexer/src/index.js"]
