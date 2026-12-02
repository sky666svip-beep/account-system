# syntax=docker/dockerfile:1.7

# 阶段 1：基础镜像与 pnpm 环境
FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN apk add --no-cache libc6-compat \
  && corepack enable \
  && corepack prepare pnpm@11.3.0 --activate

# 阶段 2：安装依赖（利用 lockfile 缓存层）
FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# 阶段 3：构建 Next.js Standalone 产物
FROM base AS builder
WORKDIR /app
ARG NEXT_PUBLIC_APP_NAME="账户门户"
ARG NEXT_PUBLIC_APP_NAME_EN="Account Portal"
ARG NEXT_PUBLIC_APP_CODE="ACCOUNT PORTAL"
ARG NEXT_PUBLIC_APP_TAGLINE="高并发企业级账户基础设施与个人工作空间"
ARG NEXT_PUBLIC_APP_TAGLINE_EN="High-concurrency enterprise account foundation & personal workspace"
ARG NEXT_PUBLIC_LOCALE_COOKIE_NAME="portal_locale"
ARG NEXT_PUBLIC_APP_DEMO_MODE=false
ENV NEXT_TELEMETRY_DISABLED=1
ENV NEXT_PUBLIC_APP_NAME=${NEXT_PUBLIC_APP_NAME}
ENV NEXT_PUBLIC_APP_NAME_EN=${NEXT_PUBLIC_APP_NAME_EN}
ENV NEXT_PUBLIC_APP_CODE=${NEXT_PUBLIC_APP_CODE}
ENV NEXT_PUBLIC_APP_TAGLINE=${NEXT_PUBLIC_APP_TAGLINE}
ENV NEXT_PUBLIC_APP_TAGLINE_EN=${NEXT_PUBLIC_APP_TAGLINE_EN}
ENV NEXT_PUBLIC_LOCALE_COOKIE_NAME=${NEXT_PUBLIC_LOCALE_COOKIE_NAME}
ENV NEXT_PUBLIC_APP_DEMO_MODE=${NEXT_PUBLIC_APP_DEMO_MODE}
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN mkdir -p public && pnpm build

# 阶段 4：精简生产运行镜像（非 root 用户）
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

RUN apk add --no-cache libc6-compat \
  && addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server.js"]
