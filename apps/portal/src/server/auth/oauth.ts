import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  CodeChallengeMethod,
  Google,
  OAuth2Client,
  OAuth2Tokens,
  generateCodeVerifier,
  generateState,
} from "arctic";
import {
  getAuthCookieName,
  verifyOidcIdToken,
  type OidcJwkSet,
} from "@account-system/shared/auth/jwt";
import { DomainServiceError } from "@account-system/shared/http";
import type {
  OAuthProvider,
  OAuthProviderInfo,
} from "@account-system/shared/types";

/** 纯第三方 OAuth 账户使用的不可验证密码哨兵值（绝不能通过任何明文密码校验） */
export const OAUTH_ONLY_PASSWORD_SENTINEL = "!oauth-only";

/** OAuth 状态 Cookie 默认有效期（10 分钟） */
export const OAUTH_STATE_MAX_AGE_SECONDS = 600;

const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const INVALID_HOST_CHAR_PATTERN = /[\s/@\\]/;
const OIDC_DISCOVERY_TTL_MS = 60 * 60 * 1_000;
const OIDC_JWKS_TTL_MS = 10 * 60 * 1_000;
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const GOOGLE_JWKS_URI = "https://www.googleapis.com/oauth2/v3/certs";
const DEV_FALLBACK_STATE_SECRET =
  "dev-fallback-oauth-state-secret-key-at-least-32-bytes";

/** 支持自定义注入的 fetch 函数类型（用于单元测试 100% 隔离外部网络） */
export type OAuthFetchFn = typeof fetch;

/** OAuth 回调模式：登录或已登录账户绑定 */
export type OAuthFlowMode = "login" | "link";

/** 内部提供商完整配置（仅服务端可见，严禁泄露 clientSecret） */
export interface ConfiguredOAuthProvider {
  id: OAuthProvider;
  kind: "github" | "google" | "oidc";
  name: string;
  clientId: string;
  clientSecret: string;
  issuer?: string;
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  userinfoEndpoint?: string;
  jwksUri?: string;
  scopes: string[];
}

/** OIDC Discovery 端点缓存项 */
interface OidcDiscoveryEndpoints {
  issuer?: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint?: string;
  jwksUri?: string;
  expiresAt: number;
}

/** OIDC JWKS 公钥集缓存项 */
interface OidcJwksCacheEntry {
  jwks: OidcJwkSet;
  expiresAt: number;
}

/** 经 HMAC 签名保护的短期 OAuth State Cookie 载荷 */
export interface OAuthStateCookiePayload {
  state: string;
  codeVerifier: string;
  nonce: string;
  provider: OAuthProvider;
  mode: OAuthFlowMode;
  next: string;
  linkUserId?: string;
  exp: number;
}

/** 归一化后的外部身份基础信息（零业务字段耦合） */
export interface OAuthExternalProfile {
  provider: OAuthProvider;
  providerAccountId: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string;
  avatarUrl: string | null;
}

const oidcDiscoveryCache = new Map<string, OidcDiscoveryEndpoints>();
const oidcJwksCache = new Map<string, OidcJwksCacheEntry>();

/** 清空 OIDC Discovery 与 JWKS 内存缓存（仅供单元测试隔离） */
export function clearOidcDiscoveryCacheForTest(): void {
  oidcDiscoveryCache.clear();
  oidcJwksCache.clear();
}

/** 判断用户是否拥有可用的本地密码（排除纯 OAuth 哨兵哈希） */
export function hasUsablePassword(
  passwordHash: string | null | undefined
): boolean {
  if (!passwordHash) {
    return false;
  }
  const trimmed = passwordHash.trim();
  if (!trimmed || trimmed === OAUTH_ONLY_PASSWORD_SENTINEL) {
    return false;
  }
  return !trimmed.startsWith("!");
}

/** 动态生成与会话 Cookie 前缀对齐的 OAuth State Cookie 名称 */
export function getOAuthStateCookieName(): string {
  return `${getAuthCookieName()}_oauth_state`;
}

function readTrimmedEnv(key: string): string | undefined {
  const value = process.env[key]?.trim();
  return value ? value : undefined;
}

