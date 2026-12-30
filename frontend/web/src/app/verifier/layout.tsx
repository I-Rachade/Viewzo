import type { Metadata } from "next";
import { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Vérifier un reçu",
  description: "Vérifie qu’un reçu de paie Viewzo vu sur un statut est vrai.",
};

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
