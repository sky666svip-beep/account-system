"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import type { AdminProfile } from "@account-system/shared/types";
import {
  AdminApiError,
  adminFetch,
  isAbortError,
  registerUnauthorizedHandler,
} from "@/lib/api-client";
import {
  broadcastAdminAuthEvent,
  subscribeAdminAuthEvents,
} from "@/lib/auth-sync";
import { getLocalizedApiError } from "@/lib/i18n";
import { useLocale } from "@/components/layout/LocaleProvider";
import { useToast } from "@/components/ui/Toast";

interface AdminSessionContextValue {
  admin: AdminProfile | null;
  isLoading: boolean;
  error: string | null;
  refreshAdmin: () => Promise<void>;
  logout: () => Promise<void>;
  isLoggingOut: boolean;
}

const AdminSessionContext =
  React.createContext<AdminSessionContextValue | null>(null);

/** 后台全局管理员会话上下文：统一管理当前身份、401 净化回跳与跨标签页登出同步 */
export function AdminSessionProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const toast = useToast();
  const { locale, t } = useLocale();

  const localeRef = React.useRef(locale);
  const dictRef = React.useRef(t);
  const isLoggingOutRef = React.useRef(false);
  const redirected401Ref = React.useRef(false);
  localeRef.current = locale;
  dictRef.current = t;

  const [admin, setAdmin] = React.useState<AdminProfile | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [isLoggingOut, setIsLoggingOut] = React.useState(false);

  // 注册全局 401 回调，保证控制台任意子页面令牌失效后平滑回跳登录页
  React.useEffect(() => {
    registerUnauthorizedHandler((loginHref) => {
      if (redirected401Ref.current || isLoggingOutRef.current) return;
      redirected401Ref.current = true;
      setAdmin(null);
      toast.info(dictRef.current.errors.sessionExpiredRedirect);
      router.replace(loginHref);
      router.refresh();
    });
    return () => {
      registerUnauthorizedHandler(null);
    };
  }, [router, toast]);

  const fetchAbortRef = React.useRef<AbortController | null>(null);

  const fetchAdmin = React.useCallback(async () => {
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    setIsLoading(true);
    setError(null);
    try {
      const data = await adminFetch<{ admin: AdminProfile }>("/api/admin/me", {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      redirected401Ref.current = false;
      setAdmin(data.admin);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      if (err instanceof AdminApiError) {
        if (err.status === 401) return;
        setError(
          getLocalizedApiError(err.code, err.message, localeRef.current)
        );
      } else {
        setError(dictRef.current.common.networkError);
      }
    } finally {
      if (fetchAbortRef.current === controller) {
        setIsLoading(false);
      }
    }
  }, []);

  React.useEffect(() => {
    void fetchAdmin();
    return () => {
      fetchAbortRef.current?.abort();
    };
  }, [fetchAdmin]);

  // 订阅同源其他标签页的后台退出登录广播
  React.useEffect(() => {
    return subscribeAdminAuthEvents((event) => {
      if (event.type !== "logout" || isLoggingOutRef.current) return;
      setAdmin(null);
      toast.info(dictRef.current.errors.sessionExpiredRedirect);
      router.replace("/login");
      router.refresh();
    });
  }, [router, toast]);

  const logout = React.useCallback(async () => {
    if (isLoggingOutRef.current) return;
    isLoggingOutRef.current = true;
    setIsLoggingOut(true);

    try {
      await adminFetch<{ loggedOut: true }>("/api/admin/auth/logout", {
        method: "POST",
        skipAuthRedirect: true,
      });
    } catch {
      // 即使网络异常依然清理前端态并回到登录页
    } finally {
      broadcastAdminAuthEvent("logout");
      setAdmin(null);
      toast.info(dictRef.current.nav.logoutSuccessToast);
      router.replace("/login");
      router.refresh();
    }
  }, [router, toast]);

  const value = React.useMemo<AdminSessionContextValue>(
    () => ({
      admin,
      isLoading,
      error,
      refreshAdmin: fetchAdmin,
      logout,
      isLoggingOut,
    }),
    [admin, isLoading, error, fetchAdmin, logout, isLoggingOut]
  );

  return (
    <AdminSessionContext.Provider value={value}>
      {children}
    </AdminSessionContext.Provider>
  );
}

/** 读取当前已认证管理员资料与全局会话操作 */
export function useAdminSession(): AdminSessionContextValue {
  const ctx = React.useContext(AdminSessionContext);
  if (!ctx) {
    throw new Error("useAdminSession 必须在 AdminSessionProvider 内部使用");
  }
  return ctx;
}
