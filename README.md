# 现代 SaaS 账户基础设施 Monorepo（用户门户 + 配套管理后台） · `v2.0.0`

> **生产级封板基线（`v2.0.0`）**：全仓三包（`packages/shared` + `apps/portal` + `apps/admin`）与双端 OpenAPI 3.1.0 契约已完成两轮安全、算法与工程加固并统一升级至 `2.0.0` —— 内置**双桶 `lru-cache` 安全键隔离缓存**、**Redis Lua 双窗口加权滑动窗口限流**、**OTP 原子防重放校验消费**、**共享 Next.js 安全头配置工厂**、**双端 `aud` 隔离与 `pg_advisory_lock` 多副本安全迁移**，以及**三包独立 Vitest 自动化测试闭环**。

面向 **50 万～100 万级注册用户规模** 与 **多项目开箱复用** 设计的现代 SaaS 账户系统双端底座，采用 **pnpm Workspace Monorepo** 统一承载 C 端用户账户门户（`apps/portal`，`:3000`）、配套运营管理后台（`apps/admin`，`:3001`）与共享核心底座（`packages/shared`）。

技术栈：**Next.js 15 (App Router, Standalone) + React 19 + TypeScript 5 + PostgreSQL 19 (Drizzle ORM) + Redis 7 + Tailwind CSS v4**。双端界面一脉相承瑞士极简锐利设计语言（明暗双模式 + 翡翠绿点缀 + 1px 微边框 + 中英文无闪烁双语），后台额外提供 `ADMIN CONSOLE` 等宽微标与角色徽章用于窗口视觉区分。

---

## 1. Monorepo 架构拓扑

```text
account-system/
├── apps/
│   ├── portal/                      # @account-system/portal (:3000) —— C 端用户账户门户
│   │   ├── Dockerfile               # 独立 Next.js Standalone 容器镜像
│   │   ├── docs/openapi.json        # 门户 OpenAPI 3.1 契约 v2.0.0（13 路由 / 14 端点）
│   │   ├── tests/                   # 门户认证/会话/安全/原子 OTP 与 OpenAPI 契约测试
│   │   └── src/
│   │       ├── server/sdk.ts        # 下游业务模块稳定服务端复用 SDK 出口
│   │       └── ...                  # 注册登录、个人工作空间 /dashboard、安全中心 /dashboard/security
│   └── admin/                       # @account-system/admin  (:3001) —— 配套运营管理后台
│       ├── Dockerfile               # 独立 Next.js Standalone 容器镜像
│       ├── docs/openapi-admin.json  # 后台 OpenAPI 3.1 契约 v2.0.0（22 路由 / 25 端点）
│       ├── tests/                   # 后台治理/RBAC/防自锁并发/双语词典与 OpenAPI 契约测试
│       └── src/
│           ├── server/sdk.ts        # 下游业务管理模块稳定服务端 SDK 出口
│           ├── lib/config/navigation.ts # 声明式控制台侧栏与面包屑导航注册表
│           └── ...                  # 运营概览、用户管控、安全审计、管理员 RBAC、操作日志、系统监控
├── packages/
│   └── shared/                      # @account-system/shared —— 零预构建共享核心底座 (v2.0.0)
│       ├── tests/                   # 独立 Vitest 单测套件（shared-core.test.ts + shared-db.test.ts）
│       └── src/
│           ├── types/               # [Edge 安全] 双端全量 TypeScript 契约
│           ├── utils/               # [Edge 安全] 格式化、跨标签同步、资料完整度、Zod 字段错误解析
│           ├── validations/         # [Edge 安全] 门户/后台 Zod 校验、RBAC 能力映射、邮箱策略与安全回跳净化
│           ├── auth/                # jwt.ts [Edge 安全 Web Crypto] + password.ts [Node Argon2id 信号量与排队上限]
│           ├── config/              # [Node/CJS] 集中环境变量校验、生产预检 preflight、Next 安全头工厂 next-config.cjs
│           ├── db/                  # [Node] 6 表 Schema、PG 19/PGlite 双引擎、advisory-lock 迁移/seed/cleanup/bench
│           ├── cache/               # [Node] Redis 7/双桶 lru-cache、Lua 双窗口滑动窗口限流、原子 CAS 与分布式锁
│           ├── http/                # [Node] 统一错误边界、完整源 CSRF/Sec-Fetch-Site 守卫、健康探针、脱敏 JSON 日志
│           ├── ui/                  # [Edge 安全] 瑞士极简原语与水合安全 useClientTimeZone / <LocalizedDateTime />
│           └── styles/              # swiss-theme.css 共享设计令牌
├── drizzle/                         # 版本化 SQL 迁移（0000 ~ 0003，覆盖 6 表与 19 条业务/运营/清理索引）
├── scripts/init-project.mjs         # 下游衍生项目同机零冲突隔离配置与高熵密钥生成脚手架
├── docker-compose.yml               # PostgreSQL 19 + Redis 7 + Portal + Admin 无冲突多实例编排
└── .github/workflows/ci.yml         # 全工作区 Lint（含 shared）/ Typecheck / Test / Build 自动化 CI
```

