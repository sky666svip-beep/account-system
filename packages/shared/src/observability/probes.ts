import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getServerEnv } from "../config/env";
import {
  REQUEST_ID_HEADER,
  apiError,
  attachStandardHeaders,
  resolveRequestId,
} from "../http/api-boundary";
import { probeSystemHealth } from "../http/runtime";
import type { LivenessStatus, ReadinessStatus } from "../types";
import { renderPrometheusMetrics } from "./metrics";

const BEARER_AUTH_PATTERN = /^Bearer\s+(.+)$/i;

function safeTokenEquals(provided: string, expected: string): boolean {
  const providedDigest = createHash("sha256")
    .update(provided, "utf8")
    .digest();
  const expectedDigest = createHash("sha256")
    .update(expected, "utf8")
    .digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

/**
 * 构建 Kubernetes Liveness 探针处理函数（零 DB/Redis 外部 I/O，防止瞬时依赖抖动触发误重启循环）
 */
export function createLivenessHandler(
  appName: string
): (request: Request) => Promise<NextResponse<LivenessStatus>> {
  return async (request: Request) => {
    const requestId = resolveRequestId(request);
    const payload: LivenessStatus = {
      status: "alive",
      app: appName,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    };

    return attachStandardHeaders(
      NextResponse.json<LivenessStatus>(payload, { status: 200 }),
      requestId
    );
  };
}

/**
 * 构建 Kubernetes Readiness 探针处理函数（实时并行探测数据库与缓存连通性，异常时返回 503 摘除流量）
 */
export function createReadinessHandler(
  appName: string
): (request: Request) => Promise<NextResponse<ReadinessStatus>> {
  return async (request: Request) => {
    const requestId = resolveRequestId(request);
    const { payload: health, isHealthy } = await probeSystemHealth();

    const payload: ReadinessStatus = {
      status: isHealthy ? "ready" : "not_ready",
      app: appName,
      db: health.db,
      redis: health.redis,
      mode: health.mode,
      latencyMs: health.latencyMs,
      uptimeSeconds: health.uptimeSeconds ?? Math.floor(process.uptime()),
      timestamp: health.timestamp ?? new Date().toISOString(),
    };

    return attachStandardHeaders(
      NextResponse.json<ReadinessStatus>(payload, {
        status: isHealthy ? 200 : 503,
      }),
      requestId
    );
  };
}

export interface MetricsHandlerOptions {
  /** 可选自定义令牌环境变量名（默认读取 METRICS_BEARER_TOKEN） */
  tokenEnvKey?: string;
}

/**
 * 构建受 Bearer 令牌保护的 Prometheus /api/metrics 暴露处理函数：
 * - 未配置 METRICS_BEARER_TOKEN 时直接返回 404，杜绝公网默认裸奔
 * - 使用 crypto.timingSafeEqual 常量时间校验 Authorization: Bearer <token>
 */
export function createMetricsHandler(
  options?: MetricsHandlerOptions
): (request: Request) => Promise<NextResponse> {
  return async (request: Request) => {
    const requestId = resolveRequestId(request);
    const expectedToken = options?.tokenEnvKey
      ? process.env[options.tokenEnvKey]?.trim()
      : getServerEnv().METRICS_BEARER_TOKEN;

    if (!expectedToken) {
      return apiError({
        status: 404,
        code: "METRICS_DISABLED",
        message: "指标端点未启用",
        requestId,
      });
    }

    const authHeader = request.headers.get("authorization")?.trim() ?? "";
    const matched = BEARER_AUTH_PATTERN.exec(authHeader);
    const providedToken = matched?.[1]?.trim() ?? "";

    if (!providedToken || !safeTokenEquals(providedToken, expectedToken)) {
      return apiError({
        status: 401,
        code: "UNAUTHORIZED",
        message: "未授权访问监控指标端点",
        requestId,
        headers: {
          "WWW-Authenticate": 'Bearer realm="metrics"',
        },
      });
    }

    const { body, contentType } = await renderPrometheusMetrics();
    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
        [REQUEST_ID_HEADER]: requestId,
      },
    });
  };
}
