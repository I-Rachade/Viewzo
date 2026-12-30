"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";
import { PaymentView, walletApi, WalletSummary } from "@/lib/api";
import { count, formatFcfa } from "@/lib/format";
import { operatorLabel, payoutSteps } from "@/lib/wallet";
import { maskNumber } from "../_auth/phone-field";
import { useSession } from "../_shell/session";
import { Badge, Timeline } from "../_ui/parts";

const QUICK = [1000, 2000, 5000, 10_000, 25_000, 50_000];

/** Three steps: how much, a last look, and where it stands. */
export function Withdraw({
  wallet,
  what = "mes gains",
  onSent,
}: {
  wallet: WalletSummary;
  // What is taken out, in the title.
  what?: string;
  onSent: () => void;
}) {
  const { user } = useSession();
  const [step, setStep] = useState<1 | 2>(1);
  const [typed, setTyped] = useState("");
  const [name, setName] = useState(wallet.verifiedName ?? "");
  const [operator, setOperator] = useState("");
  const [sent, setSent] = useState<PaymentView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amount = Number(typed);
  const { available, minWithdrawal: min } = wallet;
  const problem =
    typed === ""
      ? null
      : amount < min
        ? `Le minimum est ${formatFcfa(min)}.`
        : amount > available
          ? `Tu as ${formatFcfa(available)} disponibles.`
          : null;

  if (sent) {
    return (
      <div className="stack">
        <Head step={3} what={what} />
        <strong className="big">{formatFcfa(sent.amount)}</strong>
        <Timeline steps={payoutSteps(sent)} />
        <p className="hint">
          Tu reçois une notification dès que l’argent est parti.
        </p>
        <button
          className="secondary"
          onClick={() => {
            setSent(null);
            setTyped("");
            setStep(1);
          }}
        >
          Faire un autre retrait
        </button>
      </div>
    );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (problem || !amount) return;
    if (step === 1) {
      setStep(2);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setSent(
        await walletApi.withdraw({
          amount,
          beneficiaryName: name.trim(),
          ...(operator ? { operator } : {}),
        }),
      );
      onSent();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const quick = QUICK.filter((q) => q >= min && q < available).slice(0, 3);
  const to = [operatorLabel(operator || null), user?.phone && maskNumber(user.phone)]
    .filter(Boolean)
    .join(" · ");
  return (
    <form className="stack" onSubmit={submit}>
      <Head step={step} what={what} />
      {step === 1 ? (
        <>
          <label>
            Montant
            <span className="amount-input">
              <input
                id="retrait"
                type="number"
                inputMode="numeric"
                required
                min={min}
                max={available}
                placeholder={count(min)}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
              FCFA
            </span>
          </label>
          <div className="filters" role="group" aria-label="Montants rapides">
            {quick.map((q) => (
              <button
                key={q}
                type="button"
                aria-pressed={amount === q}
                onClick={() => setTyped(String(q))}
              >
                {count(q)}
              </button>
            ))}
            {available >= min && (
              <button
                type="button"
                aria-pressed={amount === available}
                onClick={() => setTyped(String(available))}
              >
                Tout
              </button>
            )}
          </div>
          {problem && <p className="error" role="alert">{problem}</p>}
          {wallet.operators.length > 0 && (
            <label>
              Opérateur
              <select
                required
                value={operator}
                onChange={(e) => setOperator(e.target.value)}
              >
                <option value="">Choisir</option>
                {wallet.operators.map((o) => (
                  <option key={o} value={o}>
                    {operatorLabel(o)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!wallet.verifiedName && (
            <label>
              Nom du compte Mobile Money
              <input
                required
                minLength={3}
                maxLength={100}
                placeholder="Comme sur ta pièce d’identité"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          )}
        </>
      ) : null}
      <div>
        <p className="field-name">Vers</p>
        <div className="payee">
          <Badge icon="card" />
          <div>
            <strong>{to}</strong>
            <span>
              {wallet.verifiedName
                ? `Au nom de ${wallet.verifiedName}, comme ta pièce d’identité`
                : name && `Au nom de ${name}`}
            </span>
          </div>
        </div>
      </div>
      {amount >= min && amount <= available && (
        <dl className="sums">
          <div>
            <dt>Tu reçois</dt>
            <dd>{formatFcfa(amount)}</dd>
          </div>
          <div>
            <dt>Frais Viewzo</dt>
            <dd>0 FCFA</dd>
          </div>
          <div>
            <dt>Il te restera</dt>
            <dd>{formatFcfa(available - amount)}</dd>
          </div>
        </dl>
      )}
      {step === 2 && (
        <p className="hint">
          Ton compte Mobile Money doit être au même nom que ta pièce
          d’identité. Ce numéro n’est plus le tien ?{" "}
          <Link href="/profil">Change-le dans ton profil</Link>.
        </p>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <button disabled={busy || !amount || !!problem}>
        {step === 1
          ? "Continuer"
          : busy
            ? "Un instant…"
            : `Retirer ${formatFcfa(amount)}`}
      </button>
      {step === 2 && (
        <button type="button" className="secondary" onClick={() => setStep(1)}>
          Modifier
        </button>
      )}
      <p className="hint center">L’équipe contrôle chaque retrait avant l’envoi.</p>
    </form>
  );
}

function Head({ step, what }: { step: 1 | 2 | 3; what: string }) {
  return (
    <div>
      <div className="panel-head">
        <h2>{step === 3 ? "Retrait demandé" : `Retirer ${what}`}</h2>
        <span className="hint muted">Étape {step} sur 3</span>
      </div>
      <div className="progress" style={{ marginTop: 10 }}>
        <span style={{ width: `${(step / 3) * 100}%` }} />
      </div>
    </div>
  );
}