### 50 万级容量工程特性

| 维度 | 实现方案 |
| :--- | :--- |
| **主键与索引** | 全 6 张表统一采用应用层 **UUIDv7** 主键（按时间单调递增，消除 B-Tree 页分裂），并内置 19 条精准业务、运营与清理索引（含 `user_sessions(expires_at)`、`admin_sessions(expires_at)`、`admin_sessions(revoked_at, expires_at)` 与 `security_audit_logs(status, created_at)`） |
| **高频读卸载** | 双端 Edge Middleware 无状态短效 JWT 守卫（`0` 查库拦截路由）+ Redis 7 Cache-Aside 资料与概览短缓存（随机抖动 TTL 防雪崩） |
| **高频写削峰** | 活跃会话 `last_active_at` 通过 `{prefix}:sess:touch:{jti}` 与 `{prefix}:admin:sess:touch:{jti}`（TTL `300s`）节流，每设备 5 分钟至多写库一次，削减 99% 写流量 |
| **密码算力保护** | `@node-rs/argon2` Rust 原生线程池 + 并发信号量（`ARGON2_MAX_CONCURRENCY`，默认 `16`）+ Dummy Hash 防邮箱枚举 |
| **无状态水平扩展** | `portal` 与 `admin` 各自产出独立的 Next.js `output: "standalone"` 容器镜像；支持 `DB_POOL_MAX` 与 `DB_PREPARE=false` 无缝接入 PgBouncer 事务级连接池 |

---

## 2. 快速启动指南

前置要求：Node.js 22+ 与 `pnpm 11+`（根目录 `package.json` 已声明 `packageManager`）。

```bash
pnpm install
cp .env.example .env.local
```

> **重要提示（双端并发联调 vs PGlite 限制）**：
> - **双端并发联调（`pnpm dev` 同时启动门户 `:3000` 与后台 `:3001`）**：强烈推荐使用 **本机 PostgreSQL 19** 或 **Docker Compose**。嵌入式 PGlite 依赖单进程文件独占锁，**不支持**两个独立 Node 进程同时读写同一个 `.data/pglite` 目录；且跨端缓存实时失效需要共享真实 Redis。
> - **单端零依赖快速试跑与自动化单测**：运行单一应用（`pnpm dev:portal` 或 `pnpm dev:admin`）或执行 `pnpm test`（基于 `pglite://memory`）时，完全支持嵌入式 PGlite + `REDIS_URL="memory"`。

### 模式 A：连接本机 PostgreSQL 19 + Redis 7（推荐双端并发联调）

1. 运行 `pnpm project:init` 一键生成隔离的 `.env.local`（或手工配置 `DATABASE_URL`、`REDIS_URL="redis://127.0.0.1:6379"` 与两份独立高熵密钥 `JWT_SECRET`、`ADMIN_JWT_SECRET`）。
2. 在本机 PostgreSQL 19 中创建对应 UTF8 数据库。
3. 执行版本化迁移、初始化种子账号并同时启动双端：

```bash
pnpm db:migrate
pnpm db:seed        # 幂等初始化演示用户（读取 DEMO_USER_*，默认 demo@example.com）与初始超管（读取 ADMIN_INIT_*，默认 admin@example.com）
# 若生产环境仅初始化初始超级管理员：
# pnpm db:seed:admin

pnpm dev            # 并行启动门户 http://localhost:3000 与管理后台 http://localhost:3001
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

按需启动**单个**服务（首次启动自动建表并按 `DEMO_USER_*` / `ADMIN_INIT_*` 幂等初始化种子账号）：

```bash
pnpm dev:portal     # 仅启动用户账户门户 http://localhost:3000
# 或
pnpm dev:admin      # 仅启动配套管理后台 http://localhost:3001
```

### 模式 C：Docker Compose 一键生产编排（双端 + PG 19 + Redis 7）

```bash
# 推荐先用 pnpm project:init 生成独立的 .env（自动含 COMPOSE_PROJECT_NAME、随机库密码与双独立 JWT 密钥）
docker compose up -d --build

