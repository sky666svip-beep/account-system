# 现代 SaaS 账户基础设施 Monorepo（企业级 IAM 与通用账户底座） · `v3.0.0`

> **企业级封板基线（`v3.0.0`）**：全仓三包（`packages/shared` + `apps/portal` + `apps/admin`）与双端 OpenAPI 3.1.0 契约全面升级至 `3.0.0` —— 在 `v2.0.0` 安全与并发底座之上，完整落地 **`pg_trgm` GIN 百万级模糊检索 + Keyset 游标分页**、**OWASP 防 CSV 公式注入流式导出（CSV / JSONL）**、**后台用户批量治理**、**按需 OAuth 2.0 / 通用 OIDC 第三方登录骨架（基于 `arctic`）**、**HMAC-SHA256 + AES-256-GCM + SSRF 纵深防护 + 指数退避重试 Webhook 事件分发体系**、**全链路零停机密钥轮换（`*_PREVIOUS` + `pnpm webhook:reencrypt`）**、**可选门户非对称 JWT（`EdDSA`/`RS256`）与 `/.well-known/jwks.json` 多服务离线验签**、**Kubernetes `/api/live` `/api/ready` 探针 + Bearer 保护 Prometheus `/api/metrics`**，以及 **Playwright 跨端全自动真浏览器 E2E 套件与双段 CI 流水线**。

面向 **50 万～100 万级注册用户规模** 与 **多项目开箱复用** 设计的现代 SaaS 账户系统双端底座，采用 **pnpm Workspace Monorepo** 统一承载 C 端用户账户门户（`apps/portal`，`:3000`）、配套运营管理后台（`apps/admin`，`:3001`）与共享核心底座（`packages/shared`）。

技术栈：**Next.js 15 (App Router, Standalone) + React 19 + TypeScript 5 + PostgreSQL 19 (Drizzle ORM + `pg_trgm`) + Redis 7 + Tailwind CSS v4 + `arctic` + `prom-client` + Playwright**。双端界面一脉相承瑞士极简锐利设计语言（明暗双模式 + 翡翠绿点缀 + 1px 微边框 + 中英文无闪烁双语），后台额外提供 `ADMIN CONSOLE` 等宽微标与角色徽章用于窗口视觉区分。

---

## 1. Monorepo 架构拓扑

```text
account-system/
├── apps/
│   ├── portal/                      # @account-system/portal (:3000) —— C 端用户账户门户
│   │   ├── Dockerfile               # 独立 Next.js Standalone 容器镜像（HEALTHCHECK -> /api/ready）
│   │   ├── docs/openapi.json        # 门户 OpenAPI 3.1 契约 v3.0.0（22 路由 / 23 端点，含 /.well-known/jwks.json）
│   │   ├── tests/                   # 门户认证/OAuth/防劫持/防自锁/Webhook/探针与 OpenAPI 测试
│   │   └── src/
│   │       ├── server/sdk.ts        # 下游业务模块稳定服务端复用 SDK 出口
│   │       └── ...                  # 登录注册（按需 OAuth/OIDC）、/dashboard、/dashboard/security（含外部身份）
│   └── admin/                       # @account-system/admin  (:3001) —— 配套运营管理后台
│       ├── Dockerfile               # 独立 Next.js Standalone 容器镜像（HEALTHCHECK -> /api/ready）
│       ├── docs/openapi-admin.json  # 后台 OpenAPI 3.1 契约 v3.0.0（35 路由 / 40 端点）
│       ├── tests/                   # 后台游标分页/批量治理/流式导出/Webhook 验签/RBAC 与 OpenAPI 测试
│       └── src/
│           ├── server/sdk.ts        # 下游业务管理模块稳定服务端 SDK 出口
│           ├── lib/config/navigation.ts # 声明式控制台侧栏与面包屑导航注册表（含 /webhooks）
│           └── ...                  # 概览、用户批量管控、安全审计导出、Webhook 集成、管理员 RBAC、系统监控
├── packages/
│   └── shared/                      # @account-system/shared —— 零预构建共享核心底座 (v3.0.0)
│       ├── tests/                   # 独立 Vitest 单测套件（shared-core / shared-db / shared-v3）
│       └── src/
│           ├── types/               # [Edge 安全] 双端全量 TypeScript 契约（含 OAuth/Webhook/批量/探针）
│           ├── utils/               # [Edge 安全] 格式化、跨标签同步、资料完整度、Zod 字段错误解析
│           ├── validations/         # [Edge 安全] 门户/后台 Zod 校验、RBAC 权限映射、Webhook 与安全回跳净化
│           ├── pagination/          # [Edge 安全] Keyset 游标编解码（encodeKeysetCursor / decodeKeysetCursor）
│           ├── export/              # [Web Streams 安全] OWASP CSV 公式注入防线与 O(1) 分批流式导出引擎
│           ├── auth/                # jwt.ts [Edge 安全] + password.ts [Node Argon2id 信号量与排队上限]
│           ├── config/              # [Node/CJS] 集中环境变量校验、生产预检 preflight、Next 安全头工厂
│           ├── db/                  # [Node] 9 表 Schema、PG 19/PGlite 双引擎、advisory-lock 迁移/seed/cleanup/bench
│           ├── cache/               # [Node] Redis 7/双桶 lru-cache、Lua 双窗口滑动窗口限流、原子 CAS 与分布式锁
│           ├── http/                # [Node] 统一错误边界（自动指标埋点）、CSRF 守卫、健康探针、脱敏 JSON 日志
│           ├── webhooks/            # [Node] AES-256-GCM 密文与离线重加密、HMAC-SHA256 验签、SSRF 防护、退避分发与 Worker
│           ├── observability/       # [Node] prom-client 指标注册表、K8s /api/live /api/ready 与 Bearer /api/metrics
│           ├── ui/                  # [Edge 安全] 瑞士极简原语与水合安全 useClientTimeZone / <LocalizedDateTime />
│           └── styles/              # swiss-theme.css 共享设计令牌
├── drizzle/                         # 版本化 SQL 迁移（0000 ~ 0005：9 表、25 条 B-Tree 索引 + 3 条 pg_trgm GIN 索引）
├── e2e/                             # Playwright 跨端全自动真浏览器 E2E 套件（探针/门户/批量治理/导出/Webhook 验签）
├── playwright.config.ts             # Playwright 跨端配置（支持直连已启动服务、Standalone 或自动拉起双端）
├── scripts/                         # init-project.mjs（隔离配置生成）+ generate-jwt-keys.mjs（非对称 JWT 密钥对生成）
├── docker-compose.yml               # PG 19 + Redis 7 + Portal + Admin + webhook-worker (worker) + db-cleanup (cleanup)
├── SECURITY.md                      # 安全漏洞披露规范、纵深防线基线与上线核对清单
├── CHANGELOG.md                     # 版本演进与安全加固变更记录
└── .github/workflows/ci.yml         # 双段自动化 CI：verify（Lint/Audit/Typecheck/Test/Build）-> e2e（PG19+Redis7）
```

