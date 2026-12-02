import { NextRequest, NextResponse } from "next/server";
import type { ZodType } from "zod";
import type { ApiError, ApiSuccess } from "@/lib/types";
import { getAuthCookieName } from "@/server/auth/jwt";
import { extractClientIp } from "@/server/cache/rate-limiter";
import { getServerEnv } from "@/server/config/env";
import { logger } from "@/server/http/logger";
import {
  AccountServiceError,
  formatZodFieldErrors,
} from "@/server/services/account.service";
import {
  AuthServiceError,
  getAuthenticatedUser,
  type AuthenticatedUser,
} from "@/server/services/auth.service";
import { SecurityServiceError } from "@/server/services/security.service";

export const REQUEST_ID_HEADER = "X-Request-Id";
/** 单次 JSON 请求体最大允许字节数（16KB），防范大载荷内存 DoS */
export const DEFAULT_MAX_JSON_BODY_BYTES = 16 * 1024;
/** 慢请求告警阈值（毫秒） */
export const SLOW_REQUEST_THRESHOLD_MS = 500;

const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);
const payloadSizeEncoder = new TextEncoder();

/** API 边界校验异常（JSON 语法错误、Zod 参数校验失败等） */
export class ApiBoundaryError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly fieldErrors?: Record<string, string>
  ) {
    super(message);
    this.name = "ApiBoundaryError";
  }
}

/** 优先透传上游合法 X-Request-Id，否则生成标准 UUID 贯穿链路 */
export function resolveRequestId(request: Request): string {
  const incoming = request.headers.get("x-request-id")?.trim();
  if (incoming && SAFE_REQUEST_ID_PATTERN.test(incoming)) {
    return incoming;
  }
  return crypto.randomUUID();
}

/** 为任意响应统一补齐链路追踪头与禁用缓存头 */
export function attachStandardHeaders<T extends NextResponse>(
  response: T,
  requestId: string
): T {
  if (!response.headers.has(REQUEST_ID_HEADER)) {
    response.headers.set(REQUEST_ID_HEADER, requestId);
  }
  if (!response.headers.has("Cache-Control")) {
    response.headers.set("Cache-Control", "no-store");
  }
  return response;
}

/**
 * API 写接口 CSRF Origin 校验：
 * - 仅针对 POST / PATCH / PUT / DELETE 生效；无 Origin 头（服务端直调 / curl）放行
 * - 携带 Origin 时，必须与当前请求 Host（含 x-forwarded-host）或 ALLOWED_ORIGINS 白名单一致
 */
export function verifyCsrfOrigin(
  request: Request
): { ok: true } | { ok: false; origin: string } {
  const method = request.method.toUpperCase();
  if (!MUTATING_METHODS.has(method)) {
    return { ok: true };
  }

  const originHeader = request.headers.get("origin")?.trim();
  if (!originHeader) {
    return { ok: true };
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
    if (
      parsedOrigin.protocol !== "http:" &&
      parsedOrigin.protocol !== "https:"
    ) {
      return { ok: false, origin: originHeader };
    }
  } catch {
    return { ok: false, origin: originHeader };
  }

  const normalizedOrigin = parsedOrigin.origin.toLowerCase();
  const allowedOrigins = getServerEnv().ALLOWED_ORIGINS;
  if (allowedOrigins.includes(normalizedOrigin)) {
    return { ok: true };
  }

  const allowedHosts = new Set<string>();
  const hostHeader = request.headers.get("host")?.trim().toLowerCase();
  if (hostHeader) {
    allowedHosts.add(hostHeader);
  }

  const forwardedHost = request.headers
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  if (forwardedHost) {
    allowedHosts.add(forwardedHost);
  }

  try {
    const requestUrlHost = new URL(request.url).host.toLowerCase();
    if (requestUrlHost) {
      allowedHosts.add(requestUrlHost);
    }
  } catch {
    // 忽略非绝对 URL 场景
  }

  if (allowedHosts.has(parsedOrigin.host.toLowerCase())) {
    return { ok: true };
  }

  return { ok: false, origin: originHeader };
}

