import type { Metadata } from "next";
import { CharterText } from "./charter";

export const metadata: Metadata = {
  title: "Charte Comptes marque",
  description: "Les engagements de Viewzo pour les comptes tenus par des créateurs pour des marques, et les secteurs refusés.",
};

export default function BrandCharterPage() {
  return <CharterText />;
}