### 百万级容量与企业级治理特性

| 维度 | 实现方案 |
| :--- | :--- |
| **主键与索引** | 全 9 张表统一采用应用层 **UUIDv7** 主键消除 B-Tree 页分裂，内置 25 条业务/运营/清理 B-Tree 索引 + 3 条 **`pg_trgm` GIN 三元组索引**（`users_email_trgm_idx`、`users_display_name_trgm_idx`、`security_audit_logs_ip_trgm_idx`），加速 `%keyword%` 模糊检索 |
| **深分页与游标** | 门户审计与后台 4 大列表端点统一支持复合全序 **Keyset 游标分页**（`cursor` / `nextCursor`，妥善处理 `lastLoginAt NULLS LAST`），突破 `offset <= 10,000` 性能天花板且 100% 向后兼容 `offset` |
| **合规流式导出** | 后台安全审计与操作日志支持 **CSV / JSONL 流式导出**（`createBatchedExportStream` 按背压 500 行/批拉取、上限 50,000 行、`O(1)` 内存）；CSV 首块写入 **UTF-8 BOM** 并对全部单元格执行 **OWASP CSV 公式注入中和**（`=`, `+`, `-`, `@`, `\t`, `\r` 及前导空白绕过均前置单引号 `'`），附带每管理员每 5 分钟 10 次独立滑动窗口限流与强制审计留痕 |
| **高频读写优化** | 双端 Edge Middleware 无状态短效 JWT 守卫（`0` 查库）+ Redis 7 Cache-Aside 短缓存 + 活跃会话 5 分钟写削峰（削减 99% 写流量）+ Argon2id 并发信号量保护 |
| **无状态水平扩展** | `portal` 与 `admin` 各自产出独立的 Next.js `output: "standalone"` 容器镜像；支持 `DB_POOL_MAX`、`DB_STATEMENT_TIMEOUT_MS` 与 `DB_PREPARE=false` 无缝接入 PgBouncer 事务级连接池 |

> **容量验证边界提示**：上述索引、Keyset 游标分页、O(1) 流式导出与写削峰均针对 50 万～100 万级注册用户规模完成架构与查询计划设计（可通过 `pnpm db:bench -- --rows=500000` 验证 PG 19 `pg_trgm` GIN 与复合索引执行计划及耗时）；目前仓库尚不包含 100 万行全链路并发压测报告，生产大流量上线前请结合自身业务规格进行端到端基准压测。

---

## 2. 快速启动指南

前置要求：Node.js 22+ 与 `pnpm 11+`（根目录 `package.json` 已声明 `packageManager`）。

```bash
pnpm install
cp .env.example .env.local
```

> **重要提示（双端并发联调 vs PGlite 限制）**：
> - **双端并发联调与 E2E 测试（`pnpm dev` 同时启动门户 `:3000` 与后台 `:3001`）**：必须使用 **本机 PostgreSQL 19** 或 **Docker Compose**。嵌入式 PGlite 依赖单进程文件独占锁，**不支持**两个独立 Node 进程同时读写同一个 `.data/pglite` 目录；且跨端缓存实时失效与 `pg_trgm` GIN 索引需要真实 PostgreSQL 19 + Redis 7。
> - **单端零依赖快速试跑与自动化单测**：运行单一应用（`pnpm dev:portal` 或 `pnpm dev:admin`）或执行 `pnpm test`（基于 `pglite://memory`）时，完全支持嵌入式 PGlite + `REDIS_URL="memory"`（`migrate.ts` 在 PGlite 模式自动通过 `SAVEPOINT` 跳过 `pg_trgm`）。

### 模式 A：连接本机 PostgreSQL 19 + Redis 7（推荐双端并发联调）

1. 运行 `pnpm project:init` 一键生成隔离的 `.env.local`（自动产出双独立 JWT 密钥、`WEBHOOK_ENCRYPTION_KEY`、`METRICS_BEARER_TOKEN`、随机库密码与初始超管密码）。
2. 在本机 PostgreSQL 19 中创建对应 UTF8 数据库。
3. 执行版本化迁移、初始化种子账号并同时启动双端：

```bash
pnpm db:migrate
pnpm db:seed        # 幂等初始化演示用户（demo@example.com）与初始超管（admin@example.com）
# 若生产环境仅初始化初始超级管理员：
# pnpm db:seed:admin

pnpm dev            # 并行启动门户 http://localhost:3000 与管理后台 http://localhost:3001
# 可选：另开终端启动 Webhook 异步重试消费 Worker
pnpm webhook:worker
```

### 模式 B：零外部依赖单端快速试跑（PGlite + 内存缓存）

在无本地 PostgreSQL/Redis 环境下，将 `.env.local` 配置为：

```env
DATABASE_URL="pglite://.data/pglite"
REDIS_URL="memory"
JWT_SECRET="dev-local-portal-jwt-secret-key-at-least-32-bytes"
ADMIN_JWT_SECRET="dev-local-admin-jwt-secret-key-at-least-32-bytes"
APP_DEMO_MODE="true"
NEXT_PUBLIC_APP_DEMO_MODE="true"
DEMO_USER_EMAIL="demo@example.com"
DEMO_USER_PASSWORD="DemoPass123!"
NEXT_PUBLIC_DEMO_EMAIL="demo@example.com"
NEXT_PUBLIC_DEMO_PASSWORD="DemoPass123!"
ADMIN_DEMO_MODE="true"
NEXT_PUBLIC_ADMIN_DEMO_MODE="true"
ADMIN_INIT_EMAIL="admin@example.com"
ADMIN_INIT_PASSWORD="AdminPass123!"
NEXT_PUBLIC_ADMIN_DEMO_EMAIL="admin@example.com"
NEXT_PUBLIC_ADMIN_DEMO_PASSWORD="AdminPass123!"
```

按需启动**单个**服务：

```bash
pnpm dev:portal     # 仅启动用户账户门户 http://localhost:3000
# 或
pnpm dev:admin      # 仅启动配套管理后台 http://localhost:3001
```

### 模式 C：Docker Compose 一键生产编排（双端 + PG 19 + Redis 7 + 可选 Worker）

```bash
# 必填步骤：先用 pnpm project:init 生成独立的高熵密钥与 .env（compose 对核心密码/JWT 密钥强制必填无弱默认值）
pnpm project:init -- --out .env
docker compose up -d --build

# 如需同时启动独立的非 root 精简 Webhook 重试消费 Worker 容器：
docker compose --profile worker up -d --build

# 定期执行只读非 root 数据清理一次性任务（按需启用 cleanup profile）：
docker compose --profile cleanup run --rm db-cleanup

# 首次部署执行版本化迁移（含 pg_trgm GIN 索引）并初始化初始超级管理员
pnpm db:migrate
pnpm db:seed:admin
```

