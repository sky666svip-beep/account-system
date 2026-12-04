import path from "node:path";
import { config as loadEnv } from "dotenv";
import {
  ADMIN_AUTH_COOKIE_NAME,
  AUTH_COOKIE_NAME,
  isWeakOrPlaceholderSecret,
} from "../auth/jwt";
import { logger } from "../http/logger";
import { getServerEnv, inspectAllowedOrigins, safeParseServerEnv } from "./env";
import { findWorkspaceRoot } from "./workspace";

export { isWeakOrPlaceholderSecret };

export interface PreflightIssue {
  code: string;
  field: string;
  message: string;
}

export interface PreflightReport {
  ok: boolean;
  isProduction: boolean;
  errors: PreflightIssue[];
  warnings: PreflightIssue[];
  checkedAt: string;
}

export interface PreflightOptions {
  /** 是否强制要求配置门户 JWT_SECRET（默认 true；管理后台最小权限独立容器可设为 false） */
  requireUserSecret?: boolean;
  /** 是否强制要求配置 ADMIN_JWT_SECRET（CLI 预检与管理后台启动时开启） */
  requireAdminSecret?: boolean;
}

function pushSeverityIssue(
  isProduction: boolean,
  errors: PreflightIssue[],
  warnings: PreflightIssue[],
  issue: PreflightIssue
): void {
  if (isProduction) {
    errors.push(issue);
  } else {
    warnings.push(issue);
  }
}

/**
 * 执行环境变量生产级预检：
 * - 生产态（NODE_ENV=production）：拒绝弱/占位 JWT_SECRET 与 ADMIN_JWT_SECRET、禁止二者相同、拒绝 pglite://
 * - 非生产态：输出安全提醒不阻断开发运行
 */
