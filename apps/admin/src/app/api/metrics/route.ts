import { createMetricsHandler } from "@account-system/shared/observability";

export const dynamic = "force-dynamic";

/** 管理后台 Prometheus 监控指标端点（未配置 METRICS_BEARER_TOKEN 返回 404，校验失败返回 401） */
export const GET = createMetricsHandler();
