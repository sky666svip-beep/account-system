# 变更日志 (Changelog)

本文件遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 规范，并配合语义化版本号记录项目关键变更。

## [Unreleased]

### 新增 (Added)
- **OIDC 验签与 Webhook 防重放封装**：`packages/shared` 及双端 `sdk.ts` 新增 `verifyOidcIdToken`、`verifyWebhookDelivery` 与 `createCacheWebhookReplayStore`，覆盖 OIDC Discovery/JWKS 验证及消费端时间戳窗口+幂等重放拦截。
- **数据库语句超时保护**：新增环境变量 `DB_STATEMENT_TIMEOUT_MS`（默认 `15000` 毫秒，设为 `0` 可禁用以兼容禁止连接启动参数的 PgBouncer）。
- **数据库清理离线容器化任务**：`apps/admin/Dockerfile` 新增 `db-cleanup.mjs` 单文件无依赖打包，`docker-compose.yml` 新增 `--profile cleanup` 的只读非 root `db-cleanup` 一次性任务容器。
- **Monorepo 模块边界保护与文档资产**：`apps/portal`、`apps/admin` 与 `packages/shared` 的 `eslint.config.mjs` 新增 `no-restricted-imports` 规则阻止跨应用直连及共享包反向依赖；新增 [SECURITY.md](./SECURITY.md) 与 [CHANGELOG.md](./CHANGELOG.md)。
- **后台高内聚仓储模块化拆分**：将原单体 `apps/admin/src/server/repositories/portal-governance.repository.ts` 拆分为 `portal-user-governance.repository.ts`、`portal-session-governance.repository.ts`、`portal-audit-query.repository.ts`、`portal-overview-query.repository.ts` 及 `portal-governance.shared.ts`，原文件路径保留为向后兼容聚合适配层，调用方服务已直连领域仓储。

### 变更与安全加固 (Changed & Security)
- **强制 JWT 受众与会话撤销即时生效**：`verifySessionToken` 强制要求门户令牌携带 `aud === "portal"`；门户 `getAuthenticatedUser` 移除个人资料缓存对会话校验的短路，每次鉴权均联查 `user_sessions` 状态；后台 `getAuthenticatedAdmin` 在 Redis 黑名单不可用时自动降级查询数据库并支持异步回填。
- **限流器、CSRF 与 SSRF 纵深加固**：`packages/shared/src/cache/rate-limiter.ts` 在 Redis 失败时降级为进程内滑动窗口限流；`verifyCsrfOrigin` 在缺失 `Origin` 头时回退检查 `Referer` 来源；Webhook 出站请求升级为 `postWebhookWithPinnedDns`（DNS Pinning + TLS SNI + `3xx` 重定向拦截），单事件批量分发与待投递轮询均限制并发上限为 `10`。
- **生产默认 HSTS 与预检增强**：`@account-system/shared/next-config` 在 `NODE_ENV=production` 下默认开启 HSTS（可通过 `ENABLE_HSTS="false"` 显式关闭）；双端运行时启动接入 `runProductionPreflight` fail-fast；`preflight.ts` 新增 `METRICS_BEARER_TOKEN_WEAK` 阻断，以及 `HTTPS_WITHOUT_TRUST_PROXY`、`ADMIN_INIT_PASSWORD_DEFAULT` 生产告警与中英双语映射；`db:seed` / `db:seed:admin` 在生产环境下严格拦截默认或弱口令。
- **容器运行时与供应链加固**：`docker-compose.yml` 强制必填敏感密钥、`db`/`redis` 默认仅监听 `127.0.0.1`、Redis 开启认证与 `noeviction`、全容器配置 `no-new-privileges:true` 与应用/Worker/清理容器 `cap_drop: ["ALL"]`、`tmpfs: ["/tmp"]` 及只读文件系统（Worker/Cleanup）；`scripts/init-project.mjs` 指定 `--prefix` 时自动生成隔离的 Cookie 名与 `DB_STATEMENT_TIMEOUT_MS`；CI `verify` 阶段新增 `pnpm audit --prod --audit-level=high`；`checkDbHealth` 升级为核心业务表 `to_regclass` 存在性检查，Drizzle Schema 与迁移快照同步收录 3 条 `pg_trgm` GIN 索引。

## [3.0.0]

### 新增 (Added)
- **企业级 IAM 与通用账户底座**：发布 `packages/shared`、`apps/portal` 与 `apps/admin` 三包协同 `3.0.0` 版本及双端 OpenAPI 3.1.0 契约。
- **百万级索引与游标体系**：落地 PostgreSQL 19 + `pg_trgm` GIN 三元组索引（邮箱/显示名/IP）、复合全序 Keyset 游标分页与 OWASP CSV 公式注入中和流式导出（CSV/JSONL）。
- **OAuth 2.0 / OIDC 与 Webhook 平台**：内置按需 OAuth 2.0 / 通用 OIDC 账号绑定与登录骨架、AES-256-GCM + HMAC-SHA256 Webhook 引擎与指数退避重试 Worker。
- **可观测性与跨端 E2E**：内置 Kubernetes `/api/live` `/api/ready` 探针、Bearer 鉴权 Prometheus `/api/metrics` 端点、Playwright 跨端真浏览器 E2E 套件与 GitHub Actions 双段 CI 流水线。
