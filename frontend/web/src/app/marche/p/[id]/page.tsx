"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import {
  CONDITION_LABELS,
  formatFcfa,
  MarketOrder,
  MarketProductPage,
  marketApi,
} from "@/lib/api";
import { countryName } from "../../../country-select";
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
} from "../../market-parts";
import { LiveBanner } from "../../live-parts";
import {
  DeliveryDraft,
  DeliveryFields,
  deliveryInput,
  rememberDelivery,
  savedDelivery,
} from "../../delivery-parts";

// One product: photos, options, and "Commander" with a code for WhatsApp,
// or a delivery by Zedeka in Lomé when the shop offers it.
export default function ProductPage() {
  const { id } = useParams<{ id: string }>();
  const [p, setP] = useState<MarketProductPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [off, setOff] = useState(false);
  const [shown, setShown] = useState(0);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);
  const [order, setOrder] = useState<MarketOrder | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [deliver, setDeliver] = useState(false);
  const [draft, setDraft] = useState<DeliveryDraft>({
    name: "",
    phone: "",
    address: "",
    latitude: null,
    longitude: null,
  });

  useEffect(() => {
    let live = true;
    marketApi
      .product(id)
      .then((r) => {
        if (!live) return;
        setP(r);
        setShown(0);
        setChoice({});
        setQty(1);
        setDeliver(r.zedeka);
        setDraft(savedDelivery());
      })
      .catch((e) => {
        if (isOff(e)) setOff(true);
        else setError((e as Error).message);
      });
    return () => {
      live = false;
    };
  }, [id]);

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
          <p>Ce produit a peut-être été vendu ou retiré.</p>
          <Link className="button" href="/marche">
            Retour au Marché
          </Link>
        </div>
      </MarketFrame>
    );
  }
  if (!p) {
    return (
      <MarketFrame>
        <div className="skeleton" />
      </MarketFrame>
    );
  }

  const out = p.stock === 0;
  const missing = p.variants.filter((v) => !choice[v.name]);
  const max = p.stock ?? 99;
  const withDelivery = p.zedeka && deliver;
  const delivery = withDelivery ? deliveryInput(draft) : null;
  const incomplete = typeof delivery === "string" ? delivery : null;

  async function buy() {
    if (!p) return;
    setBusy(true);
    setOrderError(null);
    try {
      const variant = p.variants
        .map((v) => `${v.name} : ${choice[v.name]}`)
        .join(", ");
      // "Acheter" on a live's card: the order counts for that live.
      const fromLive = new URLSearchParams(window.location.search).get("live");
      const drop = withDelivery ? deliveryInput(draft) : undefined;
      if (typeof drop === "string") return;
      if (drop) rememberDelivery(draft);
      setOrder(
        await marketApi.order(p.id, {
          quantity: qty,
          variant: variant || undefined,
          sessionId:
            fromLive ??
            (p.live?.status === "LIVE" ? p.live.sessionId : undefined),
          delivery: drop,
        }),
      );
    } catch (e) {
      setOrderError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <MarketFrame>
      <nav className={styles.small} aria-label="Fil d’Ariane">
        <Link href="/marche">Marché</Link>
        {p.category && (
          <Link href={`/marche?categorie=${p.category.id}`}>
            {p.category.emoji} {p.category.name}
          </Link>
        )}
      </nav>

      <div className={styles.productPage}>
        <div className={styles.gallery}>
          <div className={styles.main}>
            {p.images[shown] ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={p.images[shown]} alt={p.name} />
            ) : (
              "🛍️"
            )}
          </div>
          {p.images.length > 1 && (
            <div className={styles.thumbs}>
              {p.images.map((src, i) => (
                <button
                  key={src}
                  type="button"
                  aria-pressed={i === shown}
                  aria-label={`Photo ${i + 1}`}
                  onClick={() => setShown(i)}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={src} alt="" />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className={styles.buy}>
          {p.live && <LiveBanner live={p.live} shopName={p.shop.name} />}
          <h1>{p.name}</h1>
          <span className={styles.bigPrice}>{formatFcfa(p.price)}</span>
          <div className={styles.facts}>
            {p.condition && (
              <span className="pill neutral">
                {CONDITION_LABELS[p.condition]}
              </span>
            )}
            {out ? (
              <span className="pill refused">Épuisé</span>
            ) : p.stock !== null && p.stock <= 10 ? (
              <span className="pill pending">Plus que {p.stock} en stock</span>
            ) : null}
          </div>

          {p.variants.map((v) => (
            <div key={v.name} className={styles.option}>
              <span>{v.name}</span>
              <div className="chips">
                {v.values.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`chip${choice[v.name] === value ? " selected" : ""}`}
                    aria-pressed={choice[v.name] === value}
                    onClick={() =>
                      setChoice((c) => ({ ...c, [v.name]: value }))
                    }
                  >
                    {value}
                  </button>
                ))}
              </div>
            </div>
          ))}

          {!out && (
            <div className={styles.option}>
              <span>Quantité</span>
              <div className={styles.qty}>
                <button
                  type="button"
                  aria-label="Moins"
                  disabled={qty <= 1}
                  onClick={() => setQty((n) => Math.max(1, n - 1))}
                >
                  −
                </button>
                <output aria-live="polite">{qty}</output>
                <button
                  type="button"
                  aria-label="Plus"
                  disabled={qty >= max}
                  onClick={() => setQty((n) => Math.min(max, n + 1))}
                >
                  +
                </button>
              </div>
            </div>
          )}

          {p.zedeka && !out && (
            <div className={styles.option}>
              <span>Réception</span>
              <div className="chips">
                <button
                  type="button"
                  className={`chip${deliver ? " selected" : ""}`}
                  aria-pressed={deliver}
                  onClick={() => setDeliver(true)}
                >
                  Livré par Zedeka à Lomé
                </button>
                <button
                  type="button"
                  className={`chip${!deliver ? " selected" : ""}`}
                  aria-pressed={!deliver}
                  onClick={() => setDeliver(false)}
                >
                  Voir avec la boutique
                </button>
              </div>
            </div>
          )}
          {withDelivery && !out && (
            <DeliveryFields value={draft} onChange={setDraft} />
          )}

          {orderError && <p className="error">{orderError}</p>}
          <button
            className={styles.whatsapp}
            disabled={busy || out || missing.length > 0 || Boolean(incomplete)}
            onClick={buy}
          >
            {out
              ? "Épuisé"
              : missing.length
                ? `Choisis : ${missing.map((v) => v.name.toLowerCase()).join(", ")}`
                : incomplete
                  ? incomplete
                  : busy
                    ? "Un instant…"
                    : withDelivery
                      ? `Commander avec livraison · ${formatFcfa(p.price * qty)}`
                      : `Commander sur WhatsApp · ${formatFcfa(p.price * qty)}`}
          </button>
          <p className="hint">
            {withDelivery
              ? "La boutique confirme ta commande, puis un livreur Zedeka te l’apporte. Tu paies le produit et la livraison en espèces au livreur ; le prix de la livraison dépend de la distance et s’affiche dans ton suivi dès que la boutique confirme."
              : "Tu reçois un code, puis tu écris directement à la boutique sur WhatsApp. Tu paies et tu reçois ton produit selon ce que vous convenez ensemble."}
          </p>

          <Link className={styles.shopRow} href={`/b/${p.shop.slug}`}>
            <ShopLogo name={p.shop.name} url={p.shop.logoUrl} />
            <div>
              <strong>
                {p.shop.name} {p.shop.verified && <Verified />}
              </strong>
              <p>
                {[p.shop.city, countryName(p.shop.country)]
                  .filter(Boolean)
                  .join(", ")}
              </p>
            </div>
            <span aria-hidden="true">›</span>
          </Link>

          {p.description && <p className={styles.desc}>{p.description}</p>}

          <div className={styles.small}>
            <ShareButton title={p.name} className={styles.linkButton} />
            <ReportButton productId={p.id} />
          </div>
        </div>
      </div>

      {p.more.length > 0 && (
        <section className={styles.section}>
          <div className={styles.sectionHead}>
            <h2>Aussi chez {p.shop.name}</h2>
            <Link href={`/b/${p.shop.slug}`}>Voir la boutique</Link>
          </div>
          <div className={styles.grid}>
            {p.more.map((m) => (
              <ProductCard key={m.id} p={m} />
            ))}
          </div>
        </section>
      )}

      {order && (
        <div
          className={styles.scrim}
          role="dialog"
          aria-modal="true"
          aria-label="Ta commande"
          onClick={(e) => e.target === e.currentTarget && setOrder(null)}
        >
          <div className={styles.sheet}>
            <h2>Ton code de commande</h2>
            <div className={styles.code}>{order.code}</div>
            {order.delivery ? (
              <ol className={styles.steps}>
                <li>{p.shop.name} vérifie ta commande et la confirme.</li>
                <li>
                  Un livreur Zedeka récupère le colis et te l’apporte. Tu le
                  paies en espèces : {formatFcfa(order.total)} plus la
                  livraison.
                </li>
                <li>
                  Suis ta livraison avec ton code et ton numéro. Une question ?
                  Écris à la boutique.
                </li>
              </ol>
            ) : (
              <ol className={styles.steps}>
                <li>
                  Ouvre WhatsApp : le message est déjà écrit avec ton code.
                </li>
                <li>Envoie-le à {p.shop.name}.</li>
                <li>
                  La boutique te confirme le prix total (
                  {formatFcfa(order.total)}), la livraison et le paiement.
                </li>
              </ol>
            )}
            {order.delivery && (
              <Link
                className="button"
                href={`/marche/suivi?code=${encodeURIComponent(order.code)}`}
              >
                Suivre ma livraison
              </Link>
            )}
            <a
              className={`button ${order.delivery ? "secondary" : styles.whatsapp}`}
              href={order.whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              {order.delivery ? "Écrire à la boutique" : "Ouvrir WhatsApp"}
            </a>
            <button className="secondary" onClick={() => setOrder(null)}>
              Fermer
            </button>
          </div>
        </div>
      )}
    </MarketFrame>
  );
}