export function runProductionPreflight(
  env: NodeJS.ProcessEnv = process.env,
  options?: PreflightOptions
): PreflightReport {
  const isProduction = env.NODE_ENV === "production";
  const errors: PreflightIssue[] = [];
  const warnings: PreflightIssue[] = [];

  // 1. 门户 JWT_SECRET 强度与占位词检查（最小权限独立后台容器可通过 requireUserSecret: false 跳过）
  const requireUserSecret = options?.requireUserSecret !== false;
  const jwtSecret = env.JWT_SECRET?.trim() ?? "";
  if (requireUserSecret) {
    if (!jwtSecret || jwtSecret.length < 32) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "JWT_SECRET_TOO_SHORT",
        field: "JWT_SECRET",
        message: "JWT_SECRET 未配置或长度不足 32 字节，请使用高熵随机密钥",
      });
    } else if (isWeakOrPlaceholderSecret(jwtSecret)) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "JWT_SECRET_PLACEHOLDER",
        field: "JWT_SECRET",
        message:
          "JWT_SECRET 命中示例或开发占位词，上线前务必替换为随机高熵密钥（可运行 pnpm project:init 生成）",
      });
    }
  }

  // 2. 管理后台 ADMIN_JWT_SECRET 强度、占位词及密钥隔离检查
  const hasAdminSecretKey =
    options?.requireAdminSecret === true ||
    Object.prototype.hasOwnProperty.call(env, "ADMIN_JWT_SECRET");
  const adminJwtSecret = env.ADMIN_JWT_SECRET?.trim() ?? "";

  if (hasAdminSecretKey) {
    if (!adminJwtSecret || adminJwtSecret.length < 32) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "ADMIN_JWT_SECRET_TOO_SHORT",
        field: "ADMIN_JWT_SECRET",
        message:
          "ADMIN_JWT_SECRET 未配置或长度不足 32 字节，请使用与 JWT_SECRET 独立的高熵随机密钥",
      });
    } else if (isWeakOrPlaceholderSecret(adminJwtSecret)) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "ADMIN_JWT_SECRET_PLACEHOLDER",
        field: "ADMIN_JWT_SECRET",
        message:
          "ADMIN_JWT_SECRET 命中示例或开发占位词，上线前务必替换为随机高熵密钥",
      });
    } else if (jwtSecret && adminJwtSecret === jwtSecret) {
      pushSeverityIssue(isProduction, errors, warnings, {
        code: "ADMIN_JWT_SECRET_SAME_AS_USER",
        field: "ADMIN_JWT_SECRET",
        message:
          "生产环境严禁 ADMIN_JWT_SECRET 与 JWT_SECRET 相同，请为管理后台配置完全独立的签名密钥",
      });
    }
  }

  // 3. DATABASE_URL 模式检查
  const databaseUrl = env.DATABASE_URL?.trim() ?? "";
  if (!databaseUrl) {
    pushSeverityIssue(isProduction, errors, warnings, {
      code: "DATABASE_URL_MISSING",
      field: "DATABASE_URL",
      message: "未配置 DATABASE_URL 数据库连接地址",
    });
  } else if (databaseUrl.startsWith("pglite://")) {
    pushSeverityIssue(isProduction, errors, warnings, {
      code: "PRODUCTION_PGLITE_FORBIDDEN",
      field: "DATABASE_URL",
      message:
        "生产环境严禁使用嵌入式 pglite://，请配置 PostgreSQL 19（postgresql://...）",
    });
  } else if (
    !databaseUrl.startsWith("postgres://") &&
    !databaseUrl.startsWith("postgresql://")
  ) {
    errors.push({
      code: "DATABASE_URL_INVALID",
      field: "DATABASE_URL",
      message: "DATABASE_URL 协议不受支持，仅允许 postgresql:// 或 postgres://",
    });
  }

  // 4. REDIS_URL 多实例扩容提示
  const redisUrl = env.REDIS_URL?.trim() ?? "";
  if (!redisUrl || redisUrl === "memory") {
    warnings.push({
      code: "REDIS_MEMORY_MODE",
      field: "REDIS_URL",
      message:
        "当前缓存处于单机内存模式（REDIS_URL=memory）；生产多副本水平扩容请接入 Redis 7",
    });
  }

  // 5. 会话 Cookie 隔离检查与集中式运行时配置格式校验
  const portalCookieName = env.SESSION_COOKIE_NAME?.trim() || AUTH_COOKIE_NAME;
  const adminCookieName =
    env.ADMIN_SESSION_COOKIE_NAME?.trim() || ADMIN_AUTH_COOKIE_NAME;
  if (portalCookieName === adminCookieName) {
    errors.push({
      code: "SESSION_COOKIE_NAME_CONFLICT",
      field: "ADMIN_SESSION_COOKIE_NAME",
      message:
        "SESSION_COOKIE_NAME 与 ADMIN_SESSION_COOKIE_NAME 不能相同，必须保持门户与管理后台会话 Cookie 物理隔离",
    });
  }

  const parsedEnv = safeParseServerEnv(env);
  if (!parsedEnv.success) {
    for (const issue of parsedEnv.error.issues) {
      errors.push({
        code: "SERVER_ENV_INVALID",
        field: issue.path.join(".") || "ENV",
        message: issue.message,
      });
    }
  } else if (env === process.env) {
    // 当直接预检当前进程环境变量时同步触发 getServerEnv() 缓存校验
    try {
      getServerEnv();
    } catch (error) {
      errors.push({
        code: "SERVER_ENV_INVALID",
        field: "ENV",
        message:
          error instanceof Error ? error.message : "服务端运行时环境变量格式无效",
      });
    }
  }

  // 5.5 校验 ALLOWED_ORIGINS 配置项合法性（非法项运行时已忽略，预检显式告警防误配）
  const allowedOriginsInspection = inspectAllowedOrigins(env.ALLOWED_ORIGINS);
  if (allowedOriginsInspection.invalid.length > 0) {
    warnings.push({
      code: "ALLOWED_ORIGINS_INVALID",
      field: "ALLOWED_ORIGINS",
      message: `ALLOWED_ORIGINS 包含 ${allowedOriginsInspection.invalid.length} 项格式无效的来源（已自动忽略），请使用完整 http:// 或 https:// Origin`,
    });
  }

  // 6. 演示模式与 SMTP 占位词提醒
  if (
    isProduction &&
    (env.APP_DEMO_MODE?.trim().toLowerCase() === "true" ||
      env.NEXT_PUBLIC_APP_DEMO_MODE?.trim().toLowerCase() === "true")
  ) {
    warnings.push({
      code: "DEMO_MODE_ENABLED_IN_PRODUCTION",
      field: "APP_DEMO_MODE",
      message:
        "生产环境建议将 APP_DEMO_MODE 与 NEXT_PUBLIC_APP_DEMO_MODE 设为 false",
    });
  }

  if (
    isProduction &&
    hasAdminSecretKey &&
    (env.ADMIN_DEMO_MODE?.trim().toLowerCase() === "true" ||
      env.NEXT_PUBLIC_ADMIN_DEMO_MODE?.trim().toLowerCase() === "true")
  ) {
    warnings.push({
      code: "ADMIN_DEMO_MODE_ENABLED_IN_PRODUCTION",
      field: "ADMIN_DEMO_MODE",
      message:
        "生产环境建议将 ADMIN_DEMO_MODE 与 NEXT_PUBLIC_ADMIN_DEMO_MODE 设为 false",
    });
  }

  const smtpPass = env.SMTP_PASS?.trim().toLowerCase() ?? "";
  if (
    smtpPass &&
    (smtpPass.includes("replace-with") ||
      smtpPass.includes("your_smtp") ||
      smtpPass.includes("change_me"))
  ) {
    warnings.push({
      code: "SMTP_PASS_PLACEHOLDER",
      field: "SMTP_PASS",
      message: "检测到 SMTP_PASS 仍为模板占位值，验证码邮件发送将无法工作",
    });
  }

  // 7. Webhook SSRF 放宽开关生产态安全告警与显式加密密钥强度校验
  const webhookAllowPrivateRaw =
    env.WEBHOOK_ALLOW_PRIVATE_URLS?.trim().toLowerCase() ?? "";
  if (
    isProduction &&
    (webhookAllowPrivateRaw === "true" ||
      webhookAllowPrivateRaw === "1" ||
      webhookAllowPrivateRaw === "yes")
  ) {
    warnings.push({
      code: "WEBHOOK_ALLOW_PRIVATE_URLS_IN_PRODUCTION",
      field: "WEBHOOK_ALLOW_PRIVATE_URLS",
      message:
        "生产环境已开启 WEBHOOK_ALLOW_PRIVATE_URLS=true，将允许 Webhook 访问 HTTP 与私有内网地址，存在 SSRF 风险",
    });
  }

  const webhookEncryptionKey = env.WEBHOOK_ENCRYPTION_KEY?.trim() ?? "";
  if (webhookEncryptionKey && isWeakOrPlaceholderSecret(webhookEncryptionKey)) {
    pushSeverityIssue(isProduction, errors, warnings, {
      code: "WEBHOOK_ENCRYPTION_KEY_WEAK",
      field: "WEBHOOK_ENCRYPTION_KEY",
      message:
        "WEBHOOK_ENCRYPTION_KEY 长度不足 32 字节或命中占位弱密钥，请替换为随机高熵密钥",
    });
  }

  // 8. Prometheus 指标 Bearer 鉴权令牌强度检查（避免弱令牌被暴力破解）
  const metricsBearerToken = env.METRICS_BEARER_TOKEN?.trim() ?? "";
  if (metricsBearerToken && isWeakOrPlaceholderSecret(metricsBearerToken)) {
    pushSeverityIssue(isProduction, errors, warnings, {
      code: "METRICS_BEARER_TOKEN_WEAK",
      field: "METRICS_BEARER_TOKEN",
      message:
        "METRICS_BEARER_TOKEN 长度不足 32 字节或命中占位弱密钥，请使用高熵随机令牌",
    });
  }

  // 9. HTTPS 反向代理 TRUST_PROXY 启发式检查（防范代理后全员共享 127.0.0.1 限流桶与 CSRF 失配）
  const appBaseUrl = env.APP_BASE_URL?.trim().toLowerCase() ?? "";
  const isTrustProxy = parsedEnv.success
    ? parsedEnv.data.TRUST_PROXY
    : ["true", "1", "yes"].includes(
        env.TRUST_PROXY?.trim().toLowerCase() ?? ""
      );
  if (isProduction && appBaseUrl.startsWith("https://") && !isTrustProxy) {
    warnings.push({
      code: "HTTPS_WITHOUT_TRUST_PROXY",
      field: "TRUST_PROXY",
      message:
        "生产环境 APP_BASE_URL 为 https:// 但未开启 TRUST_PROXY=true；若应用部署于反向代理后，务必开启以免客户端 IP 退化为 127.0.0.1 或触发 CSRF 失配",
    });
  }

  // 10. 初始超管默认/弱口令残留告警
  const adminInitPass = env.ADMIN_INIT_PASSWORD?.trim() ?? "";
  const adminInitLower = adminInitPass.toLowerCase();
  if (
    isProduction &&
    adminInitPass &&
    (adminInitPass === "AdminPass123!" ||
      adminInitPass.length < 8 ||
      adminInitLower.includes("replace-with") ||
      adminInitLower.includes("change_me") ||
      adminInitLower.includes("change-me"))
  ) {
    warnings.push({
      code: "ADMIN_INIT_PASSWORD_DEFAULT",
      field: "ADMIN_INIT_PASSWORD",
      message:
        "检测到生产环境 ADMIN_INIT_PASSWORD 为默认或弱口令，请立即替换并在初始化后移除",
    });
  }

  return {
    ok: errors.length === 0,
    isProduction,
    errors,
    warnings,
    checkedAt: new Date().toISOString(),
  };
}

