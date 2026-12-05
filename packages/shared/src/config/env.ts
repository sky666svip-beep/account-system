import { z } from "zod";

const COOKIE_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const CACHE_PREFIX_PATTERN = /^[A-Za-z0-9_.-]{1,48}$/;
const EXPIRES_IN_PATTERN = /^\d+[smhd]?$/i;

function parseBooleanEnv(
  rawValue: string | undefined,
  defaultValue: boolean
): boolean {
  if (rawValue === undefined || rawValue.trim() === "") {
    return defaultValue;
  }
  const normalized = rawValue.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  return defaultValue;
}

/** 解析并去重 ALLOWED_ORIGINS，同时收集非法条目供 preflight 输出告警 */
export function inspectAllowedOrigins(rawValue: string | undefined): {
  valid: readonly string[];
  invalid: readonly string[];
} {
  if (!rawValue || rawValue.trim() === "") {
    return { valid: [], invalid: [] };
  }
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];

  for (const part of rawValue.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        const normalized = parsed.origin.toLowerCase();
        if (!seen.has(normalized)) {
          seen.add(normalized);
          valid.push(normalized);
        }
      } else {
        invalid.push(trimmed);
      }
    } catch {
      invalid.push(trimmed);
    }
  }
  return { valid, invalid };
}

function parseAllowedOrigins(rawValue: string | undefined): readonly string[] {
  return inspectAllowedOrigins(rawValue).valid;
}

const serverEnvSchema = z.object({
  APP_BASE_URL: z
    .string()
    .trim()
    .refine((raw) => {
      try {
        const parsed = new URL(raw);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
      } catch {
        return false;
      }
    }, "APP_BASE_URL 必须为合法的 http:// 或 https:// 地址")
    .transform((raw) => raw.replace(/\/+$/, ""))
    .optional(),
  SESSION_COOKIE_NAME: z
    .string()
    .trim()
    .regex(COOKIE_NAME_PATTERN, "SESSION_COOKIE_NAME 格式无效")
    .default("portal_session"),
  ADMIN_SESSION_COOKIE_NAME: z
    .string()
    .trim()
    .regex(COOKIE_NAME_PATTERN, "ADMIN_SESSION_COOKIE_NAME 格式无效")
    .default("admin_session"),
  JWT_EXPIRES_IN: z
    .string()
    .trim()
    .regex(EXPIRES_IN_PATTERN, "JWT_EXPIRES_IN 格式无效")
    .default("24h"),
  ADMIN_JWT_EXPIRES_IN: z
    .string()
    .trim()
    .regex(EXPIRES_IN_PATTERN, "ADMIN_JWT_EXPIRES_IN 格式无效")
    .default("12h"),
  JWT_SIGNING_ALG: z
    .enum(["HS256", "EdDSA", "RS256"], {
      error: "JWT_SIGNING_ALG 仅支持 HS256、EdDSA 或 RS256",
    })
    .optional(),
  JWT_ISSUER: z.string().trim().min(1).optional(),
  CACHE_KEY_PREFIX: z
    .string()
    .trim()
    .transform((value) => value.replace(/^:+|:+$/g, ""))
    .pipe(z.string().regex(CACHE_PREFIX_PATTERN, "CACHE_KEY_PREFIX 格式无效"))
    .default("acct"),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
  DB_PREPARE: z.boolean().default(true),
  DB_STATEMENT_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(0)
    .max(300_000)
    .default(15_000),
  TRUST_PROXY: z.boolean().default(false),
  ALLOWED_ORIGINS: z.array(z.string()).default([]),
  ARGON2_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(16),
  SESSION_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  AUDIT_LOG_RETENTION_DAYS: z.coerce
    .number()
    .int()
    .min(1)
    .max(3650)
    .default(180),
  ADMIN_AUDIT_LOG_RETENTION_DAYS: z.coerce
    .number()
    .int()
    .min(1)
    .max(3650)
    .default(365),
  WEBHOOK_ALLOW_PRIVATE_URLS: z.boolean().default(false),
  WEBHOOK_DELIVERY_RETENTION_DAYS: z.coerce
    .number()
    .int()
    .min(1)
    .max(3650)
    .default(30),
  METRICS_BEARER_TOKEN: z.string().trim().min(1).optional(),
  METRICS_BEARER_TOKEN_PREVIOUS: z.string().trim().min(1).optional(),
});

export type ServerEnv = Readonly<z.infer<typeof serverEnvSchema>>;

interface EnvCacheState {
  fingerprint: string;
  value: ServerEnv;
}

let cachedEnv: EnvCacheState | null = null;

