import { config as loadEnv } from "dotenv";
import { logger } from "@/server/http/logger";

const WEAK_SECRET_PATTERNS = [
  "replace-with",
  "dev-local",
  "dev-fallback",
  "change-me",
  "change_me",
  "example-secret",
  "your-secret",
] as const;

const REPEATED_CHAR_PATTERN = /^(.)\1+$/;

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

/**
 * 检测 JWT_SECRET 是否过短、低熵或命中已知模板/开发占位词
 */
export function isWeakOrPlaceholderSecret(
  secret: string | undefined | null
): boolean {
  const trimmed = secret?.trim() ?? "";
  if (trimmed.length < 32) {
    return true;
  }
  if (REPEATED_CHAR_PATTERN.test(trimmed)) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  return WEAK_SECRET_PATTERNS.some((pattern) => lower.includes(pattern));
}

/**
 * 执行环境变量生产级预检：
 * - 生产态（NODE_ENV=production）：拒绝弱/占位 JWT_SECRET、拒绝 pglite:// 嵌入式库
 * - 非生产态：输出安全提醒不阻断开发运行
 */
export function runProductionPreflight(
  env: NodeJS.ProcessEnv = process.env
): PreflightReport {
  const isProduction = env.NODE_ENV === "production";
  const errors: PreflightIssue[] = [];
  const warnings: PreflightIssue[] = [];

  // 1. JWT_SECRET 强度与占位词检查
  const jwtSecret = env.JWT_SECRET?.trim() ?? "";
  if (!jwtSecret || jwtSecret.length < 32) {
    const issue: PreflightIssue = {
      code: "JWT_SECRET_TOO_SHORT",
      field: "JWT_SECRET",
      message: "JWT_SECRET 未配置或长度不足 32 字节，请使用高熵随机密钥",
    };
    if (isProduction) {
      errors.push(issue);
    } else {
      warnings.push(issue);
    }
  } else if (isWeakOrPlaceholderSecret(jwtSecret)) {
    const issue: PreflightIssue = {
      code: "JWT_SECRET_PLACEHOLDER",
      field: "JWT_SECRET",
      message:
        "JWT_SECRET 命中示例或开发占位词，上线前务必替换为随机高熵密钥（可运行 pnpm project:init 生成）",
    };
    if (isProduction) {
      errors.push(issue);
    } else {
      warnings.push(issue);
    }
  }

  // 2. DATABASE_URL 模式检查
  const databaseUrl = env.DATABASE_URL?.trim() ?? "";
  if (!databaseUrl) {
    const issue: PreflightIssue = {
      code: "DATABASE_URL_MISSING",
      field: "DATABASE_URL",
      message: "未配置 DATABASE_URL 数据库连接地址",
    };
    if (isProduction) {
      errors.push(issue);
    } else {
      warnings.push(issue);
    }
  } else if (databaseUrl.startsWith("pglite://")) {
    const issue: PreflightIssue = {
      code: "PRODUCTION_PGLITE_FORBIDDEN",
      field: "DATABASE_URL",
      message:
        "生产环境严禁使用嵌入式 pglite://，请配置 PostgreSQL 19（postgresql://...）",
    };
    if (isProduction) {
      errors.push(issue);
    } else {
      warnings.push(issue);
    }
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

  // 3. REDIS_URL 多实例扩容提示
  const redisUrl = env.REDIS_URL?.trim() ?? "";
  if (!redisUrl || redisUrl === "memory") {
    warnings.push({
      code: "REDIS_MEMORY_MODE",
      field: "REDIS_URL",
      message:
        "当前缓存处于单机内存模式（REDIS_URL=memory）；生产多副本水平扩容请接入 Redis 7",
    });
  }

  // 4. 演示模式与 SMTP 占位词提醒
  if (isProduction && env.APP_DEMO_MODE?.trim().toLowerCase() === "true") {
    warnings.push({
      code: "DEMO_MODE_ENABLED_IN_PRODUCTION",
      field: "APP_DEMO_MODE",
      message: "生产环境建议将 APP_DEMO_MODE 与 NEXT_PUBLIC_APP_DEMO_MODE 设为 false",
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
  loadEnv({ path: ".env.local" });
  loadEnv({ path: ".env" });

  const report = runProductionPreflight(process.env);

  if (report.errors.length > 0) {
    logger.error("env/check", "环境变量生产预检发现阻断项", {
      isProduction: report.isProduction,
      errorCount: report.errors.length,
      warningCount: report.warnings.length,
      errors: formatIssuesForLog(report.errors),
      warnings: formatIssuesForLog(report.warnings),
    });
    if (report.isProduction) {
      process.exit(1);
    }
    return;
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
  process.argv[1].replace(/\\/g, "/").endsWith("src/server/config/preflight.ts");

if (isDirectExecution) {
  main();
}
