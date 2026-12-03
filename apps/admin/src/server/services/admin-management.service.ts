import { hashPassword } from "@account-system/shared/auth/password";
import {
  db,
  ensureDatabaseReady,
  isUniqueConstraintError,
} from "@account-system/shared/db";
import type {
  AdminAccountListItem,
  AdminAccountListResult,
} from "@account-system/shared/types";
import type {
  AdminAccountListQueryInput,
  AdminCreateAccountInput,
  AdminResetAdminPasswordInput,
  AdminUpdateAccountInput,
} from "@account-system/shared/validations";
import { adminAuditRepository } from "@/server/repositories/admin-audit.repository";
import {
  adminSessionRepository,
  type RevokedAdminSessionMeta,
} from "@/server/repositories/admin-session.repository";
import { adminUserRepository } from "@/server/repositories/admin-user.repository";
import {
  blacklistAdminSessions,
  type AdminClientContext,
  type AuthenticatedAdmin,
} from "@/server/services/admin-auth.service";
import { AdminServiceError } from "@/server/services/admin-error";
import { invalidateAdminStatsCache } from "@/server/services/overview-system.service";

/** 分页检索管理员账号列表 */
export async function listAdminAccounts(
  query: AdminAccountListQueryInput
): Promise<AdminAccountListResult> {
  return adminUserRepository.listAdmins(query);
}

/** 创建管理员账号（仅 super_admin，邮箱唯一冲突返回 409） */
export async function createAdminAccount(params: {
  operator: AuthenticatedAdmin;
  input: AdminCreateAccountInput;
  context?: AdminClientContext;
}): Promise<AdminAccountListItem> {
  const normalizedEmail = params.input.email.trim().toLowerCase();
  const exists = await adminUserRepository.existsByEmail(normalizedEmail);
  if (exists) {
    const message = "该管理员邮箱已存在";
    throw new AdminServiceError(409, "EMAIL_ALREADY_EXISTS", message, {
      fieldErrors: { email: message },
    });
  }

  const passwordHash = await hashPassword(params.input.password);

  let created;
  try {
    created = await adminUserRepository.createAdmin({
      email: normalizedEmail,
      displayName: params.input.displayName,
      passwordHash,
      role: params.input.role,
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const message = "该管理员邮箱已存在";
      throw new AdminServiceError(409, "EMAIL_ALREADY_EXISTS", message, {
        fieldErrors: { email: message },
      });
    }
    throw error;
  }

  await invalidateAdminStatsCache();

  await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: "admin_created",
    targetType: "admin",
    targetId: created.id,
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `创建管理员账号 ${created.email}（角色：${created.role}）`,
  });

  return {
    ...created,
    activeSessionCount: 0,
  };
}

/**
 * 更新管理员账号（仅 super_admin，严格执行两大防自锁不变量 + 行锁事务化）：
 * 1. 严禁自我禁用、自我改角色或通过管理端接口重置自身密码（400 CANNOT_MODIFY_SELF_PRIVILEGE，引导走 /api/admin/me/*）
 * 2. 在 db.transaction 内以 SELECT ... FOR UPDATE 锁住所有活跃 super_admin 行，杜绝并发互禁致系统自锁
 * 3. 被禁用、改角色或重置密码时在同事务内递增 session_version 并吊销其全部后台会话，提交后统一写黑名单
 */
