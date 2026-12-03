"use client";

import * as React from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { cn } from "../utils";

export type ToastTone = "success" | "error" | "info";

interface ToastItem {
  id: string;
  title: string;
  description?: string;
  tone: ToastTone;
}

export interface ToastContextValue {
  show: (
    title: string,
    options?: { description?: string; tone?: ToastTone }
  ) => void;
  success: (title: string, description?: string) => void;
  error: (title: string, description?: string) => void;
  info: (title: string, description?: string) => void;
}

export interface ToastProviderProps {
  children: React.ReactNode;
  /** 关闭按钮无障碍文案（默认“关闭”，允许各子应用按 i18n 注入） */
  closeLabel?: string;
}

const ToastContext = React.createContext<ToastContextValue | null>(null);

const TOAST_DURATION_MS = 3500;

const TONE_ICON_MAP: Record<
  ToastTone,
  React.ComponentType<{ className?: string }>
> = {
  success: CheckCircle2,
  error: AlertCircle,
  info: Info,
};

const TONE_ACCENT_MAP: Record<ToastTone, string> = {
  success: "text-accent-text",
  error: "text-danger-text",
  info: "text-ink",
};

/** 轻量全局通知容器，遵循瑞士极简 1px 边框风格，与具体应用 LocaleProvider 解耦 */
export function ToastProvider({
  children,
  closeLabel = "关闭",
}: ToastProviderProps) {
  const [toasts, setToasts] = React.useState<ToastItem[]>([]);
  const timersRef = React.useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );

  const dismiss = React.useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const show = React.useCallback(
    (title: string, options?: { description?: string; tone?: ToastTone }) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const tone = options?.tone ?? "info";

      setToasts((prev) => [
        ...prev.slice(-3),
        { id, title, description: options?.description, tone },
      ]);

      const timer = setTimeout(() => {
        dismiss(id);
      }, TOAST_DURATION_MS);
      timersRef.current.set(id, timer);
    },
    [dismiss]
  );

  React.useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const value = React.useMemo<ToastContextValue>(
    () => ({
      show,
      success: (title, description) =>
        show(title, { description, tone: "success" }),
      error: (title, description) => show(title, { description, tone: "error" }),
      info: (title, description) => show(title, { description, tone: "info" }),
    }),
    [show]
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2 sm:right-6 sm:bottom-6"
      >
        {toasts.map((item) => {
          const Icon = TONE_ICON_MAP[item.tone];
          return (
            <div
              key={item.id}
              role="status"
              className={cn(
                "pointer-events-auto flex items-start gap-3 rounded-lg border border-hairline bg-surface px-4 py-3 text-ink",
                "shadow-sm transition-all duration-150 ease-out"
              )}
            >
              <Icon
                className={cn(
                  "mt-0.5 h-4 w-4 shrink-0",
                  TONE_ACCENT_MAP[item.tone]
                )}
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium leading-snug text-ink">
                  {item.title}
                </p>
                {item.description ? (
                  <p className="mt-0.5 text-xs leading-relaxed text-ink-secondary">
                    {item.description}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => dismiss(item.id)}
                aria-label={closeLabel}
                className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors duration-150 hover:bg-surface-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

/** 读取全局 Toast 方法 */
export function useToast(): ToastContextValue {
  const ctx = React.useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast 必须在 ToastProvider 内部使用");
  }
  return ctx;
}
