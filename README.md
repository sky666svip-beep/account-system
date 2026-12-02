# 现代 SaaS 用户账户门户（Account Portal）

面向 **50 万～100 万级注册用户规模** 与 **多项目开箱复用** 设计的现代 SaaS 用户账户基础设施底座。采用 **Next.js 15 (App Router, Standalone) + React 19 + TypeScript 5 + PostgreSQL 19 (Drizzle ORM) + Redis 7 + Tailwind CSS v4**，界面严格遵循瑞士极简锐利设计秩序（明暗双模式 + 翡翠绿点缀 + 1px 微边框）。

---

## 1. 核心能力总览

- **认证闭环**：邮箱密码登录（防枚举常量时间校验 + 滑动/固定窗口防爆破）、主流邮箱白名单自助注册（内置 26 个主流服务商、防临时邮箱）、6 位加密随机邮箱验证码（SMTP 465 SSL + HMAC-SHA256 哈希落缓存）、强密码策略（8～64 位、无空白、大小写 + 数字）与找回密码（强制踢出全部旧端）。
- **个人工作空间（`/dashboard`）**：纯净通用身份资料模型（仅保留全场景通用的 `displayName`、`avatarUrl`、`bio`、`timezone` 及系统状态字段，零 B2B/HR 业务字段耦合），提供账户概览 4 列核心指标卡（状态 / 资料完整度 / 累计登录 / 加入时长与时区）与基本资料查看编辑（Cache-Aside 缓存写后主动失效）。
- **企业级安全中心（`/dashboard/security`）**：
  - 顶部 3 列安全态势摘要（活跃设备数、Argon2id + `sessionVersion` 会话版本保护、近期安全审计计数与异常失败告警）；
  - 多端活跃会话可视化、单设备远程踢下线（`DELETE`）、一键下线其他所有设备（重签当前端 Cookie 保持在线、旧端全灭 `401`）；
  - 登录密码修改（「当前密码 + 绑定邮箱验证码」双重校验，保留当前设备在线并令其他旧端立即失效）；
  - 安全审计日志中心（9 类事件留痕、4 分类筛选与增量分页）。
- **多项目可复用与生产级底座**：零硬编码中英文白标品牌、`pnpm project:init` 一键衍生隔离配置、`src/server/sdk.ts` 稳定服务端复用入口、`docs/openapi.json`（OpenAPI 3.1.0 机器可读契约）、右上角无闪烁中英文切换（`zh` / `en` + 双语验证码邮件）、未登录深层链接回跳（防开放重定向）与跨标签页登出同步、HTTP 安全头（含 CSP）、CSRF `Origin` 校验、16KB JSON 载荷防 DoS、有界内存缓存防 OOM、生产配置预检（`pnpm env:check`）、`SIGTERM`/`SIGINT` 优雅停机、GitHub Actions CI、版本化 Drizzle SQL 迁移、无锁分批历史数据清理与 PostgreSQL 19 索引基准压测脚本。

---

## 2. 技术架构与 50 万级容量特性

```text
Browser ──▶ Next.js Middleware (Edge JWT 验签 + X-Request-Id)
        ──▶ Route Handlers (CSRF Origin 校验 + 统一错误边界 + JSON 脱敏日志)
        ──▶ Service 层 (Auth / Account / Security)
        ──▶ Repository 层 (Cache-Aside + 5 分钟活跃时间写削峰)
        ──▶ Redis 7 (资料缓存 / OTP / 限流 / JTI 黑名单) + PostgreSQL 19 (连接池 + UUIDv7)
```

| 容量维度 | 50 万级工程应对方案 |
| :--- | :--- |
| **主键与索引** | 全表采用应用层 **UUIDv7** 主键（按时间有序递增，消除 B-Tree 页分裂），配合 `users_email_uidx`、`user_sessions_user_active_idx`、`security_audit_logs_user_time_idx` 精准索引 |
| **高频读卸载** | Edge 无状态短效 JWT 守卫（`0` 查库过路由）+ Redis 7 Cache-Aside 资料缓存（`900~1020s` 随机抖动 TTL 防雪崩） |
| **高频写削峰** | 活跃会话 `last_active_at` 通过 `{prefix}:sess:touch:{jti}`（TTL `300s`）节流，每设备 5 分钟至多写库一次，削减 99% 写流量 |
| **密码算力保护** | `@node-rs/argon2` Rust 原生异步线程池 + 并发信号量（`ARGON2_MAX_CONCURRENCY`，默认 `16`）+ Dummy Hash 防枚举 |
| **水平扩展与连接池** | Next.js `output: "standalone"` 100% 无状态应用容器；支持 `DB_POOL_MAX` 与 `DB_PREPARE=false` 无缝接入 PgBouncer 事务池 |

