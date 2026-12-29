"use client";

import Link from "next/link";
import { FormEvent, useEffect, useState } from "react";
import { campaignsApi, walletApi, WalletSummary } from "@/lib/api";
import { MIN_TOP_UP } from "@/lib/campaigns";
import { count, formatFcfa } from "@/lib/format";
import { Modal } from "../_ui/modal";

const QUICK = [10_000, 25_000, 50_000];

/** More money for a campaign that runs, taken from the wallet. */
export function TopUp({
  campaign,
  onClose,
  onDone,
}: {
  campaign: { id: string; title: string; costPer1000: number | null };
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [wallet, setWallet] = useState<WalletSummary | null>(null);
  const [typed, setTyped] = useState("25000");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    walletApi.summary().then(setWallet, (e) => setError((e as Error).message));
  }, []);

  const amount = Number(typed);
  const available = wallet?.available ?? 0;
  const short = !!wallet && amount > available;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await campaignsApi.addBudget(campaign.id, amount);
      onDone(`${formatFcfa(amount)} ajoutés à la campagne`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title="Ajouter du budget" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="hint">
          « {campaign.title} » continue tout de suite, sans nouvelle
          vérification.
        </p>
        <label>
          Montant
          <span className="amount-input">
            <input
              type="number"
              inputMode="numeric"
              required
              min={MIN_TOP_UP}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
            FCFA
          </span>
        </label>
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
        <dl className="sums">
          {campaign.costPer1000 && amount > 0 ? (
            <div>
              <dt>Au prix d’aujourd’hui</dt>
              <dd>
                ≈ {count(Math.round((amount * 1000) / campaign.costPer1000))} vues
              </dd>
            </div>
          ) : null}
          <div>
            <dt>Ton solde</dt>
            <dd>{wallet ? formatFcfa(available) : "…"}</dd>
          </div>
          {wallet && !short && amount > 0 && (
            <div>
              <dt>Il restera</dt>
              <dd>{formatFcfa(available - amount)}</dd>
            </div>
          )}
        </dl>
        {error && (
          <p className="error" role="alert">
            {error}
            {error.includes("vérification") && (
              <>
                . <Link href="/identite">Vérifier mon identité</Link>
              </>
            )}
          </p>
        )}
        {short ? (
          <>
            <p className="note pending">
              Il manque {formatFcfa(amount - available)} sur ton solde.
            </p>
            <Link className="button" href={`/portefeuille?recharger=${amount - available}`}>
              Recharger
            </Link>
          </>
        ) : (
          <button disabled={busy || !wallet || amount < MIN_TOP_UP}>
            {busy
              ? "Un instant…"
              : amount >= MIN_TOP_UP
                ? `Ajouter ${formatFcfa(amount)}`
                : `Minimum ${formatFcfa(MIN_TOP_UP)}`}
          </button>
        )}
      </form>
    </Modal>
  );
}