- 门户入口：`http://localhost:3000`（`PORTAL_PORT`），容器 `HEALTHCHECK` 指向 `/api/ready`。
- 后台入口：`http://localhost:3001`（`ADMIN_PORT`），容器 `HEALTHCHECK` 指向 `/api/ready`。
- **生产部署安全默认值**：`POSTGRES_PASSWORD`、`REDIS_PASSWORD`、`ADMIN_JWT_SECRET` 在 `docker-compose.yml` 中均设为必填变量（门户 `JWT_SECRET` 在纯非对称模式下仅配置 `JWT_PRIVATE_KEY` 时可留空，否则容器启动自动由 `runProductionPreflight` fail-fast 阻断）；`db` 与 `redis` 默认仅绑定 `127.0.0.1`（可通过 `POSTGRES_BIND_HOST`/`REDIS_BIND_HOST` 覆盖）；Redis 启用密码保护与 `noeviction` 策略，防止安全黑名单与 OTP 键被 LRU 驱逐；`db:seed` / `db:seed:admin` 在 `NODE_ENV=production` 下强制校验非默认强密码；`DB_STATEMENT_TIMEOUT_MS` 默认 `15000`ms 防止慢查询拖垮连接池；容器运行期启动自动执行 `runProductionPreflight` fail-fast 阻断弱配置。
- **无硬编码容器名**：`docker-compose.yml` 全部服务均不写死 `container_name`，按 `COMPOSE_PROJECT_NAME` 自动隔离容器、网络与数据卷（`pg_data` / `redis_data`）。
- **PostgreSQL 19 卷规范**：严格挂载 `pg_data:/var/lib/postgresql`。
- **容器最小权限与运行时硬化**：`portal` 独享 `JWT_SECRET` / SMTP / OAuth 凭据，`admin` 独享 `ADMIN_JWT_SECRET` / `ADMIN_INIT_*`，`webhook-worker` 与 `db-cleanup` 使用独立非 root 只读 `worker` 目标镜像（仅含共享核心生产依赖与 `esbuild` 单文件产物，零 `next`/dev 依赖）；全部容器启用 `no-new-privileges:true`，业务/Worker/清理容器均启用 `cap_drop: ["ALL"]` 与 `tmpfs: ["/tmp"]`。

---

## 3. 独立管理员认证、三级 RBAC 与批量治理

### 3.1 物理隔离认证体系

| 隔离维度 | 用户账户门户（`apps/portal`） | 配套管理后台（`apps/admin`） |
| :--- | :--- | :--- |
| **数据表** | `users` / `user_sessions` / `security_audit_logs` / `user_identities` | `admin_users` / `admin_sessions` / `admin_audit_logs` / `webhook_endpoints` / `webhook_deliveries` |
| **JWT 签名密钥** | `JWT_SECRET`（+ `JWT_SECRET_PREVIOUS`），或可选非对称 `JWT_PRIVATE_KEY`（`EdDSA`/`RS256` + `JWT_PUBLIC_KEYS_PREVIOUS`） | `ADMIN_JWT_SECRET`（+ `ADMIN_JWT_SECRET_PREVIOUS`；生产预检禁止与门户对称密钥相同） |
| **JWT 载荷校验** | 严格强制校验 `aud="portal"` 与 `sub` / `ver` / `jti`（拒绝缺失或非 `portal` 受众令牌） | 强制校验 `aud="admin"` 与 `role` 声明（双端 Token 物理互拒） |
| **会话 Cookie** | `SESSION_COOKIE_NAME`（默认 `portal_session`） | `ADMIN_SESSION_COOKIE_NAME`（默认 `admin_session`） |
| **默认有效期** | `JWT_EXPIRES_IN`（默认 `24h`） | `ADMIN_JWT_EXPIRES_IN`（默认 `12h`） |
| **语言偏好 Cookie** | `NEXT_PUBLIC_LOCALE_COOKIE_NAME`（默认 `portal_locale`） | `NEXT_PUBLIC_ADMIN_LOCALE_COOKIE_NAME`（默认 `admin_locale`） |

### 3.2 三级 RBAC 角色与权限矩阵

后端受保护接口统一通过 `createAdminAuthApiHandler(..., { permission | allowedRoles })` 基于 `@account-system/shared/validations` 的 `CORE_ADMIN_PERMISSIONS` 单源驱动鉴权（越权返回 `403 FORBIDDEN`），前端导航与操作按钮同步收敛：

| 业务域 / 操作能力 | 权限键 | `super_admin` | `admin` | `auditor` |
| :--- | :--- | :---: | :---: | :---: |
| 自身登录 / 登出 / 改密 / 自身会话管理 | 已登录 | 允许 | 允许 | 允许 |
| 运营概览与近 14 日注册趋势查看 | `overview:read` | 允许 | 允许 | 允许 |
| C 端用户检索、详情（含外部身份）、会话与审计查看/流式导出 | `users:read` / `audit:read` | 允许 | 允许 | 允许 |
| Webhook 端点列表与投递历史查看 | `webhooks:read` | 允许 | 允许 | 允许 |
| 管理员列表、后台操作日志查看/流式导出与系统状态查看 | `admins:read` / `system:read` | 允许 | 允许 | 允许 |
| C 端用户代建、资料编辑、单/批量启停、改密与单/批量强踢 | `users:write` | 允许 | 允许 | 拒绝 (`403`) |
| Webhook 端点增删改、轮换密钥、测试 Ping 与死信/失败重投 | `webhooks:write` | 允许 | 允许 | 拒绝 (`403`) |
| 管理员创建、角色调整、启停、重置密码、强制下线 | `admins:write` | 允许 | 拒绝 (`403`) | 拒绝 (`403`) |
| 手动触发历史过期会话、审计与 Webhook 投递日志分批清理 | `system:write` | 允许 | 拒绝 (`403`) | 拒绝 (`403`) |

### 3.3 后台用户批量治理与跨端缓存实时联动

- **批量状态更新（`POST /api/admin/users/batch-status`）与批量强踢（`POST /api/admin/users/batch-revoke-sessions`）**：支持单次 `1～100` 个去重用户 UUID，在单个 `db.transaction` 内原子批量更新状态、递增 `session_version` 并吊销全部活跃 `user_sessions`，返回精准的 `updatedCount`/`skippedCount`/`failures` 汇总。
- **跨端实时吊销与 Redis 抗故障**：事务提交后并发 `Promise.allSettled` 批量 `DEL {prefix}:profile:{userId}` 并写入 `{prefix}:revoked:{jti}` 黑名单、失效概览短缓存、非阻断派发 Webhook 事件（`user.disabled`/`user.enabled`/`user.sessions_revoked`）并落盘双侧审计；双端鉴权统一通过单次主键 `LEFT JOIN` 核查会话表存在性、`revoked_at` 与 `expires_at`（Redis 异常时自动降级直连 DB 校验），确保被禁用或强踢的门户端刷新即触发 `401` 并清除失效 Cookie 平滑跳回 `/login`（无重定向死循环）。
- **防自锁安全不变量**：继续强制执行禁止自我降权/停用（`400 CANNOT_MODIFY_SELF_PRIVILEGE`）、事务行锁 `FOR UPDATE` 保护最后一位活跃 `super_admin`（`400 LAST_SUPER_ADMIN_PROTECTED`）以及禁止远程踢出本人当前会话（`400 CANNOT_REVOKE_CURRENT_SESSION`）。

