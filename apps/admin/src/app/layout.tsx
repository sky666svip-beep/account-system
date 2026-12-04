import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { ThemeProvider } from "@account-system/shared/ui";
import { ADMIN_BRAND } from "@/lib/config/admin";
import { resolveLocale } from "@/lib/i18n";
import { LocaleProvider } from "@/components/layout/LocaleProvider";
import { ToastProvider } from "@/components/ui/Toast";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const cookieStore = await cookies();
  const locale = resolveLocale(
    cookieStore.get(ADMIN_BRAND.localeCookieName)?.value
  );
  const brandName = locale === "en" ? ADMIN_BRAND.nameEn : ADMIN_BRAND.name;
  const description =
    locale === "en" ? ADMIN_BRAND.taglineEn : ADMIN_BRAND.tagline;

  return {
    title: {
      default: `${brandName} · ${ADMIN_BRAND.code}`,
      template: `%s · ${brandName}`,
    },
    description,
    robots: {
      index: false,
      follow: false,
    },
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
    cookieStore.get(ADMIN_BRAND.localeCookieName)?.value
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