function isValidHttpUrl(raw: string | undefined): raw is string {
  if (!raw) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * 校验 OAuth / OIDC 外部端点 URL 合法性：
 * - 禁止携带内嵌认证凭据（username/password）
 * - 生产环境（NODE_ENV=production）严格强制 https://，非生产环境兼容 http:// 本地联调与单测
 */
function isValidOAuthEndpointUrl(raw: string | undefined): raw is string {
  if (!raw) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) {
      return false;
    }
    if (process.env.NODE_ENV === "production") {
      return parsed.protocol === "https:";
    }
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isTrustProxyEnabled(): boolean {
  const raw = process.env.TRUST_PROXY?.trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

/**
 * 解析当前门户对外基准 URL：
 * 1. 优先读取合法的 APP_BASE_URL 环境变量
 * 2. 回退从当前请求（遵循 TRUST_PROXY 配置）推导 origin
 * 3. 最终兜底 http://localhost:3000
 */
export function resolveAppBaseUrl(request?: Request): string {
  const configured = readTrimmedEnv("APP_BASE_URL");
  if (isValidHttpUrl(configured)) {
    return configured.replace(/\/+$/, "");
  }

  if (request) {
    let requestUrl: URL | null = null;
    try {
      requestUrl = new URL(request.url);
    } catch {
      requestUrl = null;
    }

    const trustProxy = isTrustProxyEnabled();
    let proto: string | null = null;
    if (trustProxy) {
      const forwardedProto = request.headers
        .get("x-forwarded-proto")
        ?.split(",")[0]
        ?.trim()
        .toLowerCase();
      if (forwardedProto === "http" || forwardedProto === "https") {
        proto = `${forwardedProto}:`;
      }
    }
    if (
      !proto &&
      requestUrl &&
      (requestUrl.protocol === "http:" || requestUrl.protocol === "https:")
    ) {
      proto = requestUrl.protocol;
    }

    let host: string | null = null;
    if (trustProxy) {
      const forwardedHost = request.headers
        .get("x-forwarded-host")
        ?.split(",")[0]
        ?.trim();
      if (forwardedHost) {
        host = forwardedHost;
      }
    }
    if (!host) {
      host = request.headers.get("host")?.trim() ?? null;
    }
    if (!host && requestUrl?.host) {
      host = requestUrl.host;
    }

    if (proto && host && !INVALID_HOST_CHAR_PATTERN.test(host)) {
      try {
        const constructed = new URL(`${proto}//${host}`);
        if (!constructed.username && !constructed.password) {
          return constructed.origin.replace(/\/+$/, "");
        }
      } catch {
        // 忽略无效头并继续兜底
      }
    }

    if (requestUrl && isValidHttpUrl(requestUrl.origin)) {
      return requestUrl.origin.replace(/\/+$/, "");
    }
  }

  return "http://localhost:3000";
}

/** 构造指定提供商的标准 OAuth 回调地址 */
export function buildOAuthCallbackUrl(
  providerId: string,
  request?: Request
): string {
  const baseUrl = resolveAppBaseUrl(request);
  return `${baseUrl}/api/auth/oauth/${encodeURIComponent(providerId)}/callback`;
}

/** 按环境变量动态解析当前已启用的所有 OAuth 2.0 / OIDC 提供商配置（未配置时返回空数组，绝不报错） */
export function getConfiguredOAuthProviders(): ConfiguredOAuthProvider[] {
  const providers: ConfiguredOAuthProvider[] = [];

  const githubClientId = readTrimmedEnv("OAUTH_GITHUB_CLIENT_ID");
  const githubClientSecret = readTrimmedEnv("OAUTH_GITHUB_CLIENT_SECRET");
  if (githubClientId && githubClientSecret) {
    providers.push({
      id: "github",
      kind: "github",
      name: "GitHub",
      clientId: githubClientId,
      clientSecret: githubClientSecret,
      authorizationEndpoint: "https://github.com/login/oauth/authorize",
      tokenEndpoint: "https://github.com/login/oauth/access_token",
      userinfoEndpoint: "https://api.github.com/user",
      scopes: ["read:user", "user:email"],
    });
  }

  const googleClientId = readTrimmedEnv("OAUTH_GOOGLE_CLIENT_ID");
  const googleClientSecret = readTrimmedEnv("OAUTH_GOOGLE_CLIENT_SECRET");
  if (googleClientId && googleClientSecret) {
    providers.push({
      id: "google",
      kind: "google",
      name: "Google",
      clientId: googleClientId,
      clientSecret: googleClientSecret,
      issuer: "https://accounts.google.com",
      authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenEndpoint: "https://oauth2.googleapis.com/token",
      userinfoEndpoint: "https://openidconnect.googleapis.com/v1/userinfo",
      jwksUri: GOOGLE_JWKS_URI,
      scopes: ["openid", "profile", "email"],
    });
  }

  const oidcClientId = readTrimmedEnv("OAUTH_OIDC_CLIENT_ID");
  const oidcClientSecret = readTrimmedEnv("OAUTH_OIDC_CLIENT_SECRET");
  const oidcIssuer = readTrimmedEnv("OAUTH_OIDC_ISSUER");
  const oidcAuthEndpoint = readTrimmedEnv("OAUTH_OIDC_AUTHORIZATION_ENDPOINT");
  const oidcTokenEndpoint = readTrimmedEnv("OAUTH_OIDC_TOKEN_ENDPOINT");
  const oidcUserinfoEndpoint = readTrimmedEnv("OAUTH_OIDC_USERINFO_ENDPOINT");
  const oidcJwksUri = readTrimmedEnv("OAUTH_OIDC_JWKS_URI");

  const hasValidOidcEndpoints =
    isValidOAuthEndpointUrl(oidcIssuer) ||
    (isValidOAuthEndpointUrl(oidcAuthEndpoint) &&
      isValidOAuthEndpointUrl(oidcTokenEndpoint));

  if (oidcClientId && oidcClientSecret && hasValidOidcEndpoints) {
    const rawCode = readTrimmedEnv("OAUTH_OIDC_CODE")?.toLowerCase();
    const resolvedCode =
      rawCode &&
      PROVIDER_ID_PATTERN.test(rawCode) &&
      rawCode !== "github" &&
      rawCode !== "google"
        ? rawCode
        : "oidc";
    const resolvedName = readTrimmedEnv("OAUTH_OIDC_NAME") ?? "OIDC SSO";
    const rawScopes = readTrimmedEnv("OAUTH_OIDC_SCOPES");
    const scopes = rawScopes
      ? rawScopes.split(/[\s,]+/).filter(Boolean)
      : ["openid", "profile", "email"];

    providers.push({
      id: resolvedCode,
      kind: "oidc",
      name: resolvedName,
      clientId: oidcClientId,
      clientSecret: oidcClientSecret,
      issuer: isValidOAuthEndpointUrl(oidcIssuer)
        ? oidcIssuer.replace(/\/+$/, "")
        : undefined,
      authorizationEndpoint: isValidOAuthEndpointUrl(oidcAuthEndpoint)
        ? oidcAuthEndpoint
        : undefined,
      tokenEndpoint: isValidOAuthEndpointUrl(oidcTokenEndpoint)
        ? oidcTokenEndpoint
        : undefined,
      userinfoEndpoint: isValidOAuthEndpointUrl(oidcUserinfoEndpoint)
        ? oidcUserinfoEndpoint
        : undefined,
      jwksUri: isValidOAuthEndpointUrl(oidcJwksUri) ? oidcJwksUri : undefined,
      scopes: scopes.length > 0 ? scopes : ["openid", "profile", "email"],
    });
  }

  return providers;
}

/** 获取前端可安全展示的已启用 OAuth 提供商摘要列表（未配置时返回 []） */
export function getEnabledOAuthProviders(): OAuthProviderInfo[] {
  return getConfiguredOAuthProviders().map((item) => ({
    id: item.id,
    name: item.name,
    enabled: true,
  }));
}

/** 按标识查找已启用的提供商配置 */
export function findConfiguredOAuthProvider(
  providerId: string
): ConfiguredOAuthProvider | null {
  const normalized = providerId.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  return (
    getConfiguredOAuthProviders().find((item) => item.id === normalized) ?? null
  );
}

/** 生成防重放高熵随机 OIDC Nonce */
export function generateOAuthNonce(): string {
  return randomBytes(24).toString("base64url");
}

function deriveOAuthStateHmacKey(): Buffer {
  const baseSecret =
    process.env.JWT_SECRET?.trim() ||
    (process.env.NODE_ENV === "production" ? "" : DEV_FALLBACK_STATE_SECRET);

  if (!baseSecret || baseSecret.length < 32) {
    throw new DomainServiceError(
      500,
      "SERVER_ENV_INVALID",
      "服务端缺少用于 OAuth 状态签名的有效密钥"
    );
  }

  return createHash("sha256")
    .update(`portal:oauth:state:v1:${baseSecret}`, "utf8")
    .digest();
}

/** 使用 HMAC-SHA256 签名 OAuth 状态 Cookie（防篡改、防 CSRF/重放） */
export function signOAuthStateCookie(
  payload: Omit<OAuthStateCookiePayload, "exp">,
  ttlSeconds = OAUTH_STATE_MAX_AGE_SECONDS
): string {
  const fullPayload: OAuthStateCookiePayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1_000) + Math.max(30, ttlSeconds),
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), "utf8").toString(
    "base64url"
  );
  const signature = createHmac("sha256", deriveOAuthStateHmacKey())
    .update(encoded, "utf8")
    .digest("base64url");
  return `${encoded}.${signature}`;
}

