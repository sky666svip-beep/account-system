import { NextResponse } from "next/server";
import type { HealthStatus } from "@/lib/types";
import { checkCacheHealth, getCacheMode } from "@/server/cache/redis";
import { checkDbHealth, getDbMode } from "@/server/db";
import { createPublicApiHandler } from "@/server/http/api-handler";

export const dynamic = "force-dynamic";

async function measureProbe(
  probe: () => Promise<boolean>
): Promise<{ up: boolean; latencyMs: number }> {
  const start = performance.now();
  const up = await probe();
  const latencyMs = Number((performance.now() - start).toFixed(2));
  return { up, latencyMs };
}

/** 容器与服务健康探针：并行检测数据库与缓存连通性并上报探针耗时与运行时长 */
export const GET = createPublicApiHandler("api/health", async () => {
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

  return NextResponse.json(payload, { status: isHealthy ? 200 : 503 });
});
