"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, ReactNode, useState } from "react";
import {
  ApiError,
  CONDITION_LABELS,
  formatFcfa,
  MarketProduct,
  MarketShopCard,
  marketApi,
} from "@/lib/api";
import { Logo } from "../logo";
import { useSession } from "../_shell/session";
import styles from "./market.module.css";

export { styles };

// The API answers 404 MODULE_OFF while the team keeps the Marché switched off.
export const isOff = (e: unknown) =>
  e instanceof ApiError && e.code === "MODULE_OFF";

export const OFF_TEXT = "Le Marché Viewzo n’est pas encore ouvert.";

/** Frame of every public Marché page: a bar with search and the way in. */
export function MarketFrame({
  children,
  search = "",
}: {
  children: ReactNode;
  search?: string;
}) {
  const router = useRouter();
  const [q, setQ] = useState(search);
  const { user } = useSession();

  function submit(e: FormEvent) {
    e.preventDefault();
    const value = q.trim();
    router.push(value ? `/marche?q=${encodeURIComponent(value)}` : "/marche");
  }

  return (
    <div className={styles.page}>
      <header className={styles.top}>
        <Link href="/marche" className={styles.brand}>
          <Logo size={30} />
          <span>
            Viewzo <em>Marché</em>
          </span>
        </Link>
        <form className={styles.search} role="search" onSubmit={submit}>
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Rechercher un produit"
            aria-label="Rechercher un produit"
            maxLength={80}
          />
        </form>
        <nav className={styles.topLinks}>
          <Link className="button secondary" href="/marche/lives">
            Lives
          </Link>
          {user !== undefined && (
            <Link
              className="button secondary"
              href={user ? "/boutique" : "/login"}
            >
              {user ? "Ma boutique" : "Se connecter"}
            </Link>
          )}
        </nav>
      </header>
      <main className={styles.body}>{children}</main>
    </div>
  );
}

export function Unavailable() {
  return (
    <div className={styles.empty}>
      <h2>{OFF_TEXT}</h2>
      <p>Reviens bientôt : les boutiques arrivent.</p>
      <Link className="button" href="/">
        Découvrir Viewzo
      </Link>
    </div>
  );
}

export function Verified({ title = "Vendeur vérifié" }: { title?: string }) {
  return (
    <span className={styles.check} title={title} aria-label={title}>
      ✓
    </span>
  );
}

export function ShopLogo({
  name,
  url,
  className,
}: {
  name: string;
  url: string | null;
  className?: string;
}) {
  const initials = name
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <span className={`${styles.logo} ${className ?? ""}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {url ? <img src={url} alt="" /> : initials}
    </span>
  );
}

export function ProductCard({ p }: { p: MarketProduct }) {
  const out = p.stock === 0;
  return (
    <Link className={styles.product} href={`/marche/p/${p.id}`}>
      <div className={styles.thumb}>
        {p.images[0] ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={p.images[0]} alt="" loading="lazy" />
        ) : (
          "🛍️"
        )}
        {out ? (
          <span className={`${styles.tag} ${styles.out}`}>Épuisé</span>
        ) : p.condition && p.condition !== "NEW" ? (
          <span className={styles.tag}>{CONDITION_LABELS[p.condition]}</span>
        ) : null}
      </div>
      <div className={styles.productInfo}>
        <strong>{p.name}</strong>
        <span className={styles.price}>{formatFcfa(p.price)}</span>
        <span className={styles.by}>
          <span>{p.shop.name}</span>
          {p.shop.verified && <Verified />}
        </span>
      </div>
    </Link>
  );
}

export function ShopCard({
  s,
}: {
  s: MarketShopCard & { productCount: number; products: MarketProduct[] };
}) {
  return (
    <Link className={styles.shopCard} href={`/b/${s.slug}`}>
      <div className={styles.shopHead}>
        <ShopLogo name={s.name} url={s.logoUrl} />
        <div>
          <strong>
            {s.name} {s.verified && <Verified />}
          </strong>
          <small>
            {[
              s.city,
              `${s.productCount} produit${s.productCount > 1 ? "s" : ""}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </small>
        </div>
      </div>
      <div className={styles.mini}>
        {s.products.slice(0, 3).map((p) => (
          <div key={p.id}>
            {p.images[0] && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={p.images[0]} alt="" loading="lazy" />
            )}
            <span>{formatFcfa(p.price)}</span>
          </div>
        ))}
      </div>
    </Link>
  );
}

/** Shares a page with the phone's share sheet, or copies the link. */
export function ShareButton({
  title,
  className = "button secondary",
}: {
  title: string;
  className?: string;
}) {
  const [done, setDone] = useState(false);
  async function share() {
    const url = window.location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setDone(true);
      setTimeout(() => setDone(false), 2000);
    } catch {
      // Closed by the person.
    }
  }
  return (
    <button type="button" className={className} onClick={share}>
      {done ? "Lien copié" : "Partager"}
    </button>
  );
}

/** "Signaler": a reason, sent to the team. */
export function ReportButton({
  productId,
  shopId,
}: {
  productId?: string;
  shopId?: string;
}) {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function report() {
    const reason = window
      .prompt("Pourquoi signales-tu ceci ? (arnaque, produit interdit…)")
      ?.trim();
    if (!reason) return;
    try {
      await marketApi.report({ productId, shopId, reason });
      setSent(true);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  if (sent) return <span>Merci, l’équipe va regarder.</span>;
  return (
    <>
      <button type="button" className={styles.linkButton} onClick={report}>
        Signaler
      </button>
      {error && <span className="error">{error}</span>}
    </>
  );
}