### 3.4 全链路零停机密钥轮换与可选门户非对称 JWT / JWKS

1. **全链路零停机密钥轮换（`*_PREVIOUS` + `pnpm webhook:reencrypt`）**：
   - **双端对称 JWT 轮换**：门户支持 `JWT_SECRET_PREVIOUS`、管理后台支持 `ADMIN_JWT_SECRET_PREVIOUS`（均支持逗号分隔多历史密钥）；签发始终使用当前主密钥，Edge Middleware 与服务端验签平滑回退旧密钥环，待存量会话自然过期后移除旧密钥即可零掉线完成轮换；预检强制阻止双端新旧密钥重合。
   - **Webhook 静态加密密钥轮换**：轮换 `WEBHOOK_ENCRYPTION_KEY` 时先将旧密钥移入 `WEBHOOK_ENCRYPTION_KEY_PREVIOUS`（在线解密自动回退），再执行 `pnpm webhook:reencrypt`（支持 `--dry-run` 预演与 `--batch-size=N`）以游标分批、乐观锁幂等方式将存量 `webhook_endpoints` 密文重加密为新主密钥，确认剩余旧密钥计数归零后移除 `WEBHOOK_ENCRYPTION_KEY_PREVIOUS`。
   - **Prometheus 指标令牌轮换**：支持 `METRICS_BEARER_TOKEN_PREVIOUS`（逗号分隔多值，仅在主 `METRICS_BEARER_TOKEN` 已配置时生效），全候选集执行无短路常量时间比对，平滑切换采集端配置。
2. **可选门户非对称 JWT（`EdDSA`/`RS256`）与 `/.well-known/jwks.json` 多服务离线验签**：
   - 仅门户按需开启，默认未配置 `JWT_PRIVATE_KEY` 时维持纯 `HS256`，`GET /.well-known/jwks.json` 遵循 RFC 7517 返回 `200` + `{"keys":[]}`（零对称密钥暴露）；
   - 运行 `pnpm keys:generate`（支持 `--alg=EdDSA|RS256`、`--format=pem|jwk`、`--json`）零依赖生成非对称密钥对与确定性 RFC 7638 SHA-256 `kid`，配置 `JWT_PRIVATE_KEY`（及可选 `JWT_PUBLIC_KEYS_PREVIOUS`、`JWT_KEY_ID`、`JWT_SIGNING_ALG`、`JWT_ISSUER`）后自动切换非对称签发；从 `HS256` 迁移至非对称模式期间可短暂保留 `JWT_SECRET`/`JWT_SECRET_PREVIOUS` 实现零掉线过渡，迁移完成后即可移除对称密钥进入纯非对称模式；
   - 启用后 `GET /.well-known/jwks.json` 返回严格白名单脱敏公钥集（`Content-Type: application/jwk-set+json`、`Cache-Control: public, max-age=300, stale-while-revalidate=60`，剥离 `d`/`p`/`q`/`dp`/`dq`/`qi`/`oth`/`k`），下游微服务可直接拉取 JWKS 并通过 `verifyPortalAccessTokenWithJwks` / `createPortalJwksVerifier` 零查库离线验签（强制拒绝 `HS256` 与 `alg="none"`，严检 `aud="portal"` 与可选 `iss`）：

```bash
# 生成 Ed25519 (EdDSA) 或 RSA 2048 (RS256) 非对称密钥对与 RFC 7638 kid
pnpm keys:generate
pnpm keys:generate -- --alg=RS256 --format=pem

# 轮换 Webhook 静态加密密钥后离线分批重加密存量密文
pnpm webhook:reencrypt -- --dry-run --batch-size=100
pnpm webhook:reencrypt
```

```ts
import { verifyPortalAccessTokenWithJwks } from "@account-system/shared/auth/jwt";

const jwks = await fetch("https://account.example.com/.well-known/jwks.json").then((r) => r.json());
const session = await verifyPortalAccessTokenWithJwks({
  token: portalSessionCookieValue,
  jwks,
  issuer: "https://account.example.com", // 与门户 JWT_ISSUER 或 APP_BASE_URL 对齐
});
```

---

## 4. 企业级外部集成：OAuth 2.0 / OIDC 与 Webhook 事件分发

### 4.1 通用 OAuth 2.0 / OIDC 按需第三方登录（`apps/portal`）

基于轻量零冗余库 `arctic` 与 `jose` 实现标准授权码流（**PKCE S256 + 短期 HttpOnly HMAC 防篡改 `oauth_state` Cookie + OIDC JWKS JWS 验签与 `iss`/`aud`/`exp`/`nonce` 校验**），严格遵循「**环境变量按需开关**」设计 —— 未配置任何提供商时，`GET /api/auth/oauth/providers` 返回 `[]`，登录/注册页保持纯粹极简，零 UI 噪声、零启动报错；生产态强制外部发现与回调相关 OAuth/OIDC 端点使用 `https://`：

| 提供商 | 必需环境变量 | 回调地址（Callback URL） |
| :--- | :--- | :--- |
| **GitHub** | `OAUTH_GITHUB_CLIENT_ID`、`OAUTH_GITHUB_CLIENT_SECRET` | `{APP_BASE_URL}/api/auth/oauth/github/callback` |
| **Google** | `OAUTH_GOOGLE_CLIENT_ID`、`OAUTH_GOOGLE_CLIENT_SECRET` | `{APP_BASE_URL}/api/auth/oauth/google/callback` |
| **通用企业 OIDC**（Keycloak / Okta / Auth0 / Authing / Entra ID） | `OAUTH_OIDC_ISSUER`、`OAUTH_OIDC_CLIENT_ID`、`OAUTH_OIDC_CLIENT_SECRET`（可选 `OAUTH_OIDC_NAME`、`OAUTH_OIDC_CODE` 默认 `oidc` 及手动端点覆盖） | `{APP_BASE_URL}/api/auth/oauth/{code}/callback` |

