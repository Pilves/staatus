import "./globals.css";
import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { readTheme } from "@/components/theme-switcher";
import { themeColors } from "@/lib/theme/colors";

export async function generateViewport(): Promise<Viewport> {
  const theme = await readTheme();
  return {
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
    interactiveWidget: "resizes-content",
    colorScheme: theme === "system" ? "light dark" : theme,
    themeColor: theme === "system"
      ? [
          { media: "(prefers-color-scheme: light)", color: themeColors.light },
          { media: "(prefers-color-scheme: dark)", color: themeColors.dark },
        ]
      : themeColors[theme],
  };
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("HomePage");
  // Next links app/manifest.ts and app/apple-icon.png itself; iOS still reads
  // its own tags to open the home-screen app without browser chrome.
  return {
    title: t("title"),
    description: t("description"),
    appleWebApp: { capable: true, title: t("title"), statusBarStyle: "default" },
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  const theme = await readTheme();

  return (
    <html
      lang={locale}
      data-theme={theme === "system" ? undefined : theme}
      className="scheme-light dark:scheme-dark"
    >
      <body className="min-h-dvh bg-zinc-50 font-sans text-zinc-950 antialiased dark:bg-zinc-950 dark:text-zinc-50">
        {/* Only what the marketing and error pages need: each signed-in area's layout sends its own. */}
        <ClientMessages area="root">{children}</ClientMessages>
      </body>
    </html>
  );
}
