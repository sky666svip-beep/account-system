"use client";

import * as React from "react";
import { Send } from "lucide-react";
import { formatMessage } from "@/lib/i18n";
import { useLocale } from "@/components/layout/LocaleProvider";
import { Button } from "@account-system/shared/ui";
import { cn } from "@account-system/shared/utils";

export interface SendCodeOutcome {
  /** 是否触发冷却倒计时（发送成功或服务端返回限流冷却秒数时为 true） */
  startCooldown: boolean;
  cooldownSeconds?: number;
}

interface SendCodeButtonProps {
  onSend: () => Promise<SendCodeOutcome>;
  disabled?: boolean;
  idleText?: string;
  resendText?: string;
  className?: string;
}

const DEFAULT_COOLDOWN_SECONDS = 60;

/** 发送邮箱验证码按钮（支持双语、加载态锁定与 60s 等宽数字倒计时） */
export function SendCodeButton({
  onSend,
  disabled = false,
  idleText,
  resendText,
  className,
}: SendCodeButtonProps) {
  const { t } = useLocale();
  const [isSending, setIsSending] = React.useState(false);
  const [remainingSeconds, setRemainingSeconds] = React.useState(0);
  const [hasSentOnce, setHasSentOnce] = React.useState(false);

  React.useEffect(() => {
    if (remainingSeconds <= 0) return;

    const timer = window.setInterval(() => {
      setRemainingSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    return () => window.clearInterval(timer);
  }, [remainingSeconds]);

  const handleClick = async () => {
    if (disabled || isSending || remainingSeconds > 0) return;

    setIsSending(true);
    try {
      const outcome = await onSend();
      if (outcome.startCooldown) {
        const seconds = Math.max(
          1,
          Math.floor(outcome.cooldownSeconds ?? DEFAULT_COOLDOWN_SECONDS)
        );
        setRemainingSeconds(seconds);
        setHasSentOnce(true);
      }
    } finally {
      setIsSending(false);
    }
  };

  const isCoolingDown = remainingSeconds > 0;
  const resolvedIdle = idleText ?? t.auth.sendCode;
  const resolvedResend = resendText ?? t.auth.sendCode;

  return (
    <Button
      type="button"
      variant="secondary"
      size="md"
      onClick={() => void handleClick()}
      disabled={disabled || isCoolingDown}
      isLoading={isSending}
      loadingText={t.auth.sendingCode}
      className={cn("shrink-0 min-w-[116px]", className)}
    >
      {isCoolingDown ? (
        <span className="tabular-mono">
          {formatMessage(t.auth.resendIn, { seconds: remainingSeconds })}
        </span>
      ) : (
        <>
          <Send className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{hasSentOnce ? resolvedResend : resolvedIdle}</span>
        </>
      )}
    </Button>
  );
}
