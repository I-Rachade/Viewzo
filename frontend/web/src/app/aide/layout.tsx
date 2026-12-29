import type { Metadata } from "next";
import { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Aide",
  description:
    "Paiement, captures, refus, budget : les réponses aux questions les plus courantes sur Viewzo.",
};

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
