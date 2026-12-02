import { NextResponse } from "next/server";
import type { HealthStatus } from "@/lib/types";
import { checkCacheHealth, getCacheMode } from "@/server/cache/redis";
import { checkDbHealth, getDbMode } from "@/server/db";
import { createPublicApiHandler } from "@/server/http/api-handler";

export const dynamic = "force-dynamic";

/** 容器与服务健康探针：并行检测数据库与缓存连通性 */
export const GET = createPublicApiHandler("api/health", async () => {
  const [isDbUp, isCacheUp] = await Promise.all([
    checkDbHealth(),
    checkCacheHealth(),
  ]);

  const isHealthy = isDbUp && isCacheUp;
  const payload: HealthStatus = {
    status: isHealthy ? "ok" : "degraded",
    db: isDbUp ? "up" : "down",
    redis: isCacheUp ? "up" : "down",
    mode: {
      db: getDbMode(),
      redis: getCacheMode(),
    },
    timestamp: new Date().toISOString(),
  };

  return NextResponse.json(payload, { status: isHealthy ? 200 : 503 });
});
