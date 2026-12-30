"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  brandMeasureApi,
  EarningSourceLine,
  PaymentView,
  walletApi,
  WalletSummary,
  WalletTransaction,
} from "@/lib/api";
import { capital, day, formatFcfa, stop } from "@/lib/format";
import { payoutSteps } from "@/lib/wallet";
import { Modal } from "../_ui/modal";
import { PageHead } from "../_ui/page-head";
import { Empty, Timeline } from "../_ui/parts";
import { CountUp } from "../count-up";
import { LoadingCard } from "../loading-card";
import { History } from "./history";
import { Withdraw } from "./withdraw";

interface Data {
  wallet: WalletSummary;
  lines: WalletTransaction[];
  payouts: PaymentView[];
}

// The creator's money: what can be taken out, what comes next, and from where.
export function CreatorWallet() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // Earnings by source: only while Comptes marque is open (404 otherwise).
  const [sources, setSources] = useState<EarningSourceLine[] | null>(null);
  useEffect(() => {
    brandMeasureApi.sources().then(setSources, () => setSources(null));
  }, []);

  const load = useCallback(
    () =>
      Promise.all([
        walletApi.summary(),
        walletApi.transactions(),
        walletApi.withdrawals(),
      ]).then(
        ([wallet, lines, payouts]) => setData({ wallet, lines, payouts }),
        (e) => setError((e as Error).message),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  if (!data) return error ? <p className="error">{error}</p> : <LoadingCard />;
  const { wallet, lines, payouts } = data;
  const enough = wallet.available >= wallet.minWithdrawal;
  const running = payouts.filter(
    (p) => p.status === "REQUESTED" || p.status === "PROCESSING",
  );

  function start() {
    // On a computer the form stands beside; on a phone it opens over the page.
    const field = document.getElementById("retrait");
    if (field && field.offsetParent) field.focus();
    else setOpen(true);
  }

  const form = wallet.withdrawalsOpen ? (
    enough || running.length > 0 ? (
      <Withdraw wallet={wallet} onSent={load} />
    ) : (
      <Empty icon="card" title="Bientôt ton premier retrait">
        <p>
          Il faut {formatFcfa(wallet.minWithdrawal)} disponibles.
          {wallet.nextRelease &&
            ` ${formatFcfa(wallet.nextRelease.amount)} arrivent le ${stop(day(wallet.nextRelease.at))}`}
        </p>
        <Link className="button secondary" href="/taches">
          Voir les tâches
        </Link>
      </Empty>
    )
  ) : (
    <Empty icon="shield" title="Vérifie ton identité pour retirer">
      <p>
        Ta pièce et un selfie, en deux minutes. Ainsi, ton argent ne peut aller
        qu’à toi.
      </p>
      <Link className="button" href="/identite">
        Vérifier mon identité
      </Link>
    </Empty>
  );

  return (
    <div className="page">
      <PageHead title="Portefeuille" />
      <div className="split even">
        <div className="col">
          <section className="panel dark balance-card">
            <span>Disponible maintenant</span>
            <strong>
              <CountUp value={wallet.available} format={formatFcfa} />
            </strong>
            <div>
              {wallet.withdrawalsOpen ? (
                <button className="coral" disabled={!enough} onClick={start}>
                  Retirer mes gains
                </button>
              ) : (
                <Link className="button coral" href="/identite">
                  Vérifier mon identité
                </Link>
              )}
              <small>Minimum {formatFcfa(wallet.minWithdrawal)}</small>
            </div>
          </section>

          {wallet.nextRelease && (
            <section className="panel">
              <div className="panel-head">
                <h2>{capital(`le ${day(wallet.nextRelease.at)}`)}</h2>
                <strong className="money">
                  +{formatFcfa(wallet.nextRelease.amount)}
                </strong>
              </div>
              <p className="hint">
                Les gains d’un mois deviennent disponibles le 1er du mois
                suivant.
              </p>
            </section>
          )}
          {wallet.frozen > 0 && (
            <p className="note pending">
              {formatFcfa(wallet.frozen)} bloqués : un litige est en cours. Tu
              reçois la décision de l’équipe ici.
            </p>
          )}

          {sources && (
            <section className="panel">
              <h2>Mes gains par source</h2>
              <table className="lines">
                <tbody>
                  {sources.map((s) => (
                    <tr key={s.source}>
                      <th scope="row">
                        {s.source === "BRAND_ACCOUNT" ? (
                          <Link href="/comptes-marque/gains">{s.label}</Link>
                        ) : (
                          s.label
                        )}
                      </th>
                      <td className="end money">{formatFcfa(s.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {running.map((p) => (
            <section key={p.id} className="panel">
              <div className="panel-head">
                <h2>Retrait en cours</h2>
                <strong>{formatFcfa(p.amount)}</strong>
              </div>
              <Timeline steps={payoutSteps(p)} />
            </section>
          ))}

          <History
            lines={lines}
            filters={[
              { label: "Gains", keep: (t) => t.amount > 0 },
              { label: "Retraits", keep: (t) => t.amount < 0 },
            ]}
            empty="Tes gains arrivent ici dès que l’équipe valide une publication."
          />
        </div>
        <section className="panel beside">{form}</section>
      </div>
      {open && (
        <Modal title="Portefeuille" onClose={() => setOpen(false)}>
          {form}
        </Modal>
      )}
    </div>
  );
}
