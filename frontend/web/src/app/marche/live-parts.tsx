"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { MarketLiveBadge, MarketLiveCard, sellerMarketApi } from "@/lib/api";
import { hour, nearDay, plural } from "@/lib/format";
import { Icon } from "../_shell/icons";
import { useSession } from "../_shell/session";
import { addToCalendar } from "./calendar";
import { Picture, styles } from "./market-parts";

/** "demain à 11 h 45": the visitor's own time. */
export const liveWhen = (at: string) => `${nearDay(at)} à ${hour(at)}`;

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

type Coming = Parameters<typeof addToCalendar>[0];

/**
 * A notification before the live for people with an account; the others get
 * the live in their phone's calendar, which rings too.
 */
export function RemindButton({
  live,
  reminders,
  className = "button",
}: {
  live: Coming;
  reminders: ReturnType<typeof useReminders>;
  className?: string;
}) {
  const { user, ids, toggle } = reminders;
  if (!user) return <CalendarButton live={live} className={className} />;
  const on = ids.has(live.id);
  return (
    <button
      type="button"
      className={className}
      aria-pressed={on}
      onClick={() => toggle(live.id)}
    >
      <Icon name={on ? "check" : "bell"} size={18} />
      {on ? "Rappel activé" : "Me rappeler"}
    </button>
  );
}

export function CalendarButton({
  live,
  className = "button secondary",
}: {
  live: Coming;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={className}
      onClick={() => addToCalendar(live)}
    >
      Ajouter à mon agenda
    </button>
  );
}

export function LivePill({ live }: { live: Pick<MarketLiveCard, "status" | "at"> }) {
  return live.status === "LIVE" ? (
    <span className={styles.onAir}>
      <i aria-hidden /> En direct
    </span>
  ) : (
    <span className="pill">Live {liveWhen(live.at)}</span>
  );
}

/** "Wax & Co, avec Ama (@ama.lome)". */
export function liveHost(live: MarketLiveCard) {
  const { host, shop } = live;
  return host.kind === "CREATOR"
    ? `${shop.name}, avec ${host.name ?? "un créateur"} (@${host.tiktokUsername})`
    : `${shop.name} (@${host.tiktokUsername})`;
}

/** One live of the programme: when, who, and what is sold. */
export function LiveCard({
  live,
  reminders,
}: {
  live: MarketLiveCard;
  reminders: ReturnType<typeof useReminders>;
}) {
  const on = live.status === "LIVE";
  const shown = live.products.slice(0, 3);
  return (
    <article className={`panel ${styles.liveCard} ${on ? styles.liveOn : ""}`}>
      <div className={styles.liveHead}>
        <LivePill live={live} />
        <small>
          {on && live.viewers
            ? plural(live.viewers, "spectateur")
            : `@${live.host.tiktokUsername}`}
        </small>
      </div>
      <div>
        <h3>
          <Link href={`/marche/lives/${live.id}`}>{live.title}</Link>
        </h3>
        <small>{live.shop.name}</small>
      </div>
      {shown.length > 0 && (
        <div className={styles.liveProducts}>
          {shown.map((p, i) => (
            <Link
              key={p.id}
              href={`/marche/p/${p.id}?live=${live.id}`}
              aria-label={p.name}
            >
              <Picture url={p.images[0]} />
              {i === 2 && live.productCount > 3 && (
                <span>+{live.productCount - 3}</span>
              )}
            </Link>
          ))}
        </div>
      )}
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
        <RemindButton
          live={{ ...live, shop: live.shop.name }}
          reminders={reminders}
        />
      )}
    </article>
  );
}

/** "En direct" or the next live, on a shop or product page. */
export function LiveBanner({
  live,
  shopName,
  reminders,
}: {
  live: MarketLiveBadge;
  shopName: string;
  reminders: ReturnType<typeof useReminders>;
}) {
  const on = live.status === "LIVE";
  return (
    <div className={`panel ${styles.fact} ${on ? styles.liveOn : ""}`}>
      <span className={styles.liveIcon}>
        <Icon name="live" />
      </span>
      <div>
        <Link href={`/marche/lives/${live.sessionId}`}>
          {on ? "En live en ce moment" : `Live ${liveWhen(live.at)}`}
        </Link>
        <small>{live.with ? `avec ${live.with}` : live.title}</small>
      </div>
      {on ? (
        <a
          className="link"
          href={live.tiktokUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Regarder
        </a>
      ) : (
        <RemindButton
          className="link"
          live={{
            id: live.sessionId,
            title: live.title,
            at: live.at,
            shop: shopName,
          }}
          reminders={reminders}
        />
      )}
    </div>
  );
}
