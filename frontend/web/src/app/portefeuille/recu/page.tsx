"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { PAYMENT_STATUS_LABELS, PaymentView, walletApi } from "@/lib/api";
import { dayTime, formatFcfa } from "@/lib/format";
import { showNumber } from "../../_auth/phone-field";
import { useRequireUser } from "../../_shell/session";
import { PageHead } from "../../_ui/page-head";
import { Empty } from "../../_ui/parts";
import { LoadingCard } from "../../loading-card";
import { Logo } from "../../logo";

// The proof of a withdrawal, to print, save or send.
export default function ReceiptPage() {
  const user = useRequireUser();
  const reference = useSearchParams().get("ref");
  const [payment, setPayment] = useState<PaymentView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    walletApi.withdrawals().then(
      (all) => {
        const found = all.find((p) => p.reference === reference);
        if (found) setPayment(found);
        else setError("Ce reçu n’existe pas.");
      },
      (e) => setError((e as Error).message),
    );
  }, [user, reference]);

  if (!payment) {
    return error ? (
      <div className="page">
        <PageHead title="Reçu" />
        <section className="panel">
          <Empty icon="card" title={error}>
            <Link className="button secondary" href="/portefeuille">
              Revenir au portefeuille
            </Link>
          </Empty>
        </section>
      </div>
    ) : (
      <LoadingCard />
    );
  }

  const lines: [string, string | null | undefined][] = [
    ["Référence", payment.reference],
    ["Demandé le", dayTime(payment.createdAt)],
    ["Envoyé le", payment.completedAt && dayTime(payment.completedAt)],
    ["Au nom de", payment.beneficiaryName],
    [payment.operator ?? "Mobile Money", payment.phone && showNumber(payment.phone)],
    ["État", PAYMENT_STATUS_LABELS[payment.status]],
  ];
  return (
    <div className="page receipt-page">
      <PageHead title="Reçu de retrait">
        <Link className="button secondary small" href="/portefeuille">
          Portefeuille
        </Link>
        <button className="small" onClick={() => window.print()}>
          Imprimer ou enregistrer
        </button>
      </PageHead>
      <section className="panel receipt">
        <span className="brand">
          <Logo size={30} />
          Viewzo
        </span>
        <p>Retrait vers Mobile Money</p>
        <strong className="big">{formatFcfa(payment.amount)}</strong>
        <dl className="sums">
          {lines
            .filter(([, value]) => value)
            .map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
        </dl>
      </section>
    </div>
  );
}
