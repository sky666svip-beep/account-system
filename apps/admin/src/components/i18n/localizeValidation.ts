import type { AdminDictionary, Locale } from "@/lib/i18n";

/**
 * 将共享 Zod Schema 与服务端返回的中文校验提示按当前语言本地化，确保英文模式零中文残留
 */
export function localizeValidationMessage(
  rawMessage: string,
  locale: Locale,
  t: AdminDictionary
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
  if (rawMessage.includes("再次输入")) return v.confirmPasswordRequired;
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
  if (rawMessage.includes("管理员姓名")) {
    return rawMessage.includes("超过") ? v.displayNameTooLong : v.adminNameRequired;
  }
  if (rawMessage.includes("显示名称")) {
    return rawMessage.includes("超过") ? v.displayNameTooLong : v.displayNameRequired;
  }
  if (rawMessage.includes("简介")) return v.bioTooLong;
  if (rawMessage.includes("时区")) return v.timezoneInvalid;
  if (rawMessage.includes("头像")) return v.avatarUrlInvalid;
  if (rawMessage.includes("备注")) return v.reasonTooLong;
  if (rawMessage.includes("角色")) return v.roleRequired;
  if (rawMessage.includes("端点名称")) {
    return rawMessage.includes("超过")
      ? v.webhookNameTooLong
      : v.webhookNameRequired;
  }
  if (rawMessage.includes("Webhook 目标地址")) {
    if (rawMessage.includes("超过")) return v.webhookUrlTooLong;
    if (rawMessage.includes("合法")) return v.webhookUrlInvalid;
    return v.webhookUrlRequired;
  }
  if (rawMessage.includes("Webhook 事件") || rawMessage.includes("订阅")) {
    return v.webhookEventsRequired;
  }
  if (rawMessage.includes("端点说明")) return v.webhookDescriptionTooLong;
  if (rawMessage.includes("超时时间")) return v.webhookTimeoutRange;
  if (rawMessage.includes("最大重试次数")) return v.webhookRetriesRange;

  return rawMessage;
}

/** 批量本地化后端或 Zod 返回的字段级错误字典 */
export function localizeFieldErrors<K extends string>(
  fieldErrors: Record<string, string> | undefined,
  locale: Locale,
  t: AdminDictionary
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