/** 校验并解包 OAuth 状态 Cookie（常量时间验签 + 过期校验） */
export function verifyOAuthStateCookie(
  rawCookie: string | undefined | null
): OAuthStateCookiePayload | null {
  if (!rawCookie || typeof rawCookie !== "string") {
    return null;
  }
  const parts = rawCookie.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }

  const [encoded, providedSig] = parts;
  let expectedSig: string;
  try {
    expectedSig = createHmac("sha256", deriveOAuthStateHmacKey())
      .update(encoded, "utf8")
      .digest("base64url");
  } catch {
    return null;
  }

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as Partial<OAuthStateCookiePayload>;

    if (
      !parsed ||
      typeof parsed.state !== "string" ||
      !parsed.state ||
      typeof parsed.codeVerifier !== "string" ||
      !parsed.codeVerifier ||
      typeof parsed.nonce !== "string" ||
      !parsed.nonce ||
      typeof parsed.provider !== "string" ||
      !parsed.provider ||
      (parsed.mode !== "login" && parsed.mode !== "link") ||
      typeof parsed.next !== "string" ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }

    if (parsed.exp <= Math.floor(Date.now() / 1_000)) {
      return null;
    }

    if (
      parsed.linkUserId !== undefined &&
      (typeof parsed.linkUserId !== "string" || !parsed.linkUserId)
    ) {
      return null;
    }

    return parsed as OAuthStateCookiePayload;
  } catch {
    return null;
  }
}