/** 安全解析 JSON 请求体（内置 16KB 载荷防 DoS 守卫，支持可选 Zod Schema 同步校验） */
export async function parseJsonBody<T = unknown>(
  request: Request,
  schema?: ZodType<T>,
  invalidFallbackMessage = "提交的数据格式有误",
  maxBytes = DEFAULT_MAX_JSON_BODY_BYTES
): Promise<T> {
  const contentLengthHeader = request.headers.get("content-length")?.trim();
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new ApiBoundaryError(
        413,
        "PAYLOAD_TOO_LARGE",
        "请求体过大，已超出单次接口大小限制"
      );
    }
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    throw new ApiBoundaryError(
      400,
      "INVALID_JSON",
      "请求体格式无效，请发送合法的 JSON 数据"
    );
  }

  const actualBytes = payloadSizeEncoder.encode(rawText).byteLength;
  if (actualBytes > maxBytes) {
    throw new ApiBoundaryError(
      413,
      "PAYLOAD_TOO_LARGE",
      "请求体过大，已超出单次接口大小限制"
    );
  }

  let rawBody: unknown;
  try {
    rawBody = JSON.parse(rawText);
  } catch {
    throw new ApiBoundaryError(
      400,
      "INVALID_JSON",
      "请求体格式无效，请发送合法的 JSON 数据"
    );
  }

  if (!schema) {
    return rawBody as T;
  }

  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    const fieldErrors = formatZodFieldErrors(parsed.error);
    const firstMessage =
      parsed.error.issues[0]?.message ?? invalidFallbackMessage;
    throw new ApiBoundaryError(
      400,
      "VALIDATION_ERROR",
      firstMessage,
      fieldErrors
    );
  }

  return parsed.data;
}

/** 构建统一成功响应（自动附带 X-Request-Id 与 Cache-Control: no-store） */
export function apiSuccess<T>(
  data: T,
  options?: {
    status?: number;
    requestId?: string;
    headers?: HeadersInit;
  }
): NextResponse<ApiSuccess<T>> {
  const response = NextResponse.json<ApiSuccess<T>>(
    { ok: true, data },
    {
      status: options?.status ?? 200,
      headers: options?.headers,
    }
  );
  return attachStandardHeaders(
    response,
    options?.requestId ?? crypto.randomUUID()
  );
}

/** 构建统一错误响应（自动附带 X-Request-Id、Cache-Control: no-store 与可选 Retry-After） */
export function apiError(params: {
  status: number;
  code: string;
  message: string;
  fieldErrors?: Record<string, string>;
  requestId?: string;
  retryAfterSeconds?: number;
  headers?: HeadersInit;
}): NextResponse<ApiError> {
  const headers = new Headers(params.headers);
  if (params.retryAfterSeconds && params.retryAfterSeconds > 0) {
    headers.set("Retry-After", String(params.retryAfterSeconds));
  }

  const response = NextResponse.json<ApiError>(
    {
      ok: false,
      error: {
        code: params.code,
        message: params.message,
        ...(params.fieldErrors ? { fieldErrors: params.fieldErrors } : {}),
      },
    },
    {
      status: params.status,
      headers,
    }
  );

  return attachStandardHeaders(
    response,
    params.requestId ?? crypto.randomUUID()
  );
}

