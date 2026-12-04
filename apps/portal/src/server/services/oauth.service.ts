import { signSessionToken } from "@account-system/shared/auth/jwt";
import {
  db,
  ensureDatabaseReady,
  isUniqueConstraintError,
} from "@account-system/shared/db";
import { DomainServiceError } from "@account-system/shared/http";
import { recordAuthEventMetric } from "@account-system/shared/observability";
import type {
  AccountProfile,
  OAuthProvider,
  OAuthProviderInfo,
  UnlinkIdentityResult,
  UserIdentitiesResult,
  UserIdentityItem,
} from "@account-system/shared/types";
import {
  sanitizeRedirectPath,
  uuidParamSchema,
} from "@account-system/shared/validations";
import {
  OAUTH_ONLY_PASSWORD_SENTINEL,
  OAUTH_STATE_MAX_AGE_SECONDS,
  buildOAuthCallbackUrl,
  createOAuthAuthorizationRequest,
  exchangeOAuthCodeAndFetchProfile,
  findConfiguredOAuthProvider,
  getEnabledOAuthProviders,
  hasUsablePassword,
  safeEqualToken,
  signOAuthStateCookie,
  verifyOAuthStateCookie,
  type OAuthFetchFn,
  type OAuthFlowMode,
} from "@/server/auth/oauth";
import { auditLogRepository } from "@/server/repositories/audit-log.repository";
import {
  identityRepository,
  toUserIdentityItem,
} from "@/server/repositories/identity.repository";
import { sessionRepository } from "@/server/repositories/session.repository";
import {
  toAccountProfile,
  userRepository,
} from "@/server/repositories/user.repository";
import { emitAccountWebhookEvent } from "@/server/services/event-emitter";

/** OAuth 与外部身份领域异常（继承统一 DomainServiceError） */
export class OAuthServiceError extends DomainServiceError {
  constructor(status: number, code: string, message: string) {
    super(status, code, message);
    this.name = "OAuthServiceError";
  }
}

export interface StartOAuthFlowResult {
  authorizationUrl: string;
  stateCookieValue: string;
  stateCookieMaxAgeSeconds: number;
  provider: OAuthProvider;
  mode: OAuthFlowMode;
}

export interface OAuthCallbackLoginOutcome {
  mode: "login";
  user: AccountProfile;
  token: string;
  jti: string;
  expiresInSeconds: number;
  redirectTo: string;
  provider: OAuthProvider;
  createdNewUser: boolean;
}

export interface OAuthCallbackLinkOutcome {
  mode: "link";
  identity: UserIdentityItem;
  redirectTo: string;
  provider: OAuthProvider;
}

export type OAuthCallbackOutcome =
  | OAuthCallbackLoginOutcome
  | OAuthCallbackLinkOutcome;

export interface OAuthClientContext {
  ip?: string;
  userAgent?: string | null;
}

/** 列出当前已启用的全部 OAuth 2.0 / OIDC 提供商（未配置返回 []） */
export function listEnabledOAuthProviders(): OAuthProviderInfo[] {
  return getEnabledOAuthProviders();
}

/**
 * 发起 OAuth 2.0 / OIDC 授权跳转流程：
 * - 校验提供商已按需配置启用
 * - mode="link" 时要求已登录用户上下文
 * - 使用 arctic 生成标准 PKCE S256、state、nonce 并签发 HMAC 防篡改短期 Cookie
 */
export async function startOAuthFlow(params: {
  provider: string;
  mode?: string | null;
  next?: string | null;
  currentUserId?: string | null;
  request?: Request;
  fetchFn?: OAuthFetchFn;
}): Promise<StartOAuthFlowResult> {
  const configured = findConfiguredOAuthProvider(params.provider);
  if (!configured) {
    throw new OAuthServiceError(
      404,
      "OAUTH_PROVIDER_DISABLED",
      "该第三方登录提供商未启用或未配置"
    );
  }

  const mode: OAuthFlowMode = params.mode === "link" ? "link" : "login";
  if (mode === "link" && !params.currentUserId) {
    throw new OAuthServiceError(
      401,
      "UNAUTHORIZED",
      "绑定第三方账号前请先登录您的账户"
    );
  }

  const fallbackPath = mode === "link" ? "/dashboard/security" : "/dashboard";
  const safeNext = sanitizeRedirectPath(params.next, fallbackPath);
  const redirectUri = buildOAuthCallbackUrl(configured.id, params.request);

  const authRequest = await createOAuthAuthorizationRequest({
    provider: configured,
    redirectUri,
    fetchFn: params.fetchFn,
  });

  const stateCookieValue = signOAuthStateCookie(
    {
      state: authRequest.state,
      codeVerifier: authRequest.codeVerifier,
      nonce: authRequest.nonce,
      provider: configured.id,
      mode,
      next: safeNext,
      ...(mode === "link" && params.currentUserId
        ? { linkUserId: params.currentUserId }
        : {}),
    },
    OAUTH_STATE_MAX_AGE_SECONDS
  );

  return {
    authorizationUrl: authRequest.url.toString(),
    stateCookieValue,
    stateCookieMaxAgeSeconds: OAUTH_STATE_MAX_AGE_SECONDS,
    provider: configured.id,
    mode,
  };
}

