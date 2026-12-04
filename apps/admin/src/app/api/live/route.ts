import { createLivenessHandler } from "@account-system/shared/observability";

export const dynamic = "force-dynamic";

/** 管理后台 Kubernetes Liveness 存活探针（零外部 DB/Redis 依赖） */
export const GET = createLivenessHandler("admin");
