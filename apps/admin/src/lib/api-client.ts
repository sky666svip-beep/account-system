import type { ApiResponse } from "@account-system/shared/types";
import { sanitizeRedirectPath } from "@account-system/shared/validations";
import { ADMIN_DISALLOWED_REDIRECT_PREFIXES } from "./config/admin";

/** 后台清理结果前端安全契约（与 @account-system/shared/db/cleanup 对齐，避免引入 Node 模块） */
export interface AdminCleanupResult {
  mode: "postgres" | "pglite";
  deletedSessions: number;
  deletedAuditLogs: number;
  deletedAdminSessions: number;
  deletedAdminAuditLogs: number;
  sessionBatches: number;
  auditLogBatches: number;
  adminSessionBatches: number;
  adminAuditLogBatches: number;
  sessionCutoff: string;
  auditCutoff: string;
  adminAuditCutoff: string;
  /** 是否触及单次清理最大批次数上限而提前截断 */
  truncated?: boolean;
}

/** 统一前端 API 异常对象 */
export class AdminApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fieldErrors?: Record<string, string>;

  constructor(
    status: number,
    code: string,
    message: string,
    fieldErrors?: Record<string, string>
  ) {
    super(message);
    this.name = "AdminApiError";
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

/** 判断异常是否为 AbortController 主动取消导致的 AbortError */
export function isAbortError(error: unknown): boolean {
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    return error.name === "AbortError";
  }
  return error instanceof Error && error.name === "AbortError";
}

type UnauthorizedHandler = (loginHref: string) => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;

/** 注册全局 401 未认证回跳处理器（通常由 ConsoleShell 注入） */
export function registerUnauthorizedHandler(
  handler: UnauthorizedHandler | null
): void {
  unauthorizedHandler = handler;
}

/** 生成经 sanitizeRedirectPath 净化的登录回跳路径 */
export function buildAdminLoginHref(rawPath?: string): string {
  const source =
    rawPath ??
    (typeof window !== "undefined"
      ? `${window.location.pathname}${window.location.search}`
      : "/overview");
  const safeNext = sanitizeRedirectPath(
    source,
    "/overview",
    ADMIN_DISALLOWED_REDIRECT_PREFIXES
  );
  return safeNext === "/overview"
    ? "/login"
    : `/login?next=${encodeURIComponent(safeNext)}`;
}

/** 拼装过滤掉空值与 undefined 的查询字符串 */
export function buildQueryString(
  params: Record<string, string | number | boolean | undefined | null>
): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    sp.set(key, String(value));
  }
  const serialized = sp.toString();
  return serialized ? `?${serialized}` : "";
}

export interface AdminRequestOptions extends Omit<RequestInit, "body"> {
  body?: unknown;
  /** 登录页等公开场景跳过 401 自动跳转 */
  skipAuthRedirect?: boolean;
}

/**
 * 统一后台 API 客户端：
 * - 自动携带同源 Cookie 与禁止缓存
 * - 原样透传 AbortError（绝不吞为 NETWORK_ERROR）
 * - 遇到 401 自动携带经净化的 ?next=... 跳转 /login
 * - 统一解包 ApiResponse<T> 并抛出结构化 AdminApiError
 */
export async function adminFetch<T>(
  url: string,
  options: AdminRequestOptions = {}
): Promise<T> {
  const { body, headers, skipAuthRedirect = false, ...rest } = options;
  const resolvedHeaders = new Headers(headers);
  let serializedBody: string | undefined;

  if (body !== undefined) {
    if (!resolvedHeaders.has("Content-Type")) {
      resolvedHeaders.set("Content-Type", "application/json");
    }
    serializedBody = JSON.stringify(body);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...rest,
      headers: resolvedHeaders,
      body: serializedBody,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch (err) {
    if (isAbortError(err)) {
      throw err;
    }
    throw new AdminApiError(0, "NETWORK_ERROR", "网络连接异常");
  }

  let payload: ApiResponse<T> | null = null;
  try {
    payload = (await response.json()) as ApiResponse<T>;
  } catch (err) {
    if (isAbortError(err)) {
      throw err;
    }
    payload = null;
  }

  if (response.status === 401 && !skipAuthRedirect) {
    const loginHref = buildAdminLoginHref();
    if (unauthorizedHandler) {
      unauthorizedHandler(loginHref);
    } else if (typeof window !== "undefined") {
      window.location.assign(loginHref);
    }
    const errCode = payload && !payload.ok ? payload.error.code : "UNAUTHORIZED";
    const errMessage =
      payload && !payload.ok ? payload.error.message : "会话已过期";
    throw new AdminApiError(401, errCode, errMessage);
  }

  if (!response.ok || !payload || !payload.ok) {
    if (payload && !payload.ok) {
      throw new AdminApiError(
        response.status,
        payload.error.code,
        payload.error.message,
        payload.error.fieldErrors
      );
    }
    const fallbackCode =
      response.status === 413
        ? "PAYLOAD_TOO_LARGE"
        : response.status === 429
          ? "RATE_LIMITED"
          : response.status === 403
            ? "FORBIDDEN"
            : response.status === 404
              ? "NOT_FOUND"
              : response.status === 401
                ? "UNAUTHORIZED"
                : "INTERNAL_ERROR";
    throw new AdminApiError(response.status, fallbackCode, "");
  }

  return payload.data;
}