/** 常量时间比对 OAuth state / nonce 等随机令牌 */
export function safeEqualToken(a: string, b: string): boolean {
  const left = createHash("sha256").update(a, "utf8").digest();
  const right = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(left, right);
}

/** 解析并缓存通用 OIDC 的 .well-known/openid-configuration 端点（支持环境变量覆盖） */
export async function resolveOidcEndpoints(
  provider: ConfiguredOAuthProvider,
  fetchFn: OAuthFetchFn = fetch
): Promise<{
  issuer?: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint?: string;
  jwksUri?: string;
}> {
  if (provider.kind !== "oidc") {
    return {
      issuer: provider.issuer,
      authorizationEndpoint: provider.authorizationEndpoint!,
      tokenEndpoint: provider.tokenEndpoint!,
      userinfoEndpoint: provider.userinfoEndpoint,
      jwksUri: provider.jwksUri,
    };
  }

  if (
    provider.authorizationEndpoint &&
    provider.tokenEndpoint &&
    (provider.userinfoEndpoint || !provider.issuer) &&
    (provider.jwksUri || !provider.issuer)
  ) {
    return {
      issuer: provider.issuer,
      authorizationEndpoint: provider.authorizationEndpoint,
      tokenEndpoint: provider.tokenEndpoint,
      userinfoEndpoint: provider.userinfoEndpoint,
      jwksUri: provider.jwksUri,
    };
  }

  const issuer = provider.issuer;
  if (!issuer || !isValidOAuthEndpointUrl(issuer)) {
    throw new DomainServiceError(
      500,
      "OAUTH_PROVIDER_MISCONFIGURED",
      "通用 OIDC 缺少合法的 Issuer 或完整端点配置"
    );
  }

  const now = Date.now();
  const cached = oidcDiscoveryCache.get(issuer);
  if (cached && cached.expiresAt > now) {
    return {
      issuer: cached.issuer ?? issuer,
      authorizationEndpoint:
        provider.authorizationEndpoint ?? cached.authorizationEndpoint,
      tokenEndpoint: provider.tokenEndpoint ?? cached.tokenEndpoint,
      userinfoEndpoint: provider.userinfoEndpoint ?? cached.userinfoEndpoint,
      jwksUri: provider.jwksUri ?? cached.jwksUri,
    };
  }

  const discoveryUrl = `${issuer}/.well-known/openid-configuration`;
  let response: Response;
  try {
    response = await fetchFn(discoveryUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new DomainServiceError(
      502,
      "OAUTH_DISCOVERY_FAILED",
      "无法访问 OIDC 身份提供商发现端点"
    );
  }

  if (!response.ok) {
    throw new DomainServiceError(
      502,
      "OAUTH_DISCOVERY_FAILED",
      "OIDC 发现端点返回异常状态码"
    );
  }

  let doc: Record<string, unknown>;
  try {
    doc = (await response.json()) as Record<string, unknown>;
  } catch {
    throw new DomainServiceError(
      502,
      "OAUTH_DISCOVERY_FAILED",
      "OIDC 发现文档响应格式无效"
    );
  }

  const docIssuer =
    typeof doc.issuer === "string" ? doc.issuer.trim().replace(/\/+$/, "") : "";
  if (docIssuer && docIssuer !== issuer) {
    throw new DomainServiceError(
      502,
      "OAUTH_DISCOVERY_FAILED",
      "OIDC 发现文档 Issuer 与配置不一致"
    );
  }

  const authorizationEndpoint =
    provider.authorizationEndpoint ??
    (typeof doc.authorization_endpoint === "string"
      ? doc.authorization_endpoint
      : undefined);
  const tokenEndpoint =
    provider.tokenEndpoint ??
    (typeof doc.token_endpoint === "string" ? doc.token_endpoint : undefined);
  const userinfoEndpoint =
    provider.userinfoEndpoint ??
    (typeof doc.userinfo_endpoint === "string"
      ? doc.userinfo_endpoint
      : undefined);
  const jwksUri =
    provider.jwksUri ??
    (typeof doc.jwks_uri === "string" ? doc.jwks_uri : undefined);

  if (
    !isValidOAuthEndpointUrl(authorizationEndpoint) ||
    !isValidOAuthEndpointUrl(tokenEndpoint) ||
    (userinfoEndpoint !== undefined &&
      !isValidOAuthEndpointUrl(userinfoEndpoint)) ||
    (jwksUri !== undefined && !isValidOAuthEndpointUrl(jwksUri))
  ) {
    throw new DomainServiceError(
      502,
      "OAUTH_DISCOVERY_FAILED",
      "OIDC 发现文档缺少合法的授权、令牌或 JWKS 端点"
    );
  }

  const resolvedIssuer = docIssuer || issuer;
  oidcDiscoveryCache.set(issuer, {
    issuer: resolvedIssuer,
    authorizationEndpoint,
    tokenEndpoint,
    userinfoEndpoint,
    jwksUri,
    expiresAt: now + OIDC_DISCOVERY_TTL_MS,
  });

  return {
    issuer: resolvedIssuer,
    authorizationEndpoint,
    tokenEndpoint,
    userinfoEndpoint,
    jwksUri,
  };
}

/** 使用 arctic 生成标准 PKCE S256 授权跳转 URL、state、codeVerifier 与 nonce */
export async function createOAuthAuthorizationRequest(params: {
  provider: ConfiguredOAuthProvider;
  redirectUri: string;
  fetchFn?: OAuthFetchFn;
}): Promise<{
  url: URL;
  state: string;
  codeVerifier: string;
  nonce: string;
}> {
  const state = generateState();
  const codeVerifier = generateCodeVerifier();
  const nonce = generateOAuthNonce();

  if (params.provider.kind === "google") {
    const client = new Google(
      params.provider.clientId,
      params.provider.clientSecret,
      params.redirectUri
    );
    const url = client.createAuthorizationURL(
      state,
      codeVerifier,
      params.provider.scopes
    );
    url.searchParams.set("nonce", nonce);
    return { url, state, codeVerifier, nonce };
  }

  const endpoints = await resolveOidcEndpoints(params.provider, params.fetchFn);
  const oauthClient = new OAuth2Client(
    params.provider.clientId,
    params.provider.clientSecret,
    params.redirectUri
  );
  const url = oauthClient.createAuthorizationURLWithPKCE(
    endpoints.authorizationEndpoint,
    state,
    CodeChallengeMethod.S256,
    codeVerifier,
    params.provider.scopes
  );

  if (params.provider.kind === "oidc") {
    url.searchParams.set("nonce", nonce);
  }

  return { url, state, codeVerifier, nonce };
}

async function exchangeTokenWithCustomFetcher(params: {
  tokenEndpoint: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  code: string;
  codeVerifier: string | null;
  fetchFn: OAuthFetchFn;
}): Promise<OAuth2Tokens> {
  const body = new URLSearchParams();
  body.set("grant_type", "authorization_code");
  body.set("code", params.code);
  body.set("redirect_uri", params.redirectUri);
  if (params.codeVerifier) {
    body.set("code_verifier", params.codeVerifier);
  }

  const credentials = Buffer.from(
    `${params.clientId}:${params.clientSecret}`,
    "utf8"
  ).toString("base64");

  let response: Response;
  try {
    response = await params.fetchFn(params.tokenEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        Authorization: `Basic ${credentials}`,
        "User-Agent": "AccountSystem-Portal/3.0",
      },
      body: body.toString(),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new DomainServiceError(
      502,
      "OAUTH_CODE_EXCHANGE_FAILED",
      "与第三方授权服务器通信失败，请稍后重试"
    );
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new DomainServiceError(
      502,
      "OAUTH_CODE_EXCHANGE_FAILED",
      "第三方令牌响应格式无效"
    );
  }

  if (
    !response.ok ||
    typeof data !== "object" ||
    data === null ||
    ("error" in data && typeof (data as { error?: unknown }).error === "string")
  ) {
    throw new DomainServiceError(
      400,
      "OAUTH_CODE_EXCHANGE_FAILED",
      "第三方授权码校验失败或已过期，请重新发起登录"
    );
  }

  return new OAuth2Tokens(data);
}

/** 授权码换取 Token（默认直调 arctic 客户端；测试传入 custom fetchFn 时无副作用走同构实现） */
async function exchangeAuthorizationCode(params: {
  provider: ConfiguredOAuthProvider;
  redirectUri: string;
  code: string;
  codeVerifier: string;
  tokenEndpoint: string;
  fetchFn?: OAuthFetchFn;
}): Promise<OAuth2Tokens> {
  if (params.fetchFn) {
    return exchangeTokenWithCustomFetcher({
      tokenEndpoint: params.tokenEndpoint,
      clientId: params.provider.clientId,
      clientSecret: params.provider.clientSecret,
      redirectUri: params.redirectUri,
      code: params.code,
      codeVerifier: params.codeVerifier,
      fetchFn: params.fetchFn,
    });
  }

  let tokens: OAuth2Tokens;
  try {
    if (params.provider.kind === "google") {
      const google = new Google(
        params.provider.clientId,
        params.provider.clientSecret,
        params.redirectUri
      );
      tokens = await google.validateAuthorizationCode(
        params.code,
        params.codeVerifier
      );
    } else {
      const oauthClient = new OAuth2Client(
        params.provider.clientId,
        params.provider.clientSecret,
        params.redirectUri
      );
      tokens = await oauthClient.validateAuthorizationCode(
        params.tokenEndpoint,
        params.code,
        params.codeVerifier
      );
    }
  } catch {
    throw new DomainServiceError(
      400,
      "OAUTH_CODE_EXCHANGE_FAILED",
      "第三方授权码校验失败或已过期，请重新发起登录"
    );
  }

  // 兼容 GitHub 等在 HTTP 200 响应体内返回 { error } 的 OAuth 端点规范
  if (
    tokens.data &&
    typeof tokens.data === "object" &&
    "error" in tokens.data &&
    typeof (tokens.data as { error?: unknown }).error === "string"
  ) {
    throw new DomainServiceError(
      400,
      "OAUTH_CODE_EXCHANGE_FAILED",
      "第三方授权码校验失败或已过期，请重新发起登录"
    );
  }

  return tokens;
}

function sanitizeAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || !isValidHttpUrl(trimmed)) {
    return null;
  }
  return trimmed;
}

