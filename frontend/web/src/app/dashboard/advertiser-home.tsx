"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  campaignsApi,
  CampaignView,
  sellerMarketApi,
  SellerLive,
  STATUS_LABELS,
  walletApi,
  WalletSummary,
} from "@/lib/api";
import { CAMPAIGN_TONES, costPer1000, MODELS, share } from "@/lib/campaigns";
import { count, dayTime, formatFcfa, plural } from "@/lib/format";
import { TopUp } from "../campaigns/top-up";
import { CountUp } from "../count-up";
import { LoadingCard } from "../loading-card";
import { Icon } from "../_shell/icons";
import { useSession } from "../_shell/session";
import { PageHead } from "../_ui/page-head";
import { Badge, Kpi } from "../_ui/parts";
import { Toast } from "../toast";
import { FirstName } from "./first-name";
import { TodoPanel, useTodo } from "./todo-panel";

const DAY = 24 * 60 * 60 * 1000;

interface Data {
  campaigns: CampaignView[];
  wallet: WalletSummary;
  // Orders of the last 30 days.
  orders: number;
  live: { live: SellerLive; id: string; at: string } | null;
}

/** The next live that people can already see announced. */
function nextLive(lives: SellerLive[]): Data["live"] {
  const now = new Date().toISOString();
  return (
    lives
      .filter((l) => l.public && !l.hiddenAt)
      .flatMap((live) =>
        live.sessions.map((s) => ({ live, id: s.id, at: s.scheduledAt ?? "" })),
      )
      .filter((s) => s.at > now)
      .sort((a, b) => a.at.localeCompare(b.at))[0] ?? null
  );
}

async function read(): Promise<Data> {
  const [campaigns, wallet, orders, lives] = await Promise.all([
    campaignsApi.list(),
    walletApi.summary(),
    sellerMarketApi.orders(),
    sellerMarketApi.lives(),
  ]);
  const since = Date.now() - 30 * DAY;
  return {
    campaigns,
    wallet,
    orders: orders.filter((o) => new Date(o.createdAt).getTime() > since).length,
    live: nextLive(lives),
  };
}

export function AdvertiserHome() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () => read().then(setData, (e) => setError((e as Error).message)),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return error ? <p className="error">{error}</p> : <LoadingCard />;
  const started = data.campaigns.length || data.orders || data.live;
  return started ? <Home {...data} reload={load} /> : <Start />;
}

function Home({
  campaigns,
  wallet,
  orders,
  live,
  reload,
}: Data & { reload: () => void }) {
  const { user } = useSession();
  const { items } = useTodo();
  const [adding, setAdding] = useState<CampaignView | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const running = campaigns.filter((c) => c.status === "ACTIVE");
  const measured = running.length ? running : campaigns;
  // The one that brings the most, the others are a tap away.
  const main = [...running].sort((a, b) => b.verifiedViews - a.verifiedViews)[0];
  const cost = main && costPer1000(main);

  return (
    <div className="page">
      <PageHead
        title={user?.firstName ? `Bonjour ${user.firstName}` : "Bonjour"}
        hint={
          items.length
            ? `${plural(items.length, "chose")} à faire`
            : "Rien à faire pour l’instant"
        }
      >
        <Link className="button coral small" href="/campaigns/new">
          <Icon name="plus" size={18} />
          Créer une campagne
        </Link>
      </PageHead>
      <FirstName />

      <div className="kpis">
        <Kpi
          dark
          label="Solde"
          value={<CountUp value={wallet.available} format={formatFcfa} />}
          hint={<Link href="/portefeuille?recharger=1">Recharger</Link>}
        />
        <Kpi
          label="En séquestre"
          value={formatFcfa(wallet.escrow)}
          hint="réservé aux créateurs"
        />
        <Kpi
          label="Vues vérifiées"
          value={count(measured.reduce((sum, c) => sum + c.verifiedViews, 0))}
          hint={
            running.length === 0
              ? "depuis le début"
              : running.length > 1
                ? "campagnes en cours"
                : "campagne en cours"
          }
        />
        <Kpi label="Commandes" value={count(orders)} hint="boutique, sur 30 jours" />
      </div>

      <div className="split even">
        <TodoPanel>
          <p>Tes campagnes et tes commandes à traiter s’affichent ici.</p>
        </TodoPanel>
        {main ? (
          <section className="panel">
            <div className="panel-head">
              <h2>{main.title}</h2>
              <span className={`pill ${CAMPAIGN_TONES[main.status]}`}>
                {STATUS_LABELS[main.status]}
              </span>
            </div>
            <div className="figures">
              <p>
                <strong className="big">{count(main.verifiedViews)}</strong>
                <span>vues vérifiées</span>
              </p>
              {cost && (
                <p>
                  <strong className="big">{formatFcfa(cost)}</strong>
                  <span>pour 1 000 vues</span>
                </p>
              )}
            </div>
            <div className="progress">
              <span style={{ width: share(main.spent, main.budget) }} />
            </div>
            <p className="ends hint">
              <span>{formatFcfa(main.spent)} dépensés</span>
              <span>sur {formatFcfa(main.budget)}</span>
            </p>
            <div className="downloads">
              <Link className="button secondary small" href={`/campaigns/${main.id}`}>
                Voir le rapport
              </Link>
              <button className="secondary small" onClick={() => setAdding(main)}>
                Ajouter du budget
              </button>
            </div>
          </section>
        ) : (
          <section className="panel">
            <h2>Aucune campagne en cours</h2>
            <p className="hint">
              Tu ne paies que les vues vérifiées. Le reste du budget te revient.
            </p>
            <Link className="button secondary" href="/campaigns">
              Voir mes campagnes
            </Link>
          </section>
        )}
      </div>

      {live && <LiveCard {...live} onCopied={() => setToast("Lien copié")} />}
      {adding && (
        <TopUp
          campaign={{ ...adding, costPer1000: costPer1000(adding) }}
          onClose={() => setAdding(null)}
          onDone={(message) => {
            setAdding(null);
            setToast(message);
            reload();
          }}
        />
      )}
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
    </div>
  );
}

