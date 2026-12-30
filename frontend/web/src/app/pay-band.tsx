"use client";

import { useEffect, useState } from "react";
import { receiptApi } from "@/lib/api";
import { formatFcfa } from "@/lib/format";
import styles from "./page.module.css";

// The wallets people use here, by their names of today (Togo: T-Money is now
// Mixx by Yas, Flooz is Moov Money). Which ones a country gets depends on the
// payment provider there.
const OPERATORS = ["Mixx by Yas", "Moov Money", "MTN MoMo", "Orange Money", "Wave", "Celtiis Cash"];

/** "Payé en Mobile Money": the wallets and three facts, under the hero. */
export function PayBand() {
  // The minimum follows the setting (lower while Comptes marque is open).
  const [min, setMin] = useState<number | null>(null);
  useEffect(() => {
    receiptApi.minimum().then(
      (r) => setMin(r.minWithdrawal),
      () => setMin(null),
    );
  }, []);

  const facts = [
    min ? `Retrait dès ${formatFcfa(min)}` : "Retrait sur ton Mobile Money",
    "Ta paie affichée avant d’accepter",
    "Un reçu à partager sur ton statut",
  ];
  return (
    <section className={styles.payBand} aria-labelledby="paye-mobile-money">
      <div>
        <h2 id="paye-mobile-money">
          Payé en Mobile Money. <em>Sans banque ni dollars.</em>
        </h2>
        <ul className={styles.operators} aria-label="Opérateurs, selon ton pays">
          {OPERATORS.map((o) => (
            <li key={o}>{o}</li>
          ))}
        </ul>
      </div>
      <ul className={styles.payFacts}>
        {facts.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
    </section>
  );
}