function sanitizeDisplayName(
  candidates: Array<unknown>,
  email: string | null,
  fallbackLabel: string
): string {
  for (const item of candidates) {
    if (typeof item === "string" && item.trim()) {
      return item.trim().slice(0, 64);
    }
  }
  if (email) {
    const prefix = email.split("@")[0]?.trim();
    if (prefix) {
      return prefix.slice(0, 64);
    }
  }
  return fallbackLabel.slice(0, 64);
}

function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.length > 255 || !trimmed.includes("@")) {
    return null;
  }
  return trimmed;
}

async function fetchOidcJwks(
  jwksUri: string,
  fetchFn: OAuthFetchFn,
  forceRefresh = false
): Promise<{ jwks: OidcJwkSet; fromCache: boolean }> {
  const now = Date.now();
  if (!forceRefresh) {
    const cached = oidcJwksCache.get(jwksUri);
    if (cached && cached.expiresAt > now) {
      return { jwks: cached.jwks, fromCache: true };
    }
  }

  let response: Response;
  try {
    response = await fetchFn(jwksUri, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new DomainServiceError(
      502,
      "OAUTH_DISCOVERY_FAILED",
      "无法访问 OIDC 公钥集（JWKS）端点"
    );
  }

  if (!response.ok) {
    throw new DomainServiceError(
      502,
      "OAUTH_DISCOVERY_FAILED",
      "OIDC 公钥集（JWKS）端点返回异常状态码"
    );
  }

  let doc: unknown;
  try {
    doc = await response.json();
  } catch {
    throw new DomainServiceError(
      502,
      "OAUTH_DISCOVERY_FAILED",
      "OIDC 公钥集（JWKS）响应格式无效"
    );
  }

  const keys =
    typeof doc === "object" && doc !== null
      ? (doc as { keys?: unknown }).keys
      : undefined;
  if (!Array.isArray(keys) || keys.length === 0) {
    throw new DomainServiceError(
      502,
      "OAUTH_DISCOVERY_FAILED",
      "OIDC 公钥集（JWKS）为空或格式无效"
    );
  }

  const jwks: OidcJwkSet = {
    keys: keys as Array<Record<string, unknown>>,
  };
  oidcJwksCache.set(jwksUri, {
    jwks,
    expiresAt: now + OIDC_JWKS_TTL_MS,
  });

  return { jwks, fromCache: false };
}

function tryExtractRawIdToken(tokens: OAuth2Tokens): string | null {
  try {
    const rawIdToken = tokens.idToken();
    return typeof rawIdToken === "string" && rawIdToken.trim()
      ? rawIdToken.trim()
      : null;
  } catch {
    return null;
  }
}

function isJwksNoMatchingKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ERR_JWKS_NO_MATCHING_KEY"
  );
}

