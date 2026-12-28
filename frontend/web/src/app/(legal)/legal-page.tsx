import { ReactNode } from "react";
import { LEGAL_DRAFT, PUBLISHER, TERMS_VERSION } from "@/lib/legal";
import styles from "./legal.module.css";

const DATE = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "long",
  timeZone: "UTC",
});

export interface Section {
  id: string;
  title: string;
  body: ReactNode;
}

/** A legal text: its sections in a side menu, the short version on top. */
export function LegalPage({
  title,
  brief,
  sections,
}: {
  title: string;
  // "En bref", one sentence per line.
  brief?: string[];
  sections: Section[];
}) {
  return (
    <div className={styles.columns}>
      <nav className={styles.menu} aria-label="Sur cette page">
        {brief && <a href="#en-bref">En bref</a>}
        {sections.map((s) => (
          <a key={s.id} href={`#${s.id}`}>
            {s.title}
          </a>
        ))}
      </nav>
      <main className={styles.text}>
        <h1>{title}</h1>
        <p>Version du {DATE.format(new Date(TERMS_VERSION))}</p>
        {LEGAL_DRAFT && (
          <p className={styles.draft} role="note">
            Projet de texte : un juriste doit encore le relire.
          </p>
        )}
        {brief && (
          <section id="en-bref" className={styles.brief}>
            <h2>En bref</h2>
            {brief.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </section>
        )}
        {sections.map((s) => (
          <section key={s.id} id={s.id}>
            <h2>{s.title}</h2>
            {s.body}
          </section>
        ))}
      </main>
    </div>
  );
}

export function Blank() {
  return <mark className={styles.blank}>À compléter</mark>;
}

/** A fact about the publisher, or a visible blank until it is known. */
export function Publisher({ field }: { field: keyof typeof PUBLISHER }) {
  const value = PUBLISHER[field];
  if (!value) return <Blank />;
  return field === "email" ? <a href={`mailto:${value}`}>{value}</a> : value;
}
