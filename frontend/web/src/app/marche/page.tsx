"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useEffect, useState } from "react";
import {
  MarketCategory,
  MarketLiveCard,
  MarketProduct,
  MarketShopCard,
  MarketSort,
  marketApi,
  modulesApi,
} from "@/lib/api";
import { plural } from "@/lib/format";
import { LoadingCard } from "../loading-card";
import { Icon } from "../_shell/icons";
import { Filters } from "../_ui/filters";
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
  { key: "popular", label: "Plus demandés" },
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

// The public Marché: the next live, every published product, the shops.
function Marche() {
  const params = useSearchParams();
  const router = useRouter();
  const q = params.get("q") ?? "";
  const city = params.get("ville") ?? "";
  const category = params.get("categorie") ?? "";
  const sort = (params.get("tri") as MarketSort | null) ?? "recent";
  const min = params.get("min") ?? "";
  const max = params.get("max") ?? "";
  const filtered = !!(q || category || min || max);

  const [off, setOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [categories, setCategories] = useState<MarketCategory[] | null>(null);
  const [live, setLive] = useState<MarketLiveCard | null>(null);
  const reminders = useReminders();
  const [promises, setPromises] = useState({ verified: false, delivery: false });
  const [shops, setShops] = useState<Shop[]>([]);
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
    marketApi.categories().then(setCategories, fail);
    Promise.all([marketApi.stats(), modulesApi.enabled()]).then(
      ([s, modules]) =>
        setPromises({
          verified: s.verifiedShops > 0,
          delivery: modules.includes("ZEDEKA"),
        }),
      () => {},
    );
    // The programme needs the live module too: without it, no card.
    marketApi.lives().then(
      (r) => setLive(r.live[0] ?? r.upcoming[0] ?? null),
      () => {},
    );
  }, []);

  useEffect(() => {
    let current = true;
    marketApi.shops({ q: q || undefined }).then(
      (r) => current && setShops(r.items),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [q]);

  const query = {
    q: q || undefined,
    city: city || undefined,
    category: category || undefined,
    sort,
    min: min ? Number(min) : undefined,
    max: max ? Number(max) : undefined,
  };
  const key = JSON.stringify(query);
  useEffect(() => {
    let current = true;
    marketApi
      .products(JSON.parse(key))
      .then((r) => {
        if (!current) return;
        setProducts(r.items);
        setTotal(r.total);
        setPage(1);
        setPages(r.pages);
      })
      .catch(fail);
    return () => {
      current = false;
    };
  }, [key]);

  function set(changes: Record<string, string>) {
    const next = new URLSearchParams(params.toString());
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    const s = next.toString();
    router.replace(s ? `/marche?${s}` : "/marche", { scroll: false });
  }

  async function more() {
    setLoadingMore(true);
    try {
      const r = await marketApi.products({ ...query, page: page + 1 });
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

  const inCity = city
    ? shops.filter((s) => s.city?.toLowerCase() === city.toLowerCase())
    : shops;
  const shopList = !category && !min && !max && inCity.length > 0 && (
    <section className={styles.section}>
      <h2>Boutiques</h2>
      <div className={styles.shops}>
        {inCity.map((s) => (
          <ShopCard key={s.id} s={s} />
        ))}
      </div>
    </section>
  );

  return (
    <MarketFrame key={`${q}|${city}`} search={q} city={city}>
      {!filtered && (
        <div className={`${styles.top2} ${live ? "" : styles.alone}`}>
          <section className={styles.hero}>
            <h1>Achète aux boutiques de chez toi, sur WhatsApp</h1>
            <p>
              Choisis un produit, reçois ton code, et parle directement à la
              boutique.
            </p>
            {(promises.verified || promises.delivery) && (
              <ul>
                {promises.verified && (
                  <li>
                    <Icon name="shield" size={18} />
                    Boutiques vérifiées par Viewzo
                  </li>
                )}
                {promises.delivery && (
                  <li>
                    <Icon name="truck" size={18} />
                    Livraison à Lomé, payée à la réception
                  </li>
                )}
              </ul>
            )}
            <div className={styles.heroActions}>
              <a className="button coral" href="#produits">
                Voir les produits
              </a>
              <Link className="button on-dark" href="/boutique">
                Vendre sur Viewzo
              </Link>
            </div>
          </section>
          {live && <LiveCard live={live} reminders={reminders} />}
        </div>
      )}

      {error && <p className="error">{error}</p>}
      {q && shopList}

      <section className={styles.section} id="produits">
        {q ? (
          <h1 className={styles.results}>Résultats pour « {q} »</h1>
        ) : (
          <h2 className="sr-only">Produits</h2>
        )}
        <div className={styles.tools}>
          <Filters
            label="Catégories"
            value={category}
            onChange={(id) => set({ categorie: id })}
            options={[
              { key: "", label: "Tout" },
              ...(categories ?? [])
                .filter((c) => c.count > 0 || c.id === category)
                .map((c) => ({ key: c.id, label: c.name, count: c.count })),
            ]}
          />
          <div className={styles.sorts}>
            <PriceFilter
              key={`${min}-${max}`}
              min={min}
              max={max}
              onChange={(a, b) => set({ min: a, max: b })}
            />
            <select
              value={sort}
              onChange={(e) =>
                set({ tri: e.target.value === "recent" ? "" : e.target.value })
              }
              aria-label="Trier"
            >
              {SORTS.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        {filtered && products && (
          <p className={styles.found} aria-live="polite">
            {plural(total, "produit")}
            {city ? ` à ${city}` : ""}
            <Link href={city ? `/marche?ville=${encodeURIComponent(city)}` : "/marche"}>
              Tout effacer
            </Link>
          </p>
        )}
        {products === null && !error && <div className="skeleton" />}
        {products?.length === 0 && (
          <div className={styles.empty}>
            <h2>Aucun produit ici pour l’instant.</h2>
            <p>Essaie une autre catégorie, une autre ville ou un autre mot.</p>
          </div>
        )}
        <div className={styles.grid}>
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
      {!q && shopList}
    </MarketFrame>
  );
}

function PriceFilter({
  min,
  max,
  onChange,
}: {
  min: string;
  max: string;
  onChange: (min: string, max: string) => void;
}) {
  const [from, setFrom] = useState(min);
  const [to, setTo] = useState(max);
  const digits = (s: string) => s.replace(/\D/g, "").slice(0, 9);
  function submit(e: FormEvent) {
    e.preventDefault();
    onChange(from, to);
  }
  return (
    <details className={styles.price}>
      <summary aria-pressed={!!(min || max)}>
        {min && max
          ? `${min} à ${max} F`
          : min
            ? `Dès ${min} F`
            : max
              ? `Jusqu’à ${max} F`
              : "Prix"}
      </summary>
      <form onSubmit={submit}>
        <label>
          De (FCFA)
          <input
            inputMode="numeric"
            value={from}
            onChange={(e) => setFrom(digits(e.target.value))}
          />
        </label>
        <label>
          À (FCFA)
          <input
            inputMode="numeric"
            value={to}
            onChange={(e) => setTo(digits(e.target.value))}
          />
        </label>
        <button className="small">Voir</button>
      </form>
    </details>
  );
}