- **防账户劫持安全合并规则**：首次登录遇到同邮箱存量活跃用户时，**仅当外部 IdP 明确声明 `emailVerified === true`** 才自动关联，杜绝未验证邮箱劫持他人账号；纯 OAuth 新建账号写入不可验证哨兵哈希（`!oauth-only`），拒绝密码登录直至用户设置密码。
- **解绑防自锁保护**：用户在 `/dashboard/security` 管理已关联外部身份，调用 `DELETE /api/account/identities/[identityId]` 时强制校验「存在可用密码或至少剩余 1 个其他外部身份」，否则拦截返回 `400 CANNOT_UNLINK_LAST_AUTH_METHOD`；后台 `/users/[userId]` 同步提供只读外部身份审计卡片。

### 4.2 标准化 Webhook 事件分发与 `pnpm webhook:worker`

账户全生命周期关键事件（11 类内置事件：`user.registered`、`user.created`、`user.profile_updated`、`user.disabled`、`user.enabled`、`user.password_changed`、`user.password_reset`、`user.sessions_revoked`、`user.identity_linked`、`user.identity_unlinked`、`webhook.ping`，支持 `"*"` 全量通配订阅）均以非阻断方式落盘 `webhook_deliveries` 并即时推送：

- **AES-256-GCM 静态加密与一次性揭示**：创建端点或轮换密钥生成 `whsec_...` 高熵密钥，经 `WEBHOOK_ENCRYPTION_KEY`（留空则由 JWT 密钥域隔离派生）以随机 12B IV + 16B AuthTag 加密落库，仅在创建/轮换响应的一次性弹窗中展示明文，后续仅暴露前 14 位前缀。
- **HMAC-SHA256 签名与防重放验签**：每次投递携带 `X-Webhook-Id`、`X-Webhook-Event`、`X-Webhook-Timestamp` 与 `X-Webhook-Signature: t=<unix>,v1=<hex>`；下游业务可直接引入共享 SDK 中的 `verifyWebhookSignature`（无状态常量时间 `timingSafeEqual` + 默认 300 秒时间窗）或组合 `verifyWebhookDelivery` + `createCacheWebhookReplayStore()` 完成基于 `X-Webhook-Id` 的防重放幂等去重：

```ts
import {
  createCacheWebhookReplayStore,
  verifyWebhookDelivery,
} from "@account-system/shared/webhooks";

const replayStore = createCacheWebhookReplayStore();
const result = await verifyWebhookDelivery({
  rawBody,
  signatureHeader: request.headers.get("x-webhook-signature") ?? "",
  webhookId: request.headers.get("x-webhook-id"),
  secret: process.env.ACCOUNT_WEBHOOK_SECRET!,
  replayStore,
});
if (!result.valid) {
  return new Response(result.reason, { status: 401 });
}
```

- **纵深 SSRF 防护与 DNS Pinning**：默认强制 `https://`、禁止 URL 内嵌凭据、禁止自动跟随重定向（`redirect: "error"`），通过 `dns.lookup(..., { all: true })` 阻断本机回环、RFC 1918 私网、链路本地、云厂商元数据（`169.254.169.254`）与 `::ffff:` IPv4 映射 IPv6 地址（触发返回 `400 WEBHOOK_URL_FORBIDDEN`）；实际投递阶段将连接直接绑定至已校验的解析 IP 并保留 TLS SNI（DNS Pinning），彻底消除校验与连接之间的 DNS Rebinding 窗口。仅本机调试或 E2E 验收时可设置 `WEBHOOK_ALLOW_PRIVATE_URLS="true"`（生产态预检自动输出安全告警）。
- **指数退避重试与死信队列**：首次推送失败按 `base=5s` 指数退避 + Full Jitter 进入 `retrying`，耗尽最大重试次数转入 `dead_letter`（支持后台 `/webhooks` 投递历史面板一键「立即重投」）。常驻或定时消费重试队列：

```bash
pnpm webhook:worker              # 常驻轮询（PG 模式基于 FOR UPDATE SKIP LOCKED 120s 租约，支持多副本并行）
pnpm webhook:worker -- --once    # 单轮扫描消费后优雅退出（适配 Kubernetes CronJob）
```

---

## 5. 云原生可观测性与 Playwright 跨端全自动 E2E 套件

### 5.1 Kubernetes 探针与 Prometheus 指标（双端统一暴露）

| 端点 | 鉴权策略 | 职责与行为 |
| :--- | :--- | :--- |
| `GET /api/live` | 公开 | **K8s Liveness 探针**：零 DB/Redis 外部 I/O，恒定返回 `200 { status: "alive", app, uptimeSeconds, timestamp }`，避免下游瞬时抖动触发误重启风暴 |
| `GET /api/ready` | 公开 | **K8s Readiness / Docker 探针**：实时并行探测 PostgreSQL 核心表就绪状态（`to_regclass`）与 Redis 连通性，正常返回 `200 { status: "ready", db: "up", redis: "up", latencyMs }`，未建表或依赖异常均返回 `503` 摘除流量 |
| `GET /api/health` | 公开 | 兼容保留的综合健康探针端点（与 `/api/ready` 同源探测） |
| `GET /api/metrics` | **`Authorization: Bearer <METRICS_BEARER_TOKEN>`** | **Prometheus 指标暴露**：未配置 `METRICS_BEARER_TOKEN` 时默认返回 **`404 METRICS_DISABLED`** 杜绝公网裸奔；配置后使用 SHA-256 + `timingSafeEqual` 对主令牌及可选 `METRICS_BEARER_TOKEN_PREVIOUS` 轮换令牌执行无短路常量时间校验（失败返回 `401`），暴露 `http_requests_total`、`http_request_duration_seconds`（UUID/数字路径段自动归一化为 `/:id` 防高基数爆炸）、`auth_events_total`、`rate_limit_blocks_total`、`webhook_deliveries_total`、`webhook_delivery_duration_seconds` 与 Node 运行时默认指标 |

### 5.2 Playwright 跨端真浏览器 E2E 验收（`pnpm test:e2e`）

位于 `playwright.config.ts` 与 `e2e/`，采用真 Chromium 浏览器端到端覆盖：

1. **`e2e/portal-and-probes.spec.ts`**：双端 `/api/live`、`/api/ready`、`/api/metrics`（404/401/200 鉴权、`METRICS_BEARER_TOKEN_PREVIOUS` 轮换旧令牌放行与 `http_requests_total` 断言）；门户 `GET /.well-known/jwks.json` 契约与脱敏断言（未配私钥 `keys=[]`，已配 `JWT_PRIVATE_KEY` 断言零私钥字段并在浏览器登录 `demo@example.com` 后通过 `verifyPortalAccessTokenWithJwks` 离线验签会话 Cookie）→ `/dashboard` 与 `/dashboard/security` 巡检 → 明暗主题切换与中英文切换刷新持久化（断言 0 Console / CSP / Hydration 错误）。
2. **`e2e/admin-governance-and-webhooks.spec.ts`**：后台登录 `admin@example.com` 核验 `/overview` → 代建携带 `=SUM(1+1)` 公式载荷的临时用户 → 独立浏览器上下文在门户 `:3000` 登录 → 后台 `/users` 勾选触发**批量禁用** → 门户刷新立即跳回 `/login` 且无重定向死循环 → `/audit-logs` 实测**流式导出 CSV**（校验 `UTF-8 BOM` 与 `'=SUM(1+1)` 公式注入防线）与 **JSONL**（逐行 `JSON.parse`）→ 启动本机 `127.0.0.1:0` HTTP 接收端，在 `/webhooks` 建端点、读取一次性明文 `whsec_...`、点击「测试 Ping」并用共享 `verifyWebhookSignature` 真实验签（未开启 `WEBHOOK_ALLOW_PRIVATE_URLS=true` 时断言 SSRF `400 WEBHOOK_URL_FORBIDDEN`）→ `finally` 彻底清理临时资源，绝不触碰 `demo@example.com` 与 `admin@example.com`。

