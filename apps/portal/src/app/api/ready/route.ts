import { createReadinessHandler } from "@account-system/shared/observability";

export const dynamic = "force-dynamic";

/** Kubernetes Readiness 就绪探针（实时探测 PostgreSQL/PGlite 与缓存连通性） */
export const GET = createReadinessHandler("portal");
