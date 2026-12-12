"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { MarketLiveCard, marketApi } from "@/lib/api";
import { dayLabel, LiveCard, useReminders } from "../live-parts";
import { isOff, MarketFrame, styles, Unavailable } from "../market-parts";

// The programme of the lives: on now, then each day of the coming week.
export default function LivesPage() {
  const [data, setData] = useState<{
    live: MarketLiveCard[];
    upcoming: MarketLiveCard[];
  } | null>(null);
  const [off, setOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reminders = useReminders();

  useEffect(() => {
    const load = () =>
      marketApi
        .lives()
        .then(setData)
        .catch((e) => {
          if (isOff(e)) setOff(true);
          else setError((e as Error).message);
        });
    load();
    // Lives start and end: read the programme again every minute.
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, []);

  if (off) {
    return (
      <MarketFrame>
        <Unavailable />
      </MarketFrame>
    );
  }

  const days = new Map<string, MarketLiveCard[]>();
  for (const l of data?.upcoming ?? []) {
    const label = dayLabel(l.at);
    days.set(label, [...(days.get(label) ?? []), l]);
  }

  return (
    <MarketFrame>
      <nav className={styles.small} aria-label="Fil d’Ariane">
        <Link href="/marche">Marché</Link>
        <span>Lives</span>
      </nav>
      <div className={styles.livesIntro}>
        <h1>Les lives du Marché</h1>
        <p>
          Les boutiques vendent en direct sur TikTok. Regarde le live, puis
          appuie sur « Acheter » : tu reçois un code de commande pour le
          WhatsApp du vendeur.
        </p>
      </div>
      {error && <p className="error">{error}</p>}
      {!data && !error && <div className="skeleton" />}
      {data && (
        <>
          <section className={styles.section}>
            <div className={styles.sectionHead}>
              <h2>En direct maintenant</h2>
            </div>
            {data.live.length ? (
              <div className={styles.liveGrid}>
                {data.live.map((l) => (
                  <LiveCard key={l.id} live={l} reminders={reminders} />
                ))}
              </div>
            ) : (
              <p className={styles.muted}>
                Personne n’est en direct pour l’instant.
              </p>
            )}
          </section>
          {[...days].map(([label, list]) => (
            <section className={styles.section} key={label}>
              <div className={styles.sectionHead}>
                <h2>{label}</h2>
              </div>
              <div className={styles.liveGrid}>
                {list.map((l) => (
                  <LiveCard key={l.id} live={l} reminders={reminders} />
                ))}
              </div>
            </section>
          ))}
          {!data.live.length && !data.upcoming.length && (
            <div className={styles.empty}>
              <h2>Aucun live prévu cette semaine.</h2>
              <p>Les boutiques programment leurs lives depuis Ma boutique.</p>
              <Link className="button" href="/marche">
                Voir les produits
              </Link>
            </div>
          )}
        </>
      )}
    </MarketFrame>
  );
}
