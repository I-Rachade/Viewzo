"use client";

import Link from "next/link";
import { ReactNode } from "react";
import { useSession } from "../_shell/session";

/** Home: the person's own page once signed in, else the landing page. */
export function HomeLink({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const { user } = useSession();
  return (
    <Link className={className} href={user ? "/dashboard" : "/"}>
      {children}
    </Link>
  );
}
