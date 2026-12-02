import type { Metadata } from "next";
import { cookies } from "next/headers";
import { PORTAL_BRAND } from "@/lib/config/portal";
import { getDictionary, resolveLocale } from "@/lib/i18n";

export async function generateMetadata(): Promise<Metadata> {
  const cookieStore = await cookies();
  const locale = resolveLocale(
    cookieStore.get(PORTAL_BRAND.localeCookieName)?.value
  );
  const t = getDictionary(locale);
  return {
    title: t.auth.registerTitle,
    description: t.auth.registerSubtitle,
  };
}

export default function RegisterLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return children;
}
