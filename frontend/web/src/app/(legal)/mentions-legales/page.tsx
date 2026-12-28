import type { Metadata } from "next";
import { LegalPage, Publisher } from "../legal-page";

export const metadata: Metadata = {
  title: "Mentions légales · Viewzo",
  description: "Qui édite et qui héberge Viewzo.",
};

export default function LegalNoticePage() {
  return (
    <LegalPage
      title="Mentions légales"
      sections={[
        {
          id: "editeur",
          title: "Éditeur",
          body: (
            <ul>
              <li>
                Nom : <Publisher field="name" />
              </li>
              <li>
                Forme juridique : <Publisher field="legalForm" />
              </li>
              <li>
                Adresse : <Publisher field="address" />
              </li>
              <li>
                Numéro d’enregistrement : <Publisher field="registration" />
              </li>
              <li>
                Responsable de la publication : <Publisher field="director" />
              </li>
            </ul>
          ),
        },
        {
          id: "contact",
          title: "Nous écrire",
          body: (
            <ul>
              <li>
                E-mail : <Publisher field="email" />
              </li>
              <li>
                Téléphone : <Publisher field="phone" />
              </li>
            </ul>
          ),
        },
        {
          id: "hebergeur",
          title: "Hébergeur",
          body: (
            <p>
              Cloudflare, Inc., 101 Townsend Street, San Francisco, CA 94107,
              États-Unis,{" "}
              <a href="https://www.cloudflare.com" rel="noreferrer">
                cloudflare.com
              </a>
            </p>
          ),
        },
        {
          id: "propriete",
          title: "Contenus et marques",
          body: (
            <p>
              Le nom Viewzo, son logo et ses écrans appartiennent à l’éditeur. Les
              marques et contenus des campagnes et des boutiques appartiennent à
              leurs propriétaires. Pour signaler un contenu, écris à l’adresse
              ci-dessus.
            </p>
          ),
        },
      ]}
    />
  );
}
