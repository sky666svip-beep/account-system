import nodemailer, { type Transporter } from "nodemailer";
import { PORTAL_BRAND } from "@/lib/config/portal";
import { DEFAULT_LOCALE, resolveLocale, type Locale } from "@/lib/i18n";
import type { VerificationPurpose } from "@/lib/types";

export interface VerificationEmailInput {
  to: string;
  code: string;
  purpose: VerificationPurpose;
  locale?: Locale;
}

export type MailSenderFn = (input: VerificationEmailInput) => Promise<void>;

interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}

interface MailerGlobalState {
  __portalMailSenderOverride?: MailSenderFn | null;
  __portalSmtpFingerprint?: string;
  __portalSmtpTransporter?: Transporter;
}

const globalState = globalThis as unknown as MailerGlobalState;

interface EmailCopy {
  subject: string;
  badge: string;
  heading: string;
  description: string;
  warning: string;
}

const EMAIL_COPY_ZH: Record<VerificationPurpose, EmailCopy> = {
  register: {
    subject: "【账户门户】注册邮箱验证码",
    badge: "新账户注册",
    heading: "验证您的电子邮箱",
    description:
      "您正在使用此邮箱注册账户门户新账号。请在注册页面输入下方 6 位数字验证码以完成身份核验：",
    warning: "若您未曾发起注册请求，请直接忽略此邮件，无需任何操作。",
  },
  reset_password: {
    subject: "【账户门户】找回密码安全验证码",
    badge: "密码重置",
    heading: "确认重置您的账户密码",
    description:
      "我们收到了该邮箱的密码重置申请。重置成功后所有旧设备将被强制下线，请输入下方 6 位验证码继续操作：",
    warning: "如非本人操作，请立即检查邮箱安全并忽略本邮件，切勿泄露验证码。",
  },
  change_password: {
    subject: "【账户门户】安全中心修改密码验证码",
    badge: "安全中心",
    heading: "验证您的修改密码操作",
    description:
      "您正在安全中心申请修改登录密码。请在页面中输入下方 6 位数字验证码以确认本次敏感操作：",
    warning:
      "如非本人发起，说明您的登录凭据可能存在风险，请立即登录修改密码并排查账号安全。",
  },
};

const EMAIL_COPY_EN: Record<VerificationPurpose, EmailCopy> = {
  register: {
    subject: "[Account Portal] Email Verification Code",
    badge: "REGISTRATION",
    heading: "Verify your email address",
    description:
      "You are creating a new Account Portal account with this email address. Enter the 6-digit verification code below to complete sign-up:",
    warning:
      "If you did not request this registration, you can safely ignore this email.",
  },
  reset_password: {
    subject: "[Account Portal] Password Reset Security Code",
    badge: "PASSWORD RESET",
    heading: "Confirm your password reset",
    description:
      "We received a request to reset the password for your account. All existing sessions will be signed out once reset. Enter the 6-digit code below to continue:",
    warning:
      "If you did not request a password reset, please secure your email account and never share this code.",
  },
  change_password: {
    subject: "[Account Portal] Security Center Verification Code",
    badge: "SECURITY CENTER",
    heading: "Verify your password change",
    description:
      "You requested a password change in Security Center. Enter the 6-digit verification code below to authorize this sensitive action:",
    warning:
      "If you did not initiate this change, your credentials may be compromised. Sign in immediately to review your active sessions.",
  },
};

function readSmtpConfig(): SmtpConfig {
  const host = process.env.SMTP_SERVER?.trim();
  const rawPort = process.env.SMTP_PORT?.trim() || "465";
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  const port = Number.parseInt(rawPort, 10);

  if (!host || !user || !pass || Number.isNaN(port) || port <= 0) {
    throw new Error(
      "SMTP 邮件服务配置不完整，请检查 SMTP_SERVER、SMTP_PORT、SMTP_USER 与 SMTP_PASS 环境变量"
    );
  }

  return {
    host,
    port,
    secure: port === 465,
    user,
    pass,
  };
}

function getTransporter(config: SmtpConfig): Transporter {
  const fingerprint = `${config.host}:${config.port}:${config.user}:${config.pass}`;
  if (
    globalState.__portalSmtpTransporter &&
    globalState.__portalSmtpFingerprint === fingerprint
  ) {
    return globalState.__portalSmtpTransporter;
  }

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.user,
      pass: config.pass,
    },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });

  globalState.__portalSmtpFingerprint = fingerprint;
  globalState.__portalSmtpTransporter = transporter;
  return transporter;
}