/** 统一领域异常与未捕获异常映射器（5xx 自动输出脱敏结构化错误日志） */
export function handleApiError(
  error: unknown,
  ctx: {
    scope: string;
    requestId: string;
    fallbackMessage?: string;
  }
): NextResponse<ApiError> {
  if (error instanceof ApiBoundaryError) {
    return apiError({
      status: error.status,
      code: error.code,
      message: error.message,
      fieldErrors: error.fieldErrors,
      requestId: ctx.requestId,
    });
  }

  if (error instanceof AuthServiceError) {
    return apiError({
      status: error.status,
      code: error.code,
      message: error.message,
      fieldErrors: error.fieldErrors,
      retryAfterSeconds: error.retryAfterSeconds,
      requestId: ctx.requestId,
    });
  }

  if (error instanceof AccountServiceError) {
    return apiError({
      status: error.status,
      code: error.code,
      message: error.message,
      fieldErrors: error.fieldErrors,
      retryAfterSeconds: error.retryAfterSeconds,
      requestId: ctx.requestId,
    });
  }

  if (error instanceof SecurityServiceError) {
    return apiError({
      status: error.status,
      code: error.code,
      message: error.message,
      fieldErrors: error.fieldErrors,
      requestId: ctx.requestId,
    });
  }

  logger.error(
    ctx.scope,
    "接口处理发生未捕获异常",
    { error },
    ctx.requestId
  );

  return apiError({
    status: 500,
    code: "INTERNAL_ERROR",
    message: ctx.fallbackMessage ?? "服务暂时不可用，请稍后重试",
    requestId: ctx.requestId,
  });
}

export interface ApiHandlerContext {
  request: NextRequest;
  requestId: string;
  ip: string;
  userAgent: string | null;
}

export interface AuthenticatedApiHandlerContext extends ApiHandlerContext {
  user: AuthenticatedUser;
}

/** 公开 API 路由统一包装器（Request-Id + CSRF Origin 校验 + 慢请求告警 + 统一异常处理） */
export function createPublicApiHandler<TExtra = unknown>(
  scope: string,
  handler: (
    ctx: ApiHandlerContext,
    routeContext: TExtra
  ) => Promise<NextResponse>,
  options?: { fallbackMessage?: string }
): (request: NextRequest, routeContext: TExtra) => Promise<NextResponse> {
  return async (request: NextRequest, routeContext: TExtra) => {
    const startTime = performance.now();
    const requestId = resolveRequestId(request);
    let response: NextResponse;

    const csrfCheck = verifyCsrfOrigin(request);
    if (!csrfCheck.ok) {
      logger.warn(
        scope,
        "跨站请求来源被 CSRF 守卫拦截",
        { origin: csrfCheck.origin, method: request.method },
        requestId
      );
      response = apiError({
        status: 403,
        code: "CSRF_FORBIDDEN",
        message: "请求来源校验未通过",
        requestId,
      });
    } else {
      try {
        const rawResponse = await handler(
          {
            request,
            requestId,
            ip: extractClientIp(request),
            userAgent: request.headers.get("user-agent"),
          },
          routeContext
        );
        response = attachStandardHeaders(rawResponse, requestId);
      } catch (error) {
        response = handleApiError(error, {
          scope,
          requestId,
          fallbackMessage: options?.fallbackMessage,
        });
      }
    }

    const durationMs = Number((performance.now() - startTime).toFixed(1));
    if (durationMs >= SLOW_REQUEST_THRESHOLD_MS) {
      logger.warn(
        scope,
        "检测到慢接口响应",
        {
          durationMs,
          method: request.method,
          pathname: request.nextUrl?.pathname ?? "",
          status: response.status,
        },
        requestId
      );
    }

    return response;
  };
}

/** 需登录鉴权的 API 路由统一包装器（Request-Id + CSRF Origin 校验 + 401 会话鉴权 + 统一异常处理） */
export function createAuthApiHandler<TExtra = unknown>(
  scope: string,
  handler: (
    ctx: AuthenticatedApiHandlerContext,
    routeContext: TExtra
  ) => Promise<NextResponse>,
  options?: { fallbackMessage?: string }
): (request: NextRequest, routeContext: TExtra) => Promise<NextResponse> {
  return createPublicApiHandler<TExtra>(
    scope,
    async (ctx, routeContext) => {
      const token = ctx.request.cookies.get(getAuthCookieName())?.value;
      const user = await getAuthenticatedUser(token);
      if (!user) {
        return apiError({
          status: 401,
          code: "UNAUTHORIZED",
          message: "登录状态已失效，请重新登录",
          requestId: ctx.requestId,
        });
      }
      return handler({ ...ctx, user }, routeContext);
    },
    options
  );
}
