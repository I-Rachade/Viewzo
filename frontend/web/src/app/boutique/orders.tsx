"use client";

import Link from "next/link";
import { useState } from "react";
import {
  formatFcfa,
  MarketInquiry,
  OrderState,
  SellerLive,
  SellerProduct,
  sellerMarketApi,
} from "@/lib/api";
import { count, nearDayTime, plural } from "@/lib/format";
import { DeliveryLine } from "../marche/delivery-parts";
import { liveWhen } from "../marche/live-parts";
import { choices, ShareButton } from "../marche/market-parts";
import { useAsk } from "../_ui/ask";
import { CopyButton } from "../_ui/copy";
import { Filters } from "../_ui/filters";
import { Menu } from "../_ui/menu";
import { Modal } from "../_ui/modal";
import { Empty } from "../_ui/parts";
import { LOW, ProductThumb } from "./products";
import styles from "./boutique.module.css";

const STATES: Record<OrderState, { filter: string; pill: string; tone: string }> = {
  TO_CONFIRM: { filter: "À confirmer", pill: "À confirmer", tone: "pending" },
  DELIVERING: { filter: "En livraison", pill: "En livraison", tone: "" },
  WHATSAPP: {
    filter: "À voir sur WhatsApp",
    pill: "Sans livraison",
    tone: "neutral",
  },
  DELIVERED: { filter: "Livrées", pill: "Livrée", tone: "paid" },
  CANCELLED: { filter: "Annulées", pill: "Annulée", tone: "refused" },
};
const ALL = Object.keys(STATES) as OrderState[];

const total = (o: MarketInquiry) => o.unitPrice * o.quantity;

/** The buyer's chat, when they gave a number for the delivery. */
const chat = (o: MarketInquiry, shop: string) =>
  o.buyerPhone &&
  `https://wa.me/${o.buyerPhone.replace(/\D/g, "")}?text=${encodeURIComponent(
    `Bonjour${o.buyerName ? ` ${o.buyerName}` : ""}, ici ${shop} pour ta commande ${o.code}.`,
  )}`;

