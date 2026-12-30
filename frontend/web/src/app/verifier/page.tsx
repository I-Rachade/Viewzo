"use client";

import { useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useState } from "react";
import { receiptApi, ReceiptCheck } from "@/lib/api";
import { day, formatFcfa } from "@/lib/format";
import { PublicHead } from "../_shell/public-head";
import { PageHead } from "../_ui/page-head";
import { VerifiedSeal } from "../_ui/verified-seal";
import { LoadingCard } from "../loading-card";

// Anyone who saw a pay receipt on a status checks it here: the number, and
// the amount read on the image. The answer never shows the amount itself.
export default function CheckReceiptPage() {
  return (
    <>
      <PublicHead always />
      <main className="public-page">
        <Suspense fallback={<LoadingCard />}>
          <Check />
        </Suspense>
      </main>
    </>
  );
}

function Check() {
  const query = useSearchParams();
  const [reference, setReference] = useState(query.get("recu") ?? "");
  const [amount, setAmount] = useState("");
  const [result, setResult] = useState<ReceiptCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setResult(await receiptApi.check(reference, Number(amount) || undefined));
    } catch (err) {
      setResult(null);
      const status = (err as { status?: number }).status;
      setError(
        status === 429
          ? "Trop d’essais. Réessaie dans une minute."
          : (err as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page receipt-check">
      <PageHead
        title="Vérifier un reçu"
        hint="Un reçu de paie Viewzo vu sur un statut est-il vrai ?"
      />
      <section className="panel">
        <form className="stack" onSubmit={submit}>
          <label>
            Numéro du reçu
            <input
              required
              minLength={10}
              maxLength={40}
              placeholder="VZR…"
              autoCapitalize="characters"
              value={reference}
              onChange={(e) => {
                setReference(e.target.value);
                setResult(null);
              }}
            />
          </label>
          <label>
            Montant lu sur l’image (facultatif)
            <span className="amount-input">
              <input
                type="number"
                inputMode="numeric"
                min={1}
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                  setResult(null);
                }}
              />
              FCFA
            </span>
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button disabled={busy}>{busy ? "Un instant…" : "Vérifier"}</button>
        </form>
      </section>
      {result && <Answer result={result} amount={Number(amount) || null} />}
    </div>
  );
}

function Answer({ result, amount }: { result: ReceiptCheck; amount: number | null }) {
  if (!result.valid) {
    return (
      <p className="note refused" role="status">
        Aucun paiement Viewzo ne porte ce numéro. Ce reçu n’est pas vrai, ou le
        numéro est mal recopié.
      </p>
    );
  }
  return (
    <section className="panel seal-note" role="status">
      <VerifiedSeal size={52} label="" />
      <p>
        <strong>Reçu vrai.</strong> Viewzo a payé
        {result.firstName ? ` ${result.firstName}` : " ce créateur"}
        {result.paidAt && ` le ${day(result.paidAt)}`} sur son Mobile Money.
        {result.amountMatches === true &&
          amount &&
          ` Le montant de ${formatFcfa(amount)} est le bon.`}
        {result.amountMatches === false &&
          " Mais le montant écrit n’est pas celui qui a été payé."}
      </p>
    </section>
  );
}
