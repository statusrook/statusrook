FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
WORKDIR /workspace
RUN npm install --global pnpm@10.28.0
COPY .npmrc package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/app/package.json ./apps/app/
COPY apps/collector/package.json ./apps/collector/
COPY packages/db/package.json ./packages/db/
COPY packages/shared/package.json ./packages/shared/
COPY packages/shared/src ./packages/shared/src
COPY tests/feasibility/package.json ./tests/feasibility/
RUN pnpm install --frozen-lockfile
COPY providers ./providers
COPY packages/db ./packages/db
COPY apps/app ./apps/app
COPY apps/collector/src ./apps/collector/src
COPY docs/api/openapi.json ./docs/api/openapi.json
COPY tests/integration ./tests/integration
USER node
CMD ["node", "--test", "tests/integration/*.test.mjs"]
