import type { SharedLocale } from "../types";

const DEFAULT_LOCALE: SharedLocale = "zh";
const DEFAULT_LOCALE_COOKIE_NAME = "portal_locale";

function parseLocaleToken(raw: string | undefined | null): SharedLocale | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === "en" ||
    normalized.startsWith("en-") ||
    normalized.startsWith("en_")
  ) {
    return "en";
  }
  if (
    normalized === "zh" ||
    normalized.startsWith("zh-") ||
    normalized.startsWith("zh_")
  ) {
    return "zh";
  }
  return null;
}

function readCookieFromHeader(
  cookieHeader: string | null,
  cookieName: string
): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eqIndex = pair.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = pair.slice(0, eqIndex).trim();
    if (key === cookieName) {
      const rawValue = pair.slice(eqIndex + 1).trim();
      try {
        return decodeURIComponent(rawValue);
      } catch {
        return rawValue;
      }
    }
  }
  return null;
}

/**
 * 解析服务端请求语言偏好（泛化支持自定义 cookieName，默认 portal_locale）：
 * 1. 优先读取请求 Cookie 中的目标语言 Cookie
 * 2. 未设置时回退解析 Accept-Language 首选语言
 * 3. 缺省保持默认 zh，确保未携带语言信息的调用 100% 向后兼容
 */
export function resolveRequestLocale(
  request?: Request,
  cookieName?: string
): SharedLocale {
  if (!request) {
    return DEFAULT_LOCALE;
  }

  const resolvedCookieName =
    cookieName?.trim() ||
    process.env.NEXT_PUBLIC_LOCALE_COOKIE_NAME?.trim() ||
    DEFAULT_LOCALE_COOKIE_NAME;

  const cookieValue = readCookieFromHeader(
    request.headers.get("cookie"),
    resolvedCookieName
  );
  const fromCookie = parseLocaleToken(cookieValue);
  if (fromCookie) {
    return fromCookie;
  }

  const acceptLanguage = request.headers.get("accept-language");
  if (acceptLanguage) {
    const primaryTag = acceptLanguage.split(",")[0]?.split(";")[0]?.trim();
    const fromHeader = parseLocaleToken(primaryTag);
    if (fromHeader) {
      return fromHeader;
    }
  }

  return DEFAULT_LOCALE;
}
