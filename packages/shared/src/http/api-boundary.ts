import { NextRequest, NextResponse } from "next/server";
import type { ZodType, ZodTypeDef } from "zod";
import { extractClientIp } from "../cache/rate-limiter";
import { getServerEnv } from "../config/env";
import { recordHttpRequestMetric } from "../observability/metrics";
import type { ApiError, ApiSuccess } from "../types";
import { formatZodFieldErrors } from "../utils";
import { uuidParamSchema } from "../validations/admin";
import { ApiBoundaryError, DomainServiceError } from "./errors";
import { logger } from "./logger";

export { ApiBoundaryError, DomainServiceError };

export const REQUEST_ID_HEADER = "X-Request-Id";
/** 单次 JSON 请求体最大允许字节数（16KB），防范大载荷内存 DoS */
export const DEFAULT_MAX_JSON_BODY_BYTES = 16 * 1024;
/** 慢请求告警阈值（毫秒） */
export const SLOW_REQUEST_THRESHOLD_MS = 500;

const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
const STRICT_CONTENT_LENGTH_PATTERN = /^\d+$/;
const INVALID_HOST_CHAR_PATTERN = /[\s/@\\]/;
const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);
const payloadSizeEncoder = new TextEncoder();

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

/** 从 NextRequest 或标准 Request 中读取指定名称的 Cookie 值（供双端 SDK 复用） */
export function readCookieFromRequest(
  request: NextRequest | Request,
  cookieName: string
): string | undefined {
  if ("cookies" in request && typeof request.cookies?.get === "function") {
    return request.cookies.get(cookieName)?.value;
  }

  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) {
    return undefined;
  }

  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    if (part.slice(0, eqIndex).trim() === cookieName) {
      const value = part.slice(eqIndex + 1).trim();
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return undefined;
}

function resolveExpectedRequestOrigin(
  request: Request,
  trustProxy: boolean
): string | null {
  let requestUrl: URL | null = null;
  try {
    requestUrl = new URL(request.url);
  } catch {
    requestUrl = null;
  }

  let proto: string | null = null;
  if (trustProxy) {
    const forwardedProto = request.headers
      .get("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    if (forwardedProto === "http" || forwardedProto === "https") {
      proto = `${forwardedProto}:`;
    }
  }
  if (!proto && requestUrl) {
    if (requestUrl.protocol === "http:" || requestUrl.protocol === "https:") {
      proto = requestUrl.protocol;
    }
  }
  if (!proto) {
    return null;
  }

  let host: string | null = null;
  if (trustProxy) {
    const forwardedHost = request.headers
      .get("x-forwarded-host")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    if (forwardedHost) {
      host = forwardedHost;
    }
  }
  if (!host) {
    const hostHeader = request.headers.get("host")?.trim().toLowerCase();
    if (hostHeader) {
      host = hostHeader;
    }
  }
  if (!host && requestUrl?.host) {
    host = requestUrl.host.toLowerCase();
  }
  if (!host || INVALID_HOST_CHAR_PATTERN.test(host)) {
    return null;
  }

  try {
    const expected = new URL(`${proto}//${host}`);
    if (
      expected.username !== "" ||
      expected.password !== "" ||
      expected.pathname !== "/"
    ) {
      return null;
    }
    return expected.origin.toLowerCase();
  } catch {
    return null;
  }
}

function isOriginAllowedForRequest(
  request: Request,
  normalizedOrigin: string
): boolean {
  const serverEnv = getServerEnv();
  if (serverEnv.ALLOWED_ORIGINS.includes(normalizedOrigin)) {
    return true;
  }

  const expectedOrigin = resolveExpectedRequestOrigin(
    request,
    serverEnv.TRUST_PROXY
  );
  return Boolean(expectedOrigin && normalizedOrigin === expectedOrigin);
}