---

## 3. 快速启动

前置要求：Node.js 20+（推荐 22 LTS / 25）与 `pnpm 10+`。

```bash
pnpm install
cp .env.example .env.local
```

### 模式 A：连接本机 PostgreSQL 19（推荐开发与联调）

1. 在本机 PostgreSQL 19 中创建 UTF8 数据库 `account_portal`。
2. 编辑 `.env.local` 配置 `DATABASE_URL`、`JWT_SECRET`、`REDIS_URL="memory"`（或真实 `redis://127.0.0.1:6379`）及 SMTP 变量。
3. 执行迁移、初始化演示账号并启动：

```bash
pnpm db:migrate
pnpm db:seed
pnpm dev
```

### 模式 B：零外部依赖模式（嵌入式 PGlite + 内存 TTL 缓存）

在无本地 PostgreSQL/Redis 环境下，将 `.env.local` 配置为：

```env
DATABASE_URL="pglite://.data/pglite"
REDIS_URL="memory"
JWT_SECRET="dev-local-jwt-secret-key-at-least-32-bytes-long"
APP_DEMO_MODE="true"
NEXT_PUBLIC_APP_DEMO_MODE="true"
```

启动 `pnpm dev` 时系统会自动建表并幂等写入演示账号（`demo@portal.io` / `DemoPass123!`）。

### 模式 C：Docker Compose 一键生产编排

```bash
# 请先在宿主机环境或 .env 中配置生产 JWT_SECRET、POSTGRES_PASSWORD 与 SMTP_* 变量
docker compose up -d --build
# 首次启动后执行版本化迁移（可按需运行 seed）
pnpm db:migrate
```

> **容器卷规范说明**：`docker-compose.yml` 使用 `postgres:19-alpine` 并严格遵循 PostgreSQL 18/19+ 官方卷规范挂载 `pg_data:/var/lib/postgresql`。

---

## 4. 多项目复用与白标隔离清单

当多个下游产品线复用本账户底座（尤其在共享主域名或共用 Redis 集群场景下），仅需按项目配置以下环境变量，**无需修改任何业务源码**：

| 隔离维度 | 环境变量 | 默认值 | 复用配置建议 |
| :--- | :--- | :--- | :--- |
| **会话 Cookie 隔离** | `SESSION_COOKIE_NAME` | `portal_session` | 同根域名下不同产品务必设为唯一名称（如 `crm_session`、`erp_session`），彻底杜绝 Cookie 串号 |
| **Redis 键空间隔离** | `CACHE_KEY_PREFIX` | `acct` | 共用同一 Redis 实例时设为独立业务前缀（如 `crm_acct`），自动隔离资料缓存、OTP、限流、黑名单与活跃节流键 |
| **白标品牌与双语换牌** | `NEXT_PUBLIC_APP_NAME`<br>`NEXT_PUBLIC_APP_NAME_EN`<br>`NEXT_PUBLIC_APP_CODE`<br>`NEXT_PUBLIC_APP_TAGLINE`<br>`NEXT_PUBLIC_APP_TAGLINE_EN` | `账户门户`<br>`Account Portal`<br>`ACCOUNT PORTAL`<br>`高并发企业级...`<br>`High-concurrency...` | 统一驱动中英文页面元数据、侧边栏、认证卡片与双语 SMTP 发信抬头（Docker 构建时亦可通过 `build.args` 注入） |
| **语言偏好 Cookie 隔离** | `NEXT_PUBLIC_LOCALE_COOKIE_NAME` | `portal_locale` | 客户端 `LanguageToggle` 与服务端 SSR 共享，持久化用户 `zh` / `en` 选择（1 年有效、`SameSite=Lax`），无须破坏既有路由路径 |
| **独立密钥与跨域策略** | `JWT_SECRET`<br>`ALLOWED_ORIGINS`<br>`TRUST_PROXY` | —<br>空<br>`false` | 每个项目使用独立 32+ 字节高熵 `JWT_SECRET`；位于 Nginx/Cloudflare 后将 `TRUST_PROXY=true`；按需配置合法前端 `ALLOWED_ORIGINS` |
| **注册邮箱白名单扩展** | `EXTRA_ALLOWED_EMAIL_DOMAINS` | 空 | 逗号分隔追加企业内部域名（如 `mycompany.com,corp.cn`），内置 26 个主流个人邮箱白名单继续生效 |
| **演示模式关闭** | `APP_DEMO_MODE`<br>`NEXT_PUBLIC_APP_DEMO_MODE` | `false`<br>`false` | 生产环境务必保持 `false`，隐藏登录页演示账号一键填入条 |

