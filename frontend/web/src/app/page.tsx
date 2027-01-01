import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { QUESTIONS } from "@/lib/help";
import { LEGAL_LINKS, supportLink } from "@/lib/legal";
import { Icon } from "./_shell/icons";
import { MarketLink } from "./_ui/market-link";
import { OpenCountries } from "./open-countries";
import { Questions } from "./_ui/questions";
import { GainCard } from "./gain-card";
import { Logo } from "./logo";
import { PayBand } from "./pay-band";
import styles from "./page.module.css";

export const metadata: Metadata = { alternates: { canonical: "/" } };

// The landing screen is dark from edge to edge, browser bars included.
export const viewport: Viewport = { themeColor: "#100f16" };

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
  return (
    <>
      <Welcome />
      <Landing />
    </>
  );
}

const FOOTER = [...LEGAL_LINKS, { href: "/aide", label: "Aide" }];

/** Phones: the opening screen, two ways in. */
function Welcome() {
  return (
    <div className={styles.welcome}>
      <div className={styles.center}>
        <div className={styles.stage} aria-hidden="true">
          <span className={`${styles.bubble} ${styles.views}`}>+12 vues</span>
          <Logo size={168} tile={false} animated />
          <span className={`${styles.bubble} ${styles.money}`}>+60 F</span>
        </div>
        <div className={styles.words}>
          <h1 className="rise" style={{ animationDelay: "700ms" }}>
            Viewzo
          </h1>
          <p className="rise" style={{ animationDelay: "880ms" }}>
            Ton audience vaut de l’argent.
          </p>
          <OpenCountries className={styles.open} />
        </div>
      </div>
      <div
        className={`${styles.bottom} rise`}
        style={{ animationDelay: "1150ms" }}
      >
        <div className={styles.doors}>
          <Link className={styles.door} href={CREATOR}>
            <strong>Créateur</strong>
            <span>Gagner de l’argent avec mes réseaux</span>
          </Link>
          <Link className={styles.door} href={ADVERTISER}>
            <strong>Annonceur</strong>
            <span>Faire connaître ma marque</span>
          </Link>
          <MarketLink className={`${styles.door} ${styles.wide}`}>
            <strong>Le Marché</strong>
            <span>Acheter aux boutiques en direct</span>
          </MarketLink>
        </div>
        <Link className={styles.signin} href="/login">
          Déjà inscrit ? <b>Se connecter</b>
        </Link>
        <nav className={styles.legal} aria-label="Informations">
          {FOOTER.map((l) => (
            <Link key={l.href} href={l.href}>
              {l.label}
            </Link>
          ))}
        </nav>
      </div>
    </div>
  );
}

/** Wider screens: what Viewzo is, what it pays, and the usual questions. */
function Landing() {
  const contact = supportLink("Bonjour, j’ai une question sur Viewzo : ");
  return (
    <div className={styles.landing}>
      <header className={styles.top}>
        <Link href="/" className="brand">
          <Logo size={34} tile={false} />
          Viewzo
        </Link>
        <nav aria-label="Sections">
          <a href="#createurs">Créateurs</a>
          <a href="#annonceurs">Annonceurs</a>
          <MarketLink>Le Marché</MarketLink>
          <a href="#questions">Questions</a>
        </nav>
        <div className={styles.buttons}>
          <Link className={`button small ${styles.ghost}`} href="/login">
            Se connecter
          </Link>
          <Link className="button coral small" href="/inscription">
            Commencer
          </Link>
        </div>
      </header>

      <section className={styles.hero}>
        <div>
          <h1>
            Ton audience vaut de l’argent. <em>Tes vues, payées.</em>
          </h1>
          <p>
            Une marque lance une campagne. Tu publies sur TikTok, Instagram ou
            ton statut WhatsApp. Viewzo vérifie les vues et te paie par Mobile
            Money.
          </p>
          <OpenCountries className={styles.open} />
          <div className={styles.buttons}>
            <Link className="button coral" href={CREATOR}>
              Gagner avec mes vues
            </Link>
            <Link className={`button ${styles.ghost}`} href={ADVERTISER}>
              Lancer une campagne
            </Link>
          </div>
        </div>
        <GainCard />
      </section>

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
