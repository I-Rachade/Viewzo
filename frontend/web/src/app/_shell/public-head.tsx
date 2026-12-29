"use client";

import Link from "next/link";
import { Logo } from "../logo";
import { useSession } from "./session";

/**
 * Bar on top of a public page; signed in, the menu is there instead, except
 * on pages without it ([always]).
 */
export function PublicHead({ always }: { always?: boolean }) {
  const { user } = useSession();
  if (user && !always) return null;
  return (
    <header className="public-head">
      <Link href="/" className="brand">
        <Logo size={32} />
        Viewzo
      </Link>
      {user === null && (
        <Link href="/login" className="button secondary small">
          Se connecter
        </Link>
      )}
    </header>
  );
}
