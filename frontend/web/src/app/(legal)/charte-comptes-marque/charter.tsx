"use client";

import { useEffect, useState } from "react";
import { BrandSector, brandOrdersApi } from "@/lib/api";
import { LEGAL_DRAFT } from "@/lib/legal";
import styles from "../legal.module.css";

type Charter = { charter: { title: string; text: string }[]; sectors: BrandSector[] };

const GROUPS: { decision: BrandSector["decision"]; title: string }[] = [
  { decision: "REFUSED", title: "Secteurs refusés" },
  { decision: "LICENSED", title: "Acceptés avec un agrément" },
  { decision: "ON_HOLD", title: "En attente" },
  { decision: "ALLOWED", title: "Acceptés" },
];

// The public charter of Comptes marque, as the server holds it: the same
// text and sectors the order form checks.
export function CharterText() {
  const [data, setData] = useState<Charter | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    brandOrdersApi.charter().then(setData, (e) => setError((e as Error).message));
  }, []);

  return (
    <div className={styles.columns}>
      <nav className={styles.menu} aria-label="Sur cette page">
        <a href="#engagements">Nos engagements</a>
        <a href="#secteurs">Les secteurs</a>
      </nav>
      <main className={styles.text}>
        <h1>Charte Comptes marque</h1>
        <p>
          Comment Viewzo fait tenir des comptes de marque par des créateurs vérifiés, sans faux engagement et dans
          les règles des réseaux.
        </p>
        {LEGAL_DRAFT && (
          <p className={styles.draft} role="note">
            Projet de texte : un juriste doit encore le relire.
          </p>
        )}
        {error && <p role="alert">La charte n’a pas pu être chargée : {error}</p>}
        {!data && !error && <p>Chargement…</p>}
        {data && (
          <>
            <section id="engagements">
              <h2>Nos engagements</h2>
              <ol>
                {data.charter.map((a) => (
                  <li key={a.title}>
                    <strong>{a.title}.</strong> {a.text}
                  </li>
                ))}
              </ol>
            </section>
            <section id="secteurs">
              <h2>Les secteurs</h2>
              {GROUPS.map((g) => {
                const list = data.sectors.filter((s) => s.decision === g.decision);
                if (!list.length) return null;
                return (
                  <div key={g.decision}>
                    <h3>
                      {g.title} ({list.length})
                    </h3>
                    <ul>
                      {list.map((s) => (
                        <li key={s.key}>
                          {s.label}
                          {s.why ? ` : ${s.why}` : ""}
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
