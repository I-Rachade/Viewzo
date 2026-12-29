"use client";

import { ReactNode, useEffect, useState } from "react";
import {
  formatFcfa,
  LiveBoardProduct,
  LiveComment,
  LiveIntent,
  LiveLead,
  LiveSession,
  LiveStats,
} from "@/lib/api";
import { count, hour, plural } from "@/lib/format";
import { Icon } from "../_shell/icons";
import { CopyButton } from "../_ui/copy";
import { Empty, Kpi } from "../_ui/parts";
import styles from "./live.module.css";

// Pieces of a running live shared by the shop and the creators.

// How often the screen reads the live again while it runs.
export const POLL_MS = 3000;

const WANTS: Record<LiveIntent, string | null> = {
  achat: "veut acheter",
  question_prix: "demande le prix",
  question_produit: "pose une question",
  question_livraison: "demande la livraison",
  annulation: "annule",
  autre: null,
};

/** "M" and "Bleu" after the name: "Robe wax longue, M". */
export const itemName = (i: { name: string; variant: string | null }) =>
  i.variant ? `${i.name}, ${i.variant}` : i.name;

function Minutes({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const n = Math.max(0, Math.floor((now - new Date(since).getTime()) / 60_000));
  return <>{n < 60 ? `${n} min` : `${Math.floor(n / 60)} h ${n % 60}`}</>;
}

/** "● En direct · 42 min". */
export function OnAir({ since }: { since: string | null }) {
  return (
    <span className={styles.onAir}>
      <i aria-hidden="true" />
      En direct{since && <> · <Minutes since={since} /></>}
    </span>
  );
}

/**
 * The screen to keep under the eyes during a live: one buyer at a time, what
 * to say, and what is left of each product.
 */
export function DirectMode({
  title,
  session,
  leads,
  products,
  stats,
  note,
  actions,
}: {
  title: string;
  session: Pick<LiveSession, "startedAt" | "viewers"> | undefined;
  leads: LiveLead[];
  products: LiveBoardProduct[];
  stats: LiveStats;
  // The reading of the comments stopped, or anything to know now.
  note?: ReactNode;
  actions: ReactNode;
}) {
  // Buyers already answered on this screen; a new comment brings one back.
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const key = (l: LiveLead) => `${l.id} ${l.lastAt}`;
  const queue = leads
    .filter((l) => l.status === "NEW" && l.reply && !seen.has(key(l)))
    .sort((a, b) => a.lastAt.localeCompare(b.lastAt));
  const lead = queue[0];

  return (
    <div className="page">
      <header className={styles.directHead}>
        <OnAir since={session?.startedAt ?? null} />
        <h1>{title}</h1>
        <div className="page-actions">{actions}</div>
      </header>
      {note}
      <div className="split wide-left">
        <div className={styles.now} aria-live="polite">
          {lead ? (
            <>
              <header>
                <div>
                  <span className="muted">
                    Acheteur suivant
                    {queue.length > 1 && `, ${queue.length - 1} après`}
                  </span>
                  <strong>{lead.nickname}</strong>
                </div>
                {WANTS[lead.intent] && (
                  <span className="pill">{WANTS[lead.intent]}</span>
                )}
              </header>
              {lead.comment && (
                <blockquote>« {lead.comment} »</blockquote>
              )}
              {lead.items.map((i, n) => {
                const p = products.find((x) => x.id === i.productId);
                return (
                  <div key={n} className={styles.item}>
                    <Thumb url={p?.imageUrl} />
                    <div>
                      <strong>
                        {i.quantity > 1 && `${i.quantity} × `}
                        {itemName(i)}
                      </strong>
                      {p?.left != null && (
                        <small className="muted">{p.left} en stock</small>
                      )}
                    </div>
                    <b>
                      {i.unitPrice != null
                        ? formatFcfa(i.unitPrice * i.quantity)
                        : "prix à dire"}
                    </b>
                  </div>
                );
              })}
              <p className={styles.say}>
                Dis : <strong>« {lead.reply} »</strong>
              </p>
              <footer>
                <CopyButton
                  key={lead.id}
                  text={lead.reply ?? ""}
                  className="coral"
                >
                  Copier la réponse
                </CopyButton>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setSeen((s) => new Set(s).add(key(lead)))}
                >
                  Suivant
                </button>
              </footer>
            </>
          ) : (
            <Empty icon="chat" title="Personne n’attend de réponse">
              <p>Le prochain acheteur s’affiche ici, avec ce qu’il faut dire.</p>
            </Empty>
          )}
        </div>
        <div className="col">
          <div className={styles.pair}>
            <Kpi
              label="Acheteurs"
              value={count(stats.interested)}
              hint={
                session?.viewers != null
                  ? plural(session.viewers, "spectateur")
                  : undefined
              }
            />
            <Kpi dark label="Ventes prévues" value={formatFcfa(stats.forecast)} />
          </div>
          <ProductList products={products} />
        </div>
      </div>
    </div>
  );
}

export function Thumb({ url }: { url?: string | null }) {
  return (
    <span className="thumb">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" />
      ) : (
        <Icon name="shop" />
      )}
    </span>
  );
}

export function ProductList({ products }: { products: LiveBoardProduct[] }) {
  return (
    <section className="panel">
      <h2>Produits</h2>
      {products.length === 0 && <p className="muted">Aucun produit en vente.</p>}
      <ul className="list">
        {products.map((p) => (
          <li key={p.id} className="list-row">
            <Thumb url={p.imageUrl} />
            <div className="list-text">
              <strong>{p.name}</strong>
              <span>
                {p.left == null
                  ? "stock illimité"
                  : p.left === 0
                    ? "épuisé"
                    : plural(p.left, "restant")}
              </span>
            </div>
            <strong className={styles.price}>{formatFcfa(p.price)}</strong>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Comments({ comments }: { comments: LiveComment[] }) {
  if (!comments.length) return null;
  return (
    <section className="panel">
      <h2>Derniers commentaires</h2>
      <ul className={`list ${styles.comments}`}>
        {comments.map((c) => (
          <li key={c.id} className="list-row">
            <div className="list-text">
              <strong>{c.nickname}</strong>
              <span>{c.text}</span>
            </div>
            <small className="muted">{hour(c.at)}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}
