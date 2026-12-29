"use client";

import Link from "next/link";
import { Logo } from "../logo";
import { useSession } from "./session";

/** Bar on top of a public page; signed in, the menu is there instead. */
export function PublicHead() {
  const { user } = useSession();
  if (user) return null;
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