/**
 * API 写接口 CSRF Origin 全方案校验：
 * - 仅针对 POST / PATCH / PUT / DELETE 生效；
 * - 无 Origin 头时核查 Sec-Fetch-Site（cross-site 拒绝）及 Referer 来源兜底（若存在则须命中白名单或预期同源）；
 * - 携带 Origin 时必须命中 ALLOWED_ORIGINS 白名单，或与规范化预期 Origin（完整 scheme + host + port，自动归一化 :80/:443）精确一致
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
    const secFetchSite = request.headers
      .get("sec-fetch-site")
      ?.trim()
      .toLowerCase();
    if (secFetchSite === "cross-site") {
      return { ok: false, origin: "sec-fetch-site:cross-site" };
    }

    const refererHeader = request.headers.get("referer")?.trim();
    if (refererHeader) {
      let parsedReferer: URL;
      try {
        parsedReferer = new URL(refererHeader);
        if (
          parsedReferer.protocol !== "http:" &&
          parsedReferer.protocol !== "https:"
        ) {
          return { ok: false, origin: `referer:${refererHeader}` };
        }
      } catch {
        return { ok: false, origin: `referer:${refererHeader}` };
      }

      const normalizedRefererOrigin = parsedReferer.origin.toLowerCase();
      if (isOriginAllowedForRequest(request, normalizedRefererOrigin)) {
        return { ok: true };
      }
      return { ok: false, origin: `referer:${normalizedRefererOrigin}` };
    }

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
  if (isOriginAllowedForRequest(request, normalizedOrigin)) {
    return { ok: true };
  }

  return { ok: false, origin: originHeader };
}

export interface ParseJsonBodyOptions {
  /** Zod 校验失败时的兜底提示文案 */
  invalidFallbackMessage?: string;
  /** 单次请求体最大字节上限（默认 16KB） */
  maxBytes?: number;
  /** 是否允许空请求体（空体时按空对象 {} 解析并进入可选 schema 校验） */
  allowEmpty?: boolean;
}

async function readRequestTextWithLimit(
  request: Request,
  maxBytes: number
): Promise<string> {
  const contentLengthHeader = request.headers.get("content-length")?.trim();
  if (contentLengthHeader) {
    if (!STRICT_CONTENT_LENGTH_PATTERN.test(contentLengthHeader)) {
      throw new ApiBoundaryError(
        400,
        "INVALID_JSON",
        "请求头 Content-Length 格式无效"
      );
    }
    const declaredLength = Number(contentLengthHeader);
    if (declaredLength > maxBytes) {
      throw new ApiBoundaryError(
        413,
        "PAYLOAD_TOO_LARGE",
        "请求体过大，已超出单次接口大小限制"
      );
    }
  }

  // 优先按字节流读取，分块传输超限或编码畸形时立即取消底层流，防止大载荷进入内存与资源泄漏
  if (request.body && typeof request.body.getReader === "function") {
    const reader = request.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const chunks: string[] = [];
    let totalBytes = 0;
    let streamFinished = false;
    let streamCancelled = false;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          streamFinished = true;
          break;
        }
        if (value !== undefined) {
          if (!(value instanceof Uint8Array)) {
            streamCancelled = true;
            await reader.cancel().catch(() => {});
            throw new ApiBoundaryError(
              400,
              "INVALID_JSON",
              "请求体格式无效，请发送合法的 JSON 数据"
            );
          }
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            streamCancelled = true;
            await reader.cancel().catch(() => {});
            throw new ApiBoundaryError(
              413,
              "PAYLOAD_TOO_LARGE",
              "请求体过大，已超出单次接口大小限制"
            );
          }
          chunks.push(decoder.decode(value, { stream: true }));
        }
      }
      chunks.push(decoder.decode());
      return chunks.join("");
    } catch (error) {
      if (!streamFinished && !streamCancelled) {
        await reader.cancel().catch(() => {});
      }
      if (error instanceof ApiBoundaryError) {
        throw error;
      }
      throw new ApiBoundaryError(
        400,
        "INVALID_JSON",
        "请求体格式无效，请发送合法的 JSON 数据"
      );
    } finally {
      reader.releaseLock();
    }
  }

  if (request.body === null) {
    return "";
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

  return rawText;
}

