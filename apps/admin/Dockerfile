# syntax=docker/dockerfile:1.7

# 阶段 1：基础镜像与 pnpm 环境（与 CI 锁定一致版本）
FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN apk add --no-cache libc6-compat \
  && corepack enable \
  && corepack prepare pnpm@11.3.0 --activate

# 阶段 2：安装 Monorepo 全工作区依赖（仅依赖清单层，与门户镜像共享缓存层）
FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/portal/package.json ./apps/portal/package.json
COPY apps/admin/package.json ./apps/admin/package.json
RUN pnpm install --frozen-lockfile

# 阶段 3：构建配套管理后台（apps/admin）Next.js Standalone 产物
FROM deps AS builder
WORKDIR /app
ARG NEXT_PUBLIC_ADMIN_NAME="账户管理后台"
ARG NEXT_PUBLIC_ADMIN_NAME_EN="Account Admin"
ARG NEXT_PUBLIC_ADMIN_CODE="ADMIN CONSOLE"
ARG NEXT_PUBLIC_ADMIN_TAGLINE="企业级账户基础设施运营监控与安全治理控制台"
ARG NEXT_PUBLIC_ADMIN_TAGLINE_EN="Enterprise account operations, RBAC governance & security audit console"
ARG NEXT_PUBLIC_ADMIN_LOCALE_COOKIE_NAME="admin_locale"
ARG NEXT_PUBLIC_ADMIN_DEMO_MODE=false
ARG NEXT_PUBLIC_ADMIN_DEMO_EMAIL=""
ARG NEXT_PUBLIC_ADMIN_DEMO_PASSWORD=""
ENV NEXT_TELEMETRY_DISABLED=1
ENV NEXT_PUBLIC_ADMIN_NAME=${NEXT_PUBLIC_ADMIN_NAME}
ENV NEXT_PUBLIC_ADMIN_NAME_EN=${NEXT_PUBLIC_ADMIN_NAME_EN}
ENV NEXT_PUBLIC_ADMIN_CODE=${NEXT_PUBLIC_ADMIN_CODE}
ENV NEXT_PUBLIC_ADMIN_TAGLINE=${NEXT_PUBLIC_ADMIN_TAGLINE}
ENV NEXT_PUBLIC_ADMIN_TAGLINE_EN=${NEXT_PUBLIC_ADMIN_TAGLINE_EN}
ENV NEXT_PUBLIC_ADMIN_LOCALE_COOKIE_NAME=${NEXT_PUBLIC_ADMIN_LOCALE_COOKIE_NAME}
ENV NEXT_PUBLIC_ADMIN_DEMO_MODE=${NEXT_PUBLIC_ADMIN_DEMO_MODE}
ENV NEXT_PUBLIC_ADMIN_DEMO_EMAIL=${NEXT_PUBLIC_ADMIN_DEMO_EMAIL}
ENV NEXT_PUBLIC_ADMIN_DEMO_PASSWORD=${NEXT_PUBLIC_ADMIN_DEMO_PASSWORD}
COPY . .
RUN mkdir -p apps/admin/public && pnpm --filter @account-system/admin build

# 阶段 4：精简生产运行镜像（非 root 用户，适配 outputFileTracingRoot="../../"）
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3001
ENV HOSTNAME="0.0.0.0"

RUN apk add --no-cache libc6-compat \
  && addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/apps/admin/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/admin/.next/static ./apps/admin/.next/static
COPY --from=builder --chown=nextjs:nodejs /app/apps/admin/public ./apps/admin/public

USER nextjs

EXPOSE 3001

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3001/api/ready || exit 1

CMD ["node", "apps/admin/server.js"]

# 阶段 5：仅安装 @account-system/shared 生产依赖（零 Next/React/dev 依赖，供独立 Worker 复用）
FROM base AS worker-deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/portal/package.json ./apps/portal/package.json
COPY apps/admin/package.json ./apps/admin/package.json
RUN pnpm install --frozen-lockfile --prod --filter @account-system/shared...

# 阶段 6：使用 esbuild 将 Webhook Worker 与定时清理脚本打包为轻量单文件 ESM 产物
FROM builder AS worker-builder
WORKDIR /app
RUN mkdir -p /app/packages/shared/dist \
  && pnpm exec esbuild packages/shared/src/webhooks/worker.ts \
    --bundle \
    --platform=node \
    --format=esm \
    --packages=external \
    --outfile=/app/packages/shared/dist/webhook-worker.mjs \
  && pnpm exec esbuild packages/shared/src/db/cleanup.ts \
    --bundle \
    --platform=node \
    --format=esm \
    --packages=external \
    --outfile=/app/packages/shared/dist/db-cleanup.mjs

# 阶段 7：精简生产 Webhook Worker 与数据清理运行镜像（非 root 用户，零 dev 依赖）
FROM node:22-alpine AS worker
WORKDIR /app

ENV NODE_ENV=production

RUN apk add --no-cache libc6-compat \
  && addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

COPY --from=worker-deps --chown=nextjs:nodejs /app/package.json ./package.json
COPY --from=worker-deps --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=worker-deps --chown=nextjs:nodejs /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=worker-deps --chown=nextjs:nodejs /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=worker-builder --chown=nextjs:nodejs /app/packages/shared/dist/webhook-worker.mjs ./packages/shared/dist/webhook-worker.mjs
COPY --from=worker-builder --chown=nextjs:nodejs /app/packages/shared/dist/db-cleanup.mjs ./packages/shared/dist/db-cleanup.mjs

USER nextjs

CMD ["node", "packages/shared/dist/webhook-worker.mjs"]
