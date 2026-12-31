FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS workspace
WORKDIR /workspace
RUN npm install --global pnpm@10.28.0
COPY .npmrc package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY apps/app/package.json ./apps/app/
COPY apps/collector/package.json ./apps/collector/
COPY packages/db/package.json ./packages/db/
COPY packages/shared/package.json ./packages/shared/
COPY packages/shared/src ./packages/shared/src

FROM workspace AS build
RUN pnpm install --frozen-lockfile
COPY providers ./providers
COPY apps/collector/tsconfig.json ./apps/collector/
COPY apps/collector/src ./apps/collector/src
RUN pnpm --filter @statusrook/collector run build

FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS foundation
WORKDIR /opt/statusrook
ENV NODE_ENV=production
COPY LICENSE NOTICE ./
COPY --from=build /workspace/apps/collector/dist ./dist
USER node
CMD ["node", "dist/index.js"]

FROM workspace AS production-dependencies
RUN pnpm --filter @statusrook/collector... install --prod --frozen-lockfile

# Wolfi glibc 2.44-r37 includes the CP1255/CP1258 fix for CVE-2026-146838.
FROM cgr.dev/chainguard/glibc-dynamic@sha256:1b4cf2ab0f4b5757fa656026cc2aec75a823fd535f22aca7dc55249ffc3ed4d2 AS runtime
WORKDIR /opt/statusrook
ENV NODE_ENV=production
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY LICENSE NOTICE ./
COPY LICENSES ./LICENSES
COPY --from=production-dependencies /workspace/node_modules ./node_modules
COPY --from=production-dependencies /workspace/apps/collector/node_modules ./apps/collector/node_modules
COPY --from=production-dependencies /workspace/packages/db/node_modules ./packages/db/node_modules
COPY --from=production-dependencies /workspace/packages/shared ./packages/shared
COPY packages/db/package.json ./packages/db/
COPY packages/db/src ./packages/db/src
COPY apps/collector/package.json ./apps/collector/
COPY apps/collector/src ./apps/collector/src
COPY --from=build /workspace/providers ./providers
COPY --from=build /workspace/apps/collector/dist/catalog.json ./catalog.json
ARG STATUSROOK_REVISION=development
ENV STATUSROOK_REVISION=${STATUSROOK_REVISION}
USER 65532:65532
CMD ["node", "apps/collector/src/worker.mjs"]
