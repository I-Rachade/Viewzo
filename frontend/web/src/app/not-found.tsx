import type { Metadata } from "next";
import { HomeLink } from "./_ui/home-link";
import { MarketLink } from "./_ui/market-link";
import { StatusPage } from "./_ui/status-page";

export const metadata: Metadata = { title: "Page introuvable" };

export default function NotFound() {
  return (
    <StatusPage
      word="0 vue"
      title="Cette page n’existe pas"
      text="Le lien est peut-être ancien, ou la page a été retirée."
      problem="Bonjour, un lien Viewzo ne marche pas : "
    >
      <HomeLink className="button">
        Revenir à l’accueil
      </HomeLink>
      <MarketLink className="button secondary">Voir le Marché</MarketLink>
    </StatusPage>
  );
}
