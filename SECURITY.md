# 安全政策与纵深防御基线 (Security Policy)

## 支持版本

| 版本系列 | 支持状态 | 说明 |
| :--- | :--- | :--- |
| `3.0.x` | 支持安全更新与维护 | 当前企业级基线版本，接收安全加固与缺陷修复 |
| `< 3.0.0` | 不再维护 | 请参考 [CHANGELOG.md](./CHANGELOG.md) 升级至 `3.0.x` |

---

## 漏洞报告渠道

请**勿**在公开 Issue、PR 或社区讨论区直接披露疑似中高危安全漏洞或可利用载荷。

- 若仓库已开启 GitHub **Private Vulnerability Reporting（私有漏洞通告）**，请优先通过仓库 **Security -> Advisories -> Report a vulnerability** 提交。
- 若为内部/私有镜像部署，请直接联系运维或安全响应负责人，并附上：
  - 受影响组件（`packages/shared`、`apps/portal` 或 `apps/admin`）与触发接口/配置条件；
  - 最小可复现步骤或匿名化请求示例；
  - 预期影响范围评估。
- **响应 SLA 目标**：`48` 小时内确认收到报告，`5` 个工作日内给出漏洞分级与修复计划，补丁合入后协同发布安全说明。

---

## 已内置纵深防御机制

1. **双端令牌、受众与会话强隔离**
   - 门户使用 `JWT_SECRET` 签发并强制校验 `aud === "portal"`；管理后台使用独立的 `ADMIN_JWT_SECRET` 签发并强制校验 `aud === "admin"`；Cookie 名称（`SESSION_COOKIE_NAME` / `ADMIN_SESSION_COOKIE_NAME`）在预检与脚手架层面强制隔离。
   - 门户 `getAuthenticatedUser` 始终结合 `user_sessions` 校验当前会话未撤销且未过期，消除缓存短路导致已踢下线会话继续放行的窗口；后台 `getAuthenticatedAdmin` 在 Redis 黑名单不可用时自动降级查询数据库会话与版本号状态。
   - 修改密码、重置密码、管理员禁用账户或强制下线均在同一事务内撤销会话并递增 `sessionVersion`。

2. **限流降级、CSRF 守卫与载荷防 DoS**
   - `packages/shared/src/cache/rate-limiter.ts` 通过 Redis Lua 双窗口加权滑动窗口限流；当 Redis 故障或超时时自动降级至进程内滑动窗口限流，避免 fail-open 放行暴力破解。
   - 写操作在 `verifyCsrfOrigin` 中强制比对完整 `scheme+host+port` 的 `Origin` 与 `Sec-Fetch-Site`，当客户端省略 `Origin` 时自动回退校验 `Referer` 同源性。
   - JSON API 请求体按 UTF-8 字节流式读取并强制限制 `16KB` 上限（超限早停返回 `413 PAYLOAD_TOO_LARGE`）。

3. **OAuth 2.0 / OIDC 与 Webhook 出站防线**
   - OAuth 2.0 强制 PKCE S256 与 HMAC/随机 State 校验，生产环境强制要求 `https://` 端点；OIDC 通过 Discovery 与 JWKS 本地验签（`verifyOidcIdToken`）严格校验证书、`iss`、`aud`、`exp` 与 `nonce`。
   - Webhook 密钥采用 `AES-256-GCM` 密文落库与 `HMAC-SHA256` 签名投递；出站请求统一通过 `postWebhookWithPinnedDns` 执行私网/保留 IP SSRF 检查、DNS 解析固定（防 DNS Rebinding）、TLS SNI 对齐与 `3xx` 重定向阻断；单事件并发投递默认限制为 `10`。
   - SDK 同时提供 `verifyWebhookDelivery` + `createCacheWebhookReplayStore` 供消费方一站式完成时间戳防漂移、HMAC 验签与基于 `X-Webhook-Id` 的防重放去重。

4. **运行时安全头、预检阻断与容器最小权限**
   - 双端通过 `@account-system/shared/next-config` 下发严格 CSP、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy`、`COOP`、`CORP`；在 `NODE_ENV=production` 下默认启用 HSTS（可通过 `ENABLE_HSTS="false"` 显式关闭）。
   - 门户与后台 Node 运行时启动阶段自动执行 `runProductionPreflight` fail-fast；`db:seed` / `db:seed:admin` 在生产环境下禁止缺失、默认演示密码或弱密码写入。
   - `docker-compose.yml` 强制要求设置高熵数据库/Redis/JWT 密钥，默认仅暴露 `127.0.0.1` 的 DB/Redis 端口，全容器启用 `no-new-privileges:true`，业务与 Worker/清理容器启用 `cap_drop: ["ALL"]`、`tmpfs: ["/tmp"]`，非 root Worker 与 `db-cleanup` 容器启用 `read_only: true`。

---

## 生产上线安全核对清单

- [ ] 使用 `pnpm project:init -- --out .env` 生成独立的 `JWT_SECRET`、`ADMIN_JWT_SECRET`、`WEBHOOK_ENCRYPTION_KEY`、`METRICS_BEARER_TOKEN` 与强口令。
- [ ] 设置 `APP_DEMO_MODE="false"` 与 `ADMIN_DEMO_MODE="false"`，并使用强口令执行 `NODE_ENV=production pnpm db:seed:admin`。
- [ ] 若服务部署在反向代理 / TLS 终止网关后，确认已配置 `TRUST_PROXY="true"` 与精确的 `ALLOWED_ORIGINS`，并保持默认 HSTS 开启。
- [ ] 上线前执行 `NODE_ENV=production pnpm env:check`，确认无任何 `errors` 与非预期 `warnings`（例如 `HTTPS_WITHOUT_TRUST_PROXY` 或 `ADMIN_INIT_PASSWORD_DEFAULT`）。
- [ ] 配置 CI/上线前通过 `pnpm audit --prod --audit-level=high` 与全量 `pnpm lint && pnpm typecheck && pnpm test` 门禁。
