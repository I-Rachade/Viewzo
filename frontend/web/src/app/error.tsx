"use client";

import { useEffect } from "react";
import { HomeLink } from "./_ui/home-link";
import { StatusPage } from "./_ui/status-page";

// Anything a page did not expect ends here, in words, with a second try.
export default function ErrorPage({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <StatusPage
      word="Oups"
      title="Un problème est survenu"
      text="Ton argent et tes publications ne bougent pas. Réessaie dans un instant."
      problem="Bonjour, une page Viewzo affiche une erreur : "
    >
      <button type="button" onClick={retry}>
        Réessayer
      </button>
      <HomeLink className="button secondary">
        Revenir à l’accueil
      </HomeLink>
    </StatusPage>
  );
}
