"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  formatFcfa,
  MarketLiveBadge,
  MarketLiveCard,
  sellerMarketApi,
} from "@/lib/api";
import { useSession } from "../_shell/session";
import { ShopLogo, styles, Verified } from "./market-parts";

const TIME = new Intl.DateTimeFormat("fr-FR", {
  hour: "2-digit",
  minute: "2-digit",
});
const DAY = new Intl.DateTimeFormat("fr-FR", {
  weekday: "long",
  day: "numeric",
  month: "long",
});

const dayKey = (d: Date) =>
  `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** "Aujourd'hui", "Demain" or "samedi 19 décembre", in the visitor's time. */
export function dayLabel(at: string, now = new Date()) {
  const d = new Date(at);
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (dayKey(d) === dayKey(now)) return "Aujourd’hui";
  if (dayKey(d) === dayKey(tomorrow)) return "Demain";
  const label = DAY.format(d);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export const liveTime = (at: string) => TIME.format(new Date(at));

/** The lives the signed-in visitor asked to be reminded of. */
export function useReminders() {
  const { user } = useSession();
  const [ids, setIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!user) return;
    sellerMarketApi
      .reminders()
      .then((r) => setIds(new Set(r)))
      .catch(() => {});
  }, [user]);
  async function toggle(sessionId: string) {
    const on = ids.has(sessionId);
    const next = new Set(ids);
    if (on) next.delete(sessionId);
    else next.add(sessionId);
    setIds(next);
    try {
      if (on) await sellerMarketApi.forget(sessionId);
      else await sellerMarketApi.remind(sessionId);
    } catch {
      setIds(ids);
    }
  }
  return { user, ids, toggle };
}

function RemindButton({
  sessionId,
  reminders,
}: {
  sessionId: string;
  reminders: ReturnType<typeof useReminders>;
}) {
  if (reminders.user === undefined) return null;
  if (!reminders.user) {
    return (
      <Link className="button secondary" href="/login">
        Me rappeler
      </Link>
    );
  }
  const on = reminders.ids.has(sessionId);
  return (
    <button
      type="button"
      className="button secondary"
      aria-pressed={on}
      onClick={() => reminders.toggle(sessionId)}
    >
      {on ? "Rappel activé ✓" : "Me rappeler"}
    </button>
  );
}

/** One live of the programme: who, when, and the products to buy. */
export function LiveCard({
  live,
  reminders,
  full = false,
}: {
  live: MarketLiveCard;
  reminders: ReturnType<typeof useReminders>;
  full?: boolean;
}) {
  const on = live.status === "LIVE";
  const products = full ? live.products : live.products.slice(0, 4);
  return (
    <article className={`${styles.liveCard} ${on ? styles.liveOn : ""}`}>
      <header className={styles.liveHead}>
        <Link href={`/b/${live.shop.slug}`} className={styles.liveShop}>
          <ShopLogo name={live.shop.name} url={live.shop.logoUrl} />
          <span>
            <strong>
              {live.shop.name} {live.shop.verified && <Verified />}
            </strong>
            <small>
              {live.host.kind === "CREATOR"
                ? `Avec ${live.host.name ?? "un créateur"} · @${live.host.tiktokUsername}`
                : `@${live.host.tiktokUsername}`}
            </small>
          </span>
        </Link>
        {on ? (
          <span className={styles.onAir}>
            <i aria-hidden /> En direct
            {live.viewers ? ` · ${live.viewers} spectateurs` : ""}
          </span>
        ) : (
          <span className={styles.liveWhen}>{liveTime(live.at)}</span>
        )}
      </header>
      <Link href={`/marche/lives/${live.id}`} className={styles.liveTitle}>
        {live.title}
      </Link>
      {products.length > 0 && (
        <div className={styles.liveProducts}>
          {products.map((p) => (
            <Link
              key={p.id}
              href={`/marche/p/${p.id}?live=${live.id}`}
              className={styles.liveProduct}
            >
              {p.images[0] ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={p.images[0]} alt="" loading="lazy" />
              ) : (
                <span>🛍️</span>
              )}
              <small>{p.name}</small>
              <strong>{formatFcfa(p.price)}</strong>
              <em>Acheter</em>
            </Link>
          ))}
          {!full && live.productCount > products.length && (
            <Link
              href={`/marche/lives/${live.id}`}
              className={styles.liveMore}
            >
              +{live.productCount - products.length}
            </Link>
          )}
        </div>
      )}
      <div className={styles.liveActions}>
        <a
          className={on ? "button" : "button secondary"}
          href={live.host.tiktokUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          {on ? "Regarder sur TikTok" : "Voir le compte TikTok"}
        </a>
        {!on && <RemindButton sessionId={live.id} reminders={reminders} />}
      </div>
    </article>
  );
}

/** "En direct" or "Live prévu" on a shop or product page. */
export function LiveBanner({
  live,
  shopName,
}: {
  live: MarketLiveBadge;
  shopName: string;
}) {
  const on = live.status === "LIVE";
  return (
    <Link
      href={`/marche/lives/${live.sessionId}`}
      className={`${styles.liveBanner} ${on ? styles.liveOn : ""}`}
    >
      {on ? (
        <span className={styles.onAir}>
          <i aria-hidden /> En direct
        </span>
      ) : (
        <span className={styles.liveWhen}>Live</span>
      )}
      <span>
        {on
          ? `${shopName} est en live sur TikTok en ce moment`
          : `Prochain live : ${dayLabel(live.at).toLowerCase()} à ${liveTime(live.at)}`}
      </span>
      <strong aria-hidden>→</strong>
    </Link>
  );
}
