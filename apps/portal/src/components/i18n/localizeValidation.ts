import type { Dictionary, Locale } from "@/lib/i18n";

/**
 * 将共享 Zod Schema 与服务端返回的中文校验消息按当前语言映射为对应双语提示，
 * 确保英文模式下客户端与服务端字段级校验零残留中文。
 */
export function localizeValidationMessage(
  rawMessage: string,
  locale: Locale,
  t: Dictionary
): string {
  if (locale === "zh") return rawMessage;
  const v = t.auth.validation;

  if (
    rawMessage.includes("已被注册") ||
    rawMessage.includes("已存在") ||
    rawMessage.includes("已注册")
  ) {
    return v.emailAlreadyExists;
  }
  if (rawMessage.includes("请输入邮箱") || rawMessage.includes("邮箱地址不能为空")) {
    return v.emailRequired;
  }
  if (rawMessage.includes("主流邮箱") || rawMessage.includes("临时邮箱")) {
    return v.emailDomainNotAllowed;
  }
  if (rawMessage.includes("有效的邮箱") || rawMessage.includes("邮箱地址长度")) {
    return v.emailInvalid;
  }
  if (rawMessage.includes("当前密码")) {
    if (rawMessage.includes("相同")) return v.sameAsCurrentPassword;
    if (rawMessage.includes("不正确") || rawMessage.includes("错误")) {
      return v.invalidCurrentPassword;
    }
    return v.currentPasswordRequired;
  }
  if (rawMessage.includes("再次输入")) {
    return v.confirmPasswordRequired;
  }
  if (rawMessage.includes("两次输入") || rawMessage.includes("不一致")) {
    return v.passwordMismatch;
  }
  if (rawMessage.includes("至少为 6 位")) return v.passwordMin6;
  if (rawMessage.includes("至少为 8 位")) return v.passwordMin8;
  if (rawMessage.includes("超过 64 位")) return v.passwordMax64;
  if (rawMessage.includes("超过 128 位")) return v.passwordMax128;
  if (rawMessage.includes("空格") || rawMessage.includes("空白")) {
    return v.passwordNoWhitespace;
  }
  if (rawMessage.includes("大写字母")) return v.passwordNeedUpper;
  if (rawMessage.includes("小写字母")) return v.passwordNeedLower;
  if (rawMessage.includes("数字") && rawMessage.includes("密码")) {
    return v.passwordNeedNumber;
  }
  if (rawMessage.includes("请输入登录密码") || rawMessage.includes("请输入密码")) {
    return v.passwordRequired;
  }
  if (rawMessage.includes("验证码")) return v.codeInvalid;
  if (rawMessage.includes("显示名称")) {
    return rawMessage.includes("超过")
      ? v.displayNameTooLong
      : v.displayNameRequired;
  }
  if (rawMessage.includes("简介")) return v.bioTooLong;
  if (rawMessage.includes("时区")) return v.timezoneInvalid;

  return rawMessage;
}

/** 批量本地化后端返回的 fieldErrors 字典 */
export function localizeFieldErrors<K extends string>(
  fieldErrors: Record<string, string> | undefined,
  locale: Locale,
  t: Dictionary
): Partial<Record<K, string>> {
  if (!fieldErrors) return {};
  const result: Partial<Record<K, string>> = {};
  for (const [key, msg] of Object.entries(fieldErrors)) {
    if (msg) {
      result[key as K] = localizeValidationMessage(msg, locale, t);
    }
  }
  return result;
}
