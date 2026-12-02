"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { getLocalizedApiError } from "@/lib/i18n";
import type { AccountProfile, ApiResponse } from "@/lib/types";
import { useLocale } from "@/components/layout/LocaleProvider";
import type { DashboardSection } from "@/components/layout/Sidebar";
import { useToast } from "@/components/ui/Toast";

interface DashboardAccountContextValue {
  account: AccountProfile | null;
  isLoading: boolean;
  error: string | null;
  activeSection: DashboardSection;
  setAccount: (next: AccountProfile) => void;
  refreshAccount: () => Promise<void>;
  selectSection: (section: DashboardSection) => void;
  logout: () => Promise<void>;
  isLoggingOut: boolean;
}

const DashboardAccountContext =
  React.createContext<DashboardAccountContextValue | null>(null);

/** 仪表盘全局账户状态上下文，保障侧边栏、顶栏、概览卡片、资料表单与安全中心实时联动 */
export function DashboardAccountProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const toast = useToast();
  const { locale, t } = useLocale();

  const localeRef = React.useRef(locale);
  const dictRef = React.useRef(t);
  localeRef.current = locale;
  dictRef.current = t;

  const [account, setAccountState] = React.useState<AccountProfile | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [activeSection, setActiveSection] =
    React.useState<DashboardSection>("overview");
  const [isLoggingOut, setIsLoggingOut] = React.useState(false);

  const fetchAccount = React.useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const response = await fetch("/api/account", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });

      if (response.status === 401) {
        router.replace("/login");
        router.refresh();
        return;
      }

      const payload = (await response.json()) as ApiResponse<AccountProfile>;
      if (!response.ok || !payload.ok) {
        setError(
          !payload.ok
            ? getLocalizedApiError(
                payload.error.code,
                payload.error.message,
                localeRef.current
              )
            : dictRef.current.dashboard.loadAccountError
        );
        return;
      }

      setAccountState(payload.data);
    } catch {
      setError(dictRef.current.common.networkError);
    } finally {
      setIsLoading(false);
    }
  }, [router]);

  React.useEffect(() => {
    void fetchAccount();
  }, [fetchAccount]);

  React.useEffect(() => {
    if (!account || pathname !== "/dashboard") return;

    if (window.location.hash === "#profile") {
      setActiveSection("profile");
      const target = document.getElementById("profile");
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    } else {
      setActiveSection("overview");
    }

    const handleScroll = () => {
      const profileEl = document.getElementById("profile");
      if (!profileEl) return;
      const rect = profileEl.getBoundingClientRect();
      setActiveSection(rect.top <= 160 ? "profile" : "overview");
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, [account, pathname]);

  const selectSection = React.useCallback(
    (section: DashboardSection) => {
      setActiveSection(section);
      if (pathname !== "/dashboard") {
        router.push(section === "profile" ? "/dashboard#profile" : "/dashboard");
        return;
      }
      const target = document.getElementById(section);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    },
    [pathname, router]
  );

  const setAccount = React.useCallback((next: AccountProfile) => {
    setAccountState(next);
  }, []);

  const logout = React.useCallback(async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);

    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });
      toast.info(dictRef.current.dashboard.logoutSuccessToast);
    } catch {
      toast.info(dictRef.current.dashboard.logoutSuccessToast);
    } finally {
      setAccountState(null);
      router.replace("/login");
      router.refresh();
    }
  }, [isLoggingOut, router, toast]);

  const value = React.useMemo<DashboardAccountContextValue>(
    () => ({
      account,
      isLoading,
      error,
      activeSection,
      setAccount,
      refreshAccount: fetchAccount,
      selectSection,
      logout,
      isLoggingOut,
    }),
    [
      account,
      isLoading,
      error,
      activeSection,
      setAccount,
      fetchAccount,
      selectSection,
      logout,
      isLoggingOut,
    ]
  );

  return (
    <DashboardAccountContext.Provider value={value}>
      {children}
    </DashboardAccountContext.Provider>
  );
}

/** 读取仪表盘账户状态与操作方法 */
export function useDashboardAccount(): DashboardAccountContextValue {
  const ctx = React.useContext(DashboardAccountContext);
  if (!ctx) {
    throw new Error("useDashboardAccount 必须在 DashboardAccountProvider 内部使用");
  }
  return ctx;
}
