"use client";

import Link from "next/link";
import { ReactNode, useEffect, useState } from "react";
import { modulesApi } from "@/lib/api";

/** A way to the Marché, only once the team has opened it. */
export function MarketLink({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    modulesApi.enabled().then(
      (m) => setOpen(m.includes("MARKETPLACE")),
      () => {},
    );
  }, []);
  if (!open) return null;
  return (
    <Link className={className} href="/marche">
      {children}
    </Link>
  );
}
