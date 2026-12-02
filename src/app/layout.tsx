import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { Inter, JetBrains_Mono } from "next/font/google";
import { PORTAL_BRAND } from "@/lib/config/portal";
import { resolveLocale } from "@/lib/i18n";
import { LocaleProvider } from "@/components/layout/LocaleProvider";
import { ThemeProvider } from "@/components/layout/ThemeProvider";
import { ToastProvider } from "@/components/ui/Toast";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-inter",
  display: "swap",
  fallback: [
    "PingFang SC",
    "Hiragino Sans GB",
    "Microsoft YaHei",
    "-apple-system",
    "BlinkMacSystemFont",
    "Segoe UI",
    "sans-serif",
  ],
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-jetbrains-mono",
  display: "swap",
  fallback: [
    "Fira Code",
    "Cascadia Mono",
    "ui-monospace",
    "SFMono-Regular",
    "Menlo",
    "Monaco",
    "Consolas",
    "monospace",
  ],
});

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
      default:
        locale === "en"
          ? `${brandName} · Identity & Profile Console`
          : `${brandName} · 身份与资料管理控制台`,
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
      className={`${inter.variable} ${jetbrainsMono.variable}`}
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
