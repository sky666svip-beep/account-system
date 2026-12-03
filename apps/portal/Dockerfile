# syntax=docker/dockerfile:1.7

# 阶段 1：基础镜像与 pnpm 环境（与 CI 锁定一致版本）
FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN apk add --no-cache libc6-compat \
  && corepack enable \
  && corepack prepare pnpm@11.3.0 --activate

# 阶段 2：安装 Monorepo 全工作区依赖（仅依赖清单层，最大化缓存命中率）
FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/portal/package.json ./apps/portal/package.json
COPY apps/admin/package.json ./apps/admin/package.json
RUN pnpm install --frozen-lockfile

# 阶段 3：构建用户账户门户（apps/portal）Next.js Standalone 产物
FROM deps AS builder
WORKDIR /app
ARG NEXT_PUBLIC_APP_NAME="账户门户"
ARG NEXT_PUBLIC_APP_NAME_EN="Account Portal"
ARG NEXT_PUBLIC_APP_CODE="ACCOUNT PORTAL"
ARG NEXT_PUBLIC_APP_TAGLINE="高并发企业级账户基础设施与个人工作空间"
ARG NEXT_PUBLIC_APP_TAGLINE_EN="High-concurrency enterprise account foundation & personal workspace"
ARG NEXT_PUBLIC_LOCALE_COOKIE_NAME="portal_locale"
ARG NEXT_PUBLIC_APP_DEMO_MODE=false
ARG NEXT_PUBLIC_DEMO_EMAIL=""
ARG NEXT_PUBLIC_DEMO_PASSWORD=""
ENV NEXT_TELEMETRY_DISABLED=1
ENV NEXT_PUBLIC_APP_NAME=${NEXT_PUBLIC_APP_NAME}
ENV NEXT_PUBLIC_APP_NAME_EN=${NEXT_PUBLIC_APP_NAME_EN}
ENV NEXT_PUBLIC_APP_CODE=${NEXT_PUBLIC_APP_CODE}
ENV NEXT_PUBLIC_APP_TAGLINE=${NEXT_PUBLIC_APP_TAGLINE}
ENV NEXT_PUBLIC_APP_TAGLINE_EN=${NEXT_PUBLIC_APP_TAGLINE_EN}
ENV NEXT_PUBLIC_LOCALE_COOKIE_NAME=${NEXT_PUBLIC_LOCALE_COOKIE_NAME}
ENV NEXT_PUBLIC_APP_DEMO_MODE=${NEXT_PUBLIC_APP_DEMO_MODE}
ENV NEXT_PUBLIC_DEMO_EMAIL=${NEXT_PUBLIC_DEMO_EMAIL}
ENV NEXT_PUBLIC_DEMO_PASSWORD=${NEXT_PUBLIC_DEMO_PASSWORD}
COPY . .
RUN mkdir -p apps/portal/public && pnpm --filter @account-system/portal build

# 阶段 4：精简生产运行镜像（非 root 用户，适配 outputFileTracingRoot="../../"）
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

RUN apk add --no-cache libc6-compat \
  && addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/apps/portal/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/portal/.next/static ./apps/portal/.next/static
COPY --from=builder --chown=nextjs:nodejs /app/apps/portal/public ./apps/portal/public

USER nextjs

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "apps/portal/server.js"]
