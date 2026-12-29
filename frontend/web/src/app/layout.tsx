import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { Suspense } from "react";
import "./globals.css";
import "./ui.css";
import { AppShell } from "./_shell/app-shell";
import { SessionProvider } from "./_shell/session";
import { LoadingCard } from "./loading-card";

// Same files as the mobile app (SIL Open Font License, see fonts/).
const sora = localFont({
  src: [
    { path: "./fonts/Sora-600.woff2", weight: "600" },
    { path: "./fonts/Sora-700.woff2", weight: "700" },
    { path: "./fonts/Sora-800.woff2", weight: "800" },
  ],
  variable: "--font-display",
  display: "swap",
});

const dmSans = localFont({
  src: [
    { path: "./fonts/DMSans-400.woff2", weight: "400" },
    { path: "./fonts/DMSans-500.woff2", weight: "500" },
    { path: "./fonts/DMSans-700.woff2", weight: "700" },
  ],
  variable: "--font-body",
  display: "swap",
});

const DESCRIPTION =
  "Une marque lance une campagne, tu publies sur tes réseaux, Viewzo vérifie les vues et te paie par Mobile Money.";

export const metadata: Metadata = {
  // The preview image needs a full address when a link is shared.
  metadataBase: new URL("https://viewzo.app"),
  title: { default: "Viewzo · Tes vues, payées", template: "%s · Viewzo" },
  description: DESCRIPTION,
  applicationName: "Viewzo",
  appleWebApp: { capable: true, title: "Viewzo", statusBarStyle: "default" },
  formatDetection: { telephone: false },
  openGraph: {
    type: "website",
    siteName: "Viewzo",
    locale: "fr_FR",
    title: "Ton audience vaut de l’argent",
    description: DESCRIPTION,
  },
  twitter: { card: "summary_large_image" },
};

// The browser bars take the page colour; the page reaches under the notch.
export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f7fb" },
    { media: "(prefers-color-scheme: dark)", color: "#111017" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="fr" className={`${sora.variable} ${dmSans.variable}`}>
      <body>
        {/* The menu reads the URL, which pages with an id only know at request time. */}
        <Suspense
          fallback={
            <main className="container">
              <LoadingCard />
            </main>
          }
        >
          <SessionProvider>
            <AppShell>{children}</AppShell>
          </SessionProvider>
        </Suspense>
      </body>
    </html>
  );
}
