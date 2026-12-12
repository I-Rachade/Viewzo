"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useState } from "react";
import { formatFcfa, marketApi, TrackedOrder } from "@/lib/api";
import { MarketFrame, styles } from "../market-parts";
import { DeliveryLine, savedDelivery } from "../delivery-parts";

// Tracking of a Marché order delivered by Zedeka: the order code and the
// phone number given with it.
export default function TrackPage() {
  return (
    <MarketFrame>
      <Suspense fallback={<div className="skeleton" />}>
        <Track />
      </Suspense>
    </MarketFrame>
  );
}

function Track() {
  const params = useSearchParams();
  const [code, setCode] = useState(params.get("code") ?? "");
  const [phone, setPhone] = useState(() => savedDelivery().phone);
  const [order, setOrder] = useState<TrackedOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setOrder(await marketApi.track(code.trim(), phone.trim()));
    } catch (err) {
      setOrder(null);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const d = order?.delivery;
  return (
    <div className="card stack" style={{ maxWidth: 560, margin: "0 auto" }}>
      <h1>Suivre ma livraison</h1>
      <form className="stack" onSubmit={submit}>
        <label>
          Code de commande
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="VZ7K2QM"
            maxLength={7}
            required
          />
        </label>
        <label>
          Numéro donné à la commande
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            inputMode="tel"
            placeholder="90 00 00 00"
            required
          />
        </label>
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button disabled={busy}>
            {busy ? "Un instant…" : order ? "Actualiser" : "Voir ma commande"}
          </button>
        </div>
      </form>

      {order && (
        <div className="stack">
          <h2>
            {order.quantity} × {order.name}
            {order.variant ? ` (${order.variant})` : ""}
          </h2>
          <p>
            {order.shop.name} · {formatFcfa(order.total)}
            {order.address ? ` · à livrer : ${order.address}` : ""}
          </p>
          {d ? (
            <>
              <div>
                <DeliveryLine d={d} />
              </div>
              <p>
                {d.status === "DELIVERED"
                  ? "Ta commande a été livrée. Merci !"
                  : d.status === "CANCELLED" || d.status === "RELEASED"
                    ? "La boutique va te recontacter pour une nouvelle livraison."
                    : `À payer en espèces au livreur : ${formatFcfa(d.cashToCollect)} (dont ${formatFcfa(d.fee)} de livraison).`}
              </p>
              <p className="hint">Livré par Zedeka.</p>
            </>
          ) : (
            <p>
              <span className="pill neutral">À confirmer par la boutique</span>
            </p>
          )}
          <div className="actions">
            <a
              className="button secondary"
              href={`https://wa.me/${order.shop.whatsapp.replace(/\D/g, "")}?text=${encodeURIComponent(`Bonjour, ma commande ${order.code} sur Viewzo Marché.`)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Écrire à la boutique
            </a>
            <Link className="button secondary" href={`/b/${order.shop.slug}`}>
              Voir la boutique
            </Link>
          </div>
        </div>
      )}
      <p className={styles.small}>
        Ton code s’affiche quand tu commandes, et dans le message à la boutique.
      </p>
    </div>
  );
}
