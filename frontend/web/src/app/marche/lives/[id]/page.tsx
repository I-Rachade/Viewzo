"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { MarketLiveCard, marketApi } from "@/lib/api";
import { dayLabel, LiveCard, liveTime, useReminders } from "../../live-parts";
import {
  isOff,
  MarketFrame,
  ShareButton,
  styles,
  Unavailable,
} from "../../market-parts";

// One live: the link to TikTok and every product it puts forward.
export default function LivePage() {
  const { id } = useParams<{ id: string }>();
  const [live, setLive] = useState<MarketLiveCard | null>(null);
  const [off, setOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reminders = useReminders();

  useEffect(() => {
    const load = () =>
      marketApi
        .live(id)
        .then(setLive)
        .catch((e) => {
          if (isOff(e)) setOff(true);
          else setError((e as Error).message);
        });
    load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, [id]);

  if (off) {
    return (
      <MarketFrame>
        <Unavailable />
      </MarketFrame>
    );
  }
  if (error) {
    return (
      <MarketFrame>
        <div className={styles.empty}>
          <h2>{error}</h2>
          <p>Ce live est peut-être terminé.</p>
          <Link className="button" href="/marche/lives">
            Voir les lives
          </Link>
        </div>
      </MarketFrame>
    );
  }
  if (!live) {
    return (
      <MarketFrame>
        <div className="skeleton" />
      </MarketFrame>
    );
  }
  return (
    <MarketFrame>
      <nav className={styles.small} aria-label="Fil d’Ariane">
        <Link href="/marche">Marché</Link>
        <Link href="/marche/lives">Lives</Link>
        <span>
          {live.status === "LIVE"
            ? "En direct"
            : `${dayLabel(live.at)} à ${liveTime(live.at)}`}
        </span>
      </nav>
      <LiveCard live={live} reminders={reminders} full />
      <div className={styles.small}>
        <ShareButton title={`${live.title} · ${live.shop.name}`} />
      </div>
    </MarketFrame>
  );
}
