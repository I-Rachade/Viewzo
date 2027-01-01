import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { QUESTIONS } from "@/lib/help";
import { LEGAL_LINKS, supportLink } from "@/lib/legal";
import { Icon } from "./_shell/icons";
import { MarketLink } from "./_ui/market-link";
import { OpenCountries } from "./open-countries";
import { Questions } from "./_ui/questions";
import { GainCard } from "./gain-card";
import { HomeMap } from "./home-map/home-map";
import { Logo } from "./logo";
import { PayBand } from "./pay-band";
import styles from "./page.module.css";

export const metadata: Metadata = { alternates: { canonical: "/" } };

// The landing screen is light from edge to edge, browser bars included.
export const viewport: Viewport = { themeColor: "#f7f7fb" };

const CREATOR = "/inscription?profil=CREATOR";
const ADVERTISER = "/inscription?profil=ADVERTISER";

const STEPS = [
  {
    title: "Ajoute un compte",
    text: "Un seul réseau ou ton statut WhatsApp suffit.",
  },
  {
    title: "Choisis une tâche",
    text: "Le tarif est affiché avant d’accepter.",
  },
  {
    title: "Publie, on vérifie",
    text: "Tu envoies une capture, l’équipe contrôle les vues.",
  },
  { title: "Retire ton argent", text: "Par Mobile Money, le mois suivant." },
];

export default function Home() {
  return <Landing />;
}

const FOOTER = [...LEGAL_LINKS, { href: "/aide", label: "Aide" }];

/** The map of the open countries, what Viewzo pays, and the usual questions. */
function Landing() {
  const contact = supportLink("Bonjour, j’ai une question sur Viewzo : ");
  return (
    <div className={styles.landing}>
      <header className={styles.top}>
        <Link href="/" className="brand">
          <Logo size={34} />
          Viewzo
        </Link>
        <nav aria-label="Sections">
          <a href="#createurs">Créateurs</a>
          <a href="#annonceurs">Annonceurs</a>
          <MarketLink>Le Marché</MarketLink>
          <a href="#questions">Questions</a>
        </nav>
        <div className={styles.buttons}>
          <Link className={`button small ${styles.ghost} ${styles.login}`} href="/login">
            Se connecter
          </Link>
          <Link className="button coral small" href="/inscription">
            Commencer
          </Link>
        </div>
      </header>

      <HomeMap
        className={styles.mapBand}
        title={
          <h1>
            Ton audience vaut de l’argent. <em>Tes vues, payées.</em>
          </h1>
        }
        intro={
          <p className={styles.intro}>
            Une marque lance une campagne. Tu publies sur TikTok, Instagram ou
            ton statut WhatsApp. Viewzo vérifie les vues et te paie par Mobile
            Money.
          </p>
        }
        actions={
          <>
            <div className={`${styles.buttons} ${styles.wideOnly}`}>
              <Link className="button coral" href={CREATOR}>
                Gagner avec mes vues
              </Link>
              <Link className={`button ${styles.violet}`} href={ADVERTISER}>
                Lancer une campagne
              </Link>
            </div>
            <div className={styles.doors}>
              <Link className={styles.door} href={CREATOR}>
                <strong>Créateur</strong>
                <span>Gagner de l’argent avec mes réseaux</span>
              </Link>
              <Link className={styles.door} href={ADVERTISER}>
                <strong>Annonceur</strong>
                <span>Faire connaître ma marque</span>
              </Link>
              <MarketLink className={`${styles.door} ${styles.full}`}>
                <strong>Le Marché</strong>
                <span>Acheter aux boutiques en direct</span>
              </MarketLink>
            </div>
            <Link className={styles.signin} href="/login">
              Déjà inscrit ? <b>Se connecter</b>
            </Link>
          </>
        }
      />

      <PayBand />

      <ol className={styles.steps} aria-label="Comment ça marche">
        {STEPS.map((s, i) => (
          <li key={s.title}>
            <small aria-hidden="true">0{i + 1}</small>
            <h2>{s.title}</h2>
            <p>{s.text}</p>
          </li>
        ))}
      </ol>

      <section className={styles.calc}>
        <div>
          <h2>Combien tu peux gagner</h2>
          <p>
            Ta paie est affichée avant d’accepter une tâche. Tu es payé
            seulement pour les vues vérifiées.
          </p>
          <OpenCountries className={styles.open} />
        </div>
        <GainCard />
      </section>

      <section className={styles.sides}>
        <Side
          id="createurs"
          title="Tu as une audience"
          points={[
            "Même un petit compte : dès 1 000 abonnés",
            "Payé à partir de 500 vues vérifiées",
            "Badge Fondateur pour les premiers de ton pays",
          ]}
        >
          <Link className="button coral small" href={CREATOR}>
            Créer mon compte
          </Link>
        </Side>
        <Side
          id="annonceurs"
          title="Tu as une marque"
          points={[
            "Ton budget reste bloqué en séquestre",
            "Tu paies seulement les vues vérifiées",
            "Ce qui n’est pas utilisé te revient",
          ]}
        >
          <Link className={`button small ${styles.violet}`} href={ADVERTISER}>
            Estimer ma campagne
          </Link>
        </Side>
      </section>

      <section className={styles.faq} id="questions">
        <div>
          <h2>Les questions qu’on nous pose</h2>
          <p>
            Une autre question ?{" "}
            {contact ? (
              <a href={contact} target="_blank" rel="noreferrer">
                Écris-nous sur WhatsApp.
              </a>
            ) : (
              <Link href="/aide">Toutes les réponses sont dans l’aide.</Link>
            )}
          </p>
        </div>
        <Questions items={QUESTIONS.filter((q) => q.home)} open="paiement" />
      </section>

      <footer className={styles.footer}>
        <span>Viewzo · Tes vues, payées.</span>
        <nav aria-label="Informations">
          {FOOTER.map((l) => (
            <Link key={l.href} href={l.href}>
              {l.label}
            </Link>
          ))}
        </nav>
      </footer>
    </div>
  );
}

function Side({
  id,
  title,
  points,
  children,
}: {
  id: string;
  title: string;
  points: string[];
  children: React.ReactNode;
}) {
  return (
    <div className={styles.side} id={id}>
      <h2>{title}</h2>
      <ul>
        {points.map((p) => (
          <li key={p}>
            <Icon name="check" size={18} />
            {p}
          </li>
        ))}
      </ul>
      {children}
    </div>
  );
}
