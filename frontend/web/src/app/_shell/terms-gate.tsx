"use client";

import Link from "next/link";
import { useState } from "react";
import { api, UserView } from "@/lib/api";
import { TermsCheck } from "../_auth/terms-check";
import { useAction } from "../_auth/use-action";

/** Shown once instead of the page: accounts from before the terms, or after a new version. */
export function TermsGate({
  onAccepted,
}: {
  onAccepted: (user: UserView) => void;
}) {
  const [checked, setChecked] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => onAccepted(await api.acceptTerms()));
      }}
    >
      <h1>Avant de continuer</h1>
      <p>
        Viewzo a des conditions d’utilisation. Lis-les et donne ton accord pour
        continuer.
      </p>
      <TermsCheck checked={checked} onChange={setChecked} />
      <button disabled={busy || !checked}>Continuer</button>
      <Link className="button secondary" href="/profil">
        Mon profil et mes données
      </Link>
      {error && <p className="error">{error}</p>}
    </form>
  );
}