async function verifyAndExtractIdTokenClaims(params: {
  provider: ConfiguredOAuthProvider;
  rawIdToken: string;
  jwksUri?: string;
  issuer?: string;
  fetchFn: OAuthFetchFn;
}): Promise<Record<string, unknown>> {
  if (!params.jwksUri) {
    throw new DomainServiceError(
      502,
      "OAUTH_ID_TOKEN_UNVERIFIABLE",
      "第三方身份提供商缺少 JWKS 验签端点，已拒绝未验签身份令牌"
    );
  }

  const expectedIssuer =
    params.provider.kind === "google"
      ? GOOGLE_ISSUERS
      : (params.issuer ?? params.provider.issuer);

  const attemptVerify = async (forceRefresh: boolean) => {
    const { jwks, fromCache } = await fetchOidcJwks(
      params.jwksUri!,
      params.fetchFn,
      forceRefresh
    );
    try {
      return await verifyOidcIdToken({
        idToken: params.rawIdToken,
        jwks,
        issuer: expectedIssuer,
        audience: params.provider.clientId,
      });
    } catch (error) {
      if (fromCache && isJwksNoMatchingKeyError(error)) {
        const refreshed = await fetchOidcJwks(
          params.jwksUri!,
          params.fetchFn,
          true
        );
        return verifyOidcIdToken({
          idToken: params.rawIdToken,
          jwks: refreshed.jwks,
          issuer: expectedIssuer,
          audience: params.provider.clientId,
        });
      }
      throw error;
    }
  };

  try {
    return await attemptVerify(false);
  } catch (error) {
    if (error instanceof DomainServiceError) {
      throw error;
    }
    throw new DomainServiceError(
      400,
      "OAUTH_ID_TOKEN_INVALID",
      "第三方身份令牌签名或声明校验未通过，请重新发起登录"
    );
  }
}

