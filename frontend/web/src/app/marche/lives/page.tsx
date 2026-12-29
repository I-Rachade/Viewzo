"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { MarketLiveCard, marketApi } from "@/lib/api";
import { capital, nearDay } from "@/lib/format";
import { LiveCard, useReminders } from "../live-parts";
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
  if (data?.live.length) days.set("En direct maintenant", data.live);
  for (const l of data?.upcoming ?? []) {
    const label = capital(nearDay(l.at));
    days.set(label, [...(days.get(label) ?? []), l]);
  }

  return (
    <MarketFrame>
      <div className={styles.intro}>
        <h1>Les lives du Marché</h1>
        <p>
          Les boutiques vendent en direct sur TikTok. Choisis un live, on te le
          rappelle.
        </p>
      </div>
      {error && <p className="error">{error}</p>}
      {!data && !error && <div className="skeleton" />}
      {[...days].map(([label, list]) => (
        <section className={styles.section} key={label}>
          <h2>{label}</h2>
          <div className={styles.liveGrid}>
            {list.map((l) => (
              <LiveCard key={l.id} live={l} reminders={reminders} />
            ))}
          </div>
        </section>
      ))}
      {data && days.size === 0 && (
        <div className={styles.empty}>
          <h2>Aucun live prévu cette semaine.</h2>
          <p>Les produits des boutiques sont là, eux.</p>
          <Link className="button" href="/marche">
            Voir les produits
          </Link>
        </div>
      )}
    </MarketFrame>
  );
}
