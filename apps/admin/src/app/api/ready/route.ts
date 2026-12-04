import { createReadinessHandler } from "@account-system/shared/observability";

export const dynamic = "force-dynamic";

/** 管理后台 Kubernetes Readiness 就绪探针（实时校验数据库与缓存连通性，异常返回 503） */
export const GET = createReadinessHandler("admin");