async function fetchJsonWithBearer(
  url: string,
  accessToken: string,
  fetchFn: OAuthFetchFn
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        "User-Agent": "AccountSystem-Portal/3.0",
      },
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new DomainServiceError(
      502,
      "OAUTH_PROFILE_FETCH_FAILED",
      "拉取第三方账号资料失败，请稍后重试"
    );
  }

  if (!response.ok) {
    throw new DomainServiceError(
      502,
      "OAUTH_PROFILE_FETCH_FAILED",
      "第三方账号资料接口返回异常状态"
    );
  }

  try {
    return await response.json();
  } catch {
    throw new DomainServiceError(
      502,
      "OAUTH_PROFILE_FETCH_FAILED",
      "第三方账号资料响应格式无效"
    );
  }
}

async function fetchGitHubProfile(
  provider: ConfiguredOAuthProvider,
  accessToken: string,
  fetchFn: OAuthFetchFn
): Promise<OAuthExternalProfile> {
  const userJson = (await fetchJsonWithBearer(
    "https://api.github.com/user",
    accessToken,
    fetchFn
  )) as Record<string, unknown>;

  const rawId = userJson?.id;
  if (typeof rawId !== "number" && typeof rawId !== "string") {
    throw new DomainServiceError(
      502,
      "OAUTH_PROFILE_FETCH_FAILED",
      "GitHub 返回的账号标识无效"
    );
  }

  let email: string | null = null;
  let emailVerified = false;

  try {
    const emailsJson = await fetchJsonWithBearer(
      "https://api.github.com/user/emails",
      accessToken,
      fetchFn
    );
    if (Array.isArray(emailsJson)) {
      const records = emailsJson as Array<{
        email?: unknown;
        primary?: unknown;
        verified?: unknown;
      }>;
      const primaryVerified = records.find(
        (item) =>
          item.primary === true &&
          item.verified === true &&
          normalizeEmail(item.email) !== null
      );
      const anyVerified = records.find(
        (item) =>
          item.verified === true && normalizeEmail(item.email) !== null
      );
      const picked = primaryVerified ?? anyVerified;
      if (picked) {
        email = normalizeEmail(picked.email);
        emailVerified = true;
      } else {
        const primaryUnverified = records.find(
          (item) =>
            item.primary === true && normalizeEmail(item.email) !== null
        );
        if (primaryUnverified) {
          email = normalizeEmail(primaryUnverified.email);
          emailVerified = false;
        }
      }
    }
  } catch {
    // 邮箱接口未授权时仅回落到公开邮箱，并严格标记未验证防账户劫持
  }

  if (!email) {
    email = normalizeEmail(userJson.email);
    emailVerified = false;
  }

  return {
    provider: provider.id,
    providerAccountId: String(rawId),
    email,
    emailVerified,
    displayName: sanitizeDisplayName(
      [userJson.name, userJson.login],
      email,
      provider.name
    ),
    avatarUrl: sanitizeAvatarUrl(userJson.avatar_url),
  };
}