# 首次部署执行版本化迁移并初始化初始超级管理员
pnpm db:migrate
pnpm db:seed:admin
```

- 门户入口：`http://localhost:3000`（端口可通过 `PORTAL_PORT` 覆盖）
- 后台入口：`http://localhost:3001`（端口可通过 `ADMIN_PORT` 覆盖）
- **无硬编码容器名**：`docker-compose.yml` 全部 4 个服务均不写死 `container_name`，按 `COMPOSE_PROJECT_NAME` 自动隔离容器、网络与数据卷（`pg_data` / `redis_data`），支持同宿主机并行运行多套衍生项目。
- **PostgreSQL 19 卷规范**：严格遵循 PostgreSQL 18/19+ 官方镜像规范挂载 `pg_data:/var/lib/postgresql`。
- **容器最小权限隔离**：`portal` 容器仅注入 `JWT_SECRET` 与 SMTP 配置，`admin` 容器仅注入 `ADMIN_JWT_SECRET` 与 `ADMIN_INIT_*`，杜绝横向密钥暴露。
- **反向代理与 HTTPS Cookie**：位于 Nginx/Cloudflare 后时配置 `TRUST_PROXY="true"`；必要时可通过 `COOKIE_SECURE="true"|"false"` 显式覆盖 Cookie `Secure` 标志（留空时生产环境按请求协议自动判定）。

---

## 3. 独立管理员认证与三级 RBAC 权限矩阵

### 3.1 物理隔离认证体系

管理后台与 C 端门户采用**完全独立**的身份存储、签名密钥与会话边界，彻底阻断越权复用与同域名 Cookie 串号：

| 隔离维度 | 用户账户门户（`apps/portal`） | 配套管理后台（`apps/admin`） |
| :--- | :--- | :--- |
| **数据表** | `users` / `user_sessions` / `security_audit_logs` | `admin_users` / `admin_sessions` / `admin_audit_logs` |
| **JWT 签名密钥** | `JWT_SECRET` | `ADMIN_JWT_SECRET`（生产预检强制禁止与 `JWT_SECRET` 相同） |
| **JWT 载荷校验** | `sub` / `ver` / `jti` + `aud="portal"`（拒绝非门户显式受众） | 强制校验 `aud="admin"` 与 `role` 声明（双端 Token 物理隔离互拒） |
| **会话 Cookie** | `SESSION_COOKIE_NAME`（默认 `portal_session`） | `ADMIN_SESSION_COOKIE_NAME`（默认 `admin_session`） |
| **默认有效期** | `JWT_EXPIRES_IN`（默认 `24h`） | `ADMIN_JWT_EXPIRES_IN`（默认 `12h`） |
| **语言偏好 Cookie** | `NEXT_PUBLIC_LOCALE_COOKIE_NAME`（默认 `portal_locale`） | `NEXT_PUBLIC_ADMIN_LOCALE_COOKIE_NAME`（默认 `admin_locale`） |

### 3.2 三级 RBAC 角色与权限矩阵

后端受保护接口统一通过 `createAdminAuthApiHandler(..., { permission | allowedRoles })` 在服务端强制鉴权（基于 `@account-system/shared/validations` 中的 `CORE_ADMIN_PERMISSIONS` 与 `hasAdminPermission` 单源驱动，权限不足返回 `403 FORBIDDEN`），前端导航与操作入口同步按角色收敛：

| 业务域 / 操作能力 | 权限键 | `super_admin`（超级管理员） | `admin`（普通管理员） | `auditor`（只读审计员） |
| :--- | :--- | :---: | :---: | :---: |
| 自身登录 / 登出 / 改密 / 自身会话管理 | 已登录 | 允许 | 允许 | 允许 |
| 运营概览与近 14 日注册趋势查看 | `overview:read` | 允许 | 允许 | 允许 |
| C 端用户检索、详情、会话与安全日志查看 | `users:read` / `audit:read` | 允许 | 允许 | 允许 |
| 管理员列表、后台操作审计日志与系统状态查看 | `admins:read` / `system:read` | 允许 | 允许 | 允许 |
| C 端用户代建、资料编辑、启用/禁用、改密与强踢 | `users:write` | 允许 | 允许 | 拒绝 (`403`) |
| 管理员创建、角色调整、启停、重置密码、强制下线 | `admins:write` | 允许 | 拒绝 (`403`) | 拒绝 (`403`) |
| 手动触发历史过期会话与审计日志分批清理 | `system:write` | 允许 | 拒绝 (`403`) | 拒绝 (`403`) |

### 3.3 防自锁安全不变量