/** 渲染瑞士极简高对比中英文双语 HTML + 纯文本验证码邮件（自动适配白标品牌名称） */
export function buildVerificationEmailContent(params: {
  code: string;
  purpose: VerificationPurpose;
  locale?: Locale;
}): { subject: string; text: string; html: string } {
  const locale = resolveLocale(params.locale ?? DEFAULT_LOCALE);
  const brandCode = PORTAL_BRAND.code;
  const spacedCode = params.code.split("").join(" ");

  if (locale === "en") {
    const copy = EMAIL_COPY_EN[params.purpose];
    const brandName = PORTAL_BRAND.nameEn;
    const subject = copy.subject.replace("Account Portal", brandName);
    const description = copy.description.replace("Account Portal", brandName);

    const text = [
      `[${brandName} · ${copy.badge}]`,
      "",
      copy.heading,
      description,
      "",
      `Verification code: ${params.code}`,
      "Valid for 5 minutes (single-use; automatically invalidated after 5 wrong attempts).",
      "",
      `Security notice: ${copy.warning}`,
    ].join("\n");

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${subject}</title>
</head>
<body style="margin:0;padding:32px 16px;background-color:#FAFAFA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Helvetica,Arial,sans-serif;color:#09090B;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background-color:#FFFFFF;border:1px solid #E4E4E7;border-radius:8px;overflow:hidden;">
    <tr>
      <td style="height:4px;background-color:#059669;font-size:0;line-height:0;">&nbsp;</td>
    </tr>
    <tr>
      <td style="padding:32px 32px 24px 32px;">
        <div style="display:inline-block;padding:4px 10px;border:1px solid #E4E4E7;border-radius:4px;background-color:#FAFAFA;color:#059669;font-size:12px;font-weight:600;letter-spacing:0.04em;">
          ${brandCode} · ${copy.badge}
        </div>
        <h1 style="margin:18px 0 10px 0;font-size:20px;line-height:1.4;font-weight:600;color:#09090B;letter-spacing:-0.01em;">
          ${copy.heading}
        </h1>
        <p style="margin:0 0 24px 0;font-size:14px;line-height:1.7;color:#52525B;">
          ${description}
        </p>
        <div style="padding:20px 24px;background-color:#FAFAFA;border:1px solid #E4E4E7;border-radius:6px;text-align:center;">
          <div style="font-family:'JetBrains Mono','SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:0.24em;color:#09090B;line-height:1.2;">
            ${spacedCode}
          </div>
          <div style="margin-top:10px;font-size:12px;color:#52525B;">
            <strong style="color:#059669;">Valid for 5 minutes</strong> · Single-use · Do not share this code
          </div>
        </div>
        <div style="margin-top:24px;padding-top:16px;border-top:1px solid #E4E4E7;font-size:12px;line-height:1.6;color:#71717A;">
          <p style="margin:0;">${copy.warning}</p>
          <p style="margin:8px 0 0 0;color:#A1A1AA;">This is an automated security email from ${brandName}. Please do not reply.</p>
        </div>
      </td>
    </tr>
  </table>
</body>
</html>`;

    return { subject, text, html };
  }

  const copy = EMAIL_COPY_ZH[params.purpose];
  const brandName = PORTAL_BRAND.name;
  const subject = copy.subject.replace("账户门户", brandName);
  const description = copy.description.replace("账户门户", brandName);

  const text = [
    `【${brandName} · ${copy.badge}】`,
    "",
    copy.heading,
    description,
    "",
    `验证码：${params.code}`,
    "有效期：5 分钟（仅限一次性使用，连续错误 5 次自动失效）",
    "",
    `安全提醒：${copy.warning}`,
  ].join("\n");

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${subject}</title>
</head>
<body style="margin:0;padding:32px 16px;background-color:#FAFAFA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#09090B;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background-color:#FFFFFF;border:1px solid #E4E4E7;border-radius:8px;overflow:hidden;">
    <tr>
      <td style="height:4px;background-color:#059669;font-size:0;line-height:0;">&nbsp;</td>
    </tr>
    <tr>
      <td style="padding:32px 32px 24px 32px;">
        <div style="display:inline-block;padding:4px 10px;border:1px solid #E4E4E7;border-radius:4px;background-color:#FAFAFA;color:#059669;font-size:12px;font-weight:600;letter-spacing:0.04em;">
          ${brandCode} · ${copy.badge}
        </div>
        <h1 style="margin:18px 0 10px 0;font-size:20px;line-height:1.4;font-weight:600;color:#09090B;letter-spacing:-0.01em;">
          ${copy.heading}
        </h1>
        <p style="margin:0 0 24px 0;font-size:14px;line-height:1.7;color:#52525B;">
          ${description}
        </p>
        <div style="padding:20px 24px;background-color:#FAFAFA;border:1px solid #E4E4E7;border-radius:6px;text-align:center;">
          <div style="font-family:'JetBrains Mono','SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:0.24em;color:#09090B;line-height:1.2;">
            ${spacedCode}
          </div>
          <div style="margin-top:10px;font-size:12px;color:#52525B;">
            验证码 <strong style="color:#059669;">5 分钟内有效</strong> · 一次性验证 · 切勿向他人泄露
          </div>
        </div>
        <div style="margin-top:24px;padding-top:16px;border-top:1px solid #E4E4E7;font-size:12px;line-height:1.6;color:#71717A;">
          <p style="margin:0;">${copy.warning}</p>
          <p style="margin:8px 0 0 0;color:#A1A1AA;">此邮件由 ${brandName} 系统自动发送，请勿直接回复。</p>
        </div>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, text, html };
}

/** 注入或清理测试发信器（供 Vitest 单测拦截外网 SMTP 请求） */
export function setMailSenderForTest(sender: MailSenderFn | null): void {
  globalState.__portalMailSenderOverride = sender;
}

/** 通过标准 SMTP 服务（兼容 QQ / 163 / AWS SES / Resend / Gmail 等，或测试注入发信器）投递 6 位双语验证码 */
export async function sendVerificationEmail(
  input: VerificationEmailInput
): Promise<void> {
  const locale = resolveLocale(input.locale ?? DEFAULT_LOCALE);

  if (globalState.__portalMailSenderOverride) {
    await globalState.__portalMailSenderOverride({ ...input, locale });
    return;
  }

  const config = readSmtpConfig();
  const transporter = getTransporter(config);
  const { subject, text, html } = buildVerificationEmailContent({
    code: input.code,
    purpose: input.purpose,
    locale,
  });

  const senderName = locale === "en" ? PORTAL_BRAND.nameEn : PORTAL_BRAND.name;

  // 标准 SMTP（含 QQ/163 等）普遍要求发件地址与认证账号 SMTP_USER 保持一致
  await transporter.sendMail({
    from: `${senderName} <${config.user}>`,
    to: input.to,
    subject,
    text,
    html,
  });
}
