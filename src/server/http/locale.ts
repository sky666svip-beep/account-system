import { PORTAL_BRAND } from "@/lib/config/portal";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n";

function parseLocaleToken(raw: string | undefined | null): Locale | null {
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
 * 解析服务端请求语言偏好：
 * 1. 优先读取请求 Cookie 中的 localeCookieName（默认 portal_locale）
 * 2. 未设置时回退解析 Accept-Language 首选语言（以 en 开头返回 en）
 * 3. 缺省保持默认 zh，确保未携带语言信息的既有调用 100% 向后兼容
 */
export function resolveRequestLocale(request?: Request): Locale {
  if (!request) {
    return DEFAULT_LOCALE;
  }

  const cookieName =
    process.env.NEXT_PUBLIC_LOCALE_COOKIE_NAME?.trim() ||
    PORTAL_BRAND.localeCookieName;

  const cookieValue = readCookieFromHeader(
    request.headers.get("cookie"),
    cookieName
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
