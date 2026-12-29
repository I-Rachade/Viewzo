import type { Metadata } from "next";
import { ReactNode } from "react";

export const metadata: Metadata = { title: "Studio vidéo" };

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
