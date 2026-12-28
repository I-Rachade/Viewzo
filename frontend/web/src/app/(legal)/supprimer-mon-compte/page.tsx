import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, Publisher } from "../legal-page";

export const metadata: Metadata = {
  title: "Supprimer mon compte · Viewzo",
  description: "Comment supprimer ton compte Viewzo et ce qui est effacé.",
};

// Public, without a login: Google Play asks for a page that also helps
// somebody who no longer has the app.
export default function DeletionHelpPage() {
  return (
    <LegalPage
      title="Supprimer mon compte Viewzo"
      sections={[
        {
          id: "etapes",
          title: "Comment faire",
          body: (
            <>
              <ol>
                <li>Retire l’argent de ton portefeuille.</li>
                <li>
                  Ouvre <Link href="/profil">Mon profil</Link> sur le site, ou
                  l’onglet Profil dans l’application.
                </li>
                <li>
                  Choisis « Supprimer mon compte », puis confirme avec ton mot de
                  passe.
                </li>
              </ol>
              <p>
                La suppression est immédiate et définitive. Il faut d’abord que
                tes campagnes, publications, retraits, livraisons et litiges en
                cours soient terminés : l’écran te dit lesquels.
              </p>
              <p>
                Tu n’arrives plus à te connecter ? Utilise{" "}
                <Link href="/mot-de-passe-oublie">Mot de passe oublié</Link>, ou
                écris à <Publisher field="email" />
              </p>
            </>
          ),
        },
        {
          id: "efface",
          title: "Ce qui est effacé, ce qui reste",
          body: (
            <p>
              Tes informations personnelles, tes captures et tes fichiers sont
              effacés. Les paiements restent pour la comptabilité. Le détail est
              dans la page{" "}
              <Link href="/confidentialite#duree">Confidentialité</Link>.
            </p>
          ),
        },
      ]}
    />
  );
}
