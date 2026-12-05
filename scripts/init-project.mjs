#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const HELP_TEXT = `用法：pnpm project:init -- [选项]

一键为下游衍生项目生成同机零冲突的双端（门户 + 管理后台）隔离环境变量配置：
自动生成独立 48 字节高熵 JWT 密钥对（JWT_SECRET / ADMIN_JWT_SECRET）、随机 32 字节 Webhook 加密密钥
（WEBHOOK_ENCRYPTION_KEY）、随机 32 字节指标拉取令牌（METRICS_BEARER_TOKEN）、随机数据库密码与初始超管密码，
并基于 --prefix 自动衍生 COMPOSE_PROJECT_NAME、默认库名与双端语言 Cookie 名。

门户选项：
  --name <中文名>               门户中文品牌名（默认：账户门户）
  --name-en <英文名>            门户英文品牌名（默认：Account Portal）
  --code <标识码>               门户等宽标识码（默认：ACCOUNT PORTAL）
  --tagline <中文副标题>        门户中文副标题（可选）
  --tagline-en <英文副标题>     门户英文副标题（可选）
  --cookie <名称>               门户会话 Cookie 名（传入 --prefix 时自动衍生 \${prefix}_session）
  --locale-cookie <名称>        门户语言偏好 Cookie 名（传入 --prefix 时自动衍生 \${prefix}_locale）

管理后台选项（可选，未传时基于门户参数与 --prefix 自动安全衍生）：
  --admin-name <中文名>         后台中文品牌名（默认：账户管理后台，或基于 --name 衍生）
  --admin-name-en <英文名>      后台英文品牌名（默认：Account Admin，或基于 --name-en 衍生）
  --admin-code <标识码>         后台等宽标识码（默认：ADMIN CONSOLE，或基于 --code 衍生）
  --admin-cookie <名称>         后台会话 Cookie 名（传入 --prefix 时自动衍生 \${prefix}_admin_session）
  --admin-locale-cookie <名称>  后台语言偏好 Cookie 名（传入 --prefix 时自动衍生 \${prefix}_admin_locale）
  --admin-email <邮箱>          初始超级管理员邮箱（默认：admin@example.com）

共享基础设施与输出选项：
  --prefix <前缀>               Redis 共享前缀，同时衍生 COMPOSE_PROJECT_NAME 与默认库名（默认：acct）
  --db-name <库名>              PostgreSQL 数据库名（默认随 --prefix 衍生 \${prefix}_account）
  --portal-port <端口>          门户宿主机映射端口（默认：3000）
  --admin-port <端口>           后台宿主机映射端口（默认：3001）
  --db-url <连接串>             PostgreSQL 连接地址（可选；未传时按随机密码与 --db-name 自动拼装）
  --redis-url <连接串>          Redis 连接地址（可选；未传时按随机密码自动拼装带鉴权地址）
  --out <路径>                  输出文件路径（默认：.env.local）
  --dry-run                     仅打印生成内容，不写入磁盘
  --force                       允许覆盖已存在的输出文件
  -h, --help                    显示帮助信息

示例：
  pnpm project:init -- --dry-run --name="星云账户" --code="NEBULA" --cookie="nebula_session" --prefix="nebula"
  pnpm project:init -- --dry-run --name="星云账户" --code="NEBULA" --cookie="nebula_session" --prefix="nebula" --portal-port=4000 --admin-port=4001 --admin-email="ops@example.com"