```bash
# 首次运行如本机未缓存 Chromium：
pnpm exec playwright install chromium

# 模式 1：直连本地已启动的双端服务（推荐搭配 PG 19 + Redis 7）
E2E_SKIP_WEBSERVER=1 pnpm test:e2e

# 模式 2：由 Playwright 自动拉起双端开发/构建服务执行（支持自定义端口地址）
E2E_PORTAL_URL=http://127.0.0.1:3000 E2E_ADMIN_URL=http://127.0.0.1:3001 pnpm test:e2e

# 模式 3：使用 Next.js Standalone 生产构建产物运行（与 GitHub Actions CI e2e job 一致）
E2E_USE_STANDALONE=1 pnpm test:e2e
```

---

## 6. 多项目同机零冲突复用与二次开发扩展指南

### 6.1 `pnpm project:init` 一键衍生零冲突配置

通过脚手架按项目前缀一次性生成完整的隔离环境配置（自动产出 2 份独立 48 字节高熵 JWT 密钥、32 字节 `WEBHOOK_ENCRYPTION_KEY`、32 字节 `METRICS_BEARER_TOKEN`、独立随机数据库与 Redis 密码及自动拼装的带鉴权 `REDIS_URL`、随机强初始超管密码，并自动衍生 `COMPOSE_PROJECT_NAME`、默认库名及双端语言/会话 Cookie 名）：

```bash
# 预览衍生配置
pnpm project:init -- --dry-run \
  --name="星云账户" \
  --name-en="Nebula Account" \
  --code="NEBULA" \
  --cookie="nebula_session" \
  --prefix="nebula"

# 写入独立环境文件并指定端口、数据库名与初始超管邮箱
pnpm project:init -- \
  --name="星云账户" \
  --name-en="Nebula Account" \
  --code="NEBULA" \
  --cookie="nebula_session" \
  --prefix="nebula" \
  --portal-port=4000 \
  --admin-port=4001 \
  --db-name="nebula_account" \
  --admin-email="ops@example.com" \
  --out=".env.nebula"
```

### 6.2 `COMPOSE_PROJECT_NAME` 同宿主机多实例并行隔离、邮箱策略与双端 SDK

- **多实例并行隔离**：为每套衍生项目提供独立 `.env`（不同 `COMPOSE_PROJECT_NAME`、`PORTAL_PORT`/`ADMIN_PORT`/`POSTGRES_PORT`/`REDIS_PORT`、`CACHE_KEY_PREFIX` 与 Cookie 名），即可通过 `docker compose --env-file .env.project-a up -d --build` 同机无冲突并行部署。
- **邮箱注册策略与多云 SMTP**：服务端通过 `EXTRA_ALLOWED_EMAIL_DOMAINS="company.com,corp.cn"` 扩展企业域名或设为 `"*"` 一键放行全部合规企业域名（运行时生效，无需重打镜像）；`SMTP_FROM` 兼容 AWS SES / Resend / SendGrid（留空回退 `SMTP_USER`）。
- **双端稳定服务端 SDK**：下游业务路由统一从 `apps/portal/src/server/sdk.ts` 与 `apps/admin/src/server/sdk.ts` 引入认证边界、审计日志、缓存键与新增导出的 `dispatchAccountEvent`、`verifyWebhookSignature`、`verifyWebhookDelivery`、`createCacheWebhookReplayStore`、`encodeKeysetCursor`、`decodeKeysetCursor`、`createBatchedExportStream`、`escapeCsvCell`、`recordAuthEventMetric`；门户 SDK 额外转导出 `getPortalPublicJwks`、`getJwtSigningStatus`、`verifyPortalAccessTokenWithJwks`、`createPortalJwksVerifier`。
- **声明式导航与自定义审计扩展**：通过 `apps/admin/src/lib/config/navigation.ts` 追加带 `permission?: AdminPermission` 的菜单与面包屑；`recordAdminAuditLog` 原生放行符合 `/^[a-z0-9_.:-]{1,64}$/` 的自定义业务 `action`/`targetType`。

---

## 7. API 契约总览

统一响应契约：成功 `{ "ok": true, "data": { ... } }`；失败 `{ "ok": false, "error": { "code", "message", "fieldErrors"? } }`；全链路附加 `X-Request-Id` 与 `Cache-Control: no-store`（流式导出端点返回二进制文件流与 `Content-Disposition: attachment`）。

### 7.1 配套管理后台 API（共 35 个路由 / 40 个操作端点，OpenAPI 3.1 契约见 [`apps/admin/docs/openapi-admin.json`](./apps/admin/docs/openapi-admin.json)）

