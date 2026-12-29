"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useEffect, useRef, useState } from "react";
import { formatFcfa, marketApi, TrackedOrder } from "@/lib/api";
import { capital, nearDayTime } from "@/lib/format";
import { Icon } from "../../_shell/icons";
import { Badge, Timeline } from "../../_ui/parts";
import { choices, MarketFrame, styles } from "../market-parts";
import { savedDelivery } from "../delivery-parts";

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
  const given = params.get("code") ?? "";
  const [code, setCode] = useState(given);
  const [phone, setPhone] = useState("");
  const [order, setOrder] = useState<TrackedOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // What the shown order was asked with, to read it again.
  const asked = useRef({ code: "", phone: "" });

  async function find(c: string, p: string) {
    setBusy(true);
    setError(null);
    try {
      const found = await marketApi.track(c.trim(), p.trim());
      asked.current = { code: c.trim(), phone: p.trim() };
      setOrder(found);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Straight from the order: the code is in the link, the number on this phone.
  useEffect(() => {
    const known = savedDelivery().phone;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPhone(known);
    if (given && known) void find(given, known);
  }, [given]);

  const open = order && !order.handedOverAt && !order.cancelledAt;
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(
      () =>
        marketApi.track(asked.current.code, asked.current.phone).then(
          setOrder,
          () => {},
        ),
      60_000,
    );
    return () => clearInterval(timer);
  }, [open]);

  function submit(e: FormEvent) {
    e.preventDefault();
    void find(code, phone);
  }

  if (order) return <Order order={order} onOther={() => setOrder(null)} />;
  return (
    <div className={`panel ${styles.track}`}>
      <h1>Suivre ma commande</h1>
      <p className="muted">
        Ton code est dans le message que tu as envoyé à la boutique.
      </p>
      <form className="stack" onSubmit={submit}>
        <label>
          Code de commande
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="VZ7K2QM"
            autoCapitalize="characters"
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
            autoComplete="tel"
            placeholder="90 00 00 00"
            required
          />
        </label>
        {error && (
          <p className="note refused" role="alert">
            {error}
          </p>
        )}
        <button disabled={busy}>
          {busy ? "Un instant…" : "Voir ma commande"}
        </button>
      </form>
      <p className="hint">
        Le suivi marche pour les commandes livrées par Zedeka. Pour les autres,
        écris à la boutique avec ton code.
      </p>
    </div>
  );
}

type Step = { label: string; hint?: string; state: "done" | "now" | "next" };

function steps(o: TrackedOrder): Step[] {
  const d = o.delivery;
  const stopped = d?.status === "CANCELLED" || d?.status === "RELEASED";
  const running = d && !stopped ? d : null;
  const delivered = running?.deliveredAt ?? o.handedOverAt;
  const at = (when: string | null | undefined) =>
    when ? capital(nearDayTime(when)) : undefined;
  // How far it went: 0 received, 1 confirmed, 2 on its way, 3 delivered.
  const reached = delivered ? 3 : running?.pickedUpAt ? 2 : running ? 1 : 0;
  const state = (i: number): Step["state"] =>
    i < reached || delivered || i === 0
      ? "done"
      : i === reached
        ? "now"
        : "next";
  return [
    { label: "Commande reçue", hint: at(o.createdAt), state: "done" },
    {
      label: "Confirmée par la boutique",
      hint: running
        ? running.pickedUpAt
          ? at(running.createdAt)
          : running.status === "ACCEPTED"
            ? `${running.courier ?? "Le livreur"} va chercher ton colis`
            : "On cherche un livreur"
        : stopped
          ? "La boutique relance une livraison"
          : "La boutique vérifie ta commande",
      state: reached === 0 ? "now" : state(1),
    },
    {
      label: "En route vers toi",
      hint: running?.pickedUpAt
        ? `${running.courier ?? "Le livreur"} a récupéré ton colis`
        : undefined,
      state: state(2),
    },
    {
      label: "Livrée",
      hint: delivered ? at(delivered) : (o.address ?? undefined),
      state: state(3),
    },
  ];
}

function Order({
  order: o,
  onOther,
}: {
  order: TrackedOrder;
  onOther: () => void;
}) {
  const d = o.delivery;
  const running = d && d.status !== "CANCELLED" && d.status !== "RELEASED";
  return (
    <div className={styles.tracked}>
      <div className={styles.intro}>
        <h1>Commande {o.code}</h1>
        <p>
          {o.quantity} × {o.name}
          {choices(o.variant)} · {o.shop.name}
        </p>
      </div>
      <div className="split even">
        <div className="panel">
          {o.cancelledAt ? (
            <p className="note refused">
              Cette commande est annulée. Une question ? Écris à la boutique.
            </p>
          ) : (
            <Timeline steps={steps(o)} />
          )}
        </div>
        <div className="col">
          {running && d.courier && (
            <div className={`panel ${styles.fact}`}>
              <Badge icon="truck" />
              <div>
                <strong>{d.courier}, ton livreur</strong>
                <small>Livraison Zedeka</small>
              </div>
            </div>
          )}
          <dl className="panel sums">
            <div>
              <dt>Articles</dt>
              <dd>{formatFcfa(o.total)}</dd>
            </div>
            <div>
              <dt>Livraison</dt>
              <dd>
                {running ? formatFcfa(d.fee) : "affichée à la confirmation"}
              </dd>
            </div>
            {running && (
              <div>
                <dt>
                  {d.status === "DELIVERED"
                    ? "Payé à la réception"
                    : "À payer à la réception"}
                </dt>
                <dd>{formatFcfa(d.cashToCollect)}</dd>
              </div>
            )}
          </dl>
          <a
            className="button secondary"
            href={`https://wa.me/${o.shop.whatsapp.replace(/\D/g, "")}?text=${encodeURIComponent(`Bonjour, ma commande ${o.code} sur Viewzo Marché.`)}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Icon name="chat" />
            Écrire à la boutique
          </a>
          <div className={styles.small}>
            <Link href={`/b/${o.shop.slug}`}>Voir la boutique</Link>
            <button type="button" className="link" onClick={onOther}>
              Suivre une autre commande
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
