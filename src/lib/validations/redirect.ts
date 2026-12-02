const DISALLOWED_REDIRECT_PREFIXES = [
  "/login",
  "/register",
  "/forgot-password",
  "/api",
] as const;

const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const PROTOCOL_PREFIX_REGEX = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function isDisallowedPath(pathname: string): boolean {
  const normalized = pathname.toLowerCase();
  return DISALLOWED_REDIRECT_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`)
  );
}

/**
 * 净化登录/注册后的站内回跳路径，严格防御开放重定向（Open Redirect）与重定向死循环
 * 仅允许单斜杠开头的安全站内相对路径，非法输入统一回落至 fallback（默认 /dashboard）
 */
export function sanitizeRedirectPath(
  rawPath: string | null | undefined,
  fallback = "/dashboard"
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
    if (
      !parsed.pathname.startsWith("/") ||
      parsed.pathname.startsWith("//") ||
      decodedPathname.startsWith("//") ||
      decodedPathname.includes("\\") ||
      CONTROL_CHAR_REGEX.test(decodedPathname) ||
      isDisallowedPath(parsed.pathname)
    ) {
      return fallback;
    }

    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