### 一键衍生新项目隔离配置（`pnpm project:init`）

无需手改模板，一条命令自动生成带 **48 字节高熵随机 `JWT_SECRET`** 与独立 Cookie/Redis 命名空间的 `.env.local`（可先用 `--dry-run` 预览）：

```bash
pnpm project:init -- --dry-run \
  --name="星云门户" \
  --name-en="Nebula Portal" \
  --code="NEBULA" \
  --cookie="nebula_session" \
  --prefix="nebula" \
  --locale-cookie="nebula_locale"
```

### 下游服务端稳定集成 SDK（`src/server/sdk.ts`）

业务模块或其他 Next.js Route Handlers / Server Components 请统一从 `@/server/sdk` 引入鉴权、边界守卫、缓存命名空间与审计日志原语，避免直接耦合内部 Repository 实现：

```ts
import {
  apiSuccess,
  buildCacheKey,
  createAuthApiHandler,
  getOptionalCurrentUser,
  recordAuditLog,
  requireCurrentUser,
} from "@/server/sdk";
```

---

## 5. API 契约与错误码规范

### 5.1 统一响应格式

- 成功：`{ "ok": true, "data": { ... } }`
- 失败：`{ "ok": false, "error": { "code": "ERROR_CODE", "message": "中文错误提示", "fieldErrors": { ... } } }`
- 所有 API 响应统一携带 `X-Request-Id` 与 `Cache-Control: no-store`。

### 5.2 接口清单（共 13 个路由，完整 OpenAPI 3.1 契约见 [`docs/openapi.json`](./docs/openapi.json)）

| 方法与路径 | 鉴权 | 功能说明 |
| :--- | :--- | :--- |
| `GET /api/health` | 公开 | 容器探针，返回 `{ status, db, redis, mode, timestamp }`（异常 `503`） |
| `POST /api/auth/send-code` | 公开 | 发送注册/找回密码 6 位验证码（含白名单、60s 冷却与双维度限流） |
| `POST /api/auth/register` | 公开 | 主流邮箱白名单 + 强密码 + OTP 注册并下发 `HttpOnly` Cookie（`201`） |
| `POST /api/auth/login` | 公开 | 邮箱密码登录（防爆破限流 + 防枚举 + 写活跃会话与审计日志） |
| `POST /api/auth/logout` | 可选 | 吊销当前会话 JTI 黑名单、标记 `revoked_at` 并清除 Cookie |
| `POST /api/auth/reset-password` | 公开 | OTP 校验后重置密码、递增 `session_version` 并踢出全部旧设备 |
| `GET /api/account` | 需登录 | 获取当前用户资料（Cache-Aside 缓存 + 资料完整度） |
| `PATCH /api/account` | 需登录 | Zod 校验更新基本资料、写库后主动删缓存并记审计日志 |
| `POST /api/account/send-password-code` | 需登录 | 仅向当前登录用户数据库绑定邮箱发改密验证码，返回 `maskedEmail` |
| `POST /api/account/change-password` | 需登录 | 当前密码 + OTP 双重校验改密，重签当前端 Cookie，旧端立即 `401` |
| `GET /api/account/sessions` | 需登录 | 列出当前账户全部有效活跃设备并标记 `isCurrent` |
| `DELETE /api/account/sessions/[sessionId]` | 需登录 | 远程踢下线指定非当前设备（PG 标记 + Redis 黑名单立即生效） |
| `POST /api/account/sessions/revoke-others` | 需登录 | 一键下线其他所有设备、递增 `session_version` 并重签当前端 Cookie |
| `GET /api/account/audit-logs` | 需登录 | 按分类（`all/auth/password/account`）与 `limit`/`offset` 倒序查询审计日志 |

### 5.3 核心错误码一览

| HTTP 状态 | `error.code` | 说明 |
| :--- | :--- | :--- |
| `400` | `VALIDATION_ERROR` / `INVALID_JSON` / `CANNOT_REVOKE_CURRENT` | 参数或表单校验失败、邮箱不在白名单、尝试远程踢出当前设备 |
| `401` | `UNAUTHORIZED` / `INVALID_CREDENTIALS` | 未登录、Token 过期/已吊销/版本号不匹配，或登录凭据错误 |
| `403` | `CSRF_FORBIDDEN` / `ACCOUNT_DISABLED` | 写接口跨站 `Origin` 校验失败，或账户处于禁用态 |
| `404` | `NOT_FOUND` | 目标会话不存在或不属于当前用户 |
| `409` | `EMAIL_ALREADY_EXISTS` | 注册邮箱已被占用 |
| `413` | `PAYLOAD_TOO_LARGE` | 单次 JSON 请求体超过 16KB 大小上限 |
| `429` | `RATE_LIMITED` | 触发登录防爆破、发码 60s 冷却或 IP/邮箱频率限流（附 `Retry-After`） |
| `500` / `503` | `INTERNAL_ERROR` / `MAIL_SEND_FAILED` | 服务端异常或上游 SMTP 投递失败 |

