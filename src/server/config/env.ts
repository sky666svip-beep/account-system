import { z } from "zod";

const COOKIE_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const CACHE_PREFIX_PATTERN = /^[A-Za-z0-9_.-]{1,48}$/;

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

function parseAllowedOrigins(rawValue: string | undefined): readonly string[] {
  if (!rawValue || rawValue.trim() === "") {
    return [];
  }
  const origins: string[] = [];
  for (const part of rawValue.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        origins.push(parsed.origin.toLowerCase());
      }
    } catch {
      // 忽略格式非法的来源项，避免单个脏配置阻断启动
    }
  }
  return origins;
}

const serverEnvSchema = z.object({
  SESSION_COOKIE_NAME: z
    .string()
    .trim()
    .regex(COOKIE_NAME_PATTERN, "SESSION_COOKIE_NAME 格式无效")
    .default("portal_session"),
  CACHE_KEY_PREFIX: z
    .string()
    .trim()
    .transform((value) => value.replace(/^:+|:+$/g, ""))
    .pipe(
      z
        .string()
        .regex(CACHE_PREFIX_PATTERN, "CACHE_KEY_PREFIX 格式无效")
        .default("acct")
    ),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
  DB_PREPARE: z.boolean().default(true),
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
});

export type ServerEnv = Readonly<z.infer<typeof serverEnvSchema>>;

interface EnvCacheState {
  fingerprint: string;
  value: ServerEnv;
}

let cachedEnv: EnvCacheState | null = null;

function computeEnvFingerprint(): string {
  return [
    process.env.SESSION_COOKIE_NAME ?? "",
    process.env.CACHE_KEY_PREFIX ?? "",
    process.env.DB_POOL_MAX ?? "",
    process.env.DB_PREPARE ?? "",
    process.env.TRUST_PROXY ?? "",
    process.env.ALLOWED_ORIGINS ?? "",
    process.env.ARGON2_MAX_CONCURRENCY ?? "",
    process.env.SESSION_RETENTION_DAYS ?? "",
    process.env.AUDIT_LOG_RETENTION_DAYS ?? "",
  ].join("|");
}

function emptyToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * 读取并校验集中式服务端运行时配置
 * 基于环境变量指纹缓存：生产期零重复解析开销，单测动态改写 process.env 时自动刷新
 */
export function getServerEnv(): ServerEnv {
  const fingerprint = computeEnvFingerprint();
  if (cachedEnv && cachedEnv.fingerprint === fingerprint) {
    return cachedEnv.value;
  }

  const parsed = serverEnvSchema.parse({
    SESSION_COOKIE_NAME: emptyToUndefined(process.env.SESSION_COOKIE_NAME),
    CACHE_KEY_PREFIX:
      emptyToUndefined(process.env.CACHE_KEY_PREFIX)?.replace(/^:+|:+$/g, "") ||
      "acct",
    DB_POOL_MAX: emptyToUndefined(process.env.DB_POOL_MAX),
    DB_PREPARE: parseBooleanEnv(process.env.DB_PREPARE, true),
    TRUST_PROXY: parseBooleanEnv(process.env.TRUST_PROXY, false),
    ALLOWED_ORIGINS: [...parseAllowedOrigins(process.env.ALLOWED_ORIGINS)],
    ARGON2_MAX_CONCURRENCY: emptyToUndefined(
      process.env.ARGON2_MAX_CONCURRENCY
    ),
    SESSION_RETENTION_DAYS: emptyToUndefined(
      process.env.SESSION_RETENTION_DAYS
    ),
    AUDIT_LOG_RETENTION_DAYS: emptyToUndefined(
      process.env.AUDIT_LOG_RETENTION_DAYS
    ),
  });

  const frozen = Object.freeze(parsed);
  cachedEnv = { fingerprint, value: frozen };
  return frozen;
}

/** 手动清空配置缓存（供单元测试按需调用） */
export function resetServerEnvCache(): void {
  cachedEnv = null;
}