| 分组 | 方法与路径 | 最低角色 / 权限 | 功能说明 |
| :--- | :--- | :--- | :--- |
| **云原生探针与指标** | `GET /api/live` / `GET /api/ready` / `GET /api/health` | 公开 | K8s 存活/就绪探针与综合健康检查（就绪异常 `503`） |
| | `GET /api/metrics` | Bearer Token | 受 `METRICS_BEARER_TOKEN` 保护的 Prometheus 指标（未配返回 `404`） |
| **后台认证与个人** | `POST /api/admin/auth/login` / `POST /api/admin/auth/logout` | 公开 / 可选 | 管理员独立登录（防爆破限流 + Dummy Hash）与登出吊销 |
| | `GET /api/admin/me` / `POST /api/admin/me/change-password` | 已登录 | 当前管理员信息、本人改密（重签当前端并踢其余设备） |
| | `GET /api/admin/me/sessions` / `DELETE /api/admin/me/sessions/[sessionId]` | 已登录 | 查看与远程踢出本人非当前后台会话 |
| **运营概览** | `GET /api/admin/overview` | `overview:read` | 全站 KPI 指标、近 14 日注册趋势、安全告警与后台操作速览 |
| **用户管理与批量治理** | `GET /api/admin/users` / `POST /api/admin/users` | `users:read` / `users:write` | Keyset 游标分页（`pg_trgm` GIN 模糊检索 + 兼容 `offset`）与代建用户 |
| | `POST /api/admin/users/batch-status` | `users:write` | 单事务批量启用/禁用（1～100 人），联动清门户缓存/写黑名单/发 Webhook |
| | `POST /api/admin/users/batch-revoke-sessions` | `users:write` | 单事务批量升版并强制下线多用户全端会话 |
| | `GET/PATCH /api/admin/users/[userId]` | `users:read` / `users:write` | 用户完整资料、活跃会话、近期审计、**已关联外部身份（`linkedIdentities`）**与编辑 |
| | `PATCH /api/admin/users/[userId]/status` / `POST .../reset-password` | `users:write` | 单用户启停与管理员重置密码（全端踢下线 + 派发 Webhook） |
| | `DELETE /api/admin/users/[userId]/sessions/[sessionId]` / `POST .../sessions/revoke-all` | `users:write` | 强踢单条或全部门户活跃会话 |
| **用户安全审计** | `GET /api/admin/audit-logs` | `audit:read` | 全站 C 端安全审计日志（Keyset 游标分页 + `pg_trgm` IP 加速） |
| | `GET /api/admin/audit-logs/export?format=csv\|jsonl` | `audit:read` | 流式导出全站安全审计（防 CSV 公式注入 + UTF-8 BOM + 独立限流 + 留痕） |
| **Webhook 事件集成** | `GET /api/admin/webhooks` / `POST /api/admin/webhooks` | `webhooks:read` / `webhooks:write` | 列出端点与创建端点（SSRF 校验 + AES-256-GCM 加密 + 一次性返回明文密钥） |
| | `PATCH /api/admin/webhooks/[webhookId]` / `DELETE ...` | `webhooks:write` | 编辑端点（改 URL 复检 SSRF）与级联删除端点 |
| | `POST /api/admin/webhooks/[webhookId]/rotate-secret` | `webhooks:write` | 轮换签名密钥并一次性返回新明文 `whsec_...` |
| | `POST /api/admin/webhooks/[webhookId]/test` | `webhooks:write` | 同步发送 `webhook.ping` 连通性探测并返回状态码与耗时 |
| | `GET /api/admin/webhooks/[webhookId]/deliveries` | `webhooks:read` | 按状态筛选与 Keyset 游标分页查看投递历史与失败摘要 |
| | `POST /api/admin/webhooks/deliveries/[deliveryId]/retry` | `webhooks:write` | 手动立即重投失败或死信 Webhook 记录 |
| **管理员 RBAC 与日志** | `GET /api/admin/admins` / `POST /api/admin/admins` / `PATCH /api/admin/admins/[adminId]` | `admins:read` / `admins:write` | 管理员游标分页列表、创建与角色/状态调整（防自锁 + 最后超管保护） |
| | `POST /api/admin/admins/[adminId]/reset-password` / `POST .../revoke-sessions` | `admins:write` | 重置其他管理员密码与强制下线 |
| | `GET /api/admin/admin-logs` / `GET /api/admin/admin-logs/export?format=csv\|jsonl` | `audit:read` | 后台操作审计（Keyset 游标分页 + 自定义业务动作 + CSV/JSONL 流式导出） |
| **系统监控与清理** | `GET /api/admin/system` / `POST /api/admin/system/cleanup` | `system:read` / `system:write` | 实时探针、全 9 表行数（含死信数）、安全预检与 5 表无锁分批清理 |

### 7.2 用户账户门户 API（共 22 个路由 / 23 个操作端点，OpenAPI 3.1 契约见 [`apps/portal/docs/openapi.json`](./apps/portal/docs/openapi.json)）

- **云原生探针、指标与公钥发现**：`GET /api/health`、`GET /api/live`、`GET /api/ready`、`GET /api/metrics`、`GET /.well-known/jwks.json`（RFC 7517 脱敏 JWKS，默认 HS256 返回 `{"keys":[]}`）
- **公开认证与 OAuth 2.0 / OIDC**：`POST /api/auth/send-code`、`POST /api/auth/register`、`POST /api/auth/login`、`POST /api/auth/logout`、`POST /api/auth/reset-password`、`GET /api/auth/oauth/providers`、`GET /api/auth/oauth/[provider]`、`GET /api/auth/oauth/[provider]/callback`
- **个人资料、外部身份与安全中心（需登录）**：`GET /api/account`、`PATCH /api/account`、`POST /api/account/send-password-code`、`POST /api/account/change-password`、`GET /api/account/sessions`、`DELETE /api/account/sessions/[sessionId]`、`POST /api/account/sessions/revoke-others`、`GET /api/account/audit-logs`（支持 `cursor`/`nextCursor`）、`GET /api/account/identities`、`DELETE /api/account/identities/[identityId]`

### 7.3 核心错误码一览

| HTTP 状态 | `error.code` | 说明 |
| :--- | :--- | :--- |
| `400` | `VALIDATION_ERROR` / `INVALID_JSON` / `INVALID_ID` / `INVALID_SESSION_ID` / `INVALID_CURSOR` / `EMAIL_DOMAIN_NOT_ALLOWED` / `OTP_*` / `INVALID_CURRENT_PASSWORD` / `CANNOT_REVOKE_CURRENT_SESSION` / `CANNOT_MODIFY_SELF_PRIVILEGE` / `LAST_SUPER_ADMIN_PROTECTED` / `CANNOT_UNLINK_LAST_AUTH_METHOD` / `WEBHOOK_URL_FORBIDDEN` | 参数/游标/邮箱校验失败、OTP 校验异常、防自锁保护触发、试图解绑唯一登录方式，或 Webhook URL 命中 SSRF 防护拦截 |
| `401` | `UNAUTHORIZED` / `INVALID_CREDENTIALS` | 未登录、Token 过期/吊销/版本号或受众不匹配（自动清 Cookie）、`/api/metrics` 令牌错误，或登录凭据错误 |
| `403` | `FORBIDDEN` / `CSRF_FORBIDDEN` / `ACCOUNT_DISABLED` / `ADMIN_DISABLED` | RBAC 角色权限不足、跨站写请求 `Origin`/`Sec-Fetch-Site` 校验失败，或门户/管理员账号已禁用 |
| `404` | `ACCOUNT_NOT_FOUND` / `USER_NOT_FOUND` / `ADMIN_NOT_FOUND` / `SESSION_NOT_FOUND` / `WEBHOOK_NOT_FOUND` / `WEBHOOK_DELIVERY_NOT_FOUND` / `METRICS_DISABLED` | 目标账户、会话、Webhook 端点/投递记录不存在，或未配置 `METRICS_BEARER_TOKEN` 时指标端点默认关闭 |
| `409` | `EMAIL_ALREADY_EXISTS` / `IDENTITY_ALREADY_LINKED` / `CLEANUP_IN_PROGRESS` | 邮箱已存在、第三方外部身份已绑定至其他账户，或数据清理互斥锁占用 |
| `413` | `PAYLOAD_TOO_LARGE` | 单次 JSON 请求体超过 16KB 大小上限（流式早停防内存 DoS） |
| `429` | `RATE_LIMITED` / `OTP_COOLDOWN` / `OTP_IP_RATE_LIMITED` / `OTP_EMAIL_RATE_LIMITED` | 触发认证、发码或日志流式导出滑动窗口限流（附 `Retry-After`） |
| `500` / `502` / `503` | `INTERNAL_ERROR` / `MAIL_DELIVERY_FAILED` / `503 not_ready` | 服务端内部异常、上游 SMTP 投递失败，或 `/api/ready` / `/api/health` 依赖不可用 |

