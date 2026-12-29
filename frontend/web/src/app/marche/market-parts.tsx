"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, ReactNode, useEffect, useState } from "react";
import {
  ApiError,
  CONDITION_LABELS,
  formatFcfa,
  MarketProduct,
  MarketShopCard,
  marketApi,
} from "@/lib/api";
import { plural } from "@/lib/format";
import { Logo } from "../logo";
import { Icon } from "../_shell/icons";
import { useSession } from "../_shell/session";
import { useAsk } from "../_ui/ask";
import styles from "./market.module.css";

export { styles };

// The API answers 404 MODULE_OFF while the team keeps the Marché switched off.
export const isOff = (e: unknown) =>
  e instanceof ApiError && e.code === "MODULE_OFF";

export const OFF_TEXT = "Le Marché Viewzo n’est pas encore ouvert.";

// Under this many left, buyers are told.
const FEW = 10;

/**
 * Frame of every public Marché page: the search, the city, the tracking of an
 * order and the way in, always at the same place.
 */
export function MarketFrame({
  children,
  search = "",
  city = "",
}: {
  children: ReactNode;
  search?: string;
  city?: string;
}) {
  const router = useRouter();
  const [q, setQ] = useState(search);
  const [cities, setCities] = useState<string[]>([]);
  const { user } = useSession();

  useEffect(() => {
    marketApi.stats().then(
      (s) => setCities(s.cities),
      () => {},
    );
  }, []);

  function go(words: string, town: string) {
    const next = new URLSearchParams();
    if (words) next.set("q", words);
    if (town) next.set("ville", town);
    const s = next.toString();
    router.push(s ? `/marche?${s}` : "/marche");
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    go(q.trim(), city);
  }
  const seller = user?.profiles.some((p) => p.type === "ADVERTISER");

  return (
    <div className={styles.page}>
      <header className={styles.top}>
        <div className={styles.bar}>
          <Link href="/marche" className={styles.brand}>
            <Logo size={30} />
            <span>
              Viewzo <em>Marché</em>
            </span>
          </Link>
          <form className={styles.search} role="search" onSubmit={submit}>
            <Icon name="search" size={19} />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Rechercher un produit, une boutique"
              aria-label="Rechercher un produit, une boutique"
              maxLength={80}
            />
          </form>
          {(cities.length > 1 || city) && (
            <label className={styles.city}>
              <Icon name="globe" size={17} />
              <select
                value={city}
                aria-label="Ville"
                onChange={(e) => go(q.trim(), e.target.value)}
              >
                <option value="">Partout</option>
                {[...new Set([...cities, ...(city ? [city] : [])])].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
          )}
          <nav className={styles.links} aria-label="Marché">
            <Link href="/marche/lives">Lives</Link>
            <Link href="/marche/suivi">
              Suivre<span> ma commande</span>
            </Link>
            {user !== undefined && (
              <Link
                className="button secondary small"
                href={user ? (seller ? "/boutique" : "/dashboard") : "/login"}
              >
                {user ? (
                  seller ? (
                    "Ma boutique"
                  ) : (
                    "Mon espace"
                  )
                ) : (
                  <>
                    <span className={styles.wide}>Se connecter</span>
                    <span className={styles.narrow}>Entrer</span>
                  </>
                )}
              </Link>
            )}
          </nav>
        </div>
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

/** "Taille : M, Couleur : Bleu" is stored; the choices alone read better. */
export const choices = (variant: string | null) =>
  variant ? `, ${variant.replace(/[^,:]+ : /g, "").replace(/,(?=\S)/g, ", ")}` : "";

/** The team checked who owns the shop. */
export const Verified = () => <span className="pill">Vérifiée</span>;

export function ShopLogo({ name, url }: { name: string; url: string | null }) {
  const initials = name
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <span className={styles.logo}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {url ? <img src={url} alt="" /> : initials}
    </span>
  );
}

/** A product's picture, or the shop's sign when it has none. */
export function Picture({ url, alt = "" }: { url?: string | null; alt?: string }) {
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt={alt} loading="lazy" />
  ) : (
    <Icon name="shop" size={28} />
  );
}

export function ProductCard({ p, live }: { p: MarketProduct; live?: string }) {
  const tag =
    p.stock === 0 ? (
      <span className="pill refused">Épuisé</span>
    ) : p.stock !== null && p.stock <= FEW ? (
      <span className="pill pending">Plus que {p.stock}</span>
    ) : p.condition && p.condition !== "NEW" ? (
      <span className="pill neutral">{CONDITION_LABELS[p.condition]}</span>
    ) : null;
  return (
    <Link
      className={styles.product}
      href={`/marche/p/${p.id}${live ? `?live=${live}` : ""}`}
    >
      <div className={styles.thumb}>
        <Picture url={p.images[0]} />
        {tag}
      </div>
      <div className={styles.productInfo}>
        <span className={styles.name}>{p.name}</span>
        <strong>{formatFcfa(p.price)}</strong>
        <small>{[p.shop.name, p.shop.city].filter(Boolean).join(" · ")}</small>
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
      <ShopLogo name={s.name} url={s.logoUrl} />
      <div>
        <strong>{s.name}</strong>
        <small>
          {[s.city, plural(s.productCount, "produit")]
            .filter(Boolean)
            .join(" · ")}
        </small>
      </div>
      {s.verified && <Verified />}
    </Link>
  );
}

/** Shares a page with the phone's share sheet, or copies the link. */
export function ShareButton({
  title,
  path,
  children = "Partager",
  className = "button secondary",
}: {
  title: string;
  // Another page than the one open.
  path?: string;
  children?: ReactNode;
  className?: string;
}) {
  const [done, setDone] = useState(false);
  async function share() {
    const url = path ? window.location.origin + path : window.location.href;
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
      <span aria-live="polite">{done ? "Lien copié" : children}</span>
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
  const { ask, dialog } = useAsk();
  async function report() {
    const reason = await ask({
      title: productId ? "Signaler ce produit" : "Signaler cette boutique",
      text: "L’équipe Viewzo lit chaque signalement. La boutique ne voit pas qui l’a fait.",
      action: "Envoyer",
      reason: {
        label: "Que se passe-t-il ?",
        ideas: ["C’est une arnaque", "Produit interdit", "Photo trompeuse"],
      },
    });
    if (!reason) return;
    try {
      await marketApi.report({ productId, shopId, reason });
      setSent(true);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  if (sent) return <span role="status">Merci, l’équipe va regarder.</span>;
  return (
    <>
      <button type="button" className="link" onClick={report}>
        Signaler
      </button>
      {error && <span className="error">{error}</span>}
      {dialog}
    </>
  );
}