function computeEnvFingerprint(envSource: NodeJS.ProcessEnv): string {
  return [
    envSource.APP_BASE_URL ?? "",
    envSource.SESSION_COOKIE_NAME ?? "",
    envSource.ADMIN_SESSION_COOKIE_NAME ?? "",
    envSource.JWT_EXPIRES_IN ?? "",
    envSource.ADMIN_JWT_EXPIRES_IN ?? "",
    envSource.JWT_SIGNING_ALG ?? "",
    envSource.JWT_ISSUER ?? "",
    envSource.CACHE_KEY_PREFIX ?? "",
    envSource.DB_POOL_MAX ?? "",
    envSource.DB_PREPARE ?? "",
    envSource.DB_STATEMENT_TIMEOUT_MS ?? "",
    envSource.TRUST_PROXY ?? "",
    envSource.ALLOWED_ORIGINS ?? "",
    envSource.ARGON2_MAX_CONCURRENCY ?? "",
    envSource.SESSION_RETENTION_DAYS ?? "",
    envSource.AUDIT_LOG_RETENTION_DAYS ?? "",
    envSource.ADMIN_AUDIT_LOG_RETENTION_DAYS ?? "",
    envSource.WEBHOOK_ALLOW_PRIVATE_URLS ?? "",
    envSource.WEBHOOK_DELIVERY_RETENTION_DAYS ?? "",
    envSource.METRICS_BEARER_TOKEN ?? "",
    envSource.METRICS_BEARER_TOKEN_PREVIOUS ?? "",
  ].join("|");
}

function emptyToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function buildServerEnvInput(envSource: NodeJS.ProcessEnv) {
  return {
    APP_BASE_URL: emptyToUndefined(envSource.APP_BASE_URL),
    SESSION_COOKIE_NAME: emptyToUndefined(envSource.SESSION_COOKIE_NAME),
    ADMIN_SESSION_COOKIE_NAME: emptyToUndefined(
      envSource.ADMIN_SESSION_COOKIE_NAME
    ),
    JWT_EXPIRES_IN: emptyToUndefined(envSource.JWT_EXPIRES_IN),
    ADMIN_JWT_EXPIRES_IN: emptyToUndefined(envSource.ADMIN_JWT_EXPIRES_IN),
    JWT_SIGNING_ALG: emptyToUndefined(envSource.JWT_SIGNING_ALG),
    JWT_ISSUER: emptyToUndefined(envSource.JWT_ISSUER),
    CACHE_KEY_PREFIX:
      emptyToUndefined(envSource.CACHE_KEY_PREFIX)?.replace(/^:+|:+$/g, "") ||
      "acct",
    DB_POOL_MAX: emptyToUndefined(envSource.DB_POOL_MAX),
    DB_PREPARE: parseBooleanEnv(envSource.DB_PREPARE, true),
    DB_STATEMENT_TIMEOUT_MS: emptyToUndefined(
      envSource.DB_STATEMENT_TIMEOUT_MS
    ),
    TRUST_PROXY: parseBooleanEnv(envSource.TRUST_PROXY, false),
    ALLOWED_ORIGINS: [...parseAllowedOrigins(envSource.ALLOWED_ORIGINS)],
    ARGON2_MAX_CONCURRENCY: emptyToUndefined(envSource.ARGON2_MAX_CONCURRENCY),
    SESSION_RETENTION_DAYS: emptyToUndefined(envSource.SESSION_RETENTION_DAYS),
    AUDIT_LOG_RETENTION_DAYS: emptyToUndefined(
      envSource.AUDIT_LOG_RETENTION_DAYS
    ),
    ADMIN_AUDIT_LOG_RETENTION_DAYS: emptyToUndefined(
      envSource.ADMIN_AUDIT_LOG_RETENTION_DAYS
    ),
    WEBHOOK_ALLOW_PRIVATE_URLS: parseBooleanEnv(
      envSource.WEBHOOK_ALLOW_PRIVATE_URLS,
      false
    ),
    WEBHOOK_DELIVERY_RETENTION_DAYS: emptyToUndefined(
      envSource.WEBHOOK_DELIVERY_RETENTION_DAYS
    ),
    METRICS_BEARER_TOKEN: emptyToUndefined(envSource.METRICS_BEARER_TOKEN),
    METRICS_BEARER_TOKEN_PREVIOUS: emptyToUndefined(
      envSource.METRICS_BEARER_TOKEN_PREVIOUS
    ),
  };
}

/** 安全校验任意环境变量集合的运行时配置格式（供 preflight 与单测复用） */
export function safeParseServerEnv(envSource: NodeJS.ProcessEnv = process.env) {
  return serverEnvSchema.safeParse(buildServerEnvInput(envSource));
}

/**
 * 读取并校验集中式服务端运行时配置
 * 基于环境变量指纹缓存：生产期零重复解析开销，单测动态改写 process.env 时自动刷新
 */
export function getServerEnv(): ServerEnv {
  const fingerprint = computeEnvFingerprint(process.env);
  if (cachedEnv && cachedEnv.fingerprint === fingerprint) {
    return cachedEnv.value;
  }

  const parsed = serverEnvSchema.parse(buildServerEnvInput(process.env));

  const frozen = Object.freeze(parsed);
  cachedEnv = { fingerprint, value: frozen };
  return frozen;
}

/** 手动清空配置缓存（供单元测试按需调用） */
export function resetServerEnvCache(): void {
  cachedEnv = null;
}