function formatIssuesForLog(
  issues: readonly PreflightIssue[]
): Array<{ rule: string; field: string; message: string }> {
  return issues.map((item) => ({
    rule: item.code,
    field: item.field,
    message: item.message,
  }));
}

function main(): void {
  const rootDir = findWorkspaceRoot();
  loadEnv({ path: path.join(rootDir, ".env.local") });
  loadEnv({ path: path.join(rootDir, ".env") });

  const report = runProductionPreflight(process.env, {
    requireAdminSecret: true,
  });

  if (report.errors.length > 0) {
    logger.error("env/check", "环境变量预检发现阻断项", {
      isProduction: report.isProduction,
      errorCount: report.errors.length,
      warningCount: report.warnings.length,
      errors: formatIssuesForLog(report.errors),
      warnings: formatIssuesForLog(report.warnings),
    });
    process.exit(1);
  }

  if (report.warnings.length > 0) {
    logger.warn("env/check", "环境变量预检通过（含非阻断生产建议）", {
      isProduction: report.isProduction,
      warningCount: report.warnings.length,
      warnings: formatIssuesForLog(report.warnings),
    });
    return;
  }

  logger.info("env/check", "环境变量生产预检全部通过", {
    isProduction: report.isProduction,
  });
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  process.argv[1].replace(/\\/g, "/").endsWith("config/preflight.ts");

if (isDirectExecution) {
  main();
}
