import { portalAuditQueryRepository } from "@/server/repositories/portal-audit-query.repository";
import {
  invalidatePortalProfileCache,
  type GlobalSecurityLogFilter,
  type PortalUserWithVersion,
  type RevokedPortalSessionMeta,
  type RevokedPortalSessionWithUserMeta,
} from "@/server/repositories/portal-governance.shared";
import { portalOverviewQueryRepository } from "@/server/repositories/portal-overview-query.repository";
import { portalSessionGovernanceRepository } from "@/server/repositories/portal-session-governance.repository";
import { portalUserGovernanceRepository } from "@/server/repositories/portal-user-governance.repository";

export {
  invalidatePortalProfileCache,
  portalAuditQueryRepository,
  portalOverviewQueryRepository,
  portalSessionGovernanceRepository,
  portalUserGovernanceRepository,
  type GlobalSecurityLogFilter,
  type PortalUserWithVersion,
  type RevokedPortalSessionMeta,
  type RevokedPortalSessionWithUserMeta,
};

/** 面向 C 端账户/会话/审计日志的后台跨端治理兼容聚合门面（已按领域拆分为 4 个高内聚子仓储） */
export const portalGovernanceRepository = {
  ...portalUserGovernanceRepository,
  ...portalSessionGovernanceRepository,
  ...portalAuditQueryRepository,
  ...portalOverviewQueryRepository,
};
