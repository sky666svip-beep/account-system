import { closeCache, getCacheMode } from "@/server/cache/redis";
import { closeDatabase, getDbMode } from "@/server/db";
import { logger } from "@/server/http/logger";

interface InstrumentationGlobalState {
  __portalShutdownHookRegistered?: boolean;
}

const globalState = globalThis as unknown as InstrumentationGlobalState;

/**
 * Node.js 服务端生命周期注册逻辑：
 * - 输出结构化服务启动日志
 * - 注册单次 SIGTERM / SIGINT 监听，优雅排空 PostgreSQL 连接池与 Redis 客户端
 */
export async function registerNodeInstrumentation(): Promise<void> {
  if (globalState.__portalShutdownHookRegistered) {
    return;
  }
  globalState.__portalShutdownHookRegistered = true;

  logger.info("instrumentation", "账户门户服务端运行底座已就绪", {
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

    logger.info("instrumentation", "收到进程退出信号，开始优雅排空连接池", {
      signal,
    });

    void Promise.allSettled([closeDatabase(), closeCache()]).finally(() => {
      logger.info("instrumentation", "数据库与缓存连接已优雅关闭", { signal });
    });
  };

  process.once("SIGTERM", () => handleShutdown("SIGTERM"));
  process.once("SIGINT", () => handleShutdown("SIGINT"));
}
