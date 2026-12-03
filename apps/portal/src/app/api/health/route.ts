import { NextResponse } from "next/server";
import { probeSystemHealth } from "@account-system/shared/http";
import { createPublicApiHandler } from "@/server/http/api-handler";

export const dynamic = "force-dynamic";

/** 容器与服务健康探针：并行检测数据库与缓存连通性并上报探针耗时与运行时长 */
export const GET = createPublicApiHandler("api/health", async () => {
  const { payload, isHealthy } = await probeSystemHealth();
  return NextResponse.json(payload, { status: isHealthy ? 200 : 503 });
});
