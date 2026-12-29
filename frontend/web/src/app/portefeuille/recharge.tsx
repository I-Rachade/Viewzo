"use client";

import { FormEvent, useState } from "react";
import { walletApi } from "@/lib/api";
import { count } from "@/lib/format";

const QUICK = [25_000, 50_000, 100_000];
const MIN = 500;
const MAX = 10_000_000;

/** Money in, by Mobile Money. [wanted] is what a payment still lacks. */
export function Recharge({ wanted }: { wanted: number }) {
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const value = typed ?? String(wanted >= MIN ? wanted : 50_000);
  const amount = Number(value);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const payment = await walletApi.deposit(amount);
      window.location.assign(
        payment.checkoutUrl ?? `/payments/return?reference=${payment.reference}`,
      );
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <div className="filters" role="group" aria-label="Montants rapides">
        {QUICK.map((q) => (
          <button
            key={q}
            type="button"
            aria-pressed={amount === q}
            onClick={() => setTyped(String(q))}
          >
            {count(q)}
          </button>
        ))}
      </div>
      <label>
        Montant
        <span className="amount-input">
          <input
            id="recharge"
            type="number"
            inputMode="numeric"
            required
            min={MIN}
            max={MAX}
            value={value}
            onChange={(e) => setTyped(e.target.value)}
          />
          FCFA
        </span>
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button disabled={busy || amount < MIN}>
        {busy ? "Un instant…" : "Payer par Mobile Money"}
      </button>
      <p className="hint center">Tu confirmes sur ton téléphone</p>
    </form>
  );
}
