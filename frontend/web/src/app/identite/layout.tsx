import type { Metadata } from "next";
import { ReactNode } from "react";

export const metadata: Metadata = { title: "Vérifier mon identité" };

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