`;

const IDENTIFIER_REGEX = /^[a-zA-Z0-9_-]{2,64}$/;
const DB_NAME_REGEX = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{1,62}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PORT_REGEX = /^\d+$/;

const VALUE_KEY_MAP = {
  "--name": "name",
  "--name-en": "nameEn",
  "--code": "code",
  "--tagline": "tagline",
  "--tagline-en": "taglineEn",
  "--cookie": "cookie",
  "--prefix": "prefix",
  "--locale-cookie": "localeCookie",
  "--admin-name": "adminName",
  "--admin-name-en": "adminNameEn",
  "--admin-code": "adminCode",
  "--admin-cookie": "adminCookie",
  "--admin-locale-cookie": "adminLocaleCookie",
  "--admin-email": "adminEmail",
  "--portal-port": "portalPort",
  "--admin-port": "adminPort",
  "--db-name": "dbName",
  "--db-url": "dbUrl",
  "--redis-url": "redisUrl",
  "--out": "out",
};

function sanitizeEnvValue(value) {
  return String(value).replace(/[\r\n"]/g, "").trim();
}

function normalizeComposeProjectName(prefix) {
  const normalized = prefix
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "");
  return normalized || "acct";
}

function deriveDatabaseName(prefix) {
  const slug =
    prefix
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 55) || "acct";
  return `${slug}_account`;
}

function deriveScopedName(portalValue, suffix) {
  const underscorePattern = new RegExp(`_${suffix}$`);
  if (underscorePattern.test(portalValue)) {
    return portalValue.replace(underscorePattern, `_admin_${suffix}`);
  }
  const hyphenPattern = new RegExp(`-${suffix}$`);
  if (hyphenPattern.test(portalValue)) {
    return portalValue.replace(hyphenPattern, `-admin-${suffix}`);
  }
  return `${portalValue}_admin`;
}

function createDefaultOptions() {
  return {
    name: "账户门户",
    nameEn: "Account Portal",
    code: "ACCOUNT PORTAL",
    tagline: "高并发企业级账户基础设施与个人工作空间",
    taglineEn:
      "High-concurrency enterprise account foundation & personal workspace",
    cookie: "portal_session",
    prefix: "acct",
    localeCookie: "portal_locale",
    adminName: "账户管理后台",
    adminNameEn: "Account Admin",
    adminCode: "ADMIN CONSOLE",
    adminTagline: "企业级账户基础设施运营监控与安全治理控制台",
    adminTaglineEn:
      "Enterprise account operations, RBAC governance & security audit console",
    adminCookie: "admin_session",
    adminLocaleCookie: "admin_locale",
    adminEmail: "admin@example.com",
    portalPort: "3000",
    adminPort: "3001",
    composeProjectName: "acct",
    dbName: "acct_account",
    dbUrl: "",
    hasExplicitDbUrl: false,
    redisUrl: "",
    hasExplicitRedisUrl: false,
    out: ".env.local",
    dryRun: false,
    force: false,
    help: false,
  };
}

function applyDerivedDefaults(options, providedKeys) {
  options.composeProjectName = normalizeComposeProjectName(options.prefix);
  options.hasExplicitDbUrl = providedKeys.has("dbUrl");
  options.hasExplicitRedisUrl = providedKeys.has("redisUrl");

  if (!providedKeys.has("dbName")) {
    options.dbName = deriveDatabaseName(options.prefix);
  }
  if (!providedKeys.has("adminName") && providedKeys.has("name")) {
    options.adminName = `${options.name}管理后台`;
  }
  if (!providedKeys.has("adminNameEn") && providedKeys.has("nameEn")) {
    options.adminNameEn = `${options.nameEn} Admin`;
  }
  if (!providedKeys.has("adminCode") && providedKeys.has("code")) {
    options.adminCode = `${options.code} ADMIN`;
  }
  if (!providedKeys.has("cookie") && providedKeys.has("prefix")) {
    options.cookie = `${options.prefix}_session`;
  }
  if (
    !providedKeys.has("adminCookie") &&
    (providedKeys.has("cookie") || providedKeys.has("prefix"))
  ) {
    options.adminCookie = deriveScopedName(options.cookie, "session");
  }
  if (!providedKeys.has("localeCookie") && providedKeys.has("prefix")) {
    options.localeCookie = `${options.prefix}_locale`;
  }
  if (
    !providedKeys.has("adminLocaleCookie") &&
    (providedKeys.has("localeCookie") || providedKeys.has("prefix"))
  ) {
    options.adminLocaleCookie = deriveScopedName(
      options.localeCookie,
      "locale"
    );
  }
  return options;
}

function parseArgs(rawArgs) {
  const args = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;
  const options = createDefaultOptions();
  const providedKeys = new Set();

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === "-h" || token === "--help") {
      options.help = true;
      continue;
    }
    if (token === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (token === "--force") {
      options.force = true;
      continue;
    }

    const eqIndex = token.indexOf("=");
    if (eqIndex > 0) {
      const flag = token.slice(0, eqIndex);
      const val = token.slice(eqIndex + 1);
      const mapped = VALUE_KEY_MAP[flag];
      if (!mapped) {
        throw new Error(`不支持的参数：${flag}（使用 --help 查看用法）`);
      }
      options[mapped] = val;
      providedKeys.add(mapped);
      continue;
    }

    const mapped = VALUE_KEY_MAP[token];
    if (!mapped) {
      throw new Error(`不支持的参数：${token}（使用 --help 查看用法）`);
    }
    const nextVal = args[i + 1];
    if (nextVal === undefined || nextVal.startsWith("--")) {
      throw new Error(`参数 ${token} 缺少取值`);
    }
    options[mapped] = nextVal;
    providedKeys.add(mapped);
    i += 1;
  }

  return applyDerivedDefaults(options, providedKeys);
}

function validateIdentifier(flag, value) {
  if (!IDENTIFIER_REGEX.test(value)) {
    throw new Error(`${flag} 必须为 2～64 位字母、数字、下划线或短横线`);
  }
}

function validatePort(flag, value) {
  if (!PORT_REGEX.test(value)) {
    throw new Error(`${flag} 必须为 1～65535 之间的整数端口号`);
  }
  const portNum = Number.parseInt(value, 10);
  if (portNum < 1 || portNum > 65535) {
    throw new Error(`${flag} 必须为 1～65535 之间的整数端口号`);
  }
}

function validateOptions(options) {
  validateIdentifier("--cookie", options.cookie);
  validateIdentifier("--prefix", options.prefix);
  validateIdentifier("--locale-cookie", options.localeCookie);
  validateIdentifier("--admin-cookie", options.adminCookie);
  validateIdentifier("--admin-locale-cookie", options.adminLocaleCookie);

  if (!DB_NAME_REGEX.test(options.dbName)) {
    throw new Error(
      "--db-name 必须为 2～63 位字母、数字、下划线或短横线，且以字母/数字/下划线开头"
    );
  }
  if (!EMAIL_REGEX.test(options.adminEmail.trim())) {
    throw new Error("--admin-email 必须为合法的邮箱地址");
  }

  validatePort("--portal-port", options.portalPort);
  validatePort("--admin-port", options.adminPort);
  if (options.portalPort === options.adminPort) {
    throw new Error("--portal-port 与 --admin-port 严禁相同，请为双端分配独立端口");
  }

  if (options.cookie === options.adminCookie) {
    throw new Error(
      "--cookie 与 --admin-cookie 严禁同名，必须物理隔离门户与管理后台会话 Cookie"
    );
  }
  if (options.localeCookie === options.adminLocaleCookie) {
    throw new Error(
      "--locale-cookie 与 --admin-locale-cookie 严禁同名，请为双端设置独立语言 Cookie"
    );
  }
  const uniqueCookies = new Set([
    options.cookie,
    options.adminCookie,
    options.localeCookie,
    options.adminLocaleCookie,
  ]);
  if (uniqueCookies.size < 4) {
    throw new Error("会话 Cookie 与语言偏好 Cookie 严禁同名冲突");
  }
}

function generateIndependentSecrets() {
  const jwtSecret = randomBytes(48).toString("hex");
  let adminJwtSecret = randomBytes(48).toString("hex");
  while (adminJwtSecret === jwtSecret) {
    adminJwtSecret = randomBytes(48).toString("hex");
  }
  const webhookEncryptionKey = randomBytes(32).toString("hex");
  const metricsBearerToken = randomBytes(32).toString("hex");
  const dbPassword = randomBytes(24).toString("hex");
  const redisPassword = randomBytes(24).toString("hex");
  // 生成满足强密码规则（大小写 + 数字 + 长度 >= 8）的随机初始超管密码
  const adminInitPassword = `Aa1-${randomBytes(12).toString("base64url")}`;
  return {
    jwtSecret,
    adminJwtSecret,
    webhookEncryptionKey,
    metricsBearerToken,
    dbPassword,
    redisPassword,
    adminInitPassword,
  };
}

function renderEnvContent(options, secrets) {
  const effectiveDbUrl = options.hasExplicitDbUrl
    ? options.dbUrl
    : `postgresql://portal:${secrets.dbPassword}@127.0.0.1:5432/${options.dbName}`;
  const effectiveRedisUrl = options.hasExplicitRedisUrl
    ? options.redisUrl
    : `redis://:${secrets.redisPassword}@127.0.0.1:6379`;

  const lines = [
    `# 自动生成的双端独立衍生项目环境配置（请勿将真实密钥提交至 Git）`,
    `# 生成时间：${new Date().toISOString()}`,
    ``,
    `# --- 1. 共享基础设施与 Docker Compose 多项目隔离 ---`,
    `COMPOSE_PROJECT_NAME="${sanitizeEnvValue(options.composeProjectName)}"`,
    `POSTGRES_USER="portal"`,
    `POSTGRES_PASSWORD="${secrets.dbPassword}"`,
    `POSTGRES_DB="${sanitizeEnvValue(options.dbName)}"`,
    `POSTGRES_BIND_HOST="127.0.0.1"`,
    `POSTGRES_PORT="5432"`,
    `DATABASE_URL="${sanitizeEnvValue(effectiveDbUrl)}"`,
    `DB_POOL_MAX="20"`,
    `DB_PREPARE="true"`,
    `DB_STATEMENT_TIMEOUT_MS="15000"`,
    `REDIS_PASSWORD="${secrets.redisPassword}"`,
    `REDIS_URL="${sanitizeEnvValue(effectiveRedisUrl)}"`,
    `REDIS_BIND_HOST="127.0.0.1"`,
    `REDIS_PORT="6379"`,
    `CACHE_KEY_PREFIX="${sanitizeEnvValue(options.prefix)}"`,
    `PORTAL_PORT="${sanitizeEnvValue(options.portalPort)}"`,
    `ADMIN_PORT="${sanitizeEnvValue(options.adminPort)}"`,
    ``,
    `# --- 2. 用户账户门户配置（apps/portal） ---`,
    `NEXT_PUBLIC_APP_NAME="${sanitizeEnvValue(options.name)}"`,
    `NEXT_PUBLIC_APP_NAME_EN="${sanitizeEnvValue(options.nameEn)}"`,
    `NEXT_PUBLIC_APP_CODE="${sanitizeEnvValue(options.code)}"`,
    `NEXT_PUBLIC_APP_TAGLINE="${sanitizeEnvValue(options.tagline)}"`,
    `NEXT_PUBLIC_APP_TAGLINE_EN="${sanitizeEnvValue(options.taglineEn)}"`,
    `NEXT_PUBLIC_LOCALE_COOKIE_NAME="${sanitizeEnvValue(options.localeCookie)}"`,
    `APP_BASE_URL=""`,
    `SESSION_COOKIE_NAME="${sanitizeEnvValue(options.cookie)}"`,
    `JWT_SECRET="${secrets.jwtSecret}"`,
    `JWT_EXPIRES_IN="24h"`,
    `APP_DEMO_MODE="false"`,
    `NEXT_PUBLIC_APP_DEMO_MODE="false"`,
    `DEMO_USER_EMAIL="demo@example.com"`,
    `DEMO_USER_PASSWORD=""`,
    `DEMO_USER_NAME="演示用户"`,
    `NEXT_PUBLIC_DEMO_EMAIL=""`,
    `NEXT_PUBLIC_DEMO_PASSWORD=""`,
    ``,
    `# --- 3. 配套管理后台配置（apps/admin，独立密钥与 Cookie 隔离） ---`,
    `NEXT_PUBLIC_ADMIN_NAME="${sanitizeEnvValue(options.adminName)}"`,
    `NEXT_PUBLIC_ADMIN_NAME_EN="${sanitizeEnvValue(options.adminNameEn)}"`,
    `NEXT_PUBLIC_ADMIN_CODE="${sanitizeEnvValue(options.adminCode)}"`,
    `NEXT_PUBLIC_ADMIN_TAGLINE="${sanitizeEnvValue(options.adminTagline)}"`,
    `NEXT_PUBLIC_ADMIN_TAGLINE_EN="${sanitizeEnvValue(options.adminTaglineEn)}"`,
    `NEXT_PUBLIC_ADMIN_LOCALE_COOKIE_NAME="${sanitizeEnvValue(options.adminLocaleCookie)}"`,
    `ADMIN_SESSION_COOKIE_NAME="${sanitizeEnvValue(options.adminCookie)}"`,
    `ADMIN_JWT_SECRET="${secrets.adminJwtSecret}"`,
    `ADMIN_JWT_EXPIRES_IN="12h"`,
    `ADMIN_DEMO_MODE="false"`,
    `NEXT_PUBLIC_ADMIN_DEMO_MODE="false"`,
    `NEXT_PUBLIC_ADMIN_DEMO_EMAIL=""`,
    `NEXT_PUBLIC_ADMIN_DEMO_PASSWORD=""`,
    `ADMIN_INIT_EMAIL="${sanitizeEnvValue(options.adminEmail.trim().toLowerCase())}"`,
    `ADMIN_INIT_PASSWORD="${secrets.adminInitPassword}"`,
    `ADMIN_INIT_NAME="系统超级管理员"`,
    ``,
    `# --- 4. 安全策略、反向代理与数据生命周期 ---`,
    `COOKIE_SECURE=""`,
    `TRUST_PROXY="false"`,
    `ALLOWED_ORIGINS=""`,
    `ARGON2_MAX_CONCURRENCY="16"`,
    `SESSION_RETENTION_DAYS="30"`,
    `AUDIT_LOG_RETENTION_DAYS="180"`,
    `ADMIN_AUDIT_LOG_RETENTION_DAYS="365"`,
    ``,
    `# --- 5. SMTP 邮件验证码配置与邮箱注册策略（上线前请替换为真实发信凭据） ---`,
    `SMTP_SERVER="smtp.example.com"`,
    `SMTP_PORT="465"`,
    `SMTP_USER="noreply@example.com"`,
    `SMTP_PASS="replace-with-smtp-auth-code"`,
    `SMTP_FROM=""`,
    `EXTRA_ALLOWED_EMAIL_DOMAINS=""`,
    ``,
    `# --- 6. OAuth 2.0 / OIDC 按需第三方登录配置（全空时不启用、零 UI 展示） ---`,
    `OAUTH_GITHUB_CLIENT_ID=""`,
    `OAUTH_GITHUB_CLIENT_SECRET=""`,
    `OAUTH_GOOGLE_CLIENT_ID=""`,
    `OAUTH_GOOGLE_CLIENT_SECRET=""`,
    `OAUTH_OIDC_ISSUER=""`,
    `OAUTH_OIDC_CLIENT_ID=""`,
    `OAUTH_OIDC_CLIENT_SECRET=""`,
    `OAUTH_OIDC_NAME=""`,
    `OAUTH_OIDC_CODE="oidc"`,
    `OAUTH_OIDC_AUTHORIZATION_ENDPOINT=""`,
    `OAUTH_OIDC_TOKEN_ENDPOINT=""`,
    `OAUTH_OIDC_USERINFO_ENDPOINT=""`,
    ``,
    `# --- 7. Webhook 事件分发加密、SSRF 策略与 Worker 配置 ---`,
    `WEBHOOK_ENCRYPTION_KEY="${secrets.webhookEncryptionKey}"`,
    `WEBHOOK_ALLOW_PRIVATE_URLS="false"`,
    `WEBHOOK_DELIVERY_RETENTION_DAYS="30"`,
    `WEBHOOK_WORKER_INTERVAL_MS="10000"`,
    `WEBHOOK_WORKER_BATCH_SIZE="50"`,
    ``,
    `# --- 8. 云原生可观测性与 Prometheus 指标保护 ---`,
    `METRICS_BEARER_TOKEN="${secrets.metricsBearerToken}"`,
    ``,
  ];
  return lines.join("\n");
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  validateOptions(options);
  const secrets = generateIndependentSecrets();
  const content = renderEnvContent(options, secrets);

  if (options.dryRun) {
    process.stdout.write(content);
    return;
  }

  const targetPath = path.resolve(process.cwd(), options.out);
  if (existsSync(targetPath) && !options.force) {
    throw new Error(
      `目标文件已存在：${targetPath}（如需覆盖请显式传入 --force，或使用 --dry-run 预览）`
    );
  }

  mkdirSync(path.dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, content, { encoding: "utf8", mode: 0o600 });
  process.stdout.write(
    `[project:init] 已生成双端多项目零冲突隔离配置文件：${targetPath}\n` +
      `  容器与库：COMPOSE_PROJECT_NAME=${options.composeProjectName}, POSTGRES_DB=${options.dbName}, ports=${options.portalPort}/${options.adminPort}\n` +
      `  门户品牌：${options.name} / ${options.nameEn} (${options.code})\n` +
      `  后台品牌：${options.adminName} / ${options.adminNameEn} (${options.adminCode})\n` +
      `  门户隔离：cookie=${options.cookie}, localeCookie=${options.localeCookie}\n` +
      `  后台隔离：adminCookie=${options.adminCookie}, adminLocaleCookie=${options.adminLocaleCookie}\n` +
      `  初始超管：${options.adminEmail.trim().toLowerCase()}（已自动生成随机强密码写入配置文件）\n` +
      `  共享前缀：prefix=${options.prefix}\n` +
      `  独立密钥：已自动生成双独立 48 字节高熵 JWT 密钥、32 字节 Webhook 加密密钥、32 字节 Metrics 令牌与随机数据库/Redis 密码\n` +
      `  可选非对称 JWKS：运行 pnpm keys:generate 可生成 EdDSA/RS256 密钥对以开启门户非对称 JWT 与 /.well-known/jwks.json\n` +
      `  Webhook 轮换重加密：轮换 WEBHOOK_ENCRYPTION_KEY 后，运行 pnpm webhook:reencrypt 可分批幂等离线重加密存量端点密钥\n`
  );
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[project:init] 错误：${message}\n`);
  process.exit(1);
}
