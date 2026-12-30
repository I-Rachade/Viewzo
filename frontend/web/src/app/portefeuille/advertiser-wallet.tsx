"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  PaymentView,
  walletApi,
  WalletSummary,
  WalletTransaction,
} from "@/lib/api";
import { share } from "@/lib/campaigns";
import { day, formatFcfa, stop } from "@/lib/format";
import { payoutSteps } from "@/lib/wallet";
import { Modal } from "../_ui/modal";
import { PageHead } from "../_ui/page-head";
import { Empty, Timeline } from "../_ui/parts";
import { CountUp } from "../count-up";
import { LoadingCard } from "../loading-card";
import { History } from "./history";
import { Recharge } from "./recharge";
import { Withdraw } from "./withdraw";

interface Data {
  wallet: WalletSummary;
  lines: WalletTransaction[];
  payouts: PaymentView[];
}

// The advertiser's money: put some in first, see where it is, take it back.
export function AdvertiserWallet() {
  // ?recharger=…: what a campaign still needs.
  const wanted = Number(useSearchParams().get("recharger")) || 0;
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<"IN" | "OUT" | null>(null);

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
  const running = payouts.filter(
    (p) => p.status === "REQUESTED" || p.status === "PROCESSING",
  );

  function recharge() {
    // On a computer the form stands beside; on a phone it opens over the page.
    const field = document.getElementById("recharge") as HTMLInputElement | null;
    if (field?.offsetParent) field.select();
    else setOpen("IN");
  }

  return (
    <div className="page">
      <PageHead title="Portefeuille" />
      <div className="split even">
        <div className="col">
          <section className="panel dark balance-card">
            <span>Solde disponible</span>
            <strong>
              <CountUp value={wallet.available} format={formatFcfa} />
            </strong>
            <div>
              <button className="coral" onClick={recharge}>
                Recharger
              </button>
              <button className="on-dark" onClick={() => setOpen("OUT")}>
                Retirer
              </button>
            </div>
          </section>
          {wallet.held > 0 && (
            <p className="note">
              {formatFcfa(wallet.held)} arrivent
              {wallet.nextRelease
                ? ` le ${stop(day(wallet.nextRelease.at))}`
                : " bientôt."}
            </p>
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
              { label: "Recharges", keep: (t) => t.type === "DEPOSIT" },
              {
                label: "Campagnes",
                keep: (t) => t.type === "ESCROW" || t.type === "REFUND",
              },
            ]}
            empty="Tes recharges et le budget de tes campagnes s’affichent ici."
          />
        </div>
        <div className="col">
          <section className="panel">
            <div className="panel-head">
              <h2>En séquestre</h2>
              <strong>{formatFcfa(wallet.escrow)}</strong>
            </div>
            <p className="hint">Réservé, pas encore dépensé</p>
            {wallet.escrows.map((e) => (
              <Link key={e.id} className="part" href={`/campaigns/${e.id}`}>
                <strong>{e.title}</strong>
                <span>{formatFcfa(e.left)}</span>
                <div className="progress">
                  <span style={{ width: share(e.left, e.budget) }} />
                </div>
                <small>Le reste te revient après la fin, le {day(e.endsAt)}</small>
              </Link>
            ))}
            {wallet.brandEscrows?.map((e) => (
              <Link key={e.id} className="part" href={`/comptes-marque/commandes/${e.id}`}>
                <strong>
                  Comptes marque {e.brandName} · {e.code}
                </strong>
                <span>{formatFcfa(e.left)}</span>
                <small>En garantie pour les créateurs ; le reste te revient à la fin.</small>
              </Link>
            ))}
            {wallet.escrows.length === 0 && !wallet.brandEscrows?.length && (
              <p className="hint">
                Quand tu paies une campagne, son budget attend ici. Il ne part
                que pour des vues vérifiées.
              </p>
            )}
          </section>
          <section className="panel beside">
            <h2>Recharger</h2>
            <Recharge key={wanted} wanted={wanted} />
          </section>
        </div>
      </div>
      {open === "IN" && (
        <Modal title="Recharger" onClose={() => setOpen(null)}>
          <Recharge wanted={wanted} />
        </Modal>
      )}
      {open === "OUT" && (
        <Modal title="Portefeuille" onClose={() => setOpen(null)}>
          {!wallet.withdrawalsOpen ? (
            <Empty icon="shield" title="Vérifie ton identité pour retirer">
              <p>
                Ta pièce et un selfie, en deux minutes. Ainsi, ton argent ne peut
                aller qu’à toi.
              </p>
              <Link className="button" href="/identite">
                Vérifier mon identité
              </Link>
            </Empty>
          ) : wallet.available < wallet.minWithdrawal && !running.length ? (
            <Empty icon="card" title="Rien à retirer pour l’instant">
              <p>Un retrait commence à {formatFcfa(wallet.minWithdrawal)}.</p>
            </Empty>
          ) : (
            <Withdraw wallet={wallet} what="mon solde" onSent={load} />
          )}
        </Modal>
      )}
    </div>
  );
}
