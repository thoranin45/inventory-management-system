import type { CSSProperties } from "react";
import type { Metadata, Viewport } from "next";

import { ENV_BANNER_HEIGHT_PX, environmentBanner } from "@/lib/env-banner";
import { getLocale, getServerT } from "@/lib/i18n/server";
import { fontVariables } from "./app-fonts";
import { Providers } from "./providers";
import "./globals.css";
import "./wide-screen.css";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  return {
    title: { default: "AKKRATHARA", template: "%s | AKKRATHARA" },
    description: t("pageTitle.appDescription"),
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f3f5f8" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0e13" },
  ],
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // R2: the language is resolved on the server from the akk_lang cookie, so
  // the first HTML response already carries the right <html lang> and text.
  const locale = await getLocale();
  // UI pack 3c: the test system's banner is part of the app (runtime env on
  // the UAT container); the shell's height leaves room for it.
  const banner = environmentBanner();
  const t = banner ? await getServerT() : null;
  return (
    <html
      lang={locale}
      suppressHydrationWarning
      className={`${fontVariables} h-full`}
      data-env-banner={banner ?? undefined}
      style={banner ? ({ "--env-banner-h": `${ENV_BANNER_HEIGHT_PX}px` } as CSSProperties) : undefined}
    >
      <body className="min-h-full">
        {banner && t ? (
          <div className="wc-env-banner" role="note" data-testid="env-banner">
            {t("shell.envBanner")}
          </div>
        ) : null}
        <Providers locale={locale}>{children}</Providers>
      </body>
    </html>
  );
}
