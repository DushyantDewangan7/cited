# syntax=docker/dockerfile:1
# Build context: the repository root.
FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@10.31.0 --activate
WORKDIR /repo

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter "@cited/api..."
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @cited/api build \
 && pnpm --filter @cited/api deploy --prod --legacy /out

FROM node:24-bookworm-slim AS run
ENV NODE_ENV=production
# On AWS Lambda this extension turns invocations into HTTP requests to the server below
# (response streaming for answers; queue drains for the worker). Elsewhere it never starts.
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 /lambda-adapter /opt/extensions/lambda-adapter
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/package.json ./package.json
COPY --from=build /repo/apps/api/dist ./dist
RUN mkdir -p /data/files && chown -R node:node /data
USER node
EXPOSE 4000
# Migrations run on every start; each file applies once, under an advisory lock.
CMD ["sh", "-c", "node dist/migrate.js && exec node dist/index.js"]