/**
 * 安全解析 JSON 请求体：
 * - 内置流式字节上限守卫（默认 16KB，超限提前中止流并抛出 413 PAYLOAD_TOO_LARGE）
 * - 支持含 .default() / z.preprocess() 的 Zod 三参泛型 Schema 精确推导输出类型
 * - 支持通过 options.allowEmpty 允许空体按 `{}` 解析
 */
export async function parseJsonBody<
  TOutput = unknown,
  TDef extends ZodTypeDef = ZodTypeDef,
  TInput = unknown,
>(
  request: Request,
  schema?: ZodType<TOutput, TDef, TInput>,
  messageOrOptions?: string | ParseJsonBodyOptions,
  maxBytesArg?: number
): Promise<TOutput> {
  const options: ParseJsonBodyOptions =
    typeof messageOrOptions === "string"
      ? {
          invalidFallbackMessage: messageOrOptions,
          maxBytes: maxBytesArg,
        }
      : (messageOrOptions ?? { maxBytes: maxBytesArg });

  const invalidFallbackMessage =
    options.invalidFallbackMessage ?? "提交的数据格式有误";
  const maxBytes = options.maxBytes ?? maxBytesArg ?? DEFAULT_MAX_JSON_BODY_BYTES;
  const allowEmpty = options.allowEmpty === true;

  const rawText = await readRequestTextWithLimit(request, maxBytes);

  let rawBody: unknown;
  if (allowEmpty && rawText.trim() === "") {
    rawBody = {};
  } else {
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      throw new ApiBoundaryError(
        400,
        "INVALID_JSON",
        "请求体格式无效，请发送合法的 JSON 数据"
      );
    }
  }

  if (!schema) {
    return rawBody as TOutput;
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

/** 校验路径参数 UUID 格式，非法时抛出标准 400 ApiBoundaryError */
export function parseUuidPathParam(
  rawValue: string,
  fallbackMessage = "无效的资源标识格式"
): string {
  const parsed = uuidParamSchema.safeParse(rawValue);
  if (!parsed.success) {
    throw new ApiBoundaryError(
      400,
      "INVALID_ID",
      parsed.error.issues[0]?.message ?? fallbackMessage
    );
  }
  return parsed.data;
}

/** 解析并校验 URL 查询参数（精确推导含 preprocess/default 的 Zod 输出类型） */
export function parseQueryParams<
  TOutput,
  TDef extends ZodTypeDef = ZodTypeDef,
  TInput = unknown,
>(
  request: NextRequest | Request,
  schema: ZodType<TOutput, TDef, TInput>,
  fallbackMessage = "查询参数格式无效"
): TOutput {
  const searchParams =
    "nextUrl" in request && request.nextUrl
      ? request.nextUrl.searchParams
      : new URL(request.url).searchParams;

  const rawObject: Record<string, string> = {};
  searchParams.forEach((value, key) => {
    rawObject[key] = value;
  });

  const parsed = schema.safeParse(rawObject);
  if (!parsed.success) {
    const fieldErrors = formatZodFieldErrors(parsed.error);
    const firstMessage = parsed.error.issues[0]?.message ?? fallbackMessage;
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

  if (error instanceof DomainServiceError) {
    return apiError({
      status: error.status,
      code: error.code,
      message: error.message,
      fieldErrors: error.fieldErrors,
      retryAfterSeconds: error.retryAfterSeconds,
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

/** 公开 API 路由基础包装器（Request-Id + CSRF Origin 校验 + 慢请求告警 + 统一异常处理） */
export function createBasePublicApiHandler<TExtra = unknown>(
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

    const elapsedMs = performance.now() - startTime;
    const durationMs = Number(elapsedMs.toFixed(1));
    recordHttpRequestMetric({
      method: request.method,
      route: request.nextUrl?.pathname || scope,
      status: response.status,
      durationSeconds: elapsedMs / 1_000,
    });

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
