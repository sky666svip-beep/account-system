import { createMetricsHandler } from "@account-system/shared/observability";

export const dynamic = "force-dynamic";

/** 受 Bearer 令牌保护的 Prometheus /api/metrics 指标暴露端点 */
export const GET = createMetricsHandler();