async function fetchOidcOrGoogleProfile(params: {
  provider: ConfiguredOAuthProvider;
  tokens: OAuth2Tokens;
  expectedNonce: string;
  userinfoEndpoint?: string;
  jwksUri?: string;
  issuer?: string;
  fetchFn: OAuthFetchFn;
}): Promise<OAuthExternalProfile> {
  const rawIdToken = tryExtractRawIdToken(params.tokens);
  const idClaims = rawIdToken
    ? await verifyAndExtractIdTokenClaims({
        provider: params.provider,
        rawIdToken,
        jwksUri: params.jwksUri,
        issuer: params.issuer,
        fetchFn: params.fetchFn,
      })
    : null;

  // 若返回了 OIDC ID Token，验签通过后强制校验 nonce 防重放注入
  if (idClaims) {
    const claimNonce =
      typeof idClaims.nonce === "string" ? idClaims.nonce : "";
    if (!claimNonce || !safeEqualToken(claimNonce, params.expectedNonce)) {
      throw new DomainServiceError(
        400,
        "OAUTH_NONCE_MISMATCH",
        "第三方身份令牌安全校验未通过，请重新发起登录"
      );
    }
  }

  let userinfo: Record<string, unknown> | null = null;
  if (params.userinfoEndpoint) {
    let accessToken = "";
    try {
      accessToken = params.tokens.accessToken();
    } catch {
      accessToken = "";
    }

    if (accessToken) {
      const fetched = await fetchJsonWithBearer(
        params.userinfoEndpoint,
        accessToken,
        params.fetchFn
      );
      if (typeof fetched === "object" && fetched !== null) {
        userinfo = fetched as Record<string, unknown>;
      }
    }
  }

  const idSub = typeof idClaims?.sub === "string" ? idClaims.sub.trim() : "";
  const infoSub = typeof userinfo?.sub === "string" ? userinfo.sub.trim() : "";

  // OIDC 规范要求 userinfo.sub 与 id_token.sub 必须一致
  if (idSub && infoSub && idSub !== infoSub) {
    throw new DomainServiceError(
      400,
      "OAUTH_PROFILE_FETCH_FAILED",
      "第三方身份主体标识不一致，登录请求已拒绝"
    );
  }

  const providerAccountId = idSub || infoSub;
  if (!providerAccountId) {
    throw new DomainServiceError(
      502,
      "OAUTH_PROFILE_FETCH_FAILED",
      "第三方身份提供商未返回有效的用户唯一标识"
    );
  }

  const email =
    normalizeEmail(userinfo?.email) ?? normalizeEmail(idClaims?.email);

  // 严格仅当明确返回布尔值 true 时才认定为已验证邮箱
  const emailVerified =
    userinfo?.email_verified === true || idClaims?.email_verified === true;

  return {
    provider: params.provider.id,
    providerAccountId,
    email,
    emailVerified,
    displayName: sanitizeDisplayName(
      [
        userinfo?.name,
        idClaims?.name,
        userinfo?.preferred_username,
        idClaims?.preferred_username,
      ],
      email,
      params.provider.name
    ),
    avatarUrl:
      sanitizeAvatarUrl(userinfo?.picture) ??
      sanitizeAvatarUrl(idClaims?.picture),
  };
}

/** 完成授权码换取 Token、OIDC Nonce 校验与外部身份信息拉取 */
export async function exchangeOAuthCodeAndFetchProfile(params: {
  provider: ConfiguredOAuthProvider;
  redirectUri: string;
  code: string;
  codeVerifier: string;
  expectedNonce: string;
  fetchFn?: OAuthFetchFn;
}): Promise<OAuthExternalProfile> {
  const effectiveFetch = params.fetchFn ?? fetch;
  const endpoints = await resolveOidcEndpoints(params.provider, effectiveFetch);

  const tokens = await exchangeAuthorizationCode({
    provider: params.provider,
    redirectUri: params.redirectUri,
    code: params.code,
    codeVerifier: params.codeVerifier,
    tokenEndpoint: endpoints.tokenEndpoint,
    fetchFn: params.fetchFn,
  });

  if (params.provider.kind === "github") {
    let accessToken: string;
    try {
      accessToken = tokens.accessToken();
    } catch {
      throw new DomainServiceError(
        502,
        "OAUTH_CODE_EXCHANGE_FAILED",
        "GitHub 未返回有效的访问令牌"
      );
    }
    return fetchGitHubProfile(params.provider, accessToken, effectiveFetch);
  }

  return fetchOidcOrGoogleProfile({
    provider: params.provider,
    tokens,
    expectedNonce: params.expectedNonce,
    userinfoEndpoint: endpoints.userinfoEndpoint,
    jwksUri: endpoints.jwksUri,
    issuer: endpoints.issuer ?? params.provider.issuer,
    fetchFn: effectiveFetch,
  });
}
