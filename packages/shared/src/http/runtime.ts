import {
  checkCacheHealth,
  closeCache,
  getCacheMode,
} from "../cache";
import {
  runProductionPreflight,
  type PreflightOptions,
} from "../config/preflight";
import { checkDbHealth, closeDatabase, getDbMode } from "../db";
import type { HealthStatus } from "../types";
import { logger } from "./logger";

export interface SystemHealthProbeResult {
  payload: HealthStatus;
  isHealthy: boolean;
}

export interface NodeInstrumentationOptions {
  /** 结构化日志域名称（如 "instrumentation" 或 "admin/instrumentation"） */
  scope?: string;
  /** 启动完成结构化日志提示文案 */
  readyMessage?: string;
  /** 生产启动预检策略（按服务最小权限区分所需密钥） */
  preflight?: PreflightOptions;
  /** 是否在生产启动发现预检阻断项时抛出异常阻断启动（默认 true） */
  enforcePreflightInProduction?: boolean;
}

interface InstrumentationGlobalState {
  __accountSystemInstrumentationScopes?: Set<string>;
}

const instrumentationGlobalState =
  globalThis as unknown as InstrumentationGlobalState;

async function measureProbe(
  probe: () => Promise<boolean>
): Promise<{ up: boolean; latencyMs: number }> {
  const start = performance.now();
  const up = await probe();
  const latencyMs = Number((performance.now() - start).toFixed(2));
  return { up, latencyMs };
}

/** 并行检测数据库与缓存实时连通性并采集探针延迟与进程运行时长（门户 /api/health 与后台 /api/admin/system 共享） */
export async function probeSystemHealth(): Promise<SystemHealthProbeResult> {
  const [dbProbe, cacheProbe] = await Promise.all([
    measureProbe(checkDbHealth),
    measureProbe(checkCacheHealth),
  ]);

  const isHealthy = dbProbe.up && cacheProbe.up;
  const payload: HealthStatus = {
    status: isHealthy ? "ok" : "degraded",
    db: dbProbe.up ? "up" : "down",
    redis: cacheProbe.up ? "up" : "down",
    mode: {
      db: getDbMode(),
      redis: getCacheMode(),
    },
    latencyMs: {
      db: dbProbe.latencyMs,
      redis: cacheProbe.latencyMs,
    },
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  };

  return { payload, isHealthy };
}

/**
 * 通用 Node.js 服务端生命周期注册逻辑：
 * - 按 scope 幂等输出结构化服务启动日志
 * - 注册单次 SIGTERM / SIGINT 监听，优雅排空 PostgreSQL 连接池与 Redis 客户端
 */
export async function registerNodeInstrumentation(
  options?: NodeInstrumentationOptions
): Promise<void> {
  const scope = options?.scope?.trim() || "instrumentation";
  const readyMessage =
    options?.readyMessage?.trim() || "服务端运行底座已就绪";

  if (!instrumentationGlobalState.__accountSystemInstrumentationScopes) {
    instrumentationGlobalState.__accountSystemInstrumentationScopes =
      new Set<string>();
  }
  if (
    instrumentationGlobalState.__accountSystemInstrumentationScopes.has(scope)
  ) {
    return;
  }
  instrumentationGlobalState.__accountSystemInstrumentationScopes.add(scope);

  if (
    process.env.NEXT_PHASE !== "phase-production-build" &&
    process.env.NODE_ENV !== "test"
  ) {
    const preflightReport = runProductionPreflight(
      process.env,
      options?.preflight
    );
    if (preflightReport.warnings.length > 0) {
      logger.warn(scope, "服务端启动环境预检存在安全告警", {
        warningCount: preflightReport.warnings.length,
        warnings: preflightReport.warnings,
      });
    }
    if (preflightReport.errors.length > 0) {
      logger.error(scope, "服务端启动环境预检发现阻断项", {
        isProduction: preflightReport.isProduction,
        errorCount: preflightReport.errors.length,
        errors: preflightReport.errors,
      });
      if (
        preflightReport.isProduction &&
        options?.enforcePreflightInProduction !== false &&
        process.env.SKIP_STARTUP_PREFLIGHT !== "true"
      ) {
        const errorCodes = preflightReport.errors.map((e) => e.code).join(", ");
        throw new Error(
          `[${scope}] 生产启动环境预检失败（${errorCodes}），已阻止不安全配置启动`
        );
      }
    }
  }

  logger.info(scope, readyMessage, {
    nodeEnv: process.env.NODE_ENV ?? "development",
    dbMode: getDbMode(),
    cacheMode: getCacheMode(),
  });

  let isShuttingDown = false;
  const handleShutdown = (signal: NodeJS.Signals) => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    logger.info(scope, "收到进程退出信号，开始优雅排空连接池", { signal });

    void Promise.allSettled([closeDatabase(), closeCache()]).finally(() => {
      logger.info(scope, "数据库与缓存连接已优雅关闭", { signal });
    });
  };

  process.once("SIGTERM", () => handleShutdown("SIGTERM"));
  process.once("SIGINT", () => handleShutdown("SIGINT"));
}