---

## 8. 安全基线、常用开发与生产运维命令

### 安全与韧性基线

- **共享 HTTP 安全头配置工厂与 CSP**：双端 `next.config.ts` 统一通过 `@account-system/shared/next-config` 下发严格 CSP、`COOP`、`CORP`、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy`、`Permissions-Policy`，并在生产环境（`NODE_ENV=production`）**默认启用 HSTS**（如需退避关闭可显式设置 `ENABLE_HSTS="false"`；默认将 `prom-client` 纳入 `serverExternalPackages`）。
- **纵深防线**：完整 `scheme+host+port` `Origin` + `Sec-Fetch-Site` + 缺省 `Origin` 下的 `Referer` 来源兜底 CSRF 守卫；Redis Lua 双窗口加权滑动窗口限流（Redis 异常时认证限流自动降级至进程内滑动窗口，反代部署须设置 `TRUST_PROXY="true"` 以提取真实客户端 IP，生产若使用 HTTPS 但未启用 `TRUST_PROXY` 将收到 `HTTPS_WITHOUT_TRUST_PROXY` 预检告警）；双桶 `lru-cache` 安全隔离；OTP 原子防重放消费；16KB UTF-8 流式载荷上限；OAuth PKCE S256 + 防篡改 State + OIDC JWKS 验签 + 邮箱验证合并防劫持；Webhook AES-256-GCM + HMAC-SHA256 + `verifyWebhookDelivery` 防重放封装 + DNS Pinning SSRF 阻断（单事件并发限流 10）；OWASP CSV 公式注入中和。
- **Monorepo 模块边界与漏洞披露规范**：双端与共享包 ESLint 配置通过 `no-restricted-imports` 强制禁止跨应用直接导入及共享包反向依赖应用代码；安全披露、SLO 与上线核对清单详见 [SECURITY.md](./SECURITY.md)，版本变动详见 [CHANGELOG.md](./CHANGELOG.md)。
- **水合安全与优雅停机**：`useClientTimeZone()` / `<LocalizedDateTime />` 消除 SSR 时区水合失配；`BroadcastChannel` 跨标签页同步登出；`instrumentation.ts` 监听 `SIGTERM`/`SIGINT` 优雅排空连接池。

### 常用命令清单

```bash
# 1. 开发启动与独立构建
pnpm dev                             # 并行启动门户 (:3000) 与管理后台 (:3001)（需 PG 19 + Redis 7）
pnpm dev:portal                      # 仅启动用户账户门户 (:3000)
pnpm dev:admin                       # 仅启动配套管理后台 (:3001)
pnpm build                           # 构建双端 Next.js Standalone 生产产物
pnpm build:portal                    # 仅构建门户产物
pnpm build:admin                     # 仅构建管理后台产物

# 2. 全工作区质量门禁与真浏览器 E2E 验收（与 GitHub Actions CI 对齐）
pnpm lint                            # 全工作区 ESLint 检查（shared + portal + admin）
pnpm typecheck                       # 全工作区 TypeScript 严格类型检查（shared + portal + admin + e2e）
pnpm test                            # 三包全量 Vitest 自动化单元测试
pnpm test:e2e                        # Playwright 跨端真浏览器 E2E 全自动套件

# 3. 生产发布预检、多项目脚手架、密钥轮换与 Webhook Worker
pnpm env:check                       # 生产预检（含双端密钥隔离、非对称/轮换密钥校验与 SSRF 告警）
pnpm project:init -- --help          # 一键生成多项目零冲突隔离配置（含按 --prefix 隔离 Cookie 名）与高熵随机密钥
pnpm keys:generate                   # 零依赖生成门户 EdDSA/RS256 非对称 JWT 密钥对与 RFC 7638 kid（支持 --alg/--format/--json）
pnpm webhook:reencrypt               # 轮换 WEBHOOK_ENCRYPTION_KEY 后离线分批幂等重加密存量密文（支持 --dry-run/--batch-size）
pnpm webhook:worker                  # 启动 Webhook 指数退避重试队列常驻消费 Worker（支持 -- --once）

# 4. 数据库版本化迁移、种子初始化与运维治理
pnpm db:generate                     # 根据 packages/shared/src/db/schema.ts 生成迁移 SQL 至 drizzle/
pnpm db:migrate                      # 多副本 advisory-lock 事务化迁移（含 pg_trgm GIN 索引）
pnpm db:push                         # 开发环境快速同步 Schema
pnpm db:seed                         # 幂等初始化演示用户（DEMO_USER_*）与初始超级管理员（ADMIN_INIT_*）
pnpm db:seed:admin                   # 仅幂等初始化/重置超级管理员
pnpm db:cleanup                      # 无锁分批清理 5 张表（双端过期会话 + 双侧超期审计 + 超期 Webhook 投递）
pnpm db:bench -- --rows=10000        # PG 19 全量 B-Tree + pg_trgm GIN 索引与耗时基准压测（最高 500000 行）
```

### CI 流水线与 PgBouncer 接入

- **GitHub Actions 双段 CI**（`.github/workflows/ci.yml`）：
  1. `verify` job：Node 22 + `pnpm@11.3.0` 执行全工作区 `pnpm install --frozen-lockfile` → `pnpm lint` → `pnpm audit --prod --audit-level=high` → `pnpm typecheck` → `pnpm test` → `pnpm build`；
  2. `e2e` job（依赖 `verify`）：拉起 `postgres:19-alpine` 与 `redis:7-alpine` 服务容器，安装 Playwright Chromium，执行生产环境变量预检（`NODE_ENV=production pnpm env:check`）→ `pnpm db:migrate` + `pnpm db:seed` → 打包双端 Standalone 产物并实跑全量 `pnpm test:e2e`，失败自动上传 `playwright-report/` 与 `test-results/` 排错轨迹。
- **质量门禁边界说明**：Playwright E2E 默认仅配置 Chromium 浏览器；单测覆盖率统计与强制阈值尚未接入自动化门禁，OpenAPI 契约一致性由双端单测路由断言守护。
- **PgBouncer 事务级连接池**：接入 PgBouncer（`pool_mode = transaction`）时，请设置 `DB_PREPARE="false"`，若 PgBouncer 拦截连接启动参数可将 `DB_STATEMENT_TIMEOUT_MS` 设为 `"0"`，其余零代码改动。