/**
 * 完成 OAuth 2.0 / OIDC 授权回调（含防篡改 State/PKCE/Nonce 校验与防账户劫持安全合并规则）：
 * 1. 已存在 (provider, providerAccountId)：
 *    - mode="link" 且归属他人 -> 409 IDENTITY_ALREADY_LINKED；归属本人 -> 幂等更新资料；
 *    - mode="login" -> 校验账户 active 后刷新资料、登记会话并登录。
 * 2. 不存在外部记录且 mode="link"：
 *    - 绑定至当前已登录活跃账户、写审计并触发 user.identity_linked Webhook。
 * 3. 不存在外部记录且 mode="login"：
 *    - 仅当外部明确 emailVerified === true 且同邮箱存量用户为 active 时自动安全合并；
 *    - 同邮箱存量用户存在但未验证邮箱 -> 严格拒绝并抛 409 OAUTH_EMAIL_UNVERIFIED（防账户劫持）；
 *    - 全新邮箱 -> 创建纯 OAuth 用户（密码写入不可验证哨兵 "!oauth-only"），绑定身份、建会话并触发 user.registered + user.identity_linked。
 */
export async function completeOAuthCallback(params: {
  provider: string;
  code: string | null;
  state: string | null;
  oauthError?: string | null;
  stateCookieValue: string | undefined | null;
  currentUserId?: string | null;
  request?: Request;
  context?: OAuthClientContext;
  fetchFn?: OAuthFetchFn;
}): Promise<OAuthCallbackOutcome> {
  const configured = findConfiguredOAuthProvider(params.provider);
  if (!configured) {
    recordAuthEventMetric("oauth_callback", "failure");
    throw new OAuthServiceError(
      404,
      "OAUTH_PROVIDER_DISABLED",
      "该第三方登录提供商未启用或未配置"
    );
  }

  if (params.oauthError) {
    recordAuthEventMetric("oauth_callback", "failure");
    throw new OAuthServiceError(
      400,
      "OAUTH_ACCESS_DENIED",
      "已取消第三方授权或授权未通过"
    );
  }

  const statePayload = verifyOAuthStateCookie(params.stateCookieValue);
  if (
    !statePayload ||
    statePayload.provider !== configured.id ||
    !params.state ||
    !safeEqualToken(statePayload.state, params.state) ||
    !params.code?.trim()
  ) {
    recordAuthEventMetric("oauth_callback", "failure");
    throw new OAuthServiceError(
      400,
      "OAUTH_INVALID_STATE",
      "第三方授权状态无效或已过期，请重新发起操作"
    );
  }

  if (statePayload.mode === "link") {
    if (
      !params.currentUserId ||
      !statePayload.linkUserId ||
      params.currentUserId !== statePayload.linkUserId
    ) {
      recordAuthEventMetric("oauth_link", "failure");
      throw new OAuthServiceError(
        401,
        "UNAUTHORIZED",
        "登录会话已变更，请重新登录后再绑定第三方账号"
      );
    }
  }

  const redirectUri = buildOAuthCallbackUrl(configured.id, params.request);
  let profile;
  try {
    profile = await exchangeOAuthCodeAndFetchProfile({
      provider: configured,
      redirectUri,
      code: params.code.trim(),
      codeVerifier: statePayload.codeVerifier,
      expectedNonce: statePayload.nonce,
      fetchFn: params.fetchFn,
    });
  } catch (error) {
    recordAuthEventMetric(
      statePayload.mode === "link" ? "oauth_link" : "oauth_login",
      "failure"
    );
    throw error;
  }

  await ensureDatabaseReady();
  const existingIdentity = await identityRepository.findByProviderAccount(
    configured.id,
    profile.providerAccountId
  );

  // 分支 1：外部账号已存在本地关联记录
  if (existingIdentity) {
    if (statePayload.mode === "link") {
      if (existingIdentity.userId !== statePayload.linkUserId) {
        recordAuthEventMetric("oauth_link", "failure");
        throw new OAuthServiceError(
          409,
          "IDENTITY_ALREADY_LINKED",
          "该第三方账号已绑定至其他本地账户，无法重复绑定"
        );
      }

      const refreshed =
        (await identityRepository.updateIdentityProfile(existingIdentity.id, {
          providerEmail: profile.email,
          emailVerified: profile.emailVerified,
          displayName: profile.displayName,
          avatarUrl: profile.avatarUrl,
        })) ?? existingIdentity;

      recordAuthEventMetric("oauth_link", "success");
      return {
        mode: "link",
        identity: toUserIdentityItem(refreshed),
        redirectTo: sanitizeRedirectPath(
          statePayload.next,
          "/dashboard/security"
        ),
        provider: configured.id,
      };
    }

    // mode === "login"：校验关联用户活跃状态后签发会话
    const targetUser = await userRepository.findByIdForAuth(
      existingIdentity.userId
    );
    if (!targetUser) {
      recordAuthEventMetric("oauth_login", "failure");
      throw new OAuthServiceError(404, "ACCOUNT_NOT_FOUND", "关联账户不存在");
    }

    if (targetUser.status !== "active") {
      recordAuthEventMetric("oauth_login", "failure");
      await auditLogRepository.recordAuditLog({
        userId: targetUser.id,
        eventType: "login_failed",
        status: "failure",
        ipAddress: params.context?.ip,
        userAgent: params.context?.userAgent,
        detail: `账户处于禁用状态，已拦截 ${configured.name} 第三方登录`,
      });
      throw new OAuthServiceError(
        403,
        "ACCOUNT_DISABLED",
        "该账户已被禁用，请联系管理员"
      );
    }

    const { updatedProfile, signed } = await db.transaction(async (tx) => {
      await identityRepository.updateIdentityProfile(
        existingIdentity.id,
        {
          providerEmail: profile.email,
          emailVerified: profile.emailVerified,
          displayName: profile.displayName,
          avatarUrl: profile.avatarUrl,
        },
        tx
      );

      const nextProfile = await userRepository.recordSuccessfulLogin(
        targetUser.id,
        tx
      );
      if (!nextProfile) {
        throw new OAuthServiceError(
          500,
          "LOGIN_UPDATE_FAILED",
          "更新登录状态失败"
        );
      }

      const tokenResult = await signSessionToken({
        userId: targetUser.id,
        sessionVersion: nextProfile.sessionVersion,
      });

      await sessionRepository.createSession(
        {
          id: tokenResult.jti,
          userId: targetUser.id,
          sessionVersion: nextProfile.sessionVersion,
          ipAddress: params.context?.ip,
          userAgent: params.context?.userAgent,
          expiresInSeconds: tokenResult.expiresInSeconds,
        },
        tx
      );

      return { updatedProfile: nextProfile, signed: tokenResult };
    });

    await Promise.allSettled([
      userRepository.invalidateProfileCache(targetUser.id),
    ]);

    await auditLogRepository.recordAuditLog({
      userId: targetUser.id,
      eventType: "login_success",
      status: "success",
      ipAddress: params.context?.ip,
      userAgent: params.context?.userAgent,
      detail: `通过 ${configured.name} 第三方身份登录成功`,
    });
    recordAuthEventMetric("oauth_login", "success");

    return {
      mode: "login",
      user: toAccountProfile(updatedProfile),
      token: signed.token,
      jti: signed.jti,
      expiresInSeconds: signed.expiresInSeconds,
      redirectTo: sanitizeRedirectPath(statePayload.next, "/dashboard"),
      provider: configured.id,
      createdNewUser: false,
    };
  }

  // 分支 2：首次见该外部账号且 mode="link"（已登录用户主动绑定）
  if (statePayload.mode === "link") {
    const linkUserId = statePayload.linkUserId!;
    const currentUser = await userRepository.findByIdForAuth(linkUserId);
    if (!currentUser) {
      recordAuthEventMetric("oauth_link", "failure");
      throw new OAuthServiceError(404, "ACCOUNT_NOT_FOUND", "账户不存在");
    }
    if (currentUser.status !== "active") {
      recordAuthEventMetric("oauth_link", "failure");
      throw new OAuthServiceError(
        403,
        "ACCOUNT_DISABLED",
        "该账户已被禁用，请联系管理员"
      );
    }

    let createdIdentity;
    try {
      createdIdentity = await identityRepository.createIdentity({
        userId: currentUser.id,
        provider: configured.id,
        providerAccountId: profile.providerAccountId,
        providerEmail: profile.email,
        emailVerified: profile.emailVerified,
        displayName: profile.displayName,
        avatarUrl: profile.avatarUrl,
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        recordAuthEventMetric("oauth_link", "failure");
        throw new OAuthServiceError(
          409,
          "IDENTITY_ALREADY_LINKED",
          "该第三方账号已绑定至其他本地账户，无法重复绑定"
        );
      }
      throw error;
    }

    await auditLogRepository.recordAuditLog({
      userId: currentUser.id,
      eventType: "profile_updated",
      status: "success",
      ipAddress: params.context?.ip,
      userAgent: params.context?.userAgent,
      detail: `绑定第三方身份：${configured.name}（${profile.email ?? profile.displayName}）`,
    });

    await emitAccountWebhookEvent("user.identity_linked", {
      userId: currentUser.id,
      email: currentUser.email,
      identityId: createdIdentity.id,
      provider: configured.id,
      providerAccountId: profile.providerAccountId,
      providerEmail: profile.email,
      source: "manual_link",
    });
    recordAuthEventMetric("oauth_link", "success");

    return {
      mode: "link",
      identity: toUserIdentityItem(createdIdentity),
      redirectTo: sanitizeRedirectPath(
        statePayload.next,
        "/dashboard/security"
      ),
      provider: configured.id,
    };
  }

  // 分支 3：首次见该外部账号且 mode="login"（防账户劫持安全合并 / 创建纯 OAuth 新用户）
  const normalizedEmail = profile.email?.trim().toLowerCase() ?? null;
  const existingEmailUser = normalizedEmail
    ? await userRepository.findByEmailForAuth(normalizedEmail)
    : null;

  if (existingEmailUser) {
    if (existingEmailUser.status !== "active") {
      recordAuthEventMetric("oauth_login", "failure");
      await auditLogRepository.recordAuditLog({
        userId: existingEmailUser.id,
        eventType: "login_failed",
        status: "failure",
        ipAddress: params.context?.ip,
        userAgent: params.context?.userAgent,
        detail: `同邮箱账户处于禁用状态，已拦截 ${configured.name} 第三方登录`,
      });
      throw new OAuthServiceError(
        403,
        "ACCOUNT_DISABLED",
        "该账户已被禁用，请联系管理员"
      );
    }

    // 严格防账户劫持：仅当外部提供商明确验证邮箱所有权时才允许自动合并
    if (profile.emailVerified !== true) {
      recordAuthEventMetric("oauth_login", "failure");
      await auditLogRepository.recordAuditLog({
        userId: existingEmailUser.id,
        eventType: "login_failed",
        status: "failure",
        ipAddress: params.context?.ip,
        userAgent: params.context?.userAgent,
        detail: `${configured.name} 返回的邮箱未经验证，已拒绝自动合并至现有账户`,
      });
      throw new OAuthServiceError(
        409,
        "OAUTH_EMAIL_UNVERIFIED",
        "该邮箱已存在本地账户，但第三方平台未验证邮箱所有权；请使用原方式登录后在安全中心手动绑定"
      );
    }

    let linkedIdentityId = "";
    let updatedProfile;
    let signed;
    try {
      const outcome = await db.transaction(async (tx) => {
        const createdIdentity = await identityRepository.createIdentity(
          {
            userId: existingEmailUser.id,
            provider: configured.id,
            providerAccountId: profile.providerAccountId,
            providerEmail: normalizedEmail,
            emailVerified: true,
            displayName: profile.displayName,
            avatarUrl: profile.avatarUrl,
          },
          tx
        );

        const nextProfile = await userRepository.recordSuccessfulLogin(
          existingEmailUser.id,
          tx
        );
        if (!nextProfile) {
          throw new OAuthServiceError(
            500,
            "LOGIN_UPDATE_FAILED",
            "更新登录状态失败"
          );
        }

        const tokenResult = await signSessionToken({
          userId: existingEmailUser.id,
          sessionVersion: nextProfile.sessionVersion,
        });

        await sessionRepository.createSession(
          {
            id: tokenResult.jti,
            userId: existingEmailUser.id,
            sessionVersion: nextProfile.sessionVersion,
            ipAddress: params.context?.ip,
            userAgent: params.context?.userAgent,
            expiresInSeconds: tokenResult.expiresInSeconds,
          },
          tx
        );

        return {
          identityId: createdIdentity.id,
          profile: nextProfile,
          tokenResult,
        };
      });
      linkedIdentityId = outcome.identityId;
      updatedProfile = outcome.profile;
      signed = outcome.tokenResult;
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        recordAuthEventMetric("oauth_login", "failure");
        throw new OAuthServiceError(
          409,
          "IDENTITY_ALREADY_LINKED",
          "该第三方账号已完成绑定，请重试登录"
        );
      }
      throw error;
    }

    await Promise.allSettled([
      userRepository.invalidateProfileCache(existingEmailUser.id),
    ]);

    await auditLogRepository.recordAuditLog({
      userId: existingEmailUser.id,
      eventType: "login_success",
      status: "success",
      ipAddress: params.context?.ip,
      userAgent: params.context?.userAgent,
      detail: `已验证邮箱匹配成功，自动安全关联 ${configured.name} 第三方身份并登录`,
    });

    await emitAccountWebhookEvent("user.identity_linked", {
      userId: existingEmailUser.id,
      email: existingEmailUser.email,
      identityId: linkedIdentityId,
      provider: configured.id,
      providerAccountId: profile.providerAccountId,
      providerEmail: normalizedEmail,
      source: "verified_email_merge",
    });
    recordAuthEventMetric("oauth_login", "success");

    return {
      mode: "login",
      user: toAccountProfile(updatedProfile),
      token: signed.token,
      jti: signed.jti,
      expiresInSeconds: signed.expiresInSeconds,
      redirectTo: sanitizeRedirectPath(statePayload.next, "/dashboard"),
      provider: configured.id,
      createdNewUser: false,
    };
  }

  // 全新外部邮箱：创建纯 OAuth 账户（passwordHash 写入不可验证哨兵 "!oauth-only"）
  if (!normalizedEmail) {
    recordAuthEventMetric("oauth_login", "failure");
    throw new OAuthServiceError(
      400,
      "OAUTH_EMAIL_REQUIRED",
      "第三方账号未提供可用邮箱，无法创建新账户；请公开邮箱或使用邮箱注册后再绑定"
    );
  }

  let createdUser;
  let createdIdentityId = "";
  let signed;
  try {
    const outcome = await db.transaction(async (tx) => {
      const user = await userRepository.createUser(
        {
          email: normalizedEmail,
          passwordHash: OAUTH_ONLY_PASSWORD_SENTINEL,
          displayName: profile.displayName,
          avatarUrl: profile.avatarUrl,
        },
        tx
      );

      const identity = await identityRepository.createIdentity(
        {
          userId: user.id,
          provider: configured.id,
          providerAccountId: profile.providerAccountId,
          providerEmail: normalizedEmail,
          emailVerified: profile.emailVerified,
          displayName: profile.displayName,
          avatarUrl: profile.avatarUrl,
        },
        tx
      );

      const tokenResult = await signSessionToken({
        userId: user.id,
        sessionVersion: user.sessionVersion,
      });

      await sessionRepository.createSession(
        {
          id: tokenResult.jti,
          userId: user.id,
          sessionVersion: user.sessionVersion,
          ipAddress: params.context?.ip,
          userAgent: params.context?.userAgent,
          expiresInSeconds: tokenResult.expiresInSeconds,
        },
        tx
      );

      return { user, identityId: identity.id, tokenResult };
    });
    createdUser = outcome.user;
    createdIdentityId = outcome.identityId;
    signed = outcome.tokenResult;
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      recordAuthEventMetric("oauth_login", "failure");
      throw new OAuthServiceError(
        409,
        "EMAIL_ALREADY_EXISTS",
        "该邮箱刚刚已被注册，请重新发起登录"
      );
    }
    throw error;
  }

  await auditLogRepository.recordAuditLog({
    userId: createdUser.id,
    eventType: "register",
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `通过 ${configured.name} 第三方身份创建新账户并自动登录`,
  });

  await Promise.all([
    emitAccountWebhookEvent("user.registered", {
      userId: createdUser.id,
      email: createdUser.email,
      displayName: createdUser.displayName,
      method: "oauth",
      provider: configured.id,
    }),
    emitAccountWebhookEvent("user.identity_linked", {
      userId: createdUser.id,
      email: createdUser.email,
      identityId: createdIdentityId,
      provider: configured.id,
      providerAccountId: profile.providerAccountId,
      providerEmail: normalizedEmail,
      source: "oauth_signup",
    }),
  ]);
  recordAuthEventMetric("register", "success");
  recordAuthEventMetric("oauth_login", "success");

  return {
    mode: "login",
    user: toAccountProfile(createdUser),
    token: signed.token,
    jti: signed.jti,
    expiresInSeconds: signed.expiresInSeconds,
    redirectTo: sanitizeRedirectPath(statePayload.next, "/dashboard"),
    provider: configured.id,
    createdNewUser: true,
  };
}