- **禁止自我降权或自我停用**：`PATCH /api/admin/admins/[adminId]` 拦截修改自身角色/状态的请求（`400 CANNOT_MODIFY_SELF_PRIVILEGE`），同时拦截通过管理端接口自我重置密码/自踢全端（引导走 `/api/admin/me/*`）。
- **最后一位超管保护（事务行锁）**：严禁禁用或降权系统中最后一位处于 `active` 状态的 `super_admin`（事务内 `FOR UPDATE` 锁定防并发竞态，触发返回 `400 LAST_SUPER_ADMIN_PROTECTED`）。
- **禁止远程踢出当前端**：`DELETE /api/admin/me/sessions/[sessionId]` 拦截当前会话（`400 CANNOT_REVOKE_CURRENT_SESSION`）。
- **管理员失权即时生效与抗缓存丢失**：管理员被停用、改角色或重置密码时，在事务内递增 `session_version` 并吊销 `admin_sessions`，提交后写入 `{prefix}:admin:revoked:{jti}` 黑名单；后台鉴权联查 `admin_sessions.revoked_at`，即使 Redis 重启也不会复活已吊销令牌。

---

## 4. 跨端 Redis 缓存实时联动失效机制

`apps/portal` 与 `apps/admin` 通过连接同一 Redis 实例并配置相同的 `CACHE_KEY_PREFIX`（默认 `acct`），在逻辑隔离各自键空间的同时实现**零延迟跨端治理联动**：

```text
Redis Key 命名空间划分（{prefix} = CACHE_KEY_PREFIX，默认 acct）
├── 门户空间
│   ├── {prefix}:profile:{userId}        # C 端用户资料 Cache-Aside 缓存（TTL 120~180s，缩窗降低失效延迟）
│   ├── {prefix}:revoked:{jti}           # C 端已吊销会话 JTI 黑名单（TTL 与 Token 剩余生命对齐）
│   └── {prefix}:sess:touch:{jti}        # C 端活跃时间写削峰键（TTL 300s）
└── 后台空间
    ├── {prefix}:admin:revoked:{jti}     # 管理员已吊销会话黑名单
    ├── {prefix}:admin:sess:touch:{jti}  # 管理员活跃时间写削峰键
    └── {prefix}:admin:stats:*           # 运营概览与系统表行数短缓存（15~30s）
```

| 后台治理动作 | PostgreSQL 落库变更（事务内原子提交） | Redis 跨端实时联动 | 审计留痕 |
| :--- | :--- | :--- | :--- |
| **编辑 C 端用户资料** | 更新 `users` 基础资料字段 | 立即 `DEL {prefix}:profile:{userId}`，消除门户脏读 | 写 `admin_audit_logs` |
| **禁用 C 端用户** | `status="disabled"`、`session_version + 1`、批量标记 `user_sessions.revoked_at` | 批量写入 `{prefix}:revoked:{jti}` + `DEL {prefix}:profile:{userId}`，用户任意活跃端下一次请求立即 `401/403` 并自动清除失效 Cookie | 双侧写入 `admin_audit_logs` 与 `security_audit_logs` |
| **重置 C 端用户密码** | 写入新 Argon2id 哈希、`session_version + 1`、吊销全端 `user_sessions` | 批量写入 `{prefix}:revoked:{jti}` + `DEL {prefix}:profile:{userId}` | 双侧审计（严禁记录任何明文密码） |
| **强踢用户单端/全端会话** | 标记目标 `user_sessions.revoked_at`（全端同步递增 `session_version`） | 写入 `{prefix}:revoked:{jti}`（全端同步 `DEL` 资料缓存） | 双侧审计 |

---

## 5. 多项目同机零冲突复用与二次开发扩展指南

本底座按「**零业务绑定、一键衍生、稳定 SDK 扩展**」原则设计，下游业务项目复用时无需改动核心认证与治理代码。

### 5.1 `pnpm project:init` 一键衍生零冲突配置

通过脚手架按项目前缀一次性生成完整的隔离环境配置（自动产出 2 份独立 48 字节高熵 JWT 密钥、独立随机数据库密码、随机强初始超管密码，并自动衍生 `COMPOSE_PROJECT_NAME`、默认库名及双端语言/会话 Cookie 名）：

```bash
# 预览衍生配置（--prefix="nebula" 自动衍生 COMPOSE_PROJECT_NAME=nebula、POSTGRES_DB=nebula_account、
# NEXT_PUBLIC_LOCALE_COOKIE_NAME=nebula_locale、NEXT_PUBLIC_ADMIN_LOCALE_COOKIE_NAME=nebula_admin_locale）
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

- **自动冲突拦截**：若 `--cookie` 与 `--admin-cookie` 同名、`--locale-cookie` 与 `--admin-locale-cookie` 同名、或 `--portal-port === --admin-port`，脚手架直接拒绝执行。
- **白标换牌全自动**：门户与后台的品牌名称、工作区微标、副标题与双语邮件发件人名称均由 `NEXT_PUBLIC_APP_*` / `NEXT_PUBLIC_ADMIN_*` 驱动，零源码修改。

### 5.2 `COMPOSE_PROJECT_NAME` 同宿主机多实例并行隔离

`docker-compose.yml` 已移除所有服务的硬编码 `container_name`，Docker Compose 会自动依据 `COMPOSE_PROJECT_NAME` 为每套项目生成独立的容器名、隔离网络与独立数据卷（`${COMPOSE_PROJECT_NAME}_pg_data` / `${COMPOSE_PROJECT_NAME}_redis_data`）。

在同一台宿主机上并行部署两套衍生项目，仅需分别提供独立的 `.env`（不同 `COMPOSE_PROJECT_NAME`、宿主机端口 `PORTAL_PORT`/`ADMIN_PORT`/`POSTGRES_PORT`/`REDIS_PORT`、`CACHE_KEY_PREFIX` 与 Cookie 名）：

```bash
# 项目 A（例如 PORTAL_PORT=4000, ADMIN_PORT=4001, POSTGRES_PORT=5433, REDIS_PORT=6380）
docker compose --env-file .env.project-a up -d --build

