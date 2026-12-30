"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import {
  PAYMENT_STATUS_LABELS,
  PaymentView,
  walletApi,
  WalletTransaction,
} from "@/lib/api";
import { dayTime, formatFcfa } from "@/lib/format";
import { lineTitle, operatorLabel } from "@/lib/wallet";
import { maskNumber } from "../../_auth/phone-field";
import { useRequireUser } from "../../_shell/session";
import { PageHead } from "../../_ui/page-head";
import { Empty } from "../../_ui/parts";
import { LoadingCard } from "../../loading-card";
import { Logo } from "../../logo";
import { VerifiedSeal } from "../../_ui/verified-seal";
import { StatusShare } from "./status-share";

interface Receipt {
  title: string;
  what: string;
  amount: number;
  lines: [string, string | null | undefined][];
  // A withdrawal that arrived: it can go on a status.
  paid?: PaymentView;
}

const KINDS: Record<PaymentView["kind"], [string, string]> = {
  PAYOUT: ["Reçu de retrait", "Retrait vers Mobile Money"],
  PAYIN: ["Reçu de recharge", "Recharge par Mobile Money"],
};

function ofPayment(p: PaymentView): Receipt {
  const [title, what] = KINDS[p.kind];
  return {
    title,
    what,
    amount: p.amount,
    lines: [
      ["Référence", p.reference],
      ["Demandé le", dayTime(p.createdAt)],
      [
        p.kind === "PAYOUT" ? "Envoyé le" : "Reçu le",
        p.completedAt && dayTime(p.completedAt),
      ],
      ["Au nom de", p.beneficiaryName],
      [operatorLabel(p.operator), p.phone && maskNumber(p.phone)],
      ["État", PAYMENT_STATUS_LABELS[p.status]],
    ],
    paid: p.kind === "PAYOUT" && p.status === "SUCCEEDED" ? p : undefined,
  };
}

const ofLine = (t: WalletTransaction): Receipt => ({
  title: "Reçu",
  what:
    t.type === "REFUND" ? "Budget rendu sur ton solde" : "Budget mis en séquestre",
  amount: Math.abs(t.amount),
  lines: [
    [t.campaign ? "Campagne" : "Pour", lineTitle(t)],
    ["Code", t.campaign?.code],
    ["Date", dayTime(t.createdAt)],
    ["Payé avec", t.type === "ESCROW" ? "Solde Viewzo" : null],
  ],
});

async function find(reference: string | null, line: string | null) {
  if (reference) return ofPayment(await walletApi.payment(reference));
  const found = (await walletApi.transactions()).find((t) => t.id === line);
  if (!found) throw new Error("Ce reçu n’existe pas.");
  return ofLine(found);
}

// The proof of a payment, to print, save or send.
export default function ReceiptPage() {
  const user = useRequireUser();
  const query = useSearchParams();
  const reference = query.get("ref");
  const line = query.get("ligne");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    find(reference, line).then(setReceipt, () =>
      setError("Ce reçu n’existe pas."),
    );
  }, [user, reference, line]);

  if (!receipt) {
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

  return (
    <div className="page receipt-page">
      <PageHead title={receipt.title}>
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
          {receipt.paid && <VerifiedSeal size={48} label="Payé par Viewzo" />}
        </span>
        <p>{receipt.what}</p>
        <strong className="big">{formatFcfa(receipt.amount)}</strong>
        <dl className="sums">
          {receipt.lines
            .filter(([, value]) => value)
            .map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
        </dl>
      </section>
      {receipt.paid && user && (
        <StatusShare payment={receipt.paid} firstName={user.firstName} />
      )}
    </div>
  );
}
