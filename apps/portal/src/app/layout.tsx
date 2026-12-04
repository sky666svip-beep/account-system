import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { ThemeProvider } from "@account-system/shared/ui";
import { PORTAL_BRAND } from "@/lib/config/portal";
import { resolveLocale } from "@/lib/i18n";
import { LocaleProvider } from "@/components/layout/LocaleProvider";
import { ToastProvider } from "@/components/ui/Toast";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const cookieStore = await cookies();
  const locale = resolveLocale(
    cookieStore.get(PORTAL_BRAND.localeCookieName)?.value
  );
  const brandName = locale === "en" ? PORTAL_BRAND.nameEn : PORTAL_BRAND.name;
  const description =
    locale === "en" ? PORTAL_BRAND.taglineEn : PORTAL_BRAND.tagline;

  return {
    title: {
      default: `${brandName} · ${PORTAL_BRAND.code}`,
      template: `%s · ${brandName}`,
    },
    description,
  };
}

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FAFAFA" },
    { media: "(prefers-color-scheme: dark)", color: "#09090B" },
  ],
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const cookieStore = await cookies();
  const initialLocale = resolveLocale(
    cookieStore.get(PORTAL_BRAND.localeCookieName)?.value
  );

  return (
    <html
      lang={initialLocale === "en" ? "en" : "zh-CN"}
      suppressHydrationWarning
    >
      <body className="min-h-screen bg-canvas text-ink antialiased">
        <ThemeProvider>
          <LocaleProvider initialLocale={initialLocale}>
            <ToastProvider>{children}</ToastProvider>
          </LocaleProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
