"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import {
  MarketCategory,
  MarketInquiry,
  marketApi,
  OwnShop,
  SellerLive,
  SellerProduct,
  sellerMarketApi,
} from "@/lib/api";
import { LoadingCard } from "../loading-card";
import {
  isOff,
  OFF_TEXT,
  ShareButton,
  ShopLogo,
} from "../marche/market-parts";
import { Icon } from "../_shell/icons";
import { useRequireUser } from "../_shell/session";
import { Modal } from "../_ui/modal";
import { PageHead } from "../_ui/page-head";
import { Empty } from "../_ui/parts";
import { Tabs } from "../_ui/tabs";
import { Lives } from "./lives";
import { Orders } from "./orders";
import { ProductForm } from "./product-form";
import { Products } from "./products";
import { ShopSettings } from "./settings";
import styles from "./boutique.module.css";

type Tab = "commandes" | "produits" | "lives" | "reglages";

export default function BoutiquePage() {
  return (
    <Suspense fallback={<LoadingCard />}>
      <Boutique />
    </Suspense>
  );
}

// The seller's side of the Marché: the orders buyers started with a code,
// the products, the lives and the shop itself.
function Boutique() {
  const user = useRequireUser();
  const params = useSearchParams();
  const router = useRouter();
  const [shop, setShop] = useState<OwnShop | null | undefined>(undefined);
  const [orders, setOrders] = useState<MarketInquiry[] | null>(null);
  const [products, setProducts] = useState<SellerProduct[] | null>(null);
  const [categories, setCategories] = useState<MarketCategory[]>([]);
  // null while loading, "off" while the team keeps the lives switched off.
  const [lives, setLives] = useState<SellerLive[] | "off" | null>(null);
  const [off, setOff] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const fail = (e: unknown) => {
      if (isOff(e)) setOff(true);
      else setError((e as Error).message);
    };
    await Promise.all([
      sellerMarketApi.shop().then((r) => setShop(r.shop), fail),
      sellerMarketApi.orders().then(setOrders, fail),
      sellerMarketApi.products().then(setProducts, fail),
      sellerMarketApi.lives().then(setLives, (e) => {
        if (isOff(e)) setLives("off");
        else fail(e);
      }),
      marketApi.categories().then(setCategories, () => {}),
    ]);
  }, []);

  useEffect(() => {
     
    if (user) void reload();
  }, [user, reload]);

  if (!user) return <LoadingCard />;
  if (off || !user.profiles.some((p) => p.type === "ADVERTISER")) {
    return (
      <div className="page">
        <PageHead title="Ma boutique" />
        <Empty
          icon="shop"
          title={off ? OFF_TEXT : "Vendre demande le profil Annonceur"}
        >
          <Link className="button small" href="/dashboard">
            {off ? "Retour à l’accueil" : "Activer le profil"}
          </Link>
        </Empty>
      </div>
    );
  }
  if (shop === undefined) {
    return error ? <p className="note refused">{error}</p> : <LoadingCard />;
  }

  const asked = params.get("tab");
  const allowed: Tab[] = shop
    ? ["commandes", "produits", "lives", "reglages"]
    : ["reglages", "produits"];
  const tab = allowed.find((t) => t === asked) ?? allowed[0];
  const go = (key: Tab) =>
    router.replace(
      key === allowed[0] ? "/boutique" : `/boutique?tab=${key}`,
      { scroll: false },
    );
  const waiting = orders?.filter((o) => o.state === "TO_CONFIRM").length;
  const coming = Array.isArray(lives)
    ? lives.filter((l) =>
        l.sessions.some((s) =>
          ["INVITED", "ACCEPTED", "RUNNING"].includes(s.status),
        ),
      ).length
    : 0;
  const names: Record<Tab, { label: string; count?: number }> = {
    commandes: { label: "Commandes", count: waiting },
    produits: { label: "Produits", count: products?.length },
    lives: { label: "Lives", count: coming },
    reglages: { label: shop ? "Réglages" : "Ma boutique" },
  };

  return (
    <div className="page">
      <header className="page-head">
        <div className={styles.title}>
          {shop && <ShopLogo name={shop.name} url={shop.logoUrl} />}
          <div>
            <h1>{shop ? shop.name : "Ouvre ta boutique"}</h1>
            <p>
              {shop
                ? `viewzo.app/b/${shop.slug}`
                : "Gratuit : une page à ton nom, tes produits sur le Marché, et un lien pour ta bio TikTok ou ton statut WhatsApp."}
            </p>
          </div>
        </div>
        <div className="page-actions">
          {shop && (
            <>
              <ShareButton title={shop.name} path={`/b/${shop.slug}`}>
                Partager le lien
              </ShareButton>
              <Link className="button secondary" href={`/b/${shop.slug}`}>
                Voir ma page
              </Link>
            </>
          )}
          {(shop || tab === "produits") && (
            <button className="coral" onClick={() => setAdding(true)}>
              <Icon name="plus" size={18} />
              Produit
            </button>
          )}
        </div>
      </header>

      {shop?.suspendedAt && (
        <p className="note refused">
          Boutique suspendue par l’équipe : {shop.suspendReason}. Elle
          n’apparaît plus sur le Marché.
        </p>
      )}
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}

      <Tabs
        label="Ma boutique"
        tabs={allowed.map((key) => ({ key, ...names[key] }))}
        value={tab}
        onChange={go}
      />

      {tab === "commandes" && shop && (
        <Orders
          orders={orders}
          products={products ?? []}
          lives={Array.isArray(lives) ? lives : []}
          shopName={shop.name}
          onChange={reload}
        />
      )}
      {tab === "produits" && (
        <Products
          products={products}
          categories={categories}
          open={!!shop}
          onChange={reload}
        />
      )}
      {tab === "lives" && shop && (
        <Lives
          lives={lives}
          products={products ?? []}
          defaultTiktok={shop.tiktok ?? ""}
          onChange={reload}
        />
      )}
      {tab === "reglages" && (
        <ShopSettings
          shop={shop}
          country={user.country}
          onSaved={(saved) => {
            const created = !shop;
            setShop(saved);
            if (created) router.replace("/boutique?tab=produits");
          }}
        />
      )}

      {adding && (
        <Modal title="Nouveau produit" onClose={() => setAdding(false)}>
          <ProductForm
            product={null}
            categories={categories}
            open={!!shop}
            onDone={() => {
              setAdding(false);
              void reload();
              if (tab !== "produits") go("produits");
            }}
          />
        </Modal>
      )}
    </div>
  );
}
