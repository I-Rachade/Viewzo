"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  CampaignStatus,
  campaignsApi,
  CampaignView,
  formatFcfa,
  NETWORK_LABELS,
  STATUS_LABELS,
  walletApi,
  WalletSummary,
} from "@/lib/api";
import {
  CAMPAIGN_TONES,
  costPer1000,
  creatorsOf,
  isToPay,
  nextStep,
  share,
} from "@/lib/campaigns";
import { count, day } from "@/lib/format";
import { useRequireUser, useSession } from "../_shell/session";
import { Filters } from "../_ui/filters";
import { Menu } from "../_ui/menu";
import { Modal } from "../_ui/modal";
import { PageHead } from "../_ui/page-head";
import { Empty, Kpi } from "../_ui/parts";
import { LoadingCard } from "../loading-card";
import { Toast } from "../toast";

const ORDER: CampaignStatus[] = [
  "PENDING_PAYMENT",
  "ACTIVE",
  "PENDING_REVIEW",
  "PAUSED",
  "DRAFT",
  "REJECTED",
  "COMPLETED",
];

export default function CampaignsPage() {
  const user = useRequireUser();
  const { refreshUnread } = useSession();
  const [data, setData] = useState<{
    campaigns: CampaignView[];
    wallet: WalletSummary;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<CampaignStatus | "ALL">("ALL");
  const [removing, setRemoving] = useState<CampaignView | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(
    () =>
      Promise.all([campaignsApi.list(), walletApi.summary()]).then(
        ([campaigns, wallet]) => setData({ campaigns, wallet }),
        (e) => setError((e as Error).message),
      ),
    [],
  );
  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  if (!data) return error ? <p className="error">{error}</p> : <LoadingCard />;
  const { campaigns, wallet } = data;
  const create = (
    <Link className="button coral small" href="/campaigns/new">
      <span>
        Créer<span className="wide-only"> une campagne</span>
      </span>
    </Link>
  );
  if (!campaigns.length) {
    return (
      <div className="page">
        <PageHead title="Campagnes" />
        <section className="panel">
          <Empty icon="megaphone" title="Ta première campagne en cinq étapes">
            <p>
              Tu dis ce que tu veux montrer, des créateurs le publient, et tu ne
              paies que les vues vérifiées.
            </p>
            <Link className="button coral" href="/campaigns/new">
              Créer une campagne
            </Link>
          </Empty>
        </section>
      </div>
    );
  }

  const running = campaigns.filter((c) => c.status === "ACTIVE");
  const measured = running.length ? running : campaigns;
  const views = measured.reduce((sum, c) => sum + c.verifiedViews, 0);
  const spent = measured.reduce((sum, c) => sum + c.spent, 0);
  const which = running.length
    ? running.length > 1
      ? "campagnes en cours"
      : "campagne en cours"
    : "depuis le début";
  const states = ORDER.filter((s) => campaigns.some((c) => c.status === s));
  // The last one of a state may just have been deleted.
  const current = filter !== "ALL" && states.includes(filter) ? filter : "ALL";
  const shown = campaigns.filter(
    (c) => current === "ALL" || c.status === current,
  );

  return (
    <div className="page">
      <PageHead title="Campagnes">{create}</PageHead>
      <div className="kpis wide-only-grid">
        <Kpi
          dark
          label="Solde"
          value={formatFcfa(wallet.available)}
          hint={<Link href="/portefeuille?recharger=1">Recharger</Link>}
        />
        <Kpi
          label="En séquestre"
          value={formatFcfa(wallet.escrow)}
          hint="réservé aux créateurs"
        />
        <Kpi label="Vues vérifiées" value={count(views)} hint={which} />
        <Kpi
          label="Coût pour 1 000 vues"
          value={views ? formatFcfa(Math.round((spent * 1000) / views)) : "–"}
          hint={which}
        />
      </div>
      <Filters
        label="État des campagnes"
        value={current}
        onChange={setFilter}
        options={[
          { key: "ALL", label: "Toutes", count: campaigns.length },
          ...states.map((s) => ({
            key: s,
            label: STATUS_LABELS[s],
            count: campaigns.filter((c) => c.status === s).length,
          })),
        ]}
      />
      <section className="panel table-panel">
        <table className="lines campaigns">
          <thead>
            <tr>
              <th>Campagne</th>
              <th>État</th>
              <th>Budget</th>
              <th>Budget utilisé</th>
              <th>Créateurs</th>
              <th>
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((c) => (
              <Line key={c.id} c={c} onRemove={() => setRemoving(c)} />
            ))}
          </tbody>
        </table>
      </section>
      {removing && (
        <RemoveDialog
          campaign={removing}
          onClose={() => setRemoving(null)}
          onDone={() => {
            setRemoving(null);
            setToast("Campagne supprimée");
            refreshUnread();
            void load();
          }}
        />
      )}
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
    </div>
  );
}

