import { createLivenessHandler } from "@account-system/shared/observability";

export const dynamic = "force-dynamic";

/** Kubernetes Liveness 存活探针（零外部依赖 I/O） */
export const GET = createLivenessHandler("portal");
