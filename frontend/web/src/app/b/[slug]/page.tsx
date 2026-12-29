"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { MarketCategory, MarketShopPage, marketApi } from "@/lib/api";
import { Icon } from "../../_shell/icons";
import { Badge } from "../../_ui/parts";
import { Filters } from "../../_ui/filters";
import {
  isOff,
  MarketFrame,
  ProductCard,
  ReportButton,
  ShareButton,
  ShopLogo,
  styles,
  Unavailable,
  Verified,
} from "../../marche/market-parts";
import { LiveBanner, useReminders } from "../../marche/live-parts";
import { ShopPoster } from "../../marche/shop-poster";

const SINCE = new Intl.DateTimeFormat("fr-FR", {
  month: "long",
  year: "numeric",
});

// A shop's public page: viewzo.app/b/<link>, the link sellers put in their bio.
export default function ShopPage() {
  const { slug } = useParams<{ slug: string }>();
  const [shop, setShop] = useState<MarketShopPage | null>(null);
  const [categories, setCategories] = useState<MarketCategory[]>([]);
  const [category, setCategory] = useState("");
  const [poster, setPoster] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [off, setOff] = useState(false);
  const reminders = useReminders();

  useEffect(() => {
    marketApi
      .shop(slug)
      .then(setShop)
      .catch((e) => {
        if (isOff(e)) setOff(true);
        else setError((e as Error).message);
      });
    marketApi.categories().then(setCategories, () => {});
  }, [slug]);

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
          <Link className="button" href="/marche">
            Voir le Marché
          </Link>
        </div>
      </MarketFrame>
    );
  }
  if (!shop) {
    return (
      <MarketFrame>
        <div className="skeleton" />
      </MarketFrame>
    );
  }

  const inCategory = (id: string) =>
    shop.products.filter((p) => p.categoryId === id);
  const own = categories.filter((c) => inCategory(c.id).length > 0);
  const products = category ? inCategory(category) : shop.products;
  const delivery =
    shop.terms.deliveryInfo ??
    (shop.zedeka ? "À Lomé avec Zedeka, payée à la réception" : null);

  return (
    <MarketFrame>
      <div className={`panel ${styles.shopHead}`}>
        <div className={styles.cover}>
          {shop.coverUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={shop.coverUrl} alt="" />
          )}
        </div>
        <div className={styles.shopIntro}>
          <ShopLogo name={shop.name} url={shop.logoUrl} />
          <div>
            <h1>
              {shop.name} {shop.verified && <Verified />}
            </h1>
            <p>
              {[shop.tagline, shop.address ?? shop.city]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <div className={styles.shopActions}>
            <a
              className={`button ${styles.whatsapp}`}
              href={shop.whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="chat" />
              Écrire
            </a>
            <ShareButton title={shop.name} />
            <button
              type="button"
              className="secondary"
              onClick={() => setPoster(true)}
            >
              QR à imprimer
            </button>
          </div>
        </div>
      </div>

      {(shop.terms.hours || delivery || shop.live) && (
        <div className={styles.factCards}>
          {shop.terms.hours && (
            <div className={`panel ${styles.fact}`}>
              <Badge icon="clock" />
              <div>
                <strong>Horaires</strong>
                <small>{shop.terms.hours}</small>
              </div>
            </div>
          )}
          {delivery && (
            <div className={`panel ${styles.fact}`}>
              <Badge icon="truck" />
              <div>
                <strong>Livraison</strong>
                <small>
                  {[delivery, shop.terms.deliveryDelay]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </div>
            </div>
          )}
          {shop.live && (
            <LiveBanner
              live={shop.live}
              shopName={shop.name}
              reminders={reminders}
            />
          )}
        </div>
      )}

      {shop.description && <p className={styles.desc}>{shop.description}</p>}

      <section className={styles.section}>
        <h2 className="sr-only">Produits</h2>
        {own.length > 1 && (
          <Filters
            label="Catégories"
            value={category}
            onChange={setCategory}
            options={[
              { key: "", label: "Tout", count: shop.products.length },
              ...own.map((c) => ({
                key: c.id,
                label: c.name,
                count: inCategory(c.id).length,
              })),
            ]}
          />
        )}
        {shop.products.length === 0 ? (
          <div className={styles.empty}>
            <p>Cette boutique n’a encore rien publié.</p>
          </div>
        ) : (
          <div className={styles.grid}>
            {products.map((p) => (
              <ProductCard key={p.id} p={p} />
            ))}
          </div>
        )}
      </section>

      <div className={styles.small}>
        <span>Sur Viewzo depuis {SINCE.format(new Date(shop.since))}</span>
        {shop.tiktok && (
          <a
            href={`https://www.tiktok.com/@${shop.tiktok}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            TikTok @{shop.tiktok}
          </a>
        )}
        <ReportButton shopId={shop.id} />
      </div>
      {poster && (
        <ShopPoster
          name={shop.name}
          slug={shop.slug}
          onClose={() => setPoster(false)}
        />
      )}
    </MarketFrame>
  );
}
