"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { MarketShopPage, marketApi } from "@/lib/api";
import { countryName } from "../../country-select";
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
import { LiveBanner } from "../../marche/live-parts";

const SINCE = new Intl.DateTimeFormat("fr-FR", {
  month: "long",
  year: "numeric",
});

// A shop's public page: viewzo.app/b/<link>, the link sellers put in their bio.
export default function ShopPage() {
  const { slug } = useParams<{ slug: string }>();
  const [shop, setShop] = useState<MarketShopPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [off, setOff] = useState(false);

  useEffect(() => {
    marketApi
      .shop(slug)
      .then(setShop)
      .catch((e) => {
        if (isOff(e)) setOff(true);
        else setError((e as Error).message);
      });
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

  return (
    <MarketFrame>
      <div>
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
            {shop.tagline && <p>{shop.tagline}</p>}
          </div>
        </div>
      </div>

      {shop.live && <LiveBanner live={shop.live} shopName={shop.name} />}

      <div className={styles.small}>
        <span>
          📍{" "}
          {[shop.address, shop.city, countryName(shop.country)]
            .filter(Boolean)
            .join(", ")}
        </span>
        <span>Sur Viewzo depuis {SINCE.format(new Date(shop.since))}</span>
        {shop.zedeka && <span>🛵 Livraison Zedeka à Lomé</span>}
        {shop.tiktok && (
          <a
            href={`https://www.tiktok.com/@${shop.tiktok}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            TikTok @{shop.tiktok}
          </a>
        )}
      </div>

      <div className={styles.shopActions}>
        <a
          className={`button ${styles.whatsapp}`}
          href={shop.whatsappUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Écrire sur WhatsApp
        </a>
        <ShareButton title={shop.name} />
      </div>

      {shop.description && <p className={styles.desc}>{shop.description}</p>}

      <section className={styles.section}>
        <div className={styles.sectionHead}>
          <h2>
            {shop.products.length} produit{shop.products.length > 1 ? "s" : ""}
          </h2>
        </div>
        {shop.products.length === 0 ? (
          <div className={styles.empty}>
            <p>Cette boutique n’a encore rien publié.</p>
          </div>
        ) : (
          <div className={`${styles.grid} stagger`}>
            {shop.products.map((p) => (
              <ProductCard key={p.id} p={p} />
            ))}
          </div>
        )}
      </section>

      <div className={styles.small}>
        <ReportButton shopId={shop.id} />
      </div>
    </MarketFrame>
  );
}
