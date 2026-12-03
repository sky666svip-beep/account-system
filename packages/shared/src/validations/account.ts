import { z } from "zod";

export interface TimezoneOption {
  readonly value: string;
  readonly label: string;
  readonly labelEn: string;
}

/** 常用 IANA 时区选项列表（内置中英文标签，供双端单源复用） */
export const TIMEZONE_OPTIONS: readonly TimezoneOption[] = [
  {
    value: "Asia/Shanghai",
    label: "中国标准时间 (UTC+08:00) · 上海",
    labelEn: "China Standard Time (UTC+08:00) · Shanghai",
  },
  {
    value: "Asia/Hong_Kong",
    label: "香港时间 (UTC+08:00) · 香港",
    labelEn: "Hong Kong Time (UTC+08:00) · Hong Kong",
  },
  {
    value: "Asia/Singapore",
    label: "新加坡时间 (UTC+08:00) · 新加坡",
    labelEn: "Singapore Time (UTC+08:00) · Singapore",
  },
  {
    value: "Asia/Tokyo",
    label: "日本标准时间 (UTC+09:00) · 东京",
    labelEn: "Japan Standard Time (UTC+09:00) · Tokyo",
  },
  {
    value: "UTC",
    label: "协调世界时 (UTC+00:00) · UTC",
    labelEn: "Coordinated Universal Time (UTC+00:00) · UTC",
  },
  {
    value: "Europe/London",
    label: "格林威治时间 (UTC+00:00) · 伦敦",
    labelEn: "Greenwich Mean Time (UTC+00:00) · London",
  },
  {
    value: "Europe/Berlin",
    label: "中欧时间 (UTC+01:00) · 柏林",
    labelEn: "Central European Time (UTC+01:00) · Berlin",
  },
  {
    value: "America/New_York",
    label: "美国东部时间 (UTC-05:00) · 纽约",
    labelEn: "Eastern Time (UTC-05:00) · New York",
  },
  {
    value: "America/Los_Angeles",
    label: "美国太平洋时间 (UTC-08:00) · 洛杉矶",
    labelEn: "Pacific Time (UTC-08:00) · Los Angeles",
  },
  {
    value: "Australia/Sydney",
    label: "澳大利亚东部时间 (UTC+10:00) · 悉尼",
    labelEn: "Australian Eastern Time (UTC+10:00) · Sydney",
  },
] as const;

export function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function isValidTimezone(value: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const avatarUrlSchema = z
  .string()
  .trim()
  .max(512, "头像地址长度不能超过 512 个字符")
  .refine(
    (value) => value === "" || isValidHttpUrl(value),
    "头像地址必须是有效的 http 或 https 链接"
  )
  .nullable()
  .optional();

/** 更新账户基本资料的前后端同构校验规则（通用中性身份模型） */
export const updateProfileSchema = z.object({
  displayName: z
    .string({ required_error: "请输入显示名称" })
    .trim()
    .min(1, "显示名称不能为空")
    .max(64, "显示名称不能超过 64 个字符"),
  timezone: z
    .string({ required_error: "请选择时区" })
    .trim()
    .min(1, "请选择有效时区")
    .max(64, "时区标识符不能超过 64 个字符")
    .refine(isValidTimezone, "请输入有效的 IANA 时区"),
  bio: z
    .string()
    .trim()
    .max(280, "个人简介不能超过 280 个字符")
    .default(""),
  avatarUrl: avatarUrlSchema,
});

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
export type UpdateProfileFormValues = z.input<typeof updateProfileSchema>;
