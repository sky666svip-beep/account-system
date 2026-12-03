import type { Metadata } from "next";
import { ConsoleShell } from "@/components/layout/ConsoleShell";

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
  },
};

/** 控制台受保护路由共享布局（覆盖全部 8 个认证后管理页面） */
export default function ConsoleLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <ConsoleShell>{children}</ConsoleShell>;
}