export function Orders({
  orders,
  products,
  lives,
  shopName,
  onChange,
}: {
  orders: MarketInquiry[] | null;
  products: SellerProduct[];
  lives: SellerLive[];
  shopName: string;
  onChange: () => Promise<void>;
}) {
  const [chosen, setChosen] = useState<OrderState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { ask, dialog } = useAsk();

  const by = (s: OrderState) => orders?.filter((o) => o.state === s) ?? [];
  // What waits for the seller comes first.
  const state = chosen ?? ALL.find((s) => by(s).length > 0) ?? "TO_CONFIRM";
  const details = orders?.find((o) => o.id === open);

  async function act(o: MarketInquiry, action: () => Promise<unknown>) {
    setBusy(o.id);
    setError(null);
    try {
      await action();
      await onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  async function cancel(o: MarketInquiry) {
    const yes = await ask({
      title: `Annuler la commande ${o.code} ?`,
      text: "Préviens aussi l’acheteur. Tu pourras la rouvrir.",
      action: "Annuler la commande",
      danger: true,
    });
    if (yes !== null) {
      await act(o, () => sellerMarketApi.setOrder(o.id, "CANCELLED"));
    }
  }
  async function stopDelivery(o: MarketInquiry) {
    const yes = await ask({
      title: `Annuler la livraison de ${o.code} ?`,
      text: "Le livreur Zedeka ne vient plus. La commande revient dans « À confirmer ».",
      action: "Annuler la livraison",
      danger: true,
    });
    if (yes !== null) {
      setOpen(null);
      await act(o, () => sellerMarketApi.cancelDelivery(o.id));
    }
  }

  return (
    <div className="split wide-left">
      <div className="col">
        {orders && orders.length > 0 && (
          <Filters
            label="Commandes"
            value={state}
            onChange={setChosen}
            options={ALL.filter(
              (s) => (s !== "DELIVERED" && s !== "CANCELLED") || by(s).length,
            ).map((s) => ({
              key: s,
              label: STATES[s].filter,
              count: by(s).length,
            }))}
          />
        )}
        {error && (
          <p className="note refused" role="alert">
            {error}
          </p>
        )}
        {orders === null && <div className="skeleton" />}
        {orders?.length === 0 && (
          <Empty icon="shop" title="Aucune commande pour l’instant">
            <p>
              Partage le lien de ta boutique dans ta bio TikTok et ton statut
              WhatsApp : chaque acheteur t’écrit avec un code, que tu retrouves
              ici.
            </p>
          </Empty>
        )}
        {!!orders?.length && by(state).length === 0 && (
          <p className="muted">Rien ici pour l’instant.</p>
        )}
        {by(state).map((o) => (
          <article key={o.id} className={`panel ${styles.order}`}>
            <ProductThumb url={o.imageUrl} />
            <div className={styles.orderText}>
              <span>
                <strong>{o.code}</strong>
                <span className={`pill ${STATES[state].tone}`}>
                  {STATES[state].pill}
                </span>
              </span>
              <span>
                {[
                  `${o.quantity} × ${o.name}${choices(o.variant)}`,
                  o.buyerName,
                  o.delivery?.courier && state === "DELIVERING"
                    ? `livreur ${o.delivery.courier}`
                    : o.deliveryAddress,
                  nearDayTime(o.createdAt),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            <strong className={styles.amount}>{formatFcfa(total(o))}</strong>
            <div className={styles.orderActions}>
              {state === "TO_CONFIRM" && (
                <button
                  className="small"
                  disabled={busy === o.id}
                  onClick={() =>
                    act(o, () => sellerMarketApi.sendDelivery(o.id))
                  }
                >
                  {busy === o.id ? "Envoi…" : "Confirmer la livraison"}
                </button>
              )}
              {state === "WHATSAPP" && (
                <button
                  className="small secondary"
                  disabled={busy === o.id}
                  onClick={() =>
                    act(o, () => sellerMarketApi.setOrder(o.id, "DELIVERED"))
                  }
                >
                  Marquer livrée
                </button>
              )}
              {(state === "DELIVERING" || state === "DELIVERED") &&
                o.delivery && (
                  <button
                    className="small secondary"
                    onClick={() => setOpen(o.id)}
                  >
                    Suivre
                  </button>
                )}
              <Menu label={`Autres actions pour ${o.code}`}>
                <CopyButton text={o.code} className="link">
                  Copier le code
                </CopyButton>
                {chat(o, shopName) && (
                  <a
                    href={chat(o, shopName)!}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Écrire à l’acheteur
                  </a>
                )}
                {o.deliveryAddress && (
                  <button type="button" onClick={() => setOpen(o.id)}>
                    Voir la livraison
                  </button>
                )}
                {state === "TO_CONFIRM" && (
                  <button
                    type="button"
                    onClick={() =>
                      act(o, () => sellerMarketApi.setOrder(o.id, "DELIVERED"))
                    }
                  >
                    Je l’ai livrée moi-même
                  </button>
                )}
                {(state === "TO_CONFIRM" || state === "WHATSAPP") && (
                  <button
                    type="button"
                    className="danger-link"
                    onClick={() => cancel(o)}
                  >
                    Annuler la commande
                  </button>
                )}
                {(o.handedOverAt || o.cancelledAt) && (
                  <button
                    type="button"
                    onClick={() =>
                      act(o, () => sellerMarketApi.setOrder(o.id, "OPEN"))
                    }
                  >
                    Rouvrir la commande
                  </button>
                )}
              </Menu>
            </div>
          </article>
        ))}
        {state === "WHATSAPP" && by(state).length > 0 && (
          <p className="hint">
            Ces acheteurs t’écrivent sur WhatsApp avec leur code : cherche le
            code dans tes messages.
          </p>
        )}
      </div>
      <div className="col">
        <LowStock products={products} />
        <NextLive lives={lives} />
      </div>

      {details && (
        <Modal
          title={`Commande ${details.code}`}
          onClose={() => setOpen(null)}
        >
          {details.delivery && (
            <div>
              <DeliveryLine d={details.delivery} forShop />
            </div>
          )}
          <dl className="facts">
            <div>
              <dt>Produit</dt>
              <dd>
                {details.quantity} × {details.name}
                {choices(details.variant)}
              </dd>
            </div>
            <div>
              <dt>Acheteur</dt>
              <dd>
                {details.buyerName}{" "}
                <a href={`tel:${details.buyerPhone}`}>{details.buyerPhone}</a>
              </dd>
            </div>
            <div>
              <dt>Adresse</dt>
              <dd>
                {details.deliveryAddress}{" "}
                {details.deliveryLatitude != null && (
                  <a
                    href={`https://www.google.com/maps?q=${details.deliveryLatitude},${details.deliveryLongitude}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Voir la carte
                  </a>
                )}
              </dd>
            </div>
            {details.delivery && (
              <div>
                <dt>Livraison, payée par l’acheteur</dt>
                <dd>{formatFcfa(details.delivery.fee)}</dd>
              </div>
            )}
            <div>
              <dt>Pour toi</dt>
              <dd>{formatFcfa(total(details))}</dd>
            </div>
          </dl>
          {details.delivery?.reason && (
            <p className="note pending">{details.delivery.reason}</p>
          )}
          {details.delivery &&
            ["PENDING", "ACCEPTED"].includes(details.delivery.status) && (
              <button
                type="button"
                className="secondary danger-link"
                disabled={busy === details.id}
                onClick={() => stopDelivery(details)}
              >
                Annuler la livraison
              </button>
            )}
        </Modal>
      )}
      {dialog}
    </div>
  );
}

function LowStock({ products }: { products: SellerProduct[] }) {
  const low = products
    .filter((p) => p.published && p.stock !== null && p.stock <= LOW)
    .sort((a, b) => a.stock! - b.stock!)
    .slice(0, 5);
  if (!low.length) return null;
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Stock à surveiller</h2>
        <Link className="link" href="/boutique?tab=produits">
          Mes produits
        </Link>
      </div>
      <ul className="list">
        {low.map((p) => (
          <li key={p.id} className="list-row">
            <ProductThumb url={p.images[0]?.url} />
            <div className="list-text">
              <strong>{p.name}</strong>
              <span>
                {p.stock === 0
                  ? "épuisé, encore visible"
                  : `${plural(p.orders, "commande")} au total`}
              </span>
            </div>
            <span className={`pill ${p.stock ? "pending" : "refused"}`}>
              {count(p.stock!)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function NextLive({ lives }: { lives: SellerLive[] }) {
  const next = lives
    .filter((l) => !l.hiddenAt)
    .flatMap((l) =>
      l.sessions
        .filter((s) => s.status === "ACCEPTED" || s.status === "RUNNING")
        .map((s) => ({ l, s, at: s.scheduledAt ?? l.startsAt })),
    )
    .sort((a, b) => a.at.localeCompare(b.at))[0];
  if (!next) return null;
  const { l, s, at } = next;
  return (
    <section className="panel tint">
      <h2>{s.status === "RUNNING" ? "En direct maintenant" : "Prochain live"}</h2>
      <p>
        {l.title}
        {s.status !== "RUNNING" && `, ${liveWhen(at)}`}
        {l.booking?.creator
          ? `, avec ${l.booking.creator} (@${s.tiktokUsername})`
          : `, sur @${s.tiktokUsername}`}
        .{" "}
        {l.productIds.length > 0 &&
          `${plural(l.productIds.length, "produit")} en vente.`}
      </p>
      <div className="actions">
        {l.public ? (
          <ShareButton
            className="small"
            title={l.title}
            path={`/marche/lives/${s.id}`}
          >
            Partager l’annonce
          </ShareButton>
        ) : (
          <Link className="button small" href="/boutique?tab=lives">
            Le montrer sur le Marché
          </Link>
        )}
      </div>
    </section>
  );
}
