#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const HELP_TEXT = `用法：pnpm project:init -- [选项]

一键为下游衍生项目生成隔离的环境变量配置（自动生成 48 字节高熵 JWT_SECRET）。

选项：
  --name <中文名>             应用中文品牌名（默认：账户门户）
  --name-en <英文名>          应用英文品牌名（默认：Account Portal）
  --code <标识码>             工作区等宽标识码（默认：ACCOUNT PORTAL）
  --tagline <中文副标题>      中文副标题（可选）
  --tagline-en <英文副标题>   英文副标题（可选）
  --cookie <名称>             会话 Cookie 名（默认：portal_session）
  --prefix <前缀>             Redis 缓存键前缀（默认：acct）
  --locale-cookie <名称>      语言偏好 Cookie 名（默认：portal_locale）
  --db-url <连接串>           PostgreSQL 连接地址（可选占位）
  --redis-url <连接串>        Redis 连接地址（默认：redis://127.0.0.1:6379）
  --out <路径>                输出文件路径（默认：.env.local）
  --dry-run                   仅打印生成内容，不写入磁盘
  --force                     允许覆盖已存在的输出文件
  -h, --help                  显示帮助信息

示例：
  pnpm project:init -- --dry-run --name="星云门户" --name-en="Nebula Portal" --code="NEBULA" --cookie="nebula_session" --prefix="nebula"
`;

const IDENTIFIER_REGEX = /^[a-zA-Z0-9_-]{2,64}$/;

function sanitizeEnvValue(value) {
  return String(value).replace(/[\r\n"]/g, "").trim();
}

function parseArgs(rawArgs) {
  const args = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;
  const options = {
    name: "账户门户",
    nameEn: "Account Portal",
    code: "ACCOUNT PORTAL",
    tagline: "高并发企业级账户基础设施与个人工作空间",
    taglineEn: "High-concurrency enterprise account foundation & personal workspace",
    cookie: "portal_session",
    prefix: "acct",
    localeCookie: "portal_locale",
    dbUrl:
      "postgresql://portal:replace_with_db_password@127.0.0.1:5432/account_portal",
    redisUrl: "redis://127.0.0.1:6379",
    out: ".env.local",
    dryRun: false,
    force: false,
    help: false,
  };

  const valueKeyMap = {
    "--name": "name",
    "--name-en": "nameEn",
    "--code": "code",
    "--tagline": "tagline",
    "--tagline-en": "taglineEn",
    "--cookie": "cookie",
    "--prefix": "prefix",
    "--locale-cookie": "localeCookie",
    "--db-url": "dbUrl",
    "--redis-url": "redisUrl",
    "--out": "out",
  };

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
      const mapped = valueKeyMap[flag];
      if (!mapped) {
        throw new Error(`不支持的参数：${flag}（使用 --help 查看用法）`);
      }
      options[mapped] = val;
      continue;
    }

    const mapped = valueKeyMap[token];
    if (!mapped) {
      throw new Error(`不支持的参数：${token}（使用 --help 查看用法）`);
    }
    const nextVal = args[i + 1];
    if (nextVal === undefined || nextVal.startsWith("--")) {
      throw new Error(`参数 ${token} 缺少取值`);
    }
    options[mapped] = nextVal;
    i += 1;
  }

  return options;
}

function validateOptions(options) {
  if (!IDENTIFIER_REGEX.test(options.cookie)) {
    throw new Error("--cookie 必须为 2～64 位字母、数字、下划线或短横线");
  }
  if (!IDENTIFIER_REGEX.test(options.prefix)) {
    throw new Error("--prefix 必须为 2～64 位字母、数字、下划线或短横线");
  }
  if (!IDENTIFIER_REGEX.test(options.localeCookie)) {
    throw new Error(
      "--locale-cookie 必须为 2～64 位字母、数字、下划线或短横线"
    );
  }
}

function renderEnvContent(options, jwtSecret) {
  const lines = [
    `# 自动生成的独立衍生项目环境配置（请勿将真实密钥提交至 Git）`,
    `# 生成时间：${new Date().toISOString()}`,
    ``,
    `# --- 白标品牌与多项目隔离 ---`,
    `NEXT_PUBLIC_APP_NAME="${sanitizeEnvValue(options.name)}"`,
    `NEXT_PUBLIC_APP_NAME_EN="${sanitizeEnvValue(options.nameEn)}"`,
    `NEXT_PUBLIC_APP_CODE="${sanitizeEnvValue(options.code)}"`,
    `NEXT_PUBLIC_APP_TAGLINE="${sanitizeEnvValue(options.tagline)}"`,
    `NEXT_PUBLIC_APP_TAGLINE_EN="${sanitizeEnvValue(options.taglineEn)}"`,
    `NEXT_PUBLIC_LOCALE_COOKIE_NAME="${sanitizeEnvValue(options.localeCookie)}"`,
    `SESSION_COOKIE_NAME="${sanitizeEnvValue(options.cookie)}"`,
    `CACHE_KEY_PREFIX="${sanitizeEnvValue(options.prefix)}"`,
    ``,
    `# --- 数据库与缓存连接 ---`,
    `DATABASE_URL="${sanitizeEnvValue(options.dbUrl)}"`,
    `DB_POOL_MAX="20"`,
    `DB_PREPARE="true"`,
    `REDIS_URL="${sanitizeEnvValue(options.redisUrl)}"`,
    ``,
    `# --- 认证密钥与安全策略（已自动生成 48 字节高熵 JWT_SECRET） ---`,
    `JWT_SECRET="${jwtSecret}"`,
    `JWT_EXPIRES_IN="24h"`,
    `TRUST_PROXY="false"`,
    `ALLOWED_ORIGINS=""`,
    `ARGON2_MAX_CONCURRENCY="16"`,
    ``,
    `# --- 数据生命周期与演示模式 ---`,
    `SESSION_RETENTION_DAYS="30"`,
    `AUDIT_LOG_RETENTION_DAYS="180"`,
    `APP_DEMO_MODE="false"`,
    `NEXT_PUBLIC_APP_DEMO_MODE="false"`,
    ``,
    `# --- SMTP 邮件验证码配置（上线前请替换为真实发信凭据） ---`,
    `SMTP_SERVER="smtp.example.com"`,
    `SMTP_PORT="465"`,
    `SMTP_USER="noreply@example.com"`,
    `SMTP_PASS="replace-with-smtp-auth-code"`,
    `SMTP_RECEIVER=""`,
    `EXTRA_ALLOWED_EMAIL_DOMAINS=""`,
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
  const jwtSecret = randomBytes(48).toString("hex");
  const content = renderEnvContent(options, jwtSecret);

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
    `[project:init] 已生成多项目隔离配置文件：${targetPath}\n` +
      `  品牌：${options.name} / ${options.nameEn} (${options.code})\n` +
      `  隔离键：cookie=${options.cookie}, prefix=${options.prefix}, localeCookie=${options.localeCookie}\n` +
      `  密钥：已自动生成 48 字节高熵 JWT_SECRET（96 位 hex）\n`
  );
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[project:init] 错误：${message}\n`);
  process.exit(1);
}
