import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Compte supprimé · Viewzo" };

// Where /profil leads once the account is gone.
export default function AccountDeletedPage() {
  return (
    <div className="card">
      <h1>Ton compte est supprimé</h1>
      <p>
        Tes informations personnelles, tes captures et tes fichiers sont effacés.
        Merci d’avoir essayé Viewzo.
      </p>
      <Link className="button secondary" href="/">
        Retour à l’accueil
      </Link>
    </div>
  );
}
