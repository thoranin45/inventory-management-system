import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";

import { getLocale, getServerT } from "@/lib/i18n/server";
import { Providers } from "./providers";
import "./globals.css";

// UI pack 1 type: Inter for Latin, Anuphan for Thai (it follows Inter in the
// font stack), IBM Plex Mono for codes. The files live in app/fonts (OFL, see
// fonts/README.md) and next/font/local serves them from the app itself, so a
// build never downloads fonts from Google.
const inter = localFont({
  src: "./fonts/Inter-Variable.woff2",
  weight: "400 700",
  style: "normal",
  variable: "--font-inter",
  display: "swap",
});
const anuphan = localFont({
  src: "./fonts/Anuphan-Variable.woff2",
  weight: "400 700",
  style: "normal",
  variable: "--font-anuphan",
  display: "swap",
});
const plexMono = localFont({
  src: [
    { path: "./fonts/IBMPlexMono-Regular.woff2", weight: "400", style: "normal" },
    { path: "./fonts/IBMPlexMono-Medium.woff2", weight: "500", style: "normal" },
  ],
  variable: "--font-plex-mono",
  display: "swap",
});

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
  return (
    <html
      lang={locale}
      suppressHydrationWarning
      className={`${inter.variable} ${anuphan.variable} ${plexMono.variable} h-full`}
    >
      <body className="min-h-full">
        <Providers locale={locale}>{children}</Providers>
      </body>
    </html>
  );
}
