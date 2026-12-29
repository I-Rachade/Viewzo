"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { formatFcfa, MarketLiveCard, marketApi } from "@/lib/api";
import { plural } from "@/lib/format";
import { Icon } from "../../../_shell/icons";
import {
  CalendarButton,
  liveHost,
  LivePill,
  RemindButton,
  useReminders,
} from "../../live-parts";
import {
  isOff,
  MarketFrame,
  Picture,
  ShareButton,
  styles,
  Unavailable,
} from "../../market-parts";

const HOW = [
  { title: "Regarde", text: "Le live s’ouvre sur TikTok, à l’heure dite." },
  { title: "Commente", text: "« Je prends la robe en M »." },
  { title: "Écris ton code", text: "La boutique te répond sur WhatsApp." },
];

// One live: when it starts, how to be reminded, and what it sells.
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

  const on = live.status === "LIVE";
  const own = { ...live, shop: live.shop.name };
  return (
    <MarketFrame>
      <div className={styles.livePage}>
        <section className={styles.hero}>
          <LivePill live={live} />
          <h1>{live.title}</h1>
          <p>{liveHost(live)} sur TikTok</p>
          {on ? (
            live.viewers ? (
              <p>{plural(live.viewers, "spectateur")} en ce moment</p>
            ) : null
          ) : (
            <Countdown at={live.at} />
          )}
          <div className={styles.heroActions}>
            {on ? (
              <a
                className="button coral"
                href={live.host.tiktokUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <Icon name="play" size={18} />
                Regarder sur TikTok
              </a>
            ) : (
              <>
                <RemindButton
                  className="coral"
                  live={own}
                  reminders={reminders}
                />
                {reminders.user && (
                  <CalendarButton className="on-dark" live={own} />
                )}
              </>
            )}
            <ShareButton
              className="on-dark"
              title={`${live.title} · ${live.shop.name}`}
            />
          </div>
          {!on && !reminders.user && (
            <p className={styles.fine}>
              Ton agenda sonne 15 minutes avant. Pas besoin de compte.
            </p>
          )}
        </section>

        <section className={`panel ${styles.liveSale}`}>
          <div className="panel-head">
            <h2>{on ? "En vente dans ce live" : "Commander avant le live"}</h2>
            <Link className="link" href={`/b/${live.shop.slug}`}>
              La boutique
            </Link>
          </div>
          {live.products.length === 0 && (
            <p className="muted">Les produits s’affichent bientôt.</p>
          )}
          <ul className="list">
            {live.products.map((p) => (
              <li key={p.id} className="list-row">
                <span className="thumb">
                  <Picture url={p.images[0]} />
                </span>
                <div className="list-text">
                  <strong>{p.name}</strong>
                  {p.stock !== null && (
                    <span>{p.stock ? `${p.stock} en stock` : "Épuisé"}</span>
                  )}
                  <b>{formatFcfa(p.price)}</b>
                </div>
                <Link
                  className="button secondary small"
                  href={`/marche/p/${p.id}?live=${live.id}`}
                >
                  {p.stock === 0 ? "Voir" : "Commander"}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className={styles.section}>
        <h2>Comment ça marche</h2>
        <ol className={styles.how}>
          {HOW.map((h, i) => (
            <li key={h.title} className="panel">
              <strong>
                {i + 1}. {h.title}
              </strong>
              <span>{h.text}</span>
            </li>
          ))}
        </ol>
      </section>
    </MarketFrame>
  );
}

/** Days, hours and minutes left. */
function Countdown({ at }: { at: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);
  const minutes = Math.ceil((new Date(at).getTime() - now) / 60_000);
  if (minutes <= 0) return <p>Le live commence d’une minute à l’autre.</p>;
  const parts = [
    { n: Math.floor(minutes / 1440), unit: "jour" },
    { n: Math.floor(minutes / 60) % 24, unit: "heure" },
    { n: minutes % 60, unit: "minute" },
  ].filter((p, i) => i > 0 || p.n > 0);
  return (
    <div className={styles.countdown} role="timer">
      {parts.map((p) => (
        <div key={p.unit}>
          <strong>{String(p.n).padStart(p.unit === "jour" ? 1 : 2, "0")}</strong>
          <span>
            {p.unit}
            {p.n > 1 ? "s" : ""}
          </span>
        </div>
      ))}
    </div>
  );
}