/** 获取当前已登录用户的全部外部绑定身份、是否设密与防自锁可解绑状态 */
export async function getUserIdentities(
  userId: string
): Promise<UserIdentitiesResult> {
  const [user, records] = await Promise.all([
    userRepository.findByIdForAuth(userId),
    identityRepository.listByUserId(userId),
  ]);

  if (!user) {
    throw new OAuthServiceError(404, "ACCOUNT_NOT_FOUND", "账户不存在");
  }

  const hasPassword = hasUsablePassword(user.passwordHash);
  const identities = records.map(toUserIdentityItem);
  const canUnlink = hasPassword || identities.length > 1;

  return {
    identities,
    hasPassword,
    canUnlink,
    availableProviders: getEnabledOAuthProviders(),
  };
}

/**
 * 解绑单个外部 OAuth 身份（事务内强校验防自锁规则）：
 * 必须满足 hasPassword || remainingIdentities >= 1，否则拒绝并抛 400 CANNOT_UNLINK_LAST_AUTH_METHOD
 */
export async function unlinkUserIdentity(params: {
  userId: string;
  identityId: string;
  context?: OAuthClientContext;
}): Promise<UnlinkIdentityResult> {
  const parsedId = uuidParamSchema.safeParse(params.identityId);
  if (!parsedId.success) {
    throw new OAuthServiceError(
      400,
      "INVALID_ID",
      parsedId.error.issues[0]?.message ?? "无效的外部身份标识格式"
    );
  }

  await ensureDatabaseReady();

  const { userEmail, unlinked } = await db.transaction(async (tx) => {
    const user = await userRepository.findByIdForAuth(params.userId, tx);
    if (!user) {
      throw new OAuthServiceError(404, "ACCOUNT_NOT_FOUND", "账户不存在");
    }

    const identities = await identityRepository.listByUserId(params.userId, tx);
    const target = identities.find((item) => item.id === parsedId.data);
    if (!target) {
      throw new OAuthServiceError(
        404,
        "IDENTITY_NOT_FOUND",
        "未找到指定的第三方绑定身份"
      );
    }

    const hasPassword = hasUsablePassword(user.passwordHash);
    const remainingIdentities = identities.length - 1;
    if (!hasPassword && remainingIdentities < 1) {
      throw new OAuthServiceError(
        400,
        "CANNOT_UNLINK_LAST_AUTH_METHOD",
        "无法解绑唯一的登录方式，请先设置本地登录密码或绑定其他第三方账号"
      );
    }

    const deleted = await identityRepository.deleteByIdForUser(
      params.userId,
      target.id,
      tx
    );
    if (!deleted) {
      throw new OAuthServiceError(
        404,
        "IDENTITY_NOT_FOUND",
        "未找到指定的第三方绑定身份"
      );
    }

    return { userEmail: user.email, unlinked: deleted };
  });

  await auditLogRepository.recordAuditLog({
    userId: params.userId,
    eventType: "profile_updated",
    status: "success",
    ipAddress: params.context?.ip,
    userAgent: params.context?.userAgent,
    detail: `解绑第三方身份：${unlinked.provider}（${unlinked.providerEmail ?? unlinked.displayName}）`,
  });

  await emitAccountWebhookEvent("user.identity_unlinked", {
    userId: params.userId,
    email: userEmail,
    identityId: unlinked.id,
    provider: unlinked.provider,
    providerAccountId: unlinked.providerAccountId,
  });
  recordAuthEventMetric("oauth_unlink", "success");

  return {
    unlinkedId: unlinked.id,
    provider: unlinked.provider,
    message: "已成功解绑该第三方账号",
  };
}