function LiveCard({
  live,
  id,
  at,
  onCopied,
}: NonNullable<Data["live"]> & { onCopied: () => void }) {
  async function announce() {
    const url = `${window.location.origin}/marche/lives/${id}`;
    try {
      if (navigator.share) await navigator.share({ title: live.title, url });
      else {
        await navigator.clipboard.writeText(url);
        onCopied();
      }
    } catch {
      // Closed by the person.
    }
  }
  const host = live.booking?.creator;
  return (
    <section className="panel wide-row">
      <Badge icon="live" />
      <div className="list-text">
        <strong>
          Live le {dayTime(at)}
          {host && ` avec ${host}`}
        </strong>
        <span>
          {live.title}
          {live.productIds.length > 0 &&
            ` · ${plural(live.productIds.length, "produit")}`}
        </span>
      </div>
      <button className="secondary small" onClick={announce}>
        Partager l’annonce
      </button>
    </section>
  );
}

/** Nothing done yet: three ready campaigns, with their price. */
function Start() {
  const { user } = useSession();
  return (
    <div className="page">
      <PageHead
        title={user?.firstName ? `Bienvenue ${user.firstName}` : "Bienvenue"}
        hint="Choisis un modèle. Tu pourras tout changer."
      >
        <Link className="button secondary small" href="/campaigns/new">
          Partir de zéro
        </Link>
      </PageHead>
      <FirstName />
      <div className="cards models">
        {Object.entries(MODELS).map(([key, m]) => (
          <section key={key} className="panel">
            <Badge icon={m.icon} />
            <h2>{m.title}</h2>
            <p className="hint">{m.text}</p>
            <p className="ends">
              <strong>{formatFcfa(m.budget)}</strong>
              <span className="money">≈ {count(m.views)} vues</span>
            </p>
            <Link
              className="button secondary"
              href={`/campaigns/new?modele=${key}`}
              aria-label={`Choisir le modèle « ${m.title} »`}
            >
              Choisir ce modèle
            </Link>
          </section>
        ))}
      </div>
      <section className="panel wide-row">
        <Badge icon="lock" tone="paid" />
        <div className="list-text">
          <strong>Ton argent est protégé</strong>
          <span>
            Il reste en séquestre et ne part que pour des vues vérifiées. Le
            reste te revient.
          </span>
        </div>
        <Link className="button secondary small" href="/aide">
          Comment ça marche ?
        </Link>
      </section>
    </div>
  );
}
