"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { modulesApi } from "@/lib/api";

// "Le Marché" on the landing page, once the team has opened it.
export function MarketDoor({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    modulesApi.enabled().then(
      (m) => setOpen(m.includes("MARKETPLACE")),
      () => {},
    );
  }, []);
  if (!open) return null;
  return (
    <Link className={className} href="/marche" style={{ gridColumn: "1 / -1" }}>
      <strong>Le Marché</strong>
      <span>Acheter aux boutiques en direct</span>
    </Link>
  );
}
