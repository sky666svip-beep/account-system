import { z } from "zod";
import {
  getAllowedEmailDomainsHint,
  isAllowedRegistrationEmail,
} from "./email-policy";

export const normalizedEmailSchema = z
  .string({ required_error: "请输入邮箱地址" })
  .trim()
  .toLowerCase()
  .min(1, "请输入邮箱地址")
  .max(255, "邮箱地址长度不能超过 255 个字符")
  .email("请输入有效的邮箱地址");

/** 登录请求前后端同构校验规则（兼容存量历史账号） */
export const loginSchema = z.object({
  email: normalizedEmailSchema,
  password: z
    .string({ required_error: "请输入登录密码" })
    .min(6, "密码长度至少为 6 位")
    .max(128, "密码长度不能超过 128 位"),
});

export type LoginInput = z.infer<typeof loginSchema>;

/** 邮箱验证码业务场景枚举 */
export const verificationPurposeSchema = z.enum([
  "register",
  "reset_password",
  "change_password",
]);

/** 公开（未登录）接口允许请求的验证码场景 */
export const publicVerificationPurposeSchema = z.enum([
  "register",
  "reset_password",
]);

/** 6 位数字邮箱验证码校验规则 */
export const otpCodeSchema = z
  .string({ required_error: "请输入 6 位数字验证码" })
  .trim()
  .regex(/^\d{6}$/, "验证码必须为 6 位数字");

/** 注册、找回与修改密码统一的强密码策略：8～64 位、无空白、含大小写字母与数字 */
export const strongPasswordSchema = z
  .string({ required_error: "请输入密码" })
  .min(8, "密码长度至少为 8 位")
  .max(64, "密码长度不能超过 64 位")
  .refine((value) => !/\s/.test(value), "密码不能包含空格或空白字符")
  .refine((value) => /[A-Z]/.test(value), "密码必须包含至少 1 个大写字母")
  .refine((value) => /[a-z]/.test(value), "密码必须包含至少 1 个小写字母")
  .refine((value) => /\d/.test(value), "密码必须包含至少 1 个数字");

export type PasswordStrengthLevel = "weak" | "medium" | "strong";

export interface PasswordStrengthChecks {
  length: boolean;
  hasUpper: boolean;
  hasLower: boolean;
  hasNumber: boolean;
  noWhitespace: boolean;
}

export interface PasswordStrengthEvaluation {
  /** 0～100 强度得分，便于进度条渲染 */
  score: number;
  level: PasswordStrengthLevel;
  checks: PasswordStrengthChecks;
}

/** 实时密码强度评估纯函数（供前端强度条与规则清单复用） */
export function evaluatePasswordStrength(
  password: string
): PasswordStrengthEvaluation {
  const checks: PasswordStrengthChecks = {
    length: password.length >= 8 && password.length <= 64,
    hasUpper: /[A-Z]/.test(password),
    hasLower: /[a-z]/.test(password),
    hasNumber: /\d/.test(password),
    noWhitespace: !/\s/.test(password),
  };

  if (password.length === 0) {
    return { score: 0, level: "weak", checks };
  }

  const passedCore = [
    checks.length,
    checks.hasUpper,
    checks.hasLower,
    checks.hasNumber,
  ].filter(Boolean).length;

  if (!checks.noWhitespace) {
    return { score: Math.min(25, passedCore * 10), level: "weak", checks };
  }

  if (passedCore < 4) {
    return {
      score: passedCore * 20,
      level: passedCore >= 3 ? "medium" : "weak",
      checks,
    };
  }

  const hasSpecial = /[^A-Za-z0-9\s]/.test(password);
  const isLong = password.length >= 12;
  const bonus = (isLong ? 10 : 0) + (hasSpecial ? 10 : 0);
  const score = 80 + bonus;

  return {
    score,
    level: bonus > 0 ? "strong" : "medium",
    checks,
  };
}

/** 公开场景发送邮箱验证码请求校验（注册场景执行主流邮箱白名单） */
export const sendCodeSchema = z
  .object({
    email: normalizedEmailSchema,
    purpose: publicVerificationPurposeSchema,
  })
  .superRefine((data, ctx) => {
    if (
      data.purpose === "register" &&
      !isAllowedRegistrationEmail(data.email)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["email"],
        message: getAllowedEmailDomainsHint(),
      });
    }
  });

export type SendCodeInput = z.infer<typeof sendCodeSchema>;

/** 新用户自助注册请求校验（含主流邮箱白名单与两次密码一致校验） */
export const registerSchema = z
  .object({
    email: normalizedEmailSchema.refine(
      (value) => isAllowedRegistrationEmail(value),
      getAllowedEmailDomainsHint()
    ),
    code: otpCodeSchema,
    password: strongPasswordSchema,
    confirmPassword: z
      .string({ required_error: "请再次输入密码" })
      .min(1, "请再次输入密码"),
    displayName: z
      .string({ required_error: "请输入显示名称" })
      .trim()
      .min(1, "显示名称不能为空")
      .max(64, "显示名称不能超过 64 个字符"),
  })
  .superRefine((data, ctx) => {
    if (data.password !== data.confirmPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["confirmPassword"],
        message: "两次输入的密码不一致",
      });
    }
  });

export type RegisterInput = z.infer<typeof registerSchema>;

/** 找回并重置密码请求校验（兼容存量历史账号邮箱） */
export const resetPasswordSchema = z
  .object({
    email: normalizedEmailSchema,
    code: otpCodeSchema,
    newPassword: strongPasswordSchema,
    confirmPassword: z
      .string({ required_error: "请再次输入新密码" })
      .min(1, "请再次输入新密码"),
  })
  .superRefine((data, ctx) => {
    if (data.newPassword !== data.confirmPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["confirmPassword"],
        message: "两次输入的密码不一致",
      });
    }
  });

export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

/** 已登录安全中心修改密码请求校验（新旧密码不能相同且两次输入一致） */
export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string({ required_error: "请输入当前密码" })
      .min(1, "请输入当前密码")
      .max(128, "密码长度不能超过 128 位"),
    code: otpCodeSchema,
    newPassword: strongPasswordSchema,
    confirmPassword: z
      .string({ required_error: "请再次输入新密码" })
      .min(1, "请再次输入新密码"),
  })
  .superRefine((data, ctx) => {
    if (data.newPassword === data.currentPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["newPassword"],
        message: "新密码不能与当前密码相同",
      });
    }
    if (data.newPassword !== data.confirmPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["confirmPassword"],
        message: "两次输入的密码不一致",
      });
    }
  });

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
