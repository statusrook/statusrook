FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS build
WORKDIR /workspace
RUN npm install --global pnpm@10.28.0
COPY .npmrc package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY apps/app/package.json ./apps/app/
COPY apps/collector/package.json ./apps/collector/
COPY packages/db/package.json ./packages/db/
COPY packages/shared/package.json ./packages/shared/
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
