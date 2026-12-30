"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { BrandOrderView, brandOrdersApi, formatFcfa, NETWORK_LABELS } from "@/lib/api";
import { STATUS_LABELS } from "@/lib/brand-orders";
import { day, plural } from "@/lib/format";
import { LoadingCard } from "../../loading-card";
import { useRequireUser } from "../../_shell/session";
import { PageHead } from "../../_ui/page-head";
import { Empty } from "../../_ui/parts";
import { isUnavailable, UNAVAILABLE } from "../unavailable";

// The brand's account orders, newest first.
export default function BrandOrdersPage() {
  const user = useRequireUser();
  const [orders, setOrders] = useState<BrandOrderView[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    brandOrdersApi.list().then(setOrders, (e) =>
      setError(isUnavailable(e) ? UNAVAILABLE : (e as Error).message),
    );
  }, [user]);

  return (
    <div className="page">
      <PageHead
        title="Comptes marque"
        hint="Des créateurs de ta ville ouvrent et tiennent des comptes à ton nom. Tu paies des vues vérifiées."
      >
        {!error && (
          <Link className="button" href="/comptes-marque/commander">
            Commander des comptes
          </Link>
        )}
      </PageHead>
      {error ? (
        <section className="panel">
          <Empty icon="at" title={error} />
        </section>
      ) : !orders ? (
        <LoadingCard />
      ) : !orders.length ? (
        <section className="panel">
          <Empty icon="at" title="Aucune commande pour l’instant">
            <Link className="button" href="/comptes-marque/commander">
              Commander mes premiers comptes
            </Link>
          </Empty>
        </section>
      ) : (
        <section className="panel">
          <ul className="rows">
            {orders.map((o) => (
              <li key={o.id}>
                <Link
                  className="row"
                  href={
                    ["DRAFT", "PENDING_PAYMENT"].includes(o.status)
                      ? `/comptes-marque/commander?id=${o.id}`
                      : `/comptes-marque/commandes/${o.id}`
                  }
                >
                  <span>
                    <strong>
                      {o.code} · {plural(o.quantity, "compte")} {NETWORK_LABELS[o.network]}
                    </strong>
                    <small>
                      {STATUS_LABELS[o.status]} · {o.places.assigned} attribué
                      {o.places.assigned > 1 ? "s" : ""}, {o.places.remaining} à pourvoir · {day(o.createdAt)}
                    </small>
                  </span>
                  <strong>{formatFcfa(o.total)}</strong>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