export async function updateAdminAccount(params: {
  operator: AuthenticatedAdmin;
  targetAdminId: string;
  input: AdminUpdateAccountInput;
  context?: AdminClientContext;
}): Promise<AdminAccountListItem> {
  const initialTarget = await adminUserRepository.findSafeById(
    params.targetAdminId
  );
  if (!initialTarget) {
    throw new AdminServiceError(404, "ADMIN_NOT_FOUND", "未找到该管理员账号");
  }

  const isChangingRolePrecheck =
    params.input.role !== undefined && params.input.role !== initialTarget.role;

  // 防自锁不变量 1：禁止通过管理端接口停用自身、调整自身角色或重置自身密码（请走 /api/admin/me/*）
  if (params.targetAdminId === params.operator.id) {
    if (
      params.input.status === "disabled" ||
      isChangingRolePrecheck ||
      params.input.password !== undefined
    ) {
      throw new AdminServiceError(
        400,
        "CANNOT_MODIFY_SELF_PRIVILEGE",
        "不可通过管理员管理接口停用自身、调整自身角色或重置自身密码，请前往个人中心（/api/admin/me/*）操作"
      );
    }
  }

  // 在事务外执行 Argon2id 哈希，避免长时间持有数据库行锁
  const passwordHash = params.input.password
    ? await hashPassword(params.input.password)
    : undefined;

  await ensureDatabaseReady();

  const { updated, revokedSessions, shouldInvalidateSessions } =
    await db.transaction(async (tx) => {
      // 若可能削减活跃 super_admin，先按主键升序 FOR UPDATE 锁住全部活跃超管行（防止并发互禁死锁与 TOCTOU 竞态）
      const mayReduceSuperAdmin =
        params.input.status === "disabled" ||
        (params.input.role !== undefined &&
          params.input.role !== "super_admin");

      let lockedActiveSuperIds: string[] = [];
      if (mayReduceSuperAdmin) {
        lockedActiveSuperIds =
          await adminUserRepository.lockActiveSuperAdminIds(tx);
      }

      const target = await adminUserRepository.findSafeById(
        params.targetAdminId,
        tx
      );
      if (!target) {
        throw new AdminServiceError(
          404,
          "ADMIN_NOT_FOUND",
          "未找到该管理员账号"
        );
      }

      const isDisabling =
        params.input.status === "disabled" && target.status !== "disabled";
      const isChangingRole =
        params.input.role !== undefined && params.input.role !== target.role;

      // 防自锁不变量 2：事务行锁下校验不可停用或降权最后一位活跃超级管理员
      const isLosingActiveSuperAdmin =
        target.role === "super_admin" &&
        target.status === "active" &&
        (params.input.status === "disabled" ||
          (params.input.role !== undefined &&
            params.input.role !== "super_admin"));

      if (isLosingActiveSuperAdmin && lockedActiveSuperIds.length <= 1) {
        throw new AdminServiceError(
          400,
          "LAST_SUPER_ADMIN_PROTECTED",
          "系统至少需保留一位活跃超级管理员，无法停用或降权最后一位超管"
        );
      }

      // 3+ 超管并发场景兜底：若操作者在等待行锁期间已被他人停用或降权，立即拒绝
      if (
        mayReduceSuperAdmin &&
        !lockedActiveSuperIds.includes(params.operator.id)
      ) {
        throw new AdminServiceError(
          403,
          "FORBIDDEN",
          "当前操作者已不再处于活跃超级管理员状态，权限变更操作已拒绝"
        );
      }

      const needInvalidate =
        isDisabling || isChangingRole || passwordHash !== undefined;

      const updatedAdmin = await adminUserRepository.updateAdmin(
        params.targetAdminId,
        {
          displayName: params.input.displayName,
          role: params.input.role,
          status: params.input.status,
          passwordHash,
          bumpSessionVersion: needInvalidate,
        },
        tx
      );
      if (!updatedAdmin) {
        throw new AdminServiceError(
          404,
          "ADMIN_NOT_FOUND",
          "未找到该管理员账号"
        );
      }

      let revokedList: RevokedAdminSessionMeta[] = [];
      if (needInvalidate) {
        revokedList = await adminSessionRepository.revokeAllSessionsByAdminId(
          params.targetAdminId,
          tx
        );
      }

      return {
        updated: updatedAdmin,
        revokedSessions: revokedList,
        shouldInvalidateSessions: needInvalidate,
      };
    });

  await Promise.allSettled([
    blacklistAdminSessions(revokedSessions),
    invalidateAdminStatsCache(),
  ]);

  const revokedCount = revokedSessions.length;
  const isStatusOnlyUpdate =
    params.input.status !== undefined &&
    params.input.displayName === undefined &&
    params.input.role === undefined &&
    params.input.password === undefined;

  const changes: string[] = [];
  if (params.input.displayName !== undefined) {
    changes.push(`姓名→${updated.displayName}`);
  }
  if (params.input.role !== undefined) {
    changes.push(`角色→${updated.role}`);
  }
  if (params.input.status !== undefined) {
    changes.push(`状态→${updated.status}`);
  }
  if (params.input.password !== undefined) {
    changes.push("同步重置密码");
  }
  if (shouldInvalidateSessions) {
    changes.push(`下线 ${revokedCount} 条会话并升版至 v${updated.sessionVersion}`);
  }

  await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: isStatusOnlyUpdate ? "admin_status_updated" : "admin_updated",
    targetType: "admin",
    targetId: params.targetAdminId,
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `更新管理员 ${updated.email}：${changes.join("，")}`,
  });

  const activeSessionCount = shouldInvalidateSessions
    ? 0
    : await adminSessionRepository.countActiveSessionsByAdminId(
        params.targetAdminId
      );

  return {
    ...updated,
    activeSessionCount,
  };
}

