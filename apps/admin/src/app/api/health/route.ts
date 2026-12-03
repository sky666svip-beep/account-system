import { NextResponse } from "next/server";
import { probeSystemHealth } from "@account-system/shared/http";
import { createAdminPublicApiHandler } from "@/server/http/admin-api-handler";

export const dynamic = "force-dynamic";

/** 管理后台容器与服务健康探针（200 正常 / 503 降级） */
export const GET = createAdminPublicApiHandler("api/health", async () => {
  const { payload, isHealthy } = await probeSystemHealth();
  return NextResponse.json(payload, { status: isHealthy ? 200 : 503 });
});
