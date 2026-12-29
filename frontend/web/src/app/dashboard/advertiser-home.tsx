"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { walletApi, WalletSummary } from "@/lib/api";
import { formatFcfa } from "@/lib/format";
import { useSession } from "../_shell/session";
import { PageHead } from "../_ui/page-head";
import { Kpi } from "../_ui/parts";
import { FirstName } from "./first-name";
import { TodoPanel } from "./todo-panel";

export function AdvertiserHome() {
  const { user } = useSession();
  const [wallet, setWallet] = useState<WalletSummary | null>(null);
  useEffect(() => {
    walletApi.summary().then(setWallet, () => {});
  }, []);
  return (
    <div className="page">
      <PageHead title={user?.firstName ? `Bonjour ${user.firstName}` : "Bonjour"}>
        <Link className="button small" href="/campaigns/new">
          Créer une campagne
        </Link>
      </PageHead>
      <FirstName />
      <div className="split">
        <TodoPanel>
          <p>Tes campagnes et tes commandes à traiter s’affichent ici.</p>
        </TodoPanel>
        <div className="col">
          <Kpi
            dark
            label="Solde"
            value={wallet ? formatFcfa(wallet.available) : "…"}
            hint={wallet && `${formatFcfa(wallet.escrow)} réservés à tes campagnes`}
          />
          <Link className="button secondary" href="/portefeuille">
            Voir mon portefeuille
          </Link>
        </div>
      </div>
    </div>
  );
}
