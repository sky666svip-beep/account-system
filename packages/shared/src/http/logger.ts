export type LogLevel = "info" | "warn" | "error";

export const REDACTED_PLACEHOLDER = "[REDACTED]";

const EXACT_SENSITIVE_KEYS = new Set([
  "password",
  "passwordhash",
  "password_hash",
  "currentpassword",
  "newpassword",
  "confirmpassword",
  "temporarypassword",
  "temporary_password",
  "initialpassword",
  "initial_password",
  "code",
  "otp",
  "token",
  "admintoken",
  "admin_token",
  "adminsession",
  "admin_session",
  "cookie",
  "set-cookie",
  "authorization",
  "secret",
  "smtppass",
  "smtp_pass",
  "pass",
  "apikey",
  "api_key",
]);

const SENSITIVE_SUBSTRINGS = [
  "password",
  "secret",
  "token",
  "cookie",
  "authorization",
  "smtppass",
  "smtp_pass",
  "adminsession",
];

function isSensitiveKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  if (EXACT_SENSITIVE_KEYS.has(normalized)) {
    return true;
  }
  const compact = normalized.replace(/[-_]/g, "");
  if (EXACT_SENSITIVE_KEYS.has(compact)) {
    return true;
  }
  return SENSITIVE_SUBSTRINGS.some(
    (part) => normalized.includes(part) || compact.includes(part)
  );
}

/**
 * 递归脱敏敏感字段（password/passwordHash/code/token/adminToken/adminSession/temporaryPassword/initialPassword/cookie/authorization/secret/smtpPass/pass 等）
 * 支持嵌套对象、数组、Error 实例及循环引用防护
 */
export function redactSensitiveData(
  value: unknown,
  seen: WeakSet<object> = new WeakSet()
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value !== "object") {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value instanceof Error) {
    const base: Record<string, unknown> = {
      name: value.name,
      message: value.message,
    };
    const errWithCode = value as Error & { code?: unknown };
    if (
      typeof errWithCode.code === "string" ||
      typeof errWithCode.code === "number"
    ) {
      base.code = errWithCode.code;
    }
    return base;
  }

  if (seen.has(value)) {
    return "[Circular]";
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, seen));
  }

  const output: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(
    value as Record<string, unknown>
  )) {
    if (isSensitiveKey(key)) {
      output[key] = REDACTED_PLACEHOLDER;
    } else {
      output[key] = redactSensitiveData(entryValue, seen);
    }
  }
  return output;
}

export interface LogEntryInput {
  level: LogLevel;
  scope: string;
  message: string;
  requestId?: string;
  meta?: Record<string, unknown>;
}

/** 输出单行结构化脱敏 JSON 日志 */
export function logStructured(entry: LogEntryInput): void {
  const payload = {
    timestamp: new Date().toISOString(),
    level: entry.level,
    scope: entry.scope,
    ...(entry.requestId ? { requestId: entry.requestId } : {}),
    message: entry.message,
    ...(entry.meta ? { meta: redactSensitiveData(entry.meta) } : {}),
  };

  const line = JSON.stringify(payload);
  if (entry.level === "error") {
    console.error(line);
  } else if (entry.level === "warn") {
    console.warn(line);
  } else {
    console.info(line);
  }
}

export const logger = {
  info(
    scope: string,
    message: string,
    meta?: Record<string, unknown>,
    requestId?: string
  ): void {
    logStructured({ level: "info", scope, message, meta, requestId });
  },
  warn(
    scope: string,
    message: string,
    meta?: Record<string, unknown>,
    requestId?: string
  ): void {
    logStructured({ level: "warn", scope, message, meta, requestId });
  },
  error(
    scope: string,
    message: string,
    meta?: Record<string, unknown>,
    requestId?: string
  ): void {
    logStructured({ level: "error", scope, message, meta, requestId });
  },
};