# 项目 B（例如 PORTAL_PORT=5000, ADMIN_PORT=5001, POSTGRES_PORT=5434, REDIS_PORT=6381）
docker compose --env-file .env.project-b up -d --build
```

### 5.3 邮箱注册策略（`EXTRA_ALLOWED_EMAIL_DOMAINS="*"`）与多云 SMTP（`SMTP_FROM`）

- **企业/B2B 邮箱域名放行（`EXTRA_ALLOWED_EMAIL_DOMAINS`）**：
  - 默认内置常见消费级邮箱白名单；配置逗号分隔域名（如 `EXTRA_ALLOWED_EMAIL_DOMAINS="company.com,corp.cn"`）即可追加企业域名；
  - 面向 B2B SaaS 或内部系统，设为 `EXTRA_ALLOWED_EMAIL_DOMAINS="*"` 即可**一键放行全部合规企业/自定义邮箱域名**；
  - 域名白名单由服务端按运行时环境变量统一裁决，单一 Docker 镜像可在不同环境直接切换配置，**无需重新构建前端镜像**。
- **多云 SMTP 发信兼容（`SMTP_FROM`）**：
  - `SMTP_FROM` 为可选发件邮箱地址，未配置时自动回退至 `SMTP_USER`（零破坏兼容 QQ / 163 / Gmail 等要求发件人与账号一致的服务）；
  - 接入 **AWS SES**（`SMTP_USER` 为 IAM Access Key `AKIA...`）、**Resend**（`SMTP_USER="resend"`）或 **SendGrid**（`SMTP_USER="apikey"`）时，只需额外配置 `SMTP_FROM="noreply@your-domain.com"` 即可正常发信。

### 5.4 双端稳定服务端 SDK（`apps/portal/src/server/sdk.ts` + `apps/admin/src/server/sdk.ts`）

下游新增业务路由、Server Component 或 Server Action 时，统一从双端稳定 SDK 出口引入能力，屏蔽内部目录结构变更：

```ts
// 1. C 端门户业务 API / RSC（apps/portal/src/server/sdk.ts）
import {
  createAuthApiHandler,
  getOptionalCurrentUser,
  requireCurrentUser,
  recordAuditLog,
  parseJsonBody,
  buildCacheKey,
  apiSuccess,
} from "@/server/sdk";

export const POST = createAuthApiHandler(async ({ request, user }) => {
  const body = await parseJsonBody(request, myOrderSchema);
  await recordAuditLog({ userId: user.id, eventType: "profile_updated", status: "success", ... });
  return apiSuccess({ orderId: "..." });
});
```

```ts
// 2. 管理后台业务 API / RSC（apps/admin/src/server/sdk.ts）
import {
  createAdminAuthApiHandler,
  getOptionalCurrentAdmin,
  requireCurrentAdmin,
  recordAdminAuditLog,
  parseJsonBody,
  parseQueryParams,
  parseUuidPathParam,
  apiSuccess,
} from "@/server/sdk";

