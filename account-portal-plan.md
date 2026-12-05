# 现代 SaaS 用户账户门户（50 万级用户规模）架构与实施计划

> **版本演进说明（`v1.0.0` → `v2.0.0` → `v3.0.0`）**
> - 本文 **第 1～14 节** 完整保留了项目自 V1 单应用门户演进至 `v1.0.0` 通用账户底座封板期间的第一性原理测算、数据库设计及逐阶段验收基线，便于追溯每项架构决策的演进脉络。
> - **第 15 节** 记录了 `v2.0.0` pnpm Monorepo 双端架构、配套管理后台与两轮生产安全加固封板基线。
> - 当前仓库已正式升级并封板为 **`v3.0.0` 企业级 IAM 与通用账户底座**（9 表 / 25 条 B-Tree + 3 条 `pg_trgm` GIN 索引 / Keyset 游标分页 / OWASP 防公式注入流式导出 / 用户批量治理 / 按需 OAuth 2.0 & OIDC / HMAC-SHA256 + SSRF 防护 Webhook 分发体系 / 全链路零停机密钥轮换与可选门户非对称 JWT & JWKS / K8s 探针 + Prometheus 指标 / Playwright 跨端真浏览器 E2E 套件）。详情请直接查阅本文 **[第 16 节](#16-v300-百万级检索合规治理oidcwebhook-外部集成与云原生可观测封板说明)** 与权威根目录文档 [`README.md`](./README.md)。

## 1. 目标定位与容量第一性原理剖析

本项目从零构建一个采用**现代 SaaS 后台仪表盘（Dashboard）布局**的用户账户门户，首期聚焦**最简核心登录闭环**与**轻量级账户概览及资料管理**，同时在底层数据模型、会话鉴权与缓存架构上直接具备**支撑 50 万～100 万级注册用户**的生产级水平扩展能力。

### 1.1 几十万级用户的真实负载推演（以 50 万注册用户为基准）

基于第一性原理拆解规模约束，避免过度设计（如盲目上微服务或分库分表），精准打击真实性能瓶颈：

| 维度 | 量化测算（50 万用户） | 核心瓶颈识别 | 架构应对策略（KISS 原则） |
| :--- | :--- | :--- | :--- |
| **存储容量** | 单行用户记录约 `1 KB`，50 万行主表仅约 `500 MB`（含索引 `< 1.2 GB`） | 单机磁盘与内存完全无压力，**无需分库分表** | 单实例 **PostgreSQL 19** 即可将全量索引常驻内存 Buffer Pool，结合 PG 18/19 异步 I/O（AIO）特性，B-Tree 唯一索引点查 `< 2ms` |
| **并发读流量** | 假定 DAU 10%（5 万），日均请求集中在会话校验与读取个人资料（读写比约 `95:5`），峰值约 `1,000 ~ 3,000 QPS` | 每次刷新页面若直接查库会导致 DB 连接池耗尽与读放大 | **无状态短效 JWT 鉴权**（0 查库过路由守卫）+ **Redis 7 Cache-Aside 资料缓存**（95% 读请求 `< 1ms` 内存返回） |
| **并发登录算力** | 早高峰集中登录（如 `50 ~ 200 登录并发/秒`） | 密码哈希属 CPU 密集型计算，若阻塞主线程会拖垮整个 Node 事件循环 | 采用基于 Rust 原生异步线程池的 **`@node-rs/argon2`** + **并发信号量限流** + **Redis 滑动窗口防爆破** |
| **应用层扩容** | 单进程 Node 服务吞吐存在上限 | 本地内存 Session 会导致多实例无法横向扩容 | 应用层 **100% 无状态（Stateless）**，Docker 容器可随时从 1 副本水平扩容至 N 副本 |

---

## 2. 技术栈选型与深度决策理由

| 技术层级 | 最终选型 | 核心选型理由与对比权衡 |
| :--- | :--- | :--- |
| **全栈应用框架** | **Next.js 15 (App Router, Standalone) + React 19 + TypeScript 5** | 1. **契合 KISS 原则**：单仓库统一前后端类型与构建链路，免去首期拆分多仓的跨域（CORS）与双端联调开销；<br>2. **零闪烁鉴权**：服务端 Middleware 直接校验 Cookie Token，未登录访问 `/dashboard` 毫秒级 302 跳转，彻底消除传统 SPA 白屏闪烁；<br>3. **水平扩展**：开启 `output: 'standalone'` 后容器镜像精简至百兆级，无状态实例可任意横向扩容。 |
| **服务端内部分层** | **Route Handlers → Service → Repository 三层解耦** | 严格隔离 HTTP 协议层、纯业务逻辑层与数据/缓存访问层。后续若业务演进需独立拆出微服务或接入多端 API，可直接复用 Service/Repository 层而无需重写。 |
| **主数据库** | **PostgreSQL 19** | 业内最稳健的开源关系型数据库，对高并发连接、部分索引（Partial Index）、`TIMESTAMPTZ` 及 ACID 事务支持极佳；PG 18/19 原生引入 `uuidv7()` 与异步 I/O（AIO）子系统，容器版采用新版 `/var/lib/postgresql` 主版本隔离卷路径，单机即可稳健承载千万级以下行规模。 |
| **ORM 与驱动** | **Drizzle ORM + `postgres` (`postgres.js`)** | 对比 Prisma：Drizzle **零重量级 Rust 二进制引擎开销**、冷启动极快、生成的 SQL 100% 透明可预测（杜绝隐式 JOIN 与 N+1 查询），极度契合高并发场景。 |
| **缓存与限流中心** | **Redis 7 (`ioredis`)** | 承担三大职责：① `Cache-Aside` 缓存用户资料卸载数据库读压力；② 登录接口按 IP + 账号维度原子限流防撞库；③ 维护登出/踢下线的轻量会话吊销标记。 |
| **认证与密码学** | **`jose` (JWT) + `@node-rs/argon2` (Argon2id)** | `jose` 基于标准 Web Crypto API，验签耗时 `< 0.1ms`；`Argon2id` 为 OWASP 首推抗 GPU 破解算法，Rust N-API 异步绑定确保哈希计算不阻塞 Node 主事件循环。 |
| **样式与 UI 体系** | **Tailwind CSS v4 + Radix UI 原语 + `next-themes` + `lucide-react`** | 编译期零运行时样式开销，原生 CSS 变量驱动明暗主题无闪烁切换；仅按需引入轻量无障碍原语，打造**瑞士极简锐利风**界面，拒绝臃肿组件库模板感。 |
| **数据校验** | **Zod（前后端同构复用）** | 登录表单与资料编辑表单前后端共享同一份 Schema，边界处快速失败（Fail-fast），确保入库数据绝对洁净。 |
| **基础设施编排** | **Docker + Docker Compose** | 本地一键拉起 `PostgreSQL 19`（遵循 PG 18/19+ `/var/lib/postgresql` 官方卷路径规范）+ `Redis 7` + `Web App`，1:1 复刻生产环境连接池、缓存淘汰策略与网络拓扑。 |

---

## 3. 核心架构与数据流设计

### 3.1 整体请求与分层流向

```mermaid
flowchart LR
    Client["浏览器客户端<br/>(登录页 / Dashboard)"] --> MW["Next.js Middleware<br/>(JWT 验签路由守卫)"]
    MW --> UI["Server / Client Components<br/>(瑞士极简 UI)"]
    Client --> API["API Route Handlers<br/>(/api/auth/*, /api/account)"]
    API --> RL["Redis 滑动窗口限流<br/>& 会话吊销检查"]
    API --> SVC["Service 业务逻辑层<br/>(AuthService / AccountService)"]
    SVC --> REPO["Repository 数据访问层"]
    REPO --> Redis[("Redis 7<br/>热点资料缓存 & 限流")]
    REPO --> PG[("PostgreSQL 19<br/>连接池 + B-Tree 索引")]
```

### 3.2 最简登录闭环与高并发防护设计（预留演进扩展点）

首版遵循“最简登录流程，后续逐步完善”的原则，砍掉非核心的注册、邮件验证码与找回密码界面，但一步到位夯实底层安全与高并发底座：

1. **防爆破限流前置**：`POST /api/auth/login` 在触碰数据库前，先通过 Redis Lua 原子脚本校验请求频率（同 IP 限 `20 次/分钟`，同邮箱限 `5 次/5 分钟`），超限直接返回 `429 Too Many Requests`。
2. **防用户枚举与常量时间响应**：邮箱不存在时执行一次虚拟 Argon2id 校验（Dummy Hash Verify），确保“账号不存在”与“密码错误”响应耗时一致，统一返回“邮箱或密码错误”。
3. **异步受控哈希校验**：通过并发信号量（单实例并发上限 `16`）调用 `@node-rs/argon2` 校验密码，保护事件循环在流量洪峰下依然维持 `< 50ms` 响应延迟。
4. **无状态签发 + 即时登出**：
   - 登录成功签发包含 `{ sub: userId, ver: sessionVersion, jti }` 的 JWT，写入 `HttpOnly; SameSite=Lax; Path=/` Cookie（默认有效期 `24h`）。
   - 登出（`POST /api/auth/logout`）时清除 Cookie，并将当前 `jti` 写入 Redis 黑名单（TTL 等于 Token 剩余有效期），兼顾日常 `0` 查库鉴权与退出即时生效。
5. **预置演示账号（Seed）**：提供一键数据库种子脚本，初始化演示企业级用户账号（如 `demo@portal.io`），开箱即可体验完整登录与资料编辑闭环。
6. **后续无损演进预留**：`AuthService` 采用策略化接口设计，后续迭代新增自助注册、刷新令牌轮换（Refresh Token Rotation）、OAuth 第三方登录或 TOTP 双因素认证时，仅需新增子路由与扩展表，现有核心链路零破坏。

### 3.3 账户资料缓存一致性策略（Cache-Aside）

- **读取路径**：获取当前用户概览与资料时，先查 Redis `acct:profile:{userId}` → 命中直接返回（`< 1ms`）；未命中则查 PostgreSQL 主键索引 → 写入 Redis（TTL 设为 `900s + 随机 0~120s 抖动`，防止大批缓存同时过期引发雪崩）。
- **更新路径**：修改基本资料时，采用 **先持久化更新 PostgreSQL → 成功后立即 `DEL acct:profile:{userId}` 删除缓存** 策略，避免并发写导致脏缓存长期驻留。

---

## 4. 数据库表结构与 Redis 键空间规范

### 4.1 PostgreSQL `users` 核心表设计

首版严格遵守 YAGNI 与 KISS 原则，单表高内聚承载登录凭证与基础账户资料，字段与索引针对几十万级规模精确调优：

| 字段名 | PostgreSQL 类型 | 约束 / 默认值 | 设计说明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY` (应用层生成 UUIDv7) | **关键优化**：UUIDv7 按时间戳有序递增，彻底解决传统随机 UUIDv4 在几十万行规模下引发的 B-Tree 页分裂与写入抖动，同时不暴露自增用户总量（PG 18/19 亦已原生提供 `uuidv7()` 函数；本系统保留应用层生成以兼顾无状态主键预分配与 PGlite 测试隔离） |
| `email` | `VARCHAR(255)` | `NOT NULL, UNIQUE` | 入库前统一规范化为小写并去除首尾空格（`trim().toLowerCase()`） |
| `password_hash` | `TEXT` | `NOT NULL` | 存储 Argon2id 编码哈希串 |
| `display_name` | `VARCHAR(64)` | `NOT NULL` | 账户显示名称 / 姓名 |
| `avatar_url` | `VARCHAR(512)` | `NULL` | 头像地址（未设置时前端渲染基于姓名首字母的锐利几何头像） |
| `bio` | `VARCHAR(280)` | `DEFAULT ''` | 个人简介 |
| `timezone` | `VARCHAR(64)` | `DEFAULT 'Asia/Shanghai'` | 时区偏好设置 |
| `status` | `VARCHAR(16)` | `NOT NULL DEFAULT 'active'` | 账户状态：`active` / `disabled`（禁用态在登录时直接拦截） |
| `session_version` | `INTEGER` | `NOT NULL DEFAULT 1` | 会话版本号，后续新增修改密码功能时自增即可一键踢下线所有旧端 |
| `login_count` | `INTEGER` | `NOT NULL DEFAULT 0` | 累计登录次数（用于 Dashboard 概览指标卡片展示） |
| `last_login_at` | `TIMESTAMPTZ` | `NULL` | 最近一次成功登录时间（异步非阻塞或顺带更新） |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 账号创建时间（用于计算账户注册天数指标） |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 资料最后更新时间 |

**核心索引规划：**
1. `PRIMARY KEY (id)`：聚簇/主键 B-Tree 索引，支撑 Dashboard 缓存未命中时的 `< 1ms` 主键点查。
2. `UNIQUE INDEX users_email_uidx ON users (email)`：支撑登录接口按邮箱极速定位账号。

### 4.2 Redis Key 命名空间规范

| Key 模式 | 数据结构 | TTL 策略 | 用途说明 |
| :--- | :--- | :--- | :--- |
| `acct:profile:{userId}` | `String (JSON)` | `900s + 0~120s 随机值` | 用户非敏感账户资料缓存（严禁缓存 `password_hash`） |
| `acct:rl:ip:{ip}` | `String (Counter)` | `60s` | 登录接口 IP 维度防刷计数 |
| `acct:rl:email:{emailHash}` | `String (Counter)` | `300s` | 登录接口单账号防暴力破解计数 |
| `acct:revoked:{jti}` | `String ('1')` | 剩余 Token 寿命 | 已主动登出的 Token 唯一标识黑名单 |

---

## 5. UI/UX 视觉系统与页面结构规划（瑞士极简锐利风）

遵循 **Linear / Stripe** 式的精密瑞士平面设计秩序，彻底摒弃 AI 常见的蓝紫渐变、发光悬浮球与重度毛玻璃陈词滥调。

### 5.1 设计令牌（Design Tokens）

- **色彩体系（60-30-10 法则 + 明暗双模式）：**
  - **浅色模式（Light）**：画布底色 `#FAFAFA`（Zinc-50），卡片表面 `#FFFFFF`，一级文本 `#09090B`（对比度 > 15:1），次级文本 `#52525B`，1px 锐利微边框 `#E4E4E7`。
  - **深色模式（Dark）**：画布底色 `#09090B`（Zinc-950），卡片表面 `#121215`，一级文本 `#FAFAFA`，次级文本 `#A1A1AA`，1px 锐利微边框 `#27272A`。
  - **品牌点缀色（翡翠绿 Emerald）**：主交互与状态强调 `#059669`（Light） / `#10B981`（Dark），悬停态平滑过渡（`150ms ease-out`），危险/错误态采用克制的信号红 `#DC2626`。
- **字体与排版：**
  - 界面正文与标题：`Inter` / `Geist Sans`（紧凑字距 `tracking-tight`，层次分明）。
  - 账户 UID、时间戳、登录计数等数据字段：`JetBrains Mono` / `Fira Code` 并强制开启 `tabular-nums`（等宽数字对齐）。
- **圆角与阴影克制：**
  - 统一采用微锐利圆角（卡片 `rounded-lg` 8px，输入框与按钮 `rounded-md` 6px），依靠 **1px 实线边框与明度微差** 划分层级，不使用浮夸弥散阴影。

### 5.2 核心页面信息架构

1. **登录页（`/login`）**
   - **布局**：极简居中单栏工作台（顶部右上角保留明暗主题切换按钮），背景采用极淡的 1px 瑞士坐标网格纹理或纯色留白。
   - **核心交互**：品牌几何徽标 + 标题 → 邮箱输入框 + 密码输入框（支持显隐切换）→ 高对比主登录按钮（加载态内联 Spinner 防重复提交）→ 底部开发环境一键填入演示账号快捷栏（仅开发/演示环境可见，提升验收效率）。
2. **账户信息页（`/dashboard` —— 现代 SaaS Dashboard 布局）**
   - **左侧固定导航栏（Sidebar，桌面端 `240px`，移动端抽屉式折叠）**：
     - 顶部：产品徽标与工作区标识。
     - 导航项：`账户概览`（定位至顶部指标区）、`基本资料`（定位或切换至资料表单区），底部清晰标注扩展预留位（如安全中心 `即将推出` 低饱和度徽标，既保持商业 SaaS 仪表盘完整呼吸感，又严守首期轻量边界）。
     - 底部：当前登录用户摘要卡片。
   - **顶部状态栏（Topbar，高度 `56px`，`1px` 底边框）**：
     - 左侧面包屑路径（`门户首页 / 账户信息`），右侧系统连接状态指示点（翡翠绿呼吸实心点）、明暗主题切换按钮、安全退出登录按钮。
   - **主工作区（Main Content，`max-w-5xl` 居中留白）**：
     - **第一层：账户概览指标卡片组（4 列响应式网格）**：
       1. **账户状态**：翡翠绿徽标展示 `正常活跃 (Active)` 及账号唯一短标识。
       2. **资料完整度**：动态计算必填与选填资料百分比（如 `85%`）及简洁进度细条（运用 Zeigarnik 效应引导完善资料）。
       3. **累计登录与活跃度**：等宽大字号展示 `login_count` 与最近登录时间。
       4. **加入时长 / 时区**：展示注册日期与当前生效时区。
     - **第二层：基本资料查看与编辑面板（分区双栏结构：左侧说明标题 + 右侧表单卡片）**：
       - **只读系统属性**：登录邮箱（带已绑定锁定图标）、用户 UUID（支持一键复制并弹出轻量 Toast 反馈）。
       - **可编辑通用字段**：显示名称（`display_name`）、时区选择（`timezone`）、个人简介（`bio`，带字数统计）。
       - **保存反馈**：仅当表单发生变更（`isDirty`）时激活翡翠绿“保存更改”与“重置”按钮，提交成功后即时刷新顶部与侧边栏用户名称并展示成功提示。

---

## 6. 项目工程目录结构规划

```text
account-system/
├── docker-compose.yml               # PostgreSQL 19（挂载 /var/lib/postgresql）+ Redis 7 + App 容器编排
├── Dockerfile                       # Next.js Standalone 多阶段生产构建镜像
├── drizzle.config.ts                # Drizzle 迁移与连接配置
├── .env.example                     # 环境变量模板（DB_URL, REDIS_URL, JWT_SECRET 等）
├── src/
│   ├── app/
│   │   ├── layout.tsx               # 根布局、字体加载与 ThemeProvider
│   │   ├── page.tsx                 # 根路由（依据登录态自动跳转 /dashboard 或 /login）
│   │   ├── login/
│   │   │   └── page.tsx             # 瑞士极简登录页
│   │   ├── dashboard/
│   │   │   ├── layout.tsx           # SaaS Dashboard 壳层（Sidebar + Topbar）
│   │   │   └── page.tsx             # 账户概览卡片 + 基本资料查看与编辑页
│   │   └── api/
│   │       ├── health/route.ts      # 容器健康检查探针（检测 PG 与 Redis 连通性）
│   │       ├── auth/
│   │       │   ├── login/route.ts   # 登录接口（限流 + Argon2id + JWT Cookie）
│   │       │   └── logout/route.ts  # 登出接口（清除 Cookie + Redis JTI 吊销）
│   │       └── account/
│   │           └── route.ts         # GET 获取当前资料 / PATCH 更新基本资料
│   ├── components/
│   │   ├── layout/                  # Sidebar, Topbar, ThemeToggle
│   │   ├── dashboard/               # OverviewStatsCards, ProfileEditForm
│   │   └── ui/                      # 极简原子组件（Button, Input, Card, Badge, Toast）
│   ├── lib/
│   │   ├── validations/             # 前后端共享 Zod Schemas (auth.ts, account.ts)
│   │   └── utils.ts                 # 样式合并与格式化纯函数
│   ├── server/
│   │   ├── db/
│   │   │   ├── index.ts             # postgres.js 全局单例连接池（max: 20）
│   │   │   ├── schema.ts            # Drizzle users 表结构与索引定义
│   │   │   └── seed.ts              # 预置演示账号初始化脚本
│   │   ├── cache/
│   │   │   ├── redis.ts             # ioredis 全局单例与重连容错配置
│   │   │   └── rate-limiter.ts      # Lua 原子滑动窗口/固定窗口限流器
│   │   ├── auth/
│   │   │   ├── jwt.ts               # jose 签发/验签与 Cookie 读写封装
│   │   │   └── password.ts          # Argon2id 哈希与并发信号量保护封装
│   │   ├── repositories/
│   │   │   └── user.repository.ts   # PG 读写 + Redis Cache-Aside 编排层
│   │   └── services/
│   │       ├── auth.service.ts      # 登录校验、防枚举与登出吊销业务层
│   │       └── account.service.ts   # 资料查询、完整度计算与资料更新业务层
│   └── middleware.ts                # 边缘/服务端路由守卫（保护 /dashboard，已登录跳过 /login）
└── tests/
    └── core-flow.test.ts            # 核心密码学、校验规则与缓存失效逻辑单测
```

---

## 9. V2 迭代架构与实施计划（注册、密码修改、找回密码与安全增强）

在 V1 登录闭环与账户资料管理基础上，V2 补齐完整自助认证闭环（自助注册、邮箱验证码找回密码、Dashboard 安全中心修改密码），并建立高并发抗滥用安全防线。

### 9.1 核心安全与业务设计

1. **主流邮箱白名单防临时邮箱（反垃圾与防批量注册）**：
   - 新用户注册严格执行**主流邮箱服务商白名单**（内置 26 个国内外主流服务商域名，含 `qq.com`、`vip.qq.com`、`foxmail.com`、`163.com`、`126.com`、`yeah.net`、`sina.com`、`sina.cn`、`sohu.com`、`aliyun.com`、`139.com`、`189.cn`、`wo.cn`、`gmail.com`、`googlemail.com`、`outlook.com`、`hotmail.com`、`live.com`、`msn.com`、`icloud.com`、`me.com`、`mac.com`、`yahoo.com`、`proton.me`、`protonmail.com`、`zoho.com`）。
   - 服务端支持通过可选环境变量 `EXTRA_ALLOWED_EMAIL_DOMAINS`（逗号分隔）无缝扩展企业自定义域名。
   - 临时邮箱或非白名单域名在注册与注册发码接口直接返回 `400 Bad Request` 拦截；登录、找回密码与已登录改密兼容存量历史账号（如 `demo@portal.io`）。
2. **统一强密码策略与实时强度评估**：
   - 注册、找回密码、修改密码统一强制：**8～64 位、不含任何空白字符，且必须同时包含大写字母 + 小写字母 + 数字**（允许可选特殊字符提升强度）。
   - 前后端共享 `strongPasswordSchema` 与纯函数 `evaluatePasswordStrength()`，前端实时呈现瑞士极简强度条（弱/中/强）与逐项绿勾校验清单。
3. **QQ SMTP（465 SSL）+ 缓存 OTP 验证码体系（零污染 PG 主表）**：
   - 业务验证码始终投递至用户真实填写/绑定的邮箱（`SMTP_RECEIVER` 仅作验收冒烟测试收件箱，严禁劫持正常业务邮件）；通过 `nodemailer` 连接 `SMTP_SERVER:465`（TLS/SSL），发件人 `from` 严格与 `SMTP_USER` 一致。
   - 验证码规则：6 位加密安全随机数字、有效期 `300s`（5 分钟）、单码最多允许试错 `5` 次即自动作废、校验通过后一次性销毁；缓存仅存 **HMAC-SHA256 哈希**，不写入 PostgreSQL 主表。
   - 新增缓存 Key 命名空间（同时支持 Redis 7 与本地内存 TTL 缓存）：

| Key 模式 | 数据结构 | TTL 策略 | 用途说明 |
| :--- | :--- | :--- | :--- |
| `acct:otp:code:{purpose}:{emailHash}` | `String (JSON: hash, attempts)` | `300s` | 一次性验证码 HMAC-SHA256 哈希与剩余试错次数 |
| `acct:otp:cd:{purpose}:{emailHash}` | `String ('1')` | `60s` | 同邮箱同场景 60 秒发送冷却锁 |
| `acct:otp:rl:ip:{ip}` | `String (Counter)` | `600s` | 发码接口 IP 维度防刷限流（`15 次 / 10 分钟`） |
| `acct:otp:rl:email:{emailHash}` | `String (Counter)` | `3600s` | 发码接口单邮箱防轰炸限流（`10 次 / 小时`） |

4. **改密与找回密码会话安全策略**：
   - **找回密码（`/forgot-password`）**：校验邮箱验证码与新密码后，原子更新 `password_hash` 并递增 `session_version`，同时清除资料缓存与当前 Cookie，**强制踢出所有旧设备重新登录**；发码接口针对不存在邮箱静默返回同结构成功提示，彻底防用户枚举。
   - **修改密码（`/dashboard/security` 安全中心）**：强制 **「当前密码 + 绑定邮箱验证码（由服务端直接读取当前登录用户的数据库邮箱，不信任前端传参）」** 双重验证；成功后递增 `session_version` 并**为当前设备重新签发携带最新版本号的 `HttpOnly` Cookie**（当前设备保持登录，其余所有旧设备令牌因 `ver !== sessionVersion` 立即失效返回 `401`）。

### 9.2 V2 新增 API 契约与前端页面规划

- **新增后端 API**：
  - `POST /api/auth/send-code`：公开场景（`register` / `reset_password`）发送 6 位邮箱验证码（含冷却与双维度限流）。
  - `POST /api/auth/register`：校验主流邮箱白名单、强密码与 OTP，写入 PostgreSQL 19（UUIDv7 主键）并下发 `HttpOnly` 会话 Cookie（`201`）。
  - `POST /api/auth/reset-password`：校验 OTP 与新密码强度，更新密码、递增 `session_version` 并清除旧 Cookie（`200`）。
  - `POST /api/account/send-password-code`：已登录用户向自身绑定邮箱发送改密验证码，返回脱敏邮箱 `maskedEmail`（未登录 `401`）。
  - `POST /api/account/change-password`：校验当前密码 + OTP + 新密码（且不得与旧密码相同），更新密码、递增 `session_version` 并为当前设备重签 Cookie（`200`）。
- **新增 / 增强前端页面与路由守卫**：
  - `src/middleware.ts`：已登录用户访问 `/login`、`/register`、`/forgot-password` 统一 302 跳转 `/dashboard`；未登录访问 `/dashboard` 及 `/dashboard/:path*` 统一 302 跳转 `/login`。
  - `/login` 增强：新增「忘记密码？」与「立即注册」快捷入口。
  - `/register`（注册页）与 `/forgot-password`（找回密码页）：瑞士极简居中认证工作台，集成 `SendCodeButton`（60s 等宽倒计时）与 `PasswordStrengthMeter`（实时强度条 + 4 项规则绿勾清单）。
  - `/dashboard/security`（安全中心）：正式激活侧边栏「安全中心」入口与顶栏动态面包屑，分区双栏表单支持绑定邮箱发码与双重校验改密。

### 9.3 V2 分步实施与验收清单

- [x] **V2-Task 1（Infra）**：安装 `nodemailer` + `@types/nodemailer`，配置本地 SMTP 与脱敏模板/Compose 变量，交付 `src/lib/validations/email-policy.ts` 与扩展版 `auth.ts`/`types.ts`。
- [x] **V2-Task 2（Backend）**：实现 `src/server/mail/mailer.ts`、`src/server/cache/otp.ts`、Repository/Service 扩展、5 个新 API 路由、Middleware 更新及完整 Vitest 单元测试覆盖。
- [x] **V2-Task 3（Frontend）**：实现 `PasswordStrengthMeter`、`SendCodeButton`、`/register`、`/forgot-password`、激活 `/dashboard/security` 安全中心改密表单与登录页快捷入口。
- [x] **V2-Task 4（Verifier）**：完成 `pnpm lint`/`typecheck`/`test`/`build`、真实 QQ SMTP 发信冒烟、真实 PostgreSQL 19 全链路 API 闭环与 Chrome 明暗/移动端视觉验收。

---

## 10. V3 迭代架构与实施计划（多端活跃会话管理与安全审计日志中心）

沿用第 8.2 节演进路线，V3 将 Dashboard「安全中心」升级为完整的企业级安全态势工作台，提供多端活跃会话可视化与远程踢下线能力、以及全量关键账户事件的安全审计日志追踪，同时在 50 万级用户高并发场景下保持严格写削峰与非阻断容错。

### 10.1 PostgreSQL 19 新增核心表与索引设计

1. **`user_sessions`（多端活跃会话表）**：
   - `id`（`UUID PRIMARY KEY`）：直接复用签发 JWT 的 `jti`（UUIDv7），零映射冗余。
   - `user_id`（`UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`）：归属账户外键级联删除。
   - `session_version`（`INTEGER NOT NULL`）：签发时的会话版本号快照。
   - `ip_address`（`VARCHAR(64) NOT NULL`）、`user_agent`（`VARCHAR(512) NOT NULL`）、`device_label`（`VARCHAR(128) NOT NULL`，如 `Chrome · Windows`）、`device_type`（`VARCHAR(16) NOT NULL`：`desktop | mobile | tablet | unknown`）。
   - `created_at` / `last_active_at` / `expires_at`（`TIMESTAMPTZ NOT NULL`）、`revoked_at`（`TIMESTAMPTZ NULL`）。
   - **核心复合索引**：`user_sessions_user_active_idx (user_id, revoked_at, expires_at)`，高效支撑单用户活跃会话列表点查。
2. **`security_audit_logs`（安全审计日志表）**：
   - `id`（`UUID PRIMARY KEY`）：应用层生成 UUIDv7，天然按时间递增减少 B-Tree 页分裂。
   - `user_id`（`UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`）。
   - `event_type`（`VARCHAR(32) NOT NULL`）：支持 9 类安全事件——`login_success`、`login_failed`、`logout`、`register`、`password_changed`、`password_reset`、`profile_updated`、`session_revoked`、`other_sessions_revoked`。
   - `status`（`VARCHAR(16) NOT NULL`：`success | failure`）、`ip_address`（`VARCHAR(64)`）、`device_label`（`VARCHAR(128)`）、`detail`（`VARCHAR(256)`，简洁中文说明，严禁写入密码或验证码）、`created_at`（`TIMESTAMPTZ NOT NULL DEFAULT NOW()`）。
   - **核心复合索引**：`security_audit_logs_user_time_idx (user_id, created_at)`，支撑倒序分页与按分类筛选。

### 10.2 高并发写削峰与会话吊销闭环

- **活跃时间 5 分钟写削峰**：鉴权请求绝不每次写库更新 `last_active_at`；通过缓存节流键 `acct:sess:touch:{jti}`（TTL `300s`），每台设备每 5 分钟至多异步更新一次 `last_active_at`，削减 99% 会话写流量。
- **审计日志容错非阻断**：`recordAuditLog()` 自动截断超长字段并捕获异常仅打 `warn` 日志，确保审计存储抖动绝不阻断登录、改密等核心主链路。
- **双保险会话吊销**：
  - 登录/注册自动登记 `user_sessions`；登出同步标记 `revoked_at` 并入 `acct:revoked:{jti}` 黑名单；
  - 单设备远程踢下线（`DELETE /api/account/sessions/[sessionId]`）：校验归属权并禁止踢出当前设备（`400`），PG 标 `revoked_at` + Redis 立即写黑名单；
  - 一键下线其他所有设备（`POST /api/account/sessions/revoke-others`）：批量吊销其他会话并入黑名单 + 递增 `session_version` + 为当前设备签发新 Cookie 并登记新 `jti` 活跃会话，确保所有旧端 Token 立即返回 `401`。

### 10.3 V3 新增 API 契约与三段式安全中心 UI

- **新增 API 路由**：
  - `GET /api/account/sessions`：返回当前用户所有有效活跃会话（标记 `isCurrent`）、总数与 `sessionVersion`。
  - `DELETE /api/account/sessions/[sessionId]`：远程下线指定非当前设备（禁止踢自己返回 `400`，非本人返回 `404`）。
  - `POST /api/account/sessions/revoke-others`：一键下线其他全部设备并为当前设备重签 `HttpOnly` Cookie。
  - `GET /api/account/audit-logs?limit=15&offset=0&category=all`：按分类（`all | auth | password | account`）与分页参数倒序查询安全审计日志。
- **升级 `/dashboard/security` 安全中心三段式工作台**：
  1. 顶部 3 列安全态势摘要栏（活跃设备数、当前会话保护 `Argon2id` + `v{sessionVersion}`、近期安全审计计数与异常提醒）；
  2. 多端活跃会话面板（`ActiveSessionsPanel`，桌面/移动图标、当前设备徽标、单设备下线、轻量内联二次确认「下线其他所有设备」）；
  3. 登录密码修改面板（`ChangePasswordForm` 成功后联动刷新活跃会话与审计日志）+ 安全审计日志面板（`SecurityAuditLogsPanel`，分类筛选与「加载更多」增量分页）。

### 10.4 V3 分步实施与验收清单

- [x] **V3-Task 1（Infra）**：同步计划文档完成态与第 10 节规划，交付 `src/lib/validations/security.ts`（设备 UA 解析、审计事件/分类映射、查询与参数校验）及 `src/lib/types.ts` V3 契约。
- [x] **V3-Task 2（Backend）**：扩展 PG 19 / PGlite 双表 Schema 并执行 `pnpm db:push` 落盘，实现 `session.repository.ts`、`audit-log.repository.ts`、`security.service.ts`、全链路会话与审计埋点、4 个新 API 及扩充 Vitest 单元测试。
- [x] **V3-Task 3（Frontend）**：升级 `/dashboard/security` 为三段式安全工作台，实现 `ActiveSessionsPanel`、`SecurityAuditLogsPanel` 及 `ChangePasswordForm` 成功联动刷新。
- [x] **V3-Task 4（Verifier）**：完成静态/单测/构建、`psql` 核验 PG 19 新表与复合索引、多端登录/单踢/全踢/审计日志 E2E 闭环、Chrome 明暗与移动端视觉验收及测试数据清理。

---

## 11. V4 生产底座加固与多项目复用改造

V4 不增加任何多余业务功能，聚焦将工程底座升级至**多项目零冲突复用**与**50 万级生产高可用治理**标准。

### 11.1 核心加固维度

1. **多项目复用零冲突隔离**：
   - 统一白标模块 `src/lib/config/portal.ts`（`PORTAL_BRAND`），收口前端页面、侧边栏、认证壳层及邮件发件名称，通过 `NEXT_PUBLIC_APP_NAME` / `NEXT_PUBLIC_APP_CODE` / `NEXT_PUBLIC_APP_TAGLINE` 实现零改代码换牌；
   - 消除硬编码 Cookie 名与 Redis 前缀：引入 `SESSION_COOKIE_NAME`（默认 `portal_session`）与 `CACHE_KEY_PREFIX`（默认 `acct`，统一由 `src/server/cache/keys.ts` 构造），多项目共享域名或 Redis 实例零串号。
2. **安全响应头、CSRF 防护与可观测性基线**：
   - `next.config.ts` 全局下发 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: strict-origin-when-cross-origin`、`Permissions-Policy: camera=(), microphone=(), geolocation=()`；
   - 统一 `src/server/http/api-handler.ts` 与 `src/server/http/logger.ts`：为全部写接口（`POST`/`PATCH`/`DELETE`/`PUT`）强制校验 `Origin` 防 CSRF（跨站返回 `403 CSRF_FORBIDDEN`），全量响应附加 `X-Request-Id` 与 `Cache-Control: no-store`，结构化 JSON 日志自动递归脱敏密码、验证码、Token 与 Cookie。
3. **50 万级数据库工程化与生命周期治理**：
   - 集中式环境变量校验 `src/server/config/env.ts` 支持 `DB_POOL_MAX`、`DB_PREPARE=false`（PgBouncer 事务级连接池必备）、`TRUST_PROXY`、`ALLOWED_ORIGINS`、`ARGON2_MAX_CONCURRENCY` 与保留天数配置；
   - 生成正式版本化 Drizzle SQL 迁移（`drizzle/` + `pnpm db:migrate`），幂等兼容存量环境；
   - 新增 `pnpm db:cleanup` 分批无锁清理脚本（每批 ≤ 1000 条），定时回收过期/已吊销旧会话与超期审计日志，避免大表长锁。
4. **瑞士极简容错兜底与权威文档**：
   - 补齐瑞士极简风格 `src/app/not-found.tsx`、`src/app/error.tsx` 与 `src/app/dashboard/error.tsx`；
   - 输出面向下游团队的权威根目录 `README.md`（快速启动、多项目隔离清单、API 契约与运维指引）。

### 11.2 V4 分步实施与验收清单

- [x] **V4-Task 1（Infra）**：配置全局 HTTP 安全响应头、交付 `src/lib/config/portal.ts`、新增 `db:migrate` / `db:cleanup` 脚本与完整多项目环境变量模板、交付 `README.md` 并更新计划文档。
- [x] **V4-Task 2（Backend）**：实现 `env.ts`、`keys.ts`、`logger.ts`、`api-handler.ts`，重构 11 个 API 路由与 `middleware.ts` 接入命名空间隔离、CSRF 校验与 `X-Request-Id`，生成 `drizzle/` 迁移与 `migrate.ts`/`cleanup.ts` 脚本并扩充单测。
- [x] **V4-Task 3（Frontend）**：完成全站白标解耦读取 `PORTAL_BRAND`，补齐瑞士极简 `not-found.tsx`、`error.tsx` 与 `dashboard/error.tsx`。
- [x] **V4-Task 4（Verifier）**：完成静态/单测/构建、安全头与 CSRF `403` 实测、`db:migrate`/`db:cleanup` 运维脚本验证、核心链路回归与 Chrome 404 浅/深色验收。

---

## 12. V5 国际化基础架构与工程基准保障

坚持零多余业务功能，V5 补齐**无闪烁中英文国际化基础架构（`zh` / `en`）**与**生产工程保障（GitHub Actions CI + PostgreSQL 19 索引压测基线）**，使底座同时具备全球化多项目开箱复用能力与可量化的 50 万级查询性能验证手段。

### 12.1 零依赖中英文国际化架构（无水合闪烁、零路由污染）

1. **Cookie 持久化 + 服务端首屏注入**：
   - 使用可配置 Cookie（默认 `portal_locale`，可通过 `NEXT_PUBLIC_LOCALE_COOKIE_NAME` 在多项目间隔离）保存用户语言选择（1 年有效期、`SameSite=Lax; Path=/`）；
   - `src/app/layout.tsx` 服务端直接读取 Cookie 设置 `<html lang>` 并向客户端 `LocaleProvider` 注入 `initialLocale`，彻底消除刷新/切路由时的语言闪烁与 Hydration 报错，且无需强加 `/zh`、`/en` 路由前缀。
2. **编译期对齐的强类型词典（`src/lib/i18n/`）**：
   - `types.ts`、`zh.ts`、`en.ts`、`index.ts`：定义统一 `Dictionary` 接口（覆盖 `common`、`auth`、`dashboard`、`security`、`errors` 全量文案及全部后端 `ApiError.code` 映射），编译期杜绝漏翻与键漂移；
   - 同步升级 `PORTAL_BRAND` 支持 `nameEn` / `taglineEn` / `localeCookieName`，`formatDateTime` / `formatDate` 兼容时区与 `Locale` 双参数模式。
3. **右上角 `LanguageToggle` 与双语验证码邮件**：
   - 在认证页顶栏（`AuthShell`）、仪表盘顶栏（`Topbar`）与 `404` 容错页右上角紧邻 `ThemeToggle` 挂载瑞士极简 `LanguageToggle`（`EN` / `中文`）；
   - 服务端 `resolveRequestLocale(request)` 优先读取语言 Cookie 再回退 `Accept-Language`（默认 `zh` 保持向后兼容），`mailer.ts` 据此自动下发中/英文双语 HTML 与纯文本验证码邮件。

### 12.2 生产工程保障（GitHub Actions CI 与 PG 19 索引基线）

- **标准 CI 流水线（`.github/workflows/ci.yml`）**：Node 22 + `pnpm 11` 自动执行 `pnpm install --frozen-lockfile`、`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`（纯安全占位环境变量）。
- **PostgreSQL 19 索引基准脚本（`src/server/db/bench.ts` / `pnpm db:bench`）**：支持 `--rows=N`（默认 `10000`，最高 `500000`），批量生成 `@bench.invalid` 合成用户/会话/审计记录，执行 `ANALYZE` 并对 4 条核心路径运行 `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` 验证 Index Scan 命中与毫秒级耗时，结束后在 `try/finally` 中无条件彻底清理并二次核验零残留。

### 12.3 V5 分步实施与验收清单

- [x] **V5-Task 1（Infra）**：扩展 `PORTAL_BRAND` 双语与语言 Cookie 字段，搭建 `src/lib/i18n/*` 强类型词典与工具函数，升级 `src/lib/utils.ts`，新增 `.github/workflows/ci.yml` 与 `db:bench` 脚本，同步 `.env.example` / Docker / `README.md` / 计划文档。
- [x] **V5-Task 2（Backend）**：实现 `src/server/http/locale.ts`、双语 `mailer.ts`、发码接口透传语言、`src/server/db/bench.ts` 索引压测脚本及 V5 单元测试扩充，实跑 `pnpm db:bench -- --rows=10000`。
- [x] **V5-Task 3（Frontend）**：实现 `LocaleProvider` 与右上角 `LanguageToggle`，全站页面与组件全面接入双语词典与本地化错误提示。
- [x] **V5-Task 4（Verifier）**：完成静态/单测/构建/CI 核查、PostgreSQL 19 `db:bench` 索引实测与零残留核验、Chrome 全站中英文切换与移动端视觉验收。

---

## 13. V6 多项目复用引擎与生产级韧性加固

零多余业务功能，聚焦代码实查暴露的真实生产韧性隐患与多项目一键复用闭环，补齐纵深防御、优雅停机、机器可读 OpenAPI 契约与稳定服务端集成界面。

### 13.1 核心加固维度

1. **生产预检、弱密钥拦截与优雅停机**：
   - 新增 `src/server/config/preflight.ts`（`pnpm env:check`）：检测 `JWT_SECRET` 长度与占位词、生产环境禁止 `pglite://` 并告警 `REDIS_URL=memory`；`jwt.ts` 生产态拦截模板占位密钥；
   - 新增 `src/instrumentation.ts`：Next.js Node 运行时注册单次 `SIGTERM` / `SIGINT` 监听，优雅调用 `closeDatabase()` 与 `closeCache()` 排空连接池。
2. **防内存 OOM、防载荷 DoS 与纵深安全头**：
   - `next.config.ts` 补充兼容 Next.js 15 与 `next/font` 的 `Content-Security-Policy` 安全响应头（生产禁用 `unsafe-eval`、`frame-ancestors 'none'`）；
   - `src/server/cache/redis.ts` 内存模式引入 `MAX_MEMORY_CACHE_KEYS = 20_000` 有界驱逐与 `closeCache()`；
   - `src/server/http/api-handler.ts` 强制单次 JSON 请求体 `<= 16KB`（超限返回 `413 PAYLOAD_TOO_LARGE`）并补充 `>= 500ms` 慢请求结构化日志；`/api/health` 增加 DB/Redis 探针耗时 `latencyMs` 与 `uptimeSeconds`。
3. **多项目一键复用引擎与稳定集成界面**：
   - 新增零依赖 CLI `scripts/init-project.mjs`（`pnpm project:init`）：支持 `--dry-run` 预览与自定义白标/Cookie/Redis 前缀，自动用 `node:crypto` 生成 48 字节高熵 `JWT_SECRET`；
   - 新增标准 OpenAPI 3.1.0 契约 `docs/openapi.json`（覆盖全部 13 个路由端点、`cookieAuth`、`X-Request-Id` / `Retry-After` 头与全量错误码）；
   - 新增 `src/server/sdk.ts` 稳定下游服务端入口，统一导出认证读取、API 边界封装、缓存键构建、审计日志与脱敏日志原语。
4. **深层链接防开放重定向回跳与跨标签页同步**：
   - 新增 `src/lib/validations/redirect.ts`（`sanitizeRedirectPath` 严防 `//`、`/\\`、外链协议、控制字符与认证页死循环）与 `src/lib/auth-sync.ts`（按 `PORTAL_BRAND.code` 隔离的 `BroadcastChannel` 跨标签页登出同步）；
   - `middleware.ts`、`/login`、`/register`、`Topbar` 与 `DashboardAccountContext` 协同实现未登录深层回跳（`?next=...`）、401 友好回跳及多标签页同步登出。

### 13.2 V6 分步实施与验收清单

- [x] **V6-Task 1（Infra）**：补齐 CSP 安全头、交付 `redirect.ts` / `auth-sync.ts` / `HealthStatus` 与双语错误码扩展、交付 `scripts/init-project.mjs` 与 `docs/openapi.json`、同步 `package.json` / `README.md` / 计划文档。
- [x] **V6-Task 2（Backend）**：实现 `preflight.ts`、生产占位密钥拦截、有界内存缓存防 OOM、`instrumentation.ts` 优雅停机、16KB 载荷上限与慢请求日志、`/api/health` 耗时、`src/server/sdk.ts`、`middleware.ts` 深层回跳及 V6 单测扩充。
- [x] **V6-Task 3（Frontend）**：实现 `/login` 与 `/register` 的 `Suspense` + `sanitizeRedirectPath` 深层回跳、`Topbar` 登出广播与 `DashboardAccountContext` 跨标签页同步及 401 自动携带 `next` 回跳。
- [x] **V6-Task 4（Verifier）**：完成静态/单测/构建/`env:check`/`project:init --dry-run`、CSP 与 `413 PAYLOAD_TOO_LARGE` 与 `/api/health` 耗时实测、Chrome 深层回跳与防开放重定向拦截验收（0 CSP/Console 错误）。

---

## 14. v1.0.0 通用底座去耦合与封板说明

为确保本项目作为多项目长期复用的纯净账户基础底座彻底零业务耦合，`v1.0.0` 正式封板前完成如下收敛：

1. **移除偏企业/HR 业务耦合字段**：从 `users` 表（经正式 Drizzle 删列迁移落盘 PostgreSQL 19）、`AccountProfile`、`updateProfileSchema`、双语词典、`docs/openapi.json` 及 Dashboard UI 中彻底移除 `jobTitle` 与 `department`，回归全场景通用身份模型（`id`、`email`、`displayName`、`avatarUrl`、`bio`、`timezone`、`status`、`sessionVersion`、`loginCount`、`lastLoginAt`、`createdAt`、`updatedAt`）。
2. **通用资料完整度权重重算**：`calculateProfileCompleteness()` 调整为纯通用字段权重（`email` 20% + `displayName` 25% + `timezone` 15% + `bio` 30% + `avatarUrl` 10% = 100%），新用户默认 60%、完善简介达 90%。
3. **中性化演示档案与细节修正**：默认演示种子与 SMTP 注释去企业角色化，并修正基本资料卡片左侧「最后更新时间」标签显示。
4. **封板基线**：`package.json` 与 `docs/openapi.json` 版本号统一为 `1.0.0`，全量门禁通过后由本地 Git 打标 `v1.0.0`（严格忽略 `.env.local` 与 `.data/`）。

---

## 15. `v2.0.0` Monorepo 双端架构、配套后台管理系统与两轮生产加固封板说明

在 `v1.0.0` 通用单应用门户基础上，`v2.0.0` 将项目正式演进为面向生产级多项目复用的 **pnpm Workspace Monorepo 双端账户基础设施**，并完成配套管理后台建设与两轮全仓深度审计加固，全仓三包及双端 OpenAPI 3.1.0 契约统一封板为 **`2.0.0`**。

### 15.1 pnpm Workspace Monorepo 拓扑与 `@account-system/shared` 子路径隔离

仓库拆分为三包协同架构，保持零预构建开发体验与各自独立的容器部署边界：

| Workspace 包 | 端口 / 产物 | 核心职责与导出边界 |
| :--- | :--- | :--- |
| **`@account-system/shared`** (`packages/shared`) | 内部共享核心底座（含独立 Vitest 测试套件） | 严格按运行环境实施子路径隔离：**Edge 安全子路径**（`./types`、`./utils`、`./validations`、`./auth/jwt`、`./ui`、`./styles/swiss-theme.css`）严禁 `node:` 导入，**Node 专属子路径**（`./auth/password`、`./config`、`./db/*`、`./cache`、`./http`）承载服务端原语，另提供 CJS 兼容 **`./next-config`** 共享安全头配置工厂 |
| **`@account-system/portal`** (`apps/portal`) | `:3000` / 独立 Next.js Standalone 镜像 | C 端用户自助认证、个人工作台 `/dashboard` 与安全中心 `/dashboard/security`（13 路由 / 14 操作端点，`docs/openapi.json` `v2.0.0` + 稳定服务端出口 `src/server/sdk.ts`） |
| **`@account-system/admin`** (`apps/admin`) | `:3001` / 独立 Next.js Standalone 镜像 | 配套运营与安全治理后台（22 路由 / 25 操作端点，`docs/openapi-admin.json` `v2.0.0` + 9 页控制台 + 稳定服务端出口 `src/server/sdk.ts`） |

### 15.2 配套后台管理系统（`apps/admin`）与物理隔离治理体系

1. **双端认证物理隔离**：
   - 后台独享 `admin_users`、`admin_sessions`、`admin_audit_logs` 三张治理表与独立签名密钥 `ADMIN_JWT_SECRET`（生产预检硬拦截与 `JWT_SECRET` 相同）；
   - JWT 严格执行双端 `aud` 隔离（门户签发并校验 `aud="portal"`，后台签发并校验 `aud="admin"` 与 `role`），会话 Cookie（`portal_session` vs `admin_session`）与语言 Cookie（`portal_locale` vs `admin_locale`）均独立配置；Docker 容器实行最小权限环境变量隔离。
2. **三级 RBAC 与声明式导航注册表**：
   - 支持 `super_admin`（全量治理与清理）、`admin`（门户用户全生命周期治理）、`auditor`（全局指标与双侧审计只读）三级角色；
   - 权限矩阵统一由 `@account-system/shared/validations` 中的 `CORE_ADMIN_PERMISSIONS` 单源驱动，后端由 `createAdminAuthApiHandler` 强制鉴权，前端由 `apps/admin/src/lib/config/navigation.ts`（`permission?: AdminPermission` + `children` 动态面包屑）统一渲染侧栏与顶部面包屑。
3. **防自锁安全不变量**：
   - 禁止管理员通过治理接口自我降权、自我停用、重置本人密码或强制下线本人会话（`400 CANNOT_MODIFY_SELF_PRIVILEGE`），个人凭证维护统一收口至 `/api/admin/me/*`；
   - 禁用/降权超级管理员时在事务内通过行锁 `FOR UPDATE`（按主键有序加锁防死锁）保障全站至少保留 1 名活跃 `super_admin`（`400 LAST_SUPER_ADMIN_PROTECTED`）；
   - 禁止远程踢出本人当前会话（`400 CANNOT_REVOKE_CURRENT_SESSION`）；后台鉴权联查 `admin_sessions.revoked_at`，杜绝 Redis 重启导致已吊销令牌复活。
4. **22 路由 / 25 端点与 9 页瑞士极简控制台**：
   - 页面覆盖：`/login`、`/overview`（KPI + 14 日注册趋势 SVG + 安全告警与管理员操作流）、`/users`（分页检索/排序/代建/启停）、`/users/[userId]`（资料编辑/重置密码/多端强踢/审计回溯）、`/audit-logs`（全站门户审计）、`/admins`（RBAC 矩阵与账号管控）、`/admin-logs`（支持自定义扩展 `action`/`targetType` 的后台操作审计）、`/system`（DB/Redis 实时探针、6 表体量、15 项安全预检与超管分批清理）、`/profile`（本人改密与会话管控）；
   - 跨端 Redis 联动：后台编辑/禁用/改密/强踢门户用户时，事务落库后即时清除 `{prefix}:profile:{userId}` 并批量写入 `{prefix}:revoked:{jti}` 黑名单，实现双端零延迟治理同步。

### 15.3 数据模型演进（`0002` + `0003` 共 6 表 19 索引）与多副本迁移治理

- **6 张核心表（全量应用层 UUIDv7 主键）**：
  - 门户 3 表：`users`、`user_sessions`、`security_audit_logs`；
  - 后台 3 表（迁移 `0002` 新增）：`admin_users`、`admin_sessions`、`admin_audit_logs`。
- **19 条业务、运营与清理索引（含迁移 `0003` 补强）**：
  - 在原有主键、唯一邮箱索引与用户会话/审计复合索引基础上，补齐 `user_sessions(expires_at)`、`admin_sessions(expires_at)`、`admin_sessions(revoked_at, expires_at)`、`security_audit_logs(status, created_at)`、`admin_audit_logs(admin_id, created_at)`、`admin_audit_logs(action, created_at)` 等运营查询与批量清理索引，全面覆盖 `EXPLAIN ANALYZE` 基准验证。
- **多副本迁移与无锁分批清理韧性**：
  - `migrate.ts` 引入 `withPostgresAdvisoryLock`（独立 `max: 1` PG 会话获取 `pg_advisory_lock`，防多副本并发启动迁移竞态及 `DB_POOL_MAX=1` 死锁），单条迁移置于 `db.transaction` 原子执行，并兼容 6 表存量 `db:push` 基线；
  - `cleanup.ts` 采用两阶段分批无锁清理（`expiresAt` → `revokedAt`，每批 `<= 1000` 行，支持 `maxBatches` 截断提示 `truncated`），并由后台接口加分布式/进程互斥锁（`acquireLock`/`releaseLock`，冲突返回 `409 CLEANUP_IN_PROGRESS`）防止并发重入。

### 15.4 两轮生产级安全、算法、前端与契约加固封板基线

1. **核心算法与服务端安全加固**：
   - **双桶 `lru-cache`（v11）内存安全隔离**：单机内存降级模式下拆分 Tier 1 安全关键桶（`MAX_MEMORY_SECURITY_CACHE_KEYS = 50_000`，专供 `revoked:`/`admin:revoked:`/`otp:`/`lock:`/`admin:lock:`）与 Tier 2 普通业务缓存桶（`MAX_MEMORY_CACHE_KEYS = 20_000`），彻底杜绝热点资料缓存挤出令牌黑名单与防爆破状态；
   - **Redis Lua 双窗口加权滑动窗口限流**：统一升级登录、发码、注册与已登录改密限流算法（IP + 邮箱/主体 ID 双维度），消除固定窗口边界 2 倍突发穿透；
   - **OTP 原子校验消费**：Redis 态通过 Lua 原子脚本、内存态通过 `mutateSecurityCacheSync` 零 `await` 同步临界区完成验证码校验、失败计数与一次性消费，彻底封堵并发 TOCTOU 重放；
   - **边界与纵深防线**：`verifyCsrfOrigin` 升级为完整 `scheme+host+port` 校验并拦截无 `Origin` 的 `Sec-Fetch-Site: cross-site` 请求；`parseJsonBody` 强制 `TextDecoder("utf-8", { fatal: true })` 与 16KB 流式早停；`password.ts` 增加 `MAX_PASSWORD_QUEUE_LENGTH = 256` 排队上限防内存积压；`sanitizeRedirectPath` 同步校验编码前/解码后/归一化路径封堵 `/%6cogin`；`preflight.ts` 新增 `ALLOWED_ORIGINS_INVALID` 告警（全量 15 项预检规则）；双端统一复用 `@account-system/shared/next-config` 注入 CSP、`COOP`、`CORP`、`X-DNS-Prefetch-Control` 与生产条件 HSTS。
2. **双端前端水合安全、A11y 与双语收口**：
   - `@account-system/shared/ui` 新增水合安全的 `useClientTimeZone()`（基于 `useSyncExternalStore`）与 `<LocalizedDateTime />`，`apps/admin` 全部 8 个控制台数据页面与 `apps/portal` 的 `OverviewStatsCards` 完成时区与日期渲染水合安全改造；
   - 门户 `Sidebar`/`Topbar` 与后台 `AdminSidebar`/`AdminTopbar` 移动端抽屉补齐打开移焦、Tab 循环焦点陷阱、关闭还焦与 `aria-expanded`；全局输入占位符对比度提升至满足 WCAG AA；
   - 双端词典补齐 `ALLOWED_ORIGINS_INVALID`、`INVALID_ID`、`FORBIDDEN`、`SERVER_ENV_INVALID`、修正门户 `OTP_EMAIL_RATE_LIMITED` 周期文案与 `MAIL_DELIVERY_FAILED` 兜底码、门户 `getLocalizedApiError` 补齐英文态 CJK 过滤、白标化注册邮箱提示并完善后台 `CANNOT_MODIFY_SELF_PRIVILEGE` 文案。
3. **三包自动化测试与契约封板基线**：
   - 清理根目录无关残留第三方依赖及非 pnpm 锁文件，全仓 4 份 `package.json` 与 2 份 OpenAPI 3.1.0 契约版本号统一升至 `2.0.0`（修正 `502 MAIL_DELIVERY_FAILED`、补齐 `413 PAYLOAD_TOO_LARGE`、`Set-Cookie`/`Cache-Control`/`Retry-After` 响应头与完整错误码枚举）；
   - 建立 **`packages/shared/tests/` + `apps/portal/tests/` + `apps/admin/tests/`** 三包独立且联动的 Vitest 自动化测试体系（覆盖共享安全/限流/双桶缓存/迁移/清理、双端 API 与 OpenAPI 契约断言、双语词典对称性与并发超管防自锁），全工作区通过 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 封板门禁。

---

## 16. `v3.0.0` 百万级检索合规治理、OIDC/Webhook 外部集成与云原生可观测封板说明

在 `v2.0.0` 稳健的双端 Monorepo 底座之上，`v3.0.0` 面向**企业级 IAM 外部集成**、**百万级检索与合规审计治理**以及**云原生可观测与全自动浏览器回归**完成全面能力跃升，全仓 4 份 `package.json` 与双端 OpenAPI 3.1.0 契约统一升级封板为 **`3.0.0`**。

### 16.1 数据库 9 表演进（`0004` + `0005`）与百万级检索优化

1. **新增 3 张核心表（迁移 `0004_vengeful_jetstream.sql`）**：
   - `user_identities`：承载门户 OAuth 2.0 / OIDC 外部身份绑定，建立复合唯一索引 `user_identities_provider_account_uidx (provider, provider_account_id)` 与 `user_identities_user_idx (user_id)`；
   - `webhook_endpoints`：存储事件订阅端点、AES-256-GCM 加密密钥密文、前 14 位脱敏前缀、事件列表、超时与重试策略；
   - `webhook_deliveries`：持久化事件投递状态机（`pending` / `retrying` / `delivered` / `dead_letter`）、尝试次数、下次重试时间 `next_attempt_at`、HTTP 状态码与耗时，配备复合重试队列索引 `webhook_deliveries_retry_queue_idx (status, next_attempt_at)`。
2. **`pg_trgm` GIN 三元组索引（迁移 `0005_pg_trgm_gin_indexes.sql`）**：
   - 在真实 PostgreSQL 19 启用 `pg_trgm` 扩展并为 `users(email)`、`users(display_name)`、`security_audit_logs(ip_address)` 创建 3 条 GIN 索引，将百万级 `%keyword%` 模糊检索从全表扫描优化为索引扫描；
   - `migrate.ts` 在 PGlite 单机/测试模式下自动使用 `SAVEPOINT` 优雅跳过 `pg_trgm`，保持零外部依赖单测畅通；`db:bench` 同步扩展 2 条 `pg_trgm` GIN 压测用例；`db:cleanup` 同步覆盖第 5 张表（超期 `delivered` / `dead_letter` Webhook 投递记录清理）。
3. **复合全序 Keyset 游标分页（`@account-system/shared/pagination`）**：
   - 新增纯 Edge/Browser 安全的 `encodeKeysetCursor` / `decodeKeysetCursor`（非法游标或排序维度失配统一返回 `400 INVALID_CURSOR`）；
   - 门户 `GET /api/account/audit-logs` 与后台 4 大列表接口（`/api/admin/users`、`/api/admin/audit-logs`、`/api/admin/admin-logs`、`/api/admin/admins`）全量支持 `cursor` / `nextCursor`（妥善处理 `users.lastLoginAt` 的 `NULLS LAST` 边界），突破 `offset <= 10,000` 天花板并 100% 兼容旧 `offset` 参数，后台列表前端统一升级为游标栈翻页。

### 16.2 合规流式导出与后台批量治理

1. **OWASP 防 CSV 公式注入流式导出（`@account-system/shared/export`）**：
   - 交付 `UTF8_BOM`、`escapeCsvCell`（中和原始值或去前导空白后以 `=`、`+`、`-`、`@`、`\t`、`\r` 开头的公式注入载荷 + RFC 4180 引号转义）、`formatCsvRow`、`formatJsonlLine` 与 `O(1)` 内存背压流式引擎 `createBatchedExportStream`（`batchSize: 500`、`maxRows: 50,000`）；
   - 新增 `GET /api/admin/audit-logs/export?format=csv|jsonl` 与 `GET /api/admin/admin-logs/export?format=csv|jsonl`，前置每管理员每 5 分钟 10 次独立滑动窗口防拖库限流，强制落盘 `audit_logs_exported` 管理员操作审计并在前台 `/audit-logs` 与 `/admin-logs` 筛选栏提供一键流式下载按钮。
2. **后台用户批量治理（Bulk Governance）**：
   - 新增 `POST /api/admin/users/batch-status` 与 `POST /api/admin/users/batch-revoke-sessions`（支持 `1～100` 去重 UUID）；
   - 在单个 `db.transaction` 内完成状态变更、递增 `session_version` 与吊销全端 `user_sessions`，提交后并发 `Promise.allSettled` 批量清门户资料缓存、批量写 `{prefix}:revoked:{jti}` 黑名单、失效概览缓存、非阻断派发 Webhook 事件并写入双侧审计；
   - `/users` 页面升级多选复选框与批量操作工具条（带 `ConfirmDialog` 二次确认与操作备注）。

### 16.3 按需 OAuth 2.0 / OIDC 与标准化 Webhook 事件分发体系

1. **通用 OAuth 2.0 / OIDC 第三方登录骨架（`apps/portal` + `arctic`）**：
   - 环境变量按需开关 GitHub、Google 与通用企业 OIDC（支持标准 Discovery 与自定义端点覆盖），未配置时零 UI 噪声、零启动报错；
   - 实现 PKCE S256 + 短期 HttpOnly HMAC 防篡改 `oauth_state` Cookie，严格执行「仅 `emailVerified === true` 方可安全合并同邮箱活跃账户」防劫持策略、纯 OAuth 账户不可验证哨兵密码拒密登录，以及解绑最后登录方式防自锁拦截（`400 CANNOT_UNLINK_LAST_AUTH_METHOD`）；
   - 新增 5 个门户 OAuth/Identities 路由，完善 `/login` `/register` 按需第三方按钮、门户 `/dashboard/security` 外部身份管理面板与后台 `/users/[userId]` 只读外部身份卡片。
2. **Webhook 全链路引擎（`@account-system/shared/webhooks` + `apps/admin` `/webhooks` 控制台）**：
   - 内置 11 类零业务耦合通用账户事件（支持 `"*"` 通配订阅），门户与后台全部关键账户写操作均以容错非阻断方式接入 `dispatchAccountEvent`；
   - 安全三防线：AES-256-GCM 静态加密端点密钥（`WEBHOOK_ENCRYPTION_KEY`，支持一次性揭示与轮换）、HMAC-SHA256 防重放签名与 `verifyWebhookSignature` 常量时间验签（300s 窗口）、`assertSafeWebhookUrl` DNS 全量解析防内网/回环/云元数据 SSRF 与禁止重定向（`400 WEBHOOK_URL_FORBIDDEN`）；
   - 投递韧性与运维：指数退避 + Full Jitter 自动重试、死信队列与独立消费进程 `pnpm webhook:worker`（PG 模式 `FOR UPDATE SKIP LOCKED` 120s 租约，同步支持 `--once` 单轮模式与 Docker Compose `profiles: ["worker"]`）；
   - 后台新增 8 个 Webhook 管理端点（RBAC 权限 `webhooks:read` / `webhooks:write`）与瑞士极简 `/webhooks` 控制台页（增删改、一次性明文密钥弹窗、轮换密钥、同步「测试 Ping」探测、投递历史筛选与手动重投）。

### 16.4 云原生可观测性、Playwright 跨端 E2E 与工程封板基线

1. **K8s 探针与 Prometheus 指标（`@account-system/shared/observability`）**：
   - 双端统一新增 `GET /api/live`（零外部 I/O 存活探针）、`GET /api/ready`（实时 DB/Redis 就绪探针，双端 `Dockerfile` 与 `docker-compose.yml` `HEALTHCHECK` 同步升级指向 `/api/ready`）与受 `METRICS_BEARER_TOKEN` 保护的 `GET /api/metrics`（未配默认返回 `404 METRICS_DISABLED` 防裸奔，已配执行 `timingSafeEqual` Bearer 鉴权并暴露归一化路由后的 HTTP/认证/限流/Webhook 全量指标）；
   - 后台 `/system` 页面同步升级展示全 9 表体量（含死信计数）、Webhook 投递保留天数与云原生探针/指标开启状态；`preflight.ts` 新增 `WEBHOOK_ALLOW_PRIVATE_URLS_IN_PRODUCTION` 与 `WEBHOOK_ENCRYPTION_KEY_WEAK` 预检项。
2. **Playwright 跨端全自动真浏览器 E2E 套件与双段 CI**：
   - 交付 `playwright.config.ts` 与 `e2e/`（`portal-and-probes.spec.ts`、`admin-governance-and-webhooks.spec.ts`），支持直连已启动服务（`E2E_SKIP_WEBSERVER=1`）、Standalone 生产构建（`E2E_USE_STANDALONE=1`）及自动拉起双端服务，真浏览器端到端实测探针/指标鉴权、明暗/中英文刷新无闪烁 0 错误、后台代建公式载荷用户 → 门户登录 → 批量禁用实时踢出无死循环 → CSV BOM/防公式注入与 JSONL 流式导出 → 本地临时接收端真实 `verifyWebhookSignature` 验签（及未放行私有地址时的 SSRF 拦截）；
   - `.github/workflows/ci.yml` 在 `verify` job 之后扩展独立 `e2e` job（挂载 `postgres:19-alpine` + `redis:7-alpine` 服务容器，运行迁移、种子、Standalone 构建与 `pnpm test:e2e`，失败自动留存 `playwright-report/` 与 `test-results/`）；
   - `scripts/init-project.mjs` 升级自动生成独立 32 字节 `WEBHOOK_ENCRYPTION_KEY` 与 32 字节 `METRICS_BEARER_TOKEN`，并保持既有 CLI 参数 100% 向后兼容；双端 OpenAPI 3.1.0 契约升级至 `3.0.0`（门户 22 路由 / 23 端点，后台 35 路由 / 40 端点）。

### 16.5 全链路零停机密钥轮换与可选门户非对称 JWT / JWKS（`v3.0.0` 密钥治理增强）

1. **全链路零停机密钥轮换（`*_PREVIOUS` + `pnpm webhook:reencrypt`）**：
   - **JWT 密钥轮换**：门户（`JWT_SECRET_PREVIOUS`）与管理后台（`ADMIN_JWT_SECRET_PREVIOUS`）均支持逗号分隔多历史密钥；签发固定使用主密钥，Edge Middleware 与服务端验签按主/旧密钥环平滑回退；`preflight.ts` 同步检查全部历史密钥强度、重复项及双端物理隔离（禁止后台新旧密钥与门户密钥重合）。
   - **Webhook 静态加密轮换与离线重加密**：`WEBHOOK_ENCRYPTION_KEY_PREVIOUS` 支持在线解密自动回退历史密钥；新增 `pnpm webhook:reencrypt`（`packages/shared/src/webhooks/reencrypt.ts`，支持 `--dry-run` 与 `--batch-size=N`），按主键游标分批扫描 `webhook_endpoints` 并结合原密文乐观锁幂等重加密为当前主密钥，零停机完成密文切换。
   - **Prometheus 指标令牌轮换**：`createMetricsHandler` 接入 `METRICS_BEARER_TOKEN_PREVIOUS`（仅在主 `METRICS_BEARER_TOKEN` 已配置时生效，对全候选集执行无短路 `timingSafeEqual` 比对），避免采集端切换令牌瞬间触发 401 告警。
2. **可选门户非对称 JWT（`EdDSA`/`RS256`）与 `/.well-known/jwks.json` 多服务离线验签**：
   - **零依赖密钥脚手架与纯 Web Crypto 引擎**：新增 `scripts/generate-jwt-keys.mjs`（`pnpm keys:generate`，支持 `--alg=EdDSA|RS256`、`--format=pem|jwk`、`--json`）生成密钥对与 RFC 7638 确定性 `kid`；`packages/shared/src/auth/jwt.ts` 严守零 `node:*` 导入，支持 `JWT_PRIVATE_KEY`、`JWT_PUBLIC_KEYS_PREVIOUS`、`JWT_KEY_ID`、`JWT_SIGNING_ALG`、`JWT_ISSUER`，按 `alg` 严格分流防混淆并支持 `HS256 -> EdDSA/RS256` 平滑迁移与纯非对称模式免配 `JWT_SECRET`（不回退开发占位密钥）。
   - **RFC 7517 JWKS 端点与离线验签 SDK**：门户新增 `GET /.well-known/jwks.json`（默认纯 HS256 返回 `200` + `{"keys":[]}`；非对称模式返回严格白名单脱敏公钥集、`Content-Type: application/jwk-set+json` 与 `Cache-Control: public, max-age=300, stale-while-revalidate=60`）；门户 SDK 转导出 `getPortalPublicJwks`、`getJwtSigningStatus`、`verifyPortalAccessTokenWithJwks`、`createPortalJwksVerifier`，供下游微服务离线验签并严格拒绝 `HS256`/`none`。
   - **基础设施与 E2E 同步**：`.env.example`、`docker-compose.yml`（`portal`/`admin`/`webhook-worker` 按需 `${VAR:-}` 透传）与 `scripts/init-project.mjs` 运维指引同步更新；`playwright.config.ts` 无损透传外部轮换/非对称变量且在纯非对称模式下不为门户回退注入 `JWT_SECRET`；`e2e/portal-and-probes.spec.ts` 补齐 `/.well-known/jwks.json` 脱敏/离线验签与 `METRICS_BEARER_TOKEN_PREVIOUS` 轮换实测断言。
