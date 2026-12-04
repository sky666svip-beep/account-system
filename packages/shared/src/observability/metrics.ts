import {
  Counter,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from "prom-client";

interface MetricsBundle {
  registry: Registry;
  httpRequestsTotal: Counter<"method" | "route" | "status">;
  httpRequestDurationSeconds: Histogram<"method" | "route" | "status">;
  authEventsTotal: Counter<"event" | "status">;
  rateLimitBlocksTotal: Counter<"namespace" | "dimension">;
  webhookDeliveriesTotal: Counter<"event_type" | "status">;
  webhookDeliveryDurationSeconds: Histogram<"event_type" | "status">;
}

interface MetricsGlobalHolder {
  __accountSystemMetricsBundle?: MetricsBundle;
}

const globalHolder = globalThis as unknown as MetricsGlobalHolder;

const UUID_SEGMENT_PATTERN =
  /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi;
const NUMERIC_SEGMENT_PATTERN = /\/\d+(?=\/|$)/g;

function createMetricsBundle(): MetricsBundle {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });

  const httpRequestsTotal = new Counter({
    name: "http_requests_total",
    help: "HTTP API 请求总次数",
    labelNames: ["method", "route", "status"] as const,
    registers: [registry],
  });

  const httpRequestDurationSeconds = new Histogram({
    name: "http_request_duration_seconds",
    help: "HTTP API 请求响应耗时分布（秒）",
    labelNames: ["method", "route", "status"] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });

  const authEventsTotal = new Counter({
    name: "auth_events_total",
    help: "身份认证与账户安全事件计数",
    labelNames: ["event", "status"] as const,
    registers: [registry],
  });

  const rateLimitBlocksTotal = new Counter({
    name: "rate_limit_blocks_total",
    help: "滑动窗口限流拦截总次数",
    labelNames: ["namespace", "dimension"] as const,
    registers: [registry],
  });

  const webhookDeliveriesTotal = new Counter({
    name: "webhook_deliveries_total",
    help: "Webhook 投递尝试结果计数",
    labelNames: ["event_type", "status"] as const,
    registers: [registry],
  });

  const webhookDeliveryDurationSeconds = new Histogram({
    name: "webhook_delivery_duration_seconds",
    help: "Webhook HTTP 投递耗时分布（秒）",
    labelNames: ["event_type", "status"] as const,
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });

  return {
    registry,
    httpRequestsTotal,
    httpRequestDurationSeconds,
    authEventsTotal,
    rateLimitBlocksTotal,
    webhookDeliveriesTotal,
    webhookDeliveryDurationSeconds,
  };
}

function getMetricsBundle(): MetricsBundle {
  if (!globalHolder.__accountSystemMetricsBundle) {
    globalHolder.__accountSystemMetricsBundle = createMetricsBundle();
  }
  return globalHolder.__accountSystemMetricsBundle;
}

/** 将动态 UUID / 纯数字路径段归一化为 /:id，防止 Prometheus 高基数标签爆炸 */
export function normalizeMetricRoute(rawRoute: string): string {
  const trimmed = rawRoute.trim();
  if (!trimmed) {
    return "unknown";
  }
  const withoutQuery = trimmed.split("?")[0] || trimmed;
  return withoutQuery
    .replace(UUID_SEGMENT_PATTERN, "/:id")
    .replace(NUMERIC_SEGMENT_PATTERN, "/:id")
    .slice(0, 128);
}

/** 获取全局单例 Prometheus Registry（兼容 Next.js HMR 与多路由块共享） */
export function getMetricsRegistry(): Registry {
  return getMetricsBundle().registry;
}

/** 渲染 Prometheus 文本暴露格式指标与对应 Content-Type */
export async function renderPrometheusMetrics(): Promise<{
  body: string;
  contentType: string;
}> {
  const { registry } = getMetricsBundle();
  return {
    body: await registry.metrics(),
    contentType: registry.contentType,
  };
}

/** 记录 HTTP 接口请求次数与耗时分布 */
export function recordHttpRequestMetric(params: {
  method: string;
  route: string;
  status: number;
  durationSeconds: number;
}): void {
  const bundle = getMetricsBundle();
  const labels = {
    method: params.method.toUpperCase(),
    route: normalizeMetricRoute(params.route),
    status: String(params.status),
  };
  bundle.httpRequestsTotal.inc(labels);
  bundle.httpRequestDurationSeconds.observe(
    labels,
    Math.max(0, params.durationSeconds)
  );
}

/** 记录认证与安全关键事件指标 */
export function recordAuthEventMetric(
  event: string,
  status: "success" | "failure"
): void {
  const bundle = getMetricsBundle();
  bundle.authEventsTotal.inc({
    event: event.trim() || "unknown",
    status,
  });
}

/** 记录限流器拦截事件（按命名空间与触发维度聚合） */
export function recordRateLimitBlockMetric(
  namespace: string,
  dimension: string
): void {
  const bundle = getMetricsBundle();
  bundle.rateLimitBlocksTotal.inc({
    namespace: namespace.trim() || "default",
    dimension: dimension.trim() || "unknown",
  });
}

/** 记录 Webhook 单次投递结果与延迟分布 */
export function recordWebhookDeliveryMetric(
  eventType: string,
  status: string,
  durationSeconds: number
): void {
  const bundle = getMetricsBundle();
  const labels = {
    event_type: eventType.trim() || "unknown",
    status: status.trim() || "unknown",
  };
  bundle.webhookDeliveriesTotal.inc(labels);
  bundle.webhookDeliveryDurationSeconds.observe(
    labels,
    Math.max(0, durationSeconds)
  );
}

/** 重置全部已采集指标数值（仅供单元测试环境隔离使用） */
export function resetMetricsForTest(): void {
  getMetricsBundle().registry.resetMetrics();
}