---

## 6. 安全基线、韧性与可观测性

- **全局 HTTP 安全响应头与 CSP**（`next.config.ts`）：自动下发 `Content-Security-Policy`（生产禁 `unsafe-eval`、`frame-ancestors 'none'`）、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: strict-origin-when-cross-origin`、`Permissions-Policy: camera=(), microphone=(), geolocation=()`。
- **写接口 CSRF 与载荷防 DoS**：所有 `POST` / `PATCH` / `DELETE` / `PUT` 请求在携带 `Origin` 头时，严格校验同源 `Host`（遵循 `TRUST_PROXY` 控制是否信任 `X-Forwarded-Host`）或 `ALLOWED_ORIGINS` 白名单（跨站返回 `403 CSRF_FORBIDDEN`）；JSON 载荷限制 `<= 16KB`（超限返回 `413 PAYLOAD_TOO_LARGE`）；内存缓存模式具备 `20,000` 键有界驱逐防 OOM。
- **深层链接防开放重定向与跨标签页同步**：未登录访问深层受保护页自动跳转 `/login?next=...` 并在登录/注册后直达目标页（经 `sanitizeRedirectPath` 严防开放重定向与死循环）；任一标签页退出登录通过按 `PORTAL_BRAND.code` 隔离的 `BroadcastChannel` 同步登出其余标签页。
- **可观测性与优雅停机**：全链路 `X-Request-Id`、敏感字段递归脱敏 JSON 日志、`>= 500ms` 慢请求告警、`/api/health` 返回 DB/Redis 探针耗时 `latencyMs` 与 `uptimeSeconds`；通过 `src/instrumentation.ts` 监听 `SIGTERM`/`SIGINT` 优雅排空 PG 与 Redis 连接池。

---

## 7. 常用开发与生产运维命令

```bash
# 代码质量与自动化测试
pnpm typecheck        # TypeScript 严格类型检查
pnpm lint             # ESLint 校验
pnpm test             # 运行 Vitest 全量单测
pnpm build            # 构建 Next.js Standalone 生产产物

# 生产发布预检与多项目初始化
pnpm env:check                       # 预检 JWT_SECRET 强度/占位词与生产数据库/缓存合规性（生产态阻断项退出码 1）
pnpm project:init -- --help          # 一键生成隔离的白标/Cookie/Redis/48B 随机密钥配置

# 数据库版本化迁移、运维与性能基线
pnpm db:generate                     # 根据 src/server/db/schema.ts 生成新 SQL 迁移至 drizzle/
pnpm db:migrate                      # 幂等执行版本化 SQL 迁移（生产发布推荐）
pnpm db:push                         # 开发环境快速同步 Schema
pnpm db:seed                         # 幂等初始化演示账号
pnpm db:cleanup                      # 分批无锁清理过期/已吊销会话与超期审计日志（建议接入系统 Cron 每日执行）
pnpm db:bench -- --rows=10000        # PostgreSQL 19 索引与执行耗时基准压测（支持最高 --rows=500000，结束后自动清理 @bench.invalid 合成数据）
```

### 持续集成（GitHub Actions CI）与国际化说明

- **标准 CI 流水线**（`.github/workflows/ci.yml`）：在 `push` 与 `pull_request` 自动使用 Node 22 + `pnpm` 串行校验 `pnpm install --frozen-lockfile`、`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`（零硬编码真实密钥）。
- **零外部依赖中英文国际化**（`src/lib/i18n/`）：编译期 `Dictionary` 强类型保证中英文词条 100% 对齐；服务端 `layout.tsx` 读取 `portal_locale` Cookie 注入 `initialLocale` 消除水合闪烁；右上角紧邻主题切换按钮提供 `LanguageToggle`（`EN` / `中文`），后端发码接口同步解析请求语言下发双语验证码邮件。

### PgBouncer 事务级连接池接入指引

当业务演进至百万级连接需在应用与 PostgreSQL 之间挂载 PgBouncer（`pool_mode = transaction`）时，仅需调整两个环境变量，无需改动代码：

```env
DATABASE_URL="postgresql://user:pass@pgbouncer:6432/account_portal"
DB_PREPARE="false"
DB_POOL_MAX="20"
```
