"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  CONDITION_LABELS,
  formatFcfa,
  MarketOrder,
  MarketProductPage,
  marketApi,
} from "@/lib/api";
import { Icon } from "../../../_shell/icons";
import { CopyBox } from "../../../_ui/copy";
import { Modal } from "../../../_ui/modal";
import {
  isOff,
  MarketFrame,
  Picture,
  ProductCard,
  ReportButton,
  ShareButton,
  styles,
  Unavailable,
  Verified,
} from "../../market-parts";
import { LiveBanner, useReminders } from "../../live-parts";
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
  // The buyer tapped "Commander" before choosing: say what is missing.
  const [asked, setAsked] = useState(false);
  const [deliver, setDeliver] = useState(false);
  const options = useRef<HTMLDivElement>(null);
  const reminders = useReminders();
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
        setAsked(false);
        setOrderError(null);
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
  const problem =
    missing.length > 0
      ? `Choisis d’abord : ${missing.map((v) => v.name.toLowerCase()).join(", ")}.`
      : incomplete && `${incomplete}.`;
  const facts = [
    {
      label: "Livraison",
      value:
        p.terms.deliveryInfo ??
        (p.zedeka ? "À Lomé avec Zedeka, payée à la réception" : null),
    },
    { label: "Délai", value: p.terms.deliveryDelay },
    { label: "Échange", value: p.terms.exchangePolicy },
  ].filter((f) => f.value);

  async function buy() {
    if (!p || busy) return;
    setAsked(true);
    if (problem) {
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      options.current?.scrollIntoView({
        block: "center",
        behavior: reduced ? "auto" : "smooth",
      });
      return;
    }
    setBusy(true);
    setOrderError(null);
    try {
      const variant = p.variants
        .map((v) => `${v.name} : ${choice[v.name]}`)
        .join(", ");
      // Coming from a live's page: the order counts for that live.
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

  const orderButton = (short: boolean) => (
    <button className={styles.whatsapp} disabled={busy || out} onClick={buy}>
      {!out && !busy && <Icon name={withDelivery ? "truck" : "chat"} />}
      {out
        ? "Épuisé"
        : busy
          ? "Un instant…"
          : short
            ? "Commander"
            : withDelivery
              ? "Commander avec livraison"
              : "Commander sur WhatsApp"}
    </button>
  );

  return (
    <MarketFrame>
      <div className={styles.productPage}>
        <div className={styles.gallery}>
          <div className={styles.main}>
            <Picture url={p.images[shown]} alt={p.name} />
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
                  <Picture url={src} />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className={styles.buy}>
          <p className={styles.crumbs}>
            {p.category && (
              <>
                <Link href={`/marche?categorie=${p.category.id}`}>
                  {p.category.name}
                </Link>{" "}
                ·{" "}
              </>
            )}
            <Link href={`/b/${p.shop.slug}`}>{p.shop.name}</Link>
            {p.shop.verified && <Verified />}
          </p>
          <h1>{p.name}</h1>
          <strong className={styles.bigPrice}>{formatFcfa(p.price)}</strong>
          {(p.condition || out || (p.stock !== null && p.stock <= 10)) && (
            <div className={styles.pills}>
              {out ? (
                <span className="pill refused">Épuisé</span>
              ) : p.stock !== null && p.stock <= 10 ? (
                <span className="pill pending">Plus que {p.stock}</span>
              ) : null}
              {p.condition && (
                <span className="pill neutral">
                  {CONDITION_LABELS[p.condition]}
                </span>
              )}
            </div>
          )}

          <div className={styles.options} ref={options}>
            {p.variants.map((v) => (
              <div
                key={v.name}
                className={styles.option}
                role="group"
                aria-label={v.name}
                data-missing={(asked && !choice[v.name]) || undefined}
              >
                <strong>{v.name}</strong>
                <div>
                  {v.values.map((value) => (
                    <button
                      key={value}
                      type="button"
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
              <div className={styles.qty} role="group" aria-label="Quantité">
                <strong>Quantité</strong>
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
            )}
            {p.zedeka && !out && (
              <div
                className={styles.option}
                role="group"
                aria-label="Comment le recevoir"
              >
                <strong>Comment le recevoir</strong>
                <div>
                  <button
                    type="button"
                    aria-pressed={deliver}
                    onClick={() => setDeliver(true)}
                  >
                    Livré à Lomé
                  </button>
                  <button
                    type="button"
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
          </div>

          {asked && problem && (
            <p className="note pending" role="alert">
              {problem}
            </p>
          )}
          {orderError && (
            <p className="note refused" role="alert">
              {orderError}
            </p>
          )}
          <div className={styles.order}>
            {orderButton(false)}
            {!out && (
              <p className="hint">
                {qty > 1 && (
                  <>
                    Total : <strong>{formatFcfa(p.price * qty)}</strong>.{" "}
                  </>
                )}
                {withDelivery
                  ? "Tu paies en espèces au livreur. Le prix de la livraison dépend de la distance : il s’affiche dans ton suivi dès que la boutique confirme."
                  : "Tu reçois un code, puis tu écris à la boutique."}
              </p>
            )}
          </div>

          {facts.length > 0 && (
            <dl className={`panel sums ${styles.terms}`}>
              {facts.map((f) => (
                <div key={f.label}>
                  <dt>{f.label}</dt>
                  <dd>{f.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {p.live && (
            <LiveBanner
              live={p.live}
              shopName={p.shop.name}
              reminders={reminders}
            />
          )}
          {p.description && <p className={styles.desc}>{p.description}</p>}
          <div className={styles.small}>
            <ShareButton title={p.name} className="link" />
            <ReportButton productId={p.id} />
          </div>
        </div>
      </div>

      <section className={styles.section}>
        <div className={styles.sectionHead}>
          <h2>Chez {p.shop.name}</h2>
          <Link href={`/b/${p.shop.slug}`}>Voir la boutique</Link>
        </div>
        {p.more.length > 0 && (
          <div className={styles.grid}>
            {p.more.map((m) => (
              <ProductCard key={m.id} p={m} />
            ))}
          </div>
        )}
      </section>

      <div className={styles.buyBar}>
        <strong>{formatFcfa(p.price * qty)}</strong>
        {orderButton(true)}
      </div>

      {order && (
        <Modal title="Ton code de commande" onClose={() => setOrder(null)}>
          <CopyBox text={order.code} />
          {order.delivery ? (
            <ol className={styles.steps}>
              <li>{p.shop.name} vérifie ta commande et la confirme.</li>
              <li>
                Un livreur Zedeka te l’apporte. Tu le paies en espèces :{" "}
                {formatFcfa(order.total)} plus la livraison.
              </li>
              <li>Suis ta livraison avec ton code et ton numéro.</li>
            </ol>
          ) : (
            <ol className={styles.steps}>
              <li>Ouvre WhatsApp : le message est déjà écrit avec ton code.</li>
              <li>Envoie-le à {p.shop.name}.</li>
              <li>
                La boutique te confirme le total ({formatFcfa(order.total)}), la
                livraison et le paiement.
              </li>
            </ol>
          )}
          {order.delivery && (
            <Link
              className="button"
              href={`/marche/suivi?code=${encodeURIComponent(order.code)}`}
            >
              Suivre ma commande
            </Link>
          )}
          <a
            className={`button ${order.delivery ? "secondary" : styles.whatsapp}`}
            href={order.whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Icon name="chat" />
            {order.delivery ? "Écrire à la boutique" : "Ouvrir WhatsApp"}
          </a>
        </Modal>
      )}
    </MarketFrame>
  );
}
