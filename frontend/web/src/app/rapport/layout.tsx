import type { Metadata } from "next";
import { ReactNode } from "react";

// Sent to one person: search engines and other sites have no business here.
export const metadata: Metadata = {
  title: "Rapport de campagne",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
