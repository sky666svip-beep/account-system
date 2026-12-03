/** 默认禁止作为登录回跳目标的路由前缀（防范认证页死循环与接口路径误跳） */
export const DEFAULT_DISALLOWED_REDIRECT_PREFIXES = [
  "/login",
  "/register",
  "/forgot-password",
  "/api",
] as const;

const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const PROTOCOL_PREFIX_REGEX = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function isDisallowedPath(
  pathname: string,
  disallowedPrefixes: readonly string[]
): boolean {
  const normalized = pathname.toLowerCase();
  return disallowedPrefixes.some((rawPrefix) => {
    const prefix = rawPrefix.toLowerCase();
    return normalized === prefix || normalized.startsWith(`${prefix}/`);
  });
}

/**
 * 净化登录/注册后的站内回跳路径，严格防御开放重定向（Open Redirect）与重定向死循环
 * 仅允许单斜杠开头的安全站内相对路径，非法输入统一回落至 fallback（默认 /dashboard）
 */
export function sanitizeRedirectPath(
  rawPath: string | null | undefined,
  fallback = "/dashboard",
  disallowedPrefixes: readonly string[] = DEFAULT_DISALLOWED_REDIRECT_PREFIXES
): string {
  if (!rawPath) return fallback;

  const trimmed = rawPath.trim();
  if (
    !trimmed ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    CONTROL_CHAR_REGEX.test(trimmed) ||
    PROTOCOL_PREFIX_REGEX.test(trimmed)
  ) {
    return fallback;
  }

  try {
    const parsed = new URL(trimmed, "http://portal.local");
    if (parsed.origin !== "http://portal.local") {
      return fallback;
    }

    const decodedPathname = decodeURIComponent(parsed.pathname);
    const normalizedDecodedPathname = new URL(
      decodedPathname,
      "http://portal.local"
    ).pathname;
    if (
      !parsed.pathname.startsWith("/") ||
      parsed.pathname.startsWith("//") ||
      decodedPathname.startsWith("//") ||
      decodedPathname.includes("\\") ||
      CONTROL_CHAR_REGEX.test(decodedPathname) ||
      isDisallowedPath(parsed.pathname, disallowedPrefixes) ||
      isDisallowedPath(decodedPathname, disallowedPrefixes) ||
      isDisallowedPath(normalizedDecodedPathname, disallowedPrefixes)
    ) {
      return fallback;
    }

    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