export const POST = createAdminAuthApiHandler(
  async ({ request, admin, ip, userAgent }) => {
    const body = await parseJsonBody(request, refundSchema);
    await recordAdminAuditLog({
      adminId: admin.id,
      action: "order_refunded",
      targetType: "order",
      targetId: body.orderId,
      status: "success",
      ipAddress: ip,
      userAgent,
      detail: `Order ${body.orderId} refunded`,
    });
    return apiSuccess({ refunded: true });
  },
  { allowedRoles: ["super_admin", "admin"] }
);
```

- **自动路由守护**：`apps/admin/src/middleware.ts` 采用反向排除模式（仅公开 `/login` 及静态资源），下游在 `apps/admin/src/app/(console)/` 下新增的任意业务管理页面（如 `/orders`、`/tenants`）均自动受 Edge JWT 守卫保护，无需修改中间件配置。
- **跨端共享底座**：底层基础设施（数据库、缓存、JWT、统一错误边界与瑞士极简基础 UI 组件）可直接按子路径从 `@account-system/shared/*` 引入。

### 5.5 声明式控制台导航注册表（`apps/admin/src/lib/config/navigation.ts`）

管理后台的侧边栏菜单与顶部面包屑由单一声明式注册表 `apps/admin/src/lib/config/navigation.ts`（`ADMIN_NAV_GROUPS` 与 `resolveAdminBreadcrumbs`）共同驱动。下游新增业务模块时，仅需在该文件中追加一条导航项（可声明 `href`、多语标签键 `labelKey`、图标 `icon`、可选权限键 `permission?: AdminPermission`——基于 `@account-system/shared/validations` 的 `CORE_ADMIN_PERMISSIONS` 驱动角色可见性过滤，以及动态子路由面包屑 `children`），`AdminSidebar` 与 `AdminTopbar` 面包屑将自动同步生效，无需散落修改布局组件。

### 5.6 可扩展自定义业务审计动作与目标类型

`recordAdminAuditLog` 与后台审计日志查询接口（`GET /api/admin/admin-logs`）不再将 `action` 与 `targetType` 锁死在内置枚举中：

- 保留内置 `ADMIN_AUDIT_ACTIONS` / `ADMIN_AUDIT_TARGET_TYPES` 常量提供 TypeScript 智能补全与内置中英文词典翻译；
- 同时原生放行任意符合 `/^[a-z0-9_.:-]{1,64}$/` 规范的自定义业务标识字符串（例如 `action: "order_refunded"`、`targetType: "order"` 或 `action: "tenant.plan.upgraded"`），支持零改表、零改核心校验地纳入统一后台合规审计流与筛选检索。

---

## 6. API 契约总览

统一响应契约：成功 `{ "ok": true, "data": { ... } }`；失败 `{ "ok": false, "error": { "code", "message", "fieldErrors"? } }`；全链路附加 `X-Request-Id` 与 `Cache-Control: no-store`。

### 6.1 配套管理后台 API（共 22 个路由 / 25 个操作端点，OpenAPI 3.1 契约见 [`apps/admin/docs/openapi-admin.json`](./apps/admin/docs/openapi-admin.json)）

| 分组 | 方法与路径 | 最低角色 | 功能说明 |
| :--- | :--- | :--- | :--- |
| **健康探针** | `GET /api/health` | 公开 | 容器探针，返回 DB/Redis 状态与延迟 ms（异常 `503`） |
| **后台认证** | `POST /api/admin/auth/login` | 公开 | 管理员登录（防爆破限流 + Dummy Hash 防枚举 + 写会话与审计） |
| | `POST /api/admin/auth/logout` | 可选 | 吊销当前后台会话 JTI 黑名单并清除 `admin_session` Cookie |
| **个人与会话** | `GET /api/admin/me` | 已登录 | 获取当前管理员身份信息与角色 |
| | `POST /api/admin/me/change-password` | 已登录 | 修改自身密码，重签当前端 Cookie 并强制下线其他后台设备 |
| | `GET /api/admin/me/sessions` | 已登录 | 列出当前管理员全部有效活跃后台会话并标记 `isCurrent` |
| | `DELETE /api/admin/me/sessions/[sessionId]` | 已登录 | 远程踢出自身指定非当前后台会话 |
| **运营概览** | `GET /api/admin/overview` | `auditor` | 全站 KPI 指标、近 14 日注册趋势、近期安全告警与后台操作速览 |
| **用户管理** | `GET /api/admin/users` | `auditor` | 分页检索用户（支持邮箱/显示名模糊匹配与 UUID 精确匹配、状态与排序） |
| | `POST /api/admin/users` | `admin` | 后台代建 C 端用户（支持企业/自定义邮箱，冲突返回 `409`） |
| | `GET /api/admin/users/[userId]` | `auditor` | 获取用户完整资料、资料完整度、活跃会话列表与近期安全审计日志 |
| | `PATCH /api/admin/users/[userId]` | `admin` | 编辑用户基本资料并实时 `DEL` 门户资料缓存 |
| | `PATCH /api/admin/users/[userId]/status` | `admin` | 启用/禁用用户；禁用时立即踢出全端并联动失效门户缓存与黑名单 |
| | `POST /api/admin/users/[userId]/reset-password` | `admin` | 强制重置用户密码、递增版本号并全端踢下线（双侧审计脱敏） |
| | `DELETE /api/admin/users/[userId]/sessions/[sessionId]` | `admin` | 强踢指定用户的单条活跃会话并写入门户黑名单 |
| | `POST /api/admin/users/[userId]/sessions/revoke-all` | `admin` | 一键强踢指定用户的全部活跃会话、递增版本号并清缓存 |
| **用户审计** | `GET /api/admin/audit-logs` | `auditor` | 全站 C 端安全审计日志检索（联查用户邮箱/姓名，支持分类/结果/关键词） |
| **管理员 RBAC** | `GET /api/admin/admins` | `auditor` | 分页查看全部管理员账号列表、角色与活跃会话数 |
| | `POST /api/admin/admins` | `super_admin` | 创建新管理员账号（指定角色 `super_admin` / `admin` / `auditor`） |
| | `PATCH /api/admin/admins/[adminId]` | `super_admin` | 调整管理员资料、角色或启停状态（内置防自我降权与最后超管保护） |
| | `POST /api/admin/admins/[adminId]/reset-password` | `super_admin` | 重置其他管理员密码并吊销其全部后台会话 |
| | `POST /api/admin/admins/[adminId]/revoke-sessions` | `super_admin` | 强制下线指定管理员的全部活跃后台会话 |
| **后台审计** | `GET /api/admin/admin-logs` | `auditor` | 后台管理操作审计日志检索（支持内置及自定义业务 `action`/`targetType`、结果与关键词筛选） |
| **系统监控** | `GET /api/admin/system` | `auditor` | 实时 DB/Redis 探针、全 6 张核心表行数统计、脱敏运行参数与安全预检清单 |
| | `POST /api/admin/system/cleanup` | `super_admin` | 手动触发全 4 张会话与审计表的无锁分批历史数据清理（带单次批次上限与防重入锁） |

### 6.2 用户账户门户 API（共 13 个路由 / 14 个操作端点，OpenAPI 3.1 契约见 [`apps/portal/docs/openapi.json`](./apps/portal/docs/openapi.json)）

- **探针与公开认证**：`GET /api/health`、`POST /api/auth/send-code`、`POST /api/auth/register`、`POST /api/auth/login`、`POST /api/auth/logout`、`POST /api/auth/reset-password`
- **个人资料与安全中心（需登录）**：`GET /api/account`、`PATCH /api/account`、`POST /api/account/send-password-code`、`POST /api/account/change-password`、`GET /api/account/sessions`、`DELETE /api/account/sessions/[sessionId]`、`POST /api/account/sessions/revoke-others`、`GET /api/account/audit-logs`

### 6.3 核心错误码一览

| HTTP 状态 | `error.code` | 说明 |
| :--- | :--- | :--- |
| `400` | `VALIDATION_ERROR` / `INVALID_JSON` / `INVALID_ID` / `INVALID_SESSION_ID` / `EMAIL_DOMAIN_NOT_ALLOWED` / `OTP_INVALID` / `OTP_EXPIRED` / `OTP_MAX_ATTEMPTS` / `INVALID_CURRENT_PASSWORD` / `CANNOT_REVOKE_CURRENT_SESSION` / `CANNOT_MODIFY_SELF_PRIVILEGE` / `LAST_SUPER_ADMIN_PROTECTED` | 请求参数/UUID/邮箱域名校验失败、验证码无效或过期或超错、原密码错误、试图踢出当前会话、或触发管理员防自锁保护规则 |
| `401` | `UNAUTHORIZED` / `INVALID_CREDENTIALS` | 未登录、Token 过期/已吊销/版本号不匹配/受众不匹配（自动清除失效 Cookie），或登录凭据错误 |
| `403` | `FORBIDDEN` / `CSRF_FORBIDDEN` / `ACCOUNT_DISABLED` / `ADMIN_DISABLED` | 管理员 RBAC 角色权限不足、跨站写请求 `Origin`/`Sec-Fetch-Site` 校验失败，或门户/管理员账号已禁用 |
| `404` | `ACCOUNT_NOT_FOUND` / `USER_NOT_FOUND` / `ADMIN_NOT_FOUND` / `SESSION_NOT_FOUND` | 目标账户、门户用户、管理员或活跃会话不存在 |
| `409` | `EMAIL_ALREADY_EXISTS` / `CLEANUP_IN_PROGRESS` | 邮箱已被其他用户或管理员占用，或后台数据清理任务正在执行中（分布式/进程互斥锁防重入） |
| `413` | `PAYLOAD_TOO_LARGE` | 单次 JSON 请求体超过 16KB 大小上限（流式提前中止防内存 DoS） |
| `429` | `RATE_LIMITED` / `OTP_COOLDOWN` / `OTP_IP_RATE_LIMITED` / `OTP_EMAIL_RATE_LIMITED` | 触发登录/注册/改密滑动窗口限流、发码 60s 冷却或 IP/邮箱双维度限流（附 `Retry-After`） |
| `500` / `502` / `503` | `INTERNAL_ERROR`（`500`）/ `MAIL_DELIVERY_FAILED`（`502`）/ 健康探针降级（`503`） | 服务端内部异常、上游 SMTP 验证码投递失败，或 `/api/health` 依赖探针不可用 |

---

## 7. 安全基线、常用开发与生产运维命令

### 安全与韧性基线

- **共享 HTTP 安全头配置工厂与 CSP**：双端 `next.config.ts` 统一通过 `@account-system/shared/next-config`（`createAppNextConfig`）下发 `Content-Security-Policy`（生产禁 `unsafe-eval`、`frame-ancestors 'none'`、`object-src 'none'`）、`Cross-Origin-Opener-Policy: same-origin`、`Cross-Origin-Resource-Policy: same-origin`、`X-DNS-Prefetch-Control: off`、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy`、`Permissions-Policy` 以及生产可选 HSTS。
- **CSRF、滑动窗口限流与双桶有界内存缓存**：全量写接口执行完整 `scheme+host+port` `Origin` 校验与无 `Origin` 时 `Sec-Fetch-Site: cross-site` 拦截，`TRUST_PROXY="true"` 严格门控代理头并校验 IP 格式；登录、发码、注册与改密统一采用 Redis Lua 双窗口加权滑动窗口限流；内存降级模式使用双桶 `lru-cache`（安全关键键 Tier 1 上限 `50,000` 与普通缓存 Tier 2 上限 `20,000` 物理隔离）防 OOM 与安全键被驱逐；OTP 采用原子校验消费防并发重放；JSON 请求体严格 UTF-8 流式校验 `<= 16KB`。
- **水合安全、跨标签页登出同步与优雅停机**：双端统一采用 `useClientTimeZone()` / `<LocalizedDateTime />` 消除 SSR 时区水合失配；通过共享 `createAuthSyncChannel` 隔离 `BroadcastChannel` 同步登出；通过 `instrumentation.ts` 监听 `SIGTERM`/`SIGINT` 优雅排空 PostgreSQL 连接池与 Redis 客户端。

### 常用命令清单

```bash
# 1. 开发启动与独立构建
pnpm dev                             # 并行启动门户 (:3000) 与管理后台 (:3001)（推荐 PG 19）
pnpm dev:portal                      # 仅启动用户账户门户 (:3000)
pnpm dev:admin                       # 仅启动配套管理后台 (:3001)
pnpm build                           # 构建双端 Next.js Standalone 生产产物
pnpm build:portal                    # 仅构建门户产物
pnpm build:admin                     # 仅构建管理后台产物

# 2. 全工作区质量门禁（与 GitHub Actions CI 对齐）
pnpm lint                            # 全工作区 ESLint 检查（覆盖 shared + portal + admin）
pnpm typecheck                       # 全工作区 TypeScript 严格类型检查（shared + portal + admin）
pnpm test                            # 三包全量联动 Vitest 自动化测试（packages/shared/tests + apps/portal/tests + apps/admin/tests）

# 3. 生产发布预检与多项目初始化
pnpm env:check                       # 校验双端密钥强度、Cookie 隔离、禁止 JWT_SECRET === ADMIN_JWT_SECRET 与生产库合规性
pnpm project:init -- --help          # 一键生成双端同机零冲突隔离配置与高熵随机密钥

# 4. 数据库版本化迁移、种子初始化与运维治理
pnpm db:generate                     # 根据 packages/shared/src/db/schema.ts 生成新迁移 SQL 至 drizzle/
pnpm db:migrate                      # 幂等且单迁移事务化执行版本化 SQL 迁移（生产发布推荐）
pnpm db:push                         # 开发环境快速同步 Schema
pnpm db:seed                         # 幂等初始化演示用户（DEMO_USER_*）与初始超级管理员（ADMIN_INIT_*）
pnpm db:seed:admin                   # 仅幂等初始化/重置超级管理员（读取 ADMIN_INIT_EMAIL/PASSWORD/NAME）
pnpm db:cleanup                      # 无锁分批清理 4 张表（用户/管理员过期会话 + 超期安全/后台审计日志）
pnpm db:bench -- --rows=10000        # PostgreSQL 19 全量业务/运营/清理索引与耗时基准压测（最高支持 --rows=500000）
```

### CI 流水线与 PgBouncer 接入

- **GitHub Actions CI**（`.github/workflows/ci.yml`）：在 `push` 与 `pull_request` 上使用 Node 22 + 根 `package.json` 声明的 `packageManager`（`pnpm@11.3.0`）执行全工作区 `pnpm install --frozen-lockfile` -> `pnpm lint`（含 `packages/shared`）-> `pnpm typecheck` -> `pnpm test` -> `pnpm build`。
- **PgBouncer 事务级连接池**：百万级并发接入 PgBouncer（`pool_mode = transaction`）时，仅需在环境变量设置 `DB_PREPARE="false"` 并指向 PgBouncer 地址，无需改动任何业务代码。