/** 超级管理员重置目标管理员密码并立即踢出其全端后台会话（严禁自操作，单事务原子提交） */
export async function resetAdminPasswordBySuperAdmin(params: {
  operator: AuthenticatedAdmin;
  targetAdminId: string;
  input: AdminResetAdminPasswordInput;
  context?: AdminClientContext;
}): Promise<{ reset: true; revokedSessionsCount: number; message: string }> {
  if (params.targetAdminId === params.operator.id) {
    throw new AdminServiceError(
      400,
      "CANNOT_MODIFY_SELF_PRIVILEGE",
      "不可通过管理员管理接口重置自身密码，请前往个人中心（/api/admin/me/change-password）修改密码"
    );
  }

  const target = await adminUserRepository.findSafeById(params.targetAdminId);
  if (!target) {
    throw new AdminServiceError(404, "ADMIN_NOT_FOUND", "未找到该管理员账号");
  }

  const newHash = await hashPassword(params.input.newPassword);
  await ensureDatabaseReady();

  const { updated, revokedSessions } = await db.transaction(async (tx) => {
    const updatedAdmin =
      await adminUserRepository.updatePasswordAndBumpSessionVersion(
        params.targetAdminId,
        newHash,
        tx
      );
    if (!updatedAdmin) {
      throw new AdminServiceError(404, "ADMIN_NOT_FOUND", "未找到该管理员账号");
    }

    const revokedList = await adminSessionRepository.revokeAllSessionsByAdminId(
      params.targetAdminId,
      tx
    );

    return { updated: updatedAdmin, revokedSessions: revokedList };
  });

  await Promise.allSettled([
    blacklistAdminSessions(revokedSessions),
    invalidateAdminStatsCache(),
  ]);

  await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: "admin_password_reset",
    targetType: "admin",
    targetId: params.targetAdminId,
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `重置管理员 ${updated.email} 密码，会话版本升级至 v${updated.sessionVersion} 并强制下线 ${revokedSessions.length} 条会话`,
  });

  return {
    reset: true,
    revokedSessionsCount: revokedSessions.length,
    message: `已重置该管理员密码，并强制下线 ${revokedSessions.length} 条活跃会话`,
  };
}

/** 超级管理员强制下线目标管理员全部后台会话（严禁自操作，单事务原子提交） */
export async function revokeAdminSessionsBySuperAdmin(params: {
  operator: AuthenticatedAdmin;
  targetAdminId: string;
  context?: AdminClientContext;
}): Promise<{ revokedCount: number; sessionVersion: number; message: string }> {
  if (params.targetAdminId === params.operator.id) {
    throw new AdminServiceError(
      400,
      "CANNOT_MODIFY_SELF_PRIVILEGE",
      "不可通过管理员管理接口强踢自身全部会话，请前往个人中心（/api/admin/me/sessions）管理设备或退出登录"
    );
  }

  const target = await adminUserRepository.findSafeById(params.targetAdminId);
  if (!target) {
    throw new AdminServiceError(404, "ADMIN_NOT_FOUND", "未找到该管理员账号");
  }

  await ensureDatabaseReady();

  const { updated, revokedSessions } = await db.transaction(async (tx) => {
    const updatedAdmin = await adminUserRepository.bumpSessionVersion(
      params.targetAdminId,
      tx
    );
    if (!updatedAdmin) {
      throw new AdminServiceError(404, "ADMIN_NOT_FOUND", "未找到该管理员账号");
    }

    const revokedList = await adminSessionRepository.revokeAllSessionsByAdminId(
      params.targetAdminId,
      tx
    );

    return { updated: updatedAdmin, revokedSessions: revokedList };
  });

  await Promise.allSettled([
    blacklistAdminSessions(revokedSessions),
    invalidateAdminStatsCache(),
  ]);

  await adminAuditRepository.recordAuditLog({
    adminId: params.operator.id,
    action: "admin_sessions_revoked",
    targetType: "admin",
    targetId: params.targetAdminId,
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `强制下线管理员 ${updated.email} 全部活跃会话（共 ${revokedSessions.length} 条），会话版本升级至 v${updated.sessionVersion}`,
  });

  return {
    revokedCount: revokedSessions.length,
    sessionVersion: updated.sessionVersion,
    message: `已强制下线 ${revokedSessions.length} 条管理员会话，会话版本升级至 v${updated.sessionVersion}`,
  };
}