function detail(c: CampaignView) {
  if (c.status === "REJECTED") return c.statusReason;
  const networks =
    c.platforms.length > 1
      ? `${c.platforms.length} réseaux`
      : c.platforms[0]
        ? NETWORK_LABELS[c.platforms[0].network]
        : "Réseau à choisir";
  const when =
    c.status === "COMPLETED"
      ? `terminée le ${day(c.completedAt ?? c.endsAt)}`
      : new Date(c.startsAt) > new Date()
        ? `dès le ${day(c.startsAt)}`
        : `jusqu’au ${day(c.endsAt)}`;
  return `${networks} · ${when}`;
}

/** One line, and the one thing to do with it. */
function Line({ c, onRemove }: { c: CampaignView; onRemove: () => void }) {
  const toPay = isToPay(c);
  const editable =
    !c.fundedAt && (c.status === "DRAFT" || c.status === "PENDING_PAYMENT");
  const step = nextStep(c);
  const edit = `/campaigns/new?id=${c.id}&etape=${toPay ? 5 : step}`;
  const cost = costPer1000(c);
  const action = toPay
    ? { href: edit, label: "Payer", main: true }
    : c.status === "DRAFT"
      ? { href: edit, label: "Reprendre" }
      : c.status === "REJECTED"
        ? c.copyId
          ? null
          : {
              href: `/campaigns/new?corriger=${c.id}`,
              label: "Corriger et renvoyer",
            }
        : c.status === "COMPLETED"
          ? { href: `/campaigns/new?corriger=${c.id}`, label: "Refaire" }
          : { href: `/campaigns/${c.id}`, label: "Rapport" };
  return (
    <tr>
      <th scope="row">
        <Link
          href={
            c.fundedAt || !editable ? `/campaigns/${c.id}` : edit
          }
        >
          {c.title || "Brouillon sans nom"}
        </Link>
        <span>{detail(c)}</span>
      </th>
      <td className="state">
        <span className={`pill ${CAMPAIGN_TONES[c.status]}`}>
          {STATUS_LABELS[c.status]}
        </span>
      </td>
      <td data-label="Budget">
        <strong>{formatFcfa(c.budget)}</strong>
      </td>
      <td className="used">
        {c.status === "DRAFT" ? (
          <span className="hint">Étape {step} sur 5</span>
        ) : toPay ? (
          <span className="hint">Commence après le paiement</span>
        ) : c.status === "REJECTED" ? (
          <span className="hint">
            {c.copyId
              ? "Déjà corrigée dans une nouvelle campagne"
              : c.fundedAt && "Budget rendu sur ton solde"}
          </span>
        ) : c.status === "PENDING_REVIEW" ? (
          <span className="hint">Payée, l’équipe la vérifie</span>
        ) : (
          <>
            <div className="progress">
              <span style={{ width: share(c.spent, c.budget) }} />
            </div>
            <span className="hint">
              {formatFcfa(c.spent)} · {count(c.verifiedViews)} vues
              {cost ? ` · ${formatFcfa(cost)} les\u00a01\u00a0000` : ""}
            </span>
          </>
        )}
      </td>
      <td data-label="Créateurs">{creatorsOf(c) || "–"}</td>
      <td className="end">
        <div className="line-actions">
          {action && (
            <Link
              className={`button small${"main" in action ? "" : " secondary"}`}
              href={action.href}
            >
              {action.label}
            </Link>
          )}
          {editable && (
            <Menu label={`Autres actions : ${c.title || "brouillon"}`}>
              <button type="button" onClick={onRemove}>
                Supprimer
              </button>
            </Menu>
          )}
        </div>
      </td>
    </tr>
  );
}

function RemoveDialog({
  campaign,
  onClose,
  onDone,
}: {
  campaign: CampaignView;
  onClose: () => void;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal title="Supprimer la campagne ?" onClose={onClose}>
      <p>
        « {campaign.title || "Brouillon sans nom"} » et ses fichiers seront
        effacés. Rien n’a été payé.
      </p>
      {error && <p className="error">{error}</p>}
      <div className="modal-actions">
        <button className="secondary" onClick={onClose}>
          Garder
        </button>
        <button
          className="danger"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await campaignsApi.remove(campaign.id);
              onDone();
            } catch (e) {
              setError((e as Error).message);
              setBusy(false);
            }
          }}
        >
          Supprimer
        </button>
      </div>
    </Modal>
  );
}
