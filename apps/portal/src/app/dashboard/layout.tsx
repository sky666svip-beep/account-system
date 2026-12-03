import type { Metadata } from "next";
import { cookies } from "next/headers";
import { PORTAL_BRAND } from "@/lib/config/portal";
import { getDictionary, resolveLocale } from "@/lib/i18n";
import { DashboardShell } from "@/components/dashboard/DashboardShell";

export async function generateMetadata(): Promise<Metadata> {
  const cookieStore = await cookies();
  const locale = resolveLocale(
    cookieStore.get(PORTAL_BRAND.localeCookieName)?.value
  );
  const t = getDictionary(locale);
  return {
    title: t.dashboard.accountPageTitle,
    description: t.dashboard.accountPageSubtitle,
  };
}

export default function DashboardLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return <DashboardShell>{children}</DashboardShell>;
}
