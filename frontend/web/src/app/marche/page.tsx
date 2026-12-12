"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import {
  MarketCategory,
  MarketLiveCard,
  MarketProduct,
  MarketShopCard,
  MarketSort,
  marketApi,
} from "@/lib/api";
import { LoadingCard } from "../loading-card";
import {
  isOff,
  MarketFrame,
  ProductCard,
  ShopCard,
  styles,
  Unavailable,
} from "./market-parts";
import { LiveCard, useReminders } from "./live-parts";

const SORTS: { key: MarketSort; label: string }[] = [
  { key: "recent", label: "Plus récents" },
  { key: "popular", label: "Populaires" },
  { key: "price_asc", label: "Prix croissant" },
  { key: "price_desc", label: "Prix décroissant" },
];

type Shop = MarketShopCard & {
  productCount: number;
  products: MarketProduct[];
};

export default function MarchePage() {
  return (
    <Suspense fallback={<LoadingCard />}>
      <Marche />
    </Suspense>
  );
}

// The public Marché: categories, shops and every published product.
function Marche() {
  const params = useSearchParams();
  const router = useRouter();
  const q = params.get("q") ?? "";
  const category = params.get("categorie") ?? "";
  const sort = (params.get("tri") as MarketSort | null) ?? "recent";
  const min = params.get("min") ?? "";
  const max = params.get("max") ?? "";
  const filtered = !!(q || category || min || max);

  const [off, setOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [categories, setCategories] = useState<MarketCategory[] | null>(null);
  const [lives, setLives] = useState<MarketLiveCard[]>([]);
  const reminders = useReminders();
  const [stats, setStats] = useState<{
    shops: number;
    products: number;
    verifiedShops: number;
  } | null>(null);
  const [shops, setShops] = useState<Shop[] | null>(null);
  const [products, setProducts] = useState<MarketProduct[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);

  const fail = (e: unknown) => {
    if (isOff(e)) setOff(true);
    else setError((e as Error).message);
  };

  useEffect(() => {
    Promise.all([marketApi.categories(), marketApi.stats(), marketApi.shops()])
      .then(([c, s, sh]) => {
        setCategories(c);
        setStats(s);
        setShops(sh.items);
      })
      .catch(fail);
    // The programme needs the live module too: without it, no section.
    marketApi
      .lives()
      .then((r) => setLives(r.live))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let live = true;
    marketApi
      .products({
        q: q || undefined,
        category: category || undefined,
        sort,
        min: min ? Number(min) : undefined,
        max: max ? Number(max) : undefined,
      })
      .then((r) => {
        if (!live) return;
        setProducts(r.items);
        setTotal(r.total);
        setPage(1);
        setPages(r.pages);
      })
      .catch(fail);
    return () => {
      live = false;
    };
  }, [q, category, sort, min, max]);

  function set(key: string, value: string) {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    const s = next.toString();
    router.replace(s ? `/marche?${s}` : "/marche", { scroll: false });
  }

  async function more() {
    setLoadingMore(true);
    try {
      const r = await marketApi.products({
        q: q || undefined,
        category: category || undefined,
        sort,
        min: min ? Number(min) : undefined,
        max: max ? Number(max) : undefined,
        page: page + 1,
      });
      setProducts((prev) => [...(prev ?? []), ...r.items]);
      setPage(r.page);
      setPages(r.pages);
    } catch (e) {
      fail(e);
    } finally {
      setLoadingMore(false);
    }
  }

  if (off) {
    return (
      <MarketFrame>
        <Unavailable />
      </MarketFrame>
    );
  }

  return (
    <MarketFrame search={q}>
      {!filtered && (
        <section className={styles.hero}>
          <h1>Les boutiques en direct, au même endroit.</h1>
          <p>
            Trouve un produit, choisis ta taille ou ta couleur, puis commande
            directement à la boutique sur WhatsApp avec ton code Viewzo.
          </p>
          {stats && (
            <div className={styles.counters}>
              <span>
                <strong>{stats.shops}</strong> boutiques
              </span>
              <span>
                <strong>{stats.verifiedShops}</strong> vérifiées
              </span>
              <span>
                <strong>{stats.products}</strong> produits
              </span>
            </div>
          )}
          <div className={styles.heroActions}>
            <Link className="button coral" href="/boutique">
              Ouvrir ma boutique
            </Link>
            <a className="button secondary" href="#produits">
              Voir les produits
            </a>
          </div>
        </section>
      )}

      {error && <p className="error">{error}</p>}

      <nav className={styles.cats} aria-label="Catégories">
        <button
          type="button"
          className={styles.cat}
          aria-pressed={!category}
          onClick={() => set("categorie", "")}
        >
          Tout
        </button>
        {categories
          ?.filter((c) => c.count > 0 || c.id === category)
          .map((c) => (
            <button
              key={c.id}
              type="button"
              className={styles.cat}
              aria-pressed={category === c.id}
              onClick={() => set("categorie", c.id)}
            >
              {c.emoji} {c.name} <small>{c.count}</small>
            </button>
          ))}
      </nav>

      {!filtered && lives.length > 0 && (
        <section className={styles.section}>
          <div className={styles.sectionHead}>
            <h2>En direct maintenant</h2>
            <Link href="/marche/lives">Tous les lives</Link>
          </div>
          <div className={styles.liveGrid}>
            {lives.slice(0, 2).map((l) => (
              <LiveCard key={l.id} live={l} reminders={reminders} />
            ))}
          </div>
        </section>
      )}

      {!filtered && shops && shops.length > 0 && (
        <section className={styles.section}>
          <div className={styles.sectionHead}>
            <h2>Boutiques</h2>
          </div>
          <div className={styles.shops}>
            {shops.map((s) => (
              <ShopCard key={s.id} s={s} />
            ))}
          </div>
        </section>
      )}

      <section className={styles.section} id="produits">
        <div className={styles.sectionHead}>
          <h2>{q ? `Résultats pour « ${q} »` : "Tous les produits"}</h2>
        </div>
        <div className={styles.filters}>
          <select
            value={sort}
            onChange={(e) =>
              set("tri", e.target.value === "recent" ? "" : e.target.value)
            }
            aria-label="Trier"
          >
            {SORTS.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            key={`min-${min}`}
            placeholder="Prix min"
            aria-label="Prix minimum en FCFA"
            defaultValue={min}
            onBlur={(e) => set("min", e.target.value)}
          />
          <input
            type="number"
            inputMode="numeric"
            min={0}
            key={`max-${max}`}
            placeholder="Prix max"
            aria-label="Prix maximum en FCFA"
            defaultValue={max}
            onBlur={(e) => set("max", e.target.value)}
          />
          {filtered && (
            <Link className="button secondary" href="/marche">
              Effacer
            </Link>
          )}
          {products && (
            <span className={styles.count}>
              {total} produit{total > 1 ? "s" : ""}
            </span>
          )}
        </div>
        {products === null && !error && <div className="skeleton" />}
        {products?.length === 0 && (
          <div className={styles.empty}>
            <h2>Aucun produit ici pour l’instant.</h2>
            <p>Essaie une autre catégorie ou un autre mot.</p>
          </div>
        )}
        <div className={`${styles.grid} stagger`}>
          {products?.map((p) => (
            <ProductCard key={p.id} p={p} />
          ))}
        </div>
        {page < pages && (
          <button
            className={`secondary ${styles.more}`}
            disabled={loadingMore}
            onClick={more}
          >
            {loadingMore ? "Chargement…" : "Voir plus"}
          </button>
        )}
      </section>
    </MarketFrame>
  );
}
