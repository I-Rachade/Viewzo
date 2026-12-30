"use client";

import { useState } from "react";
import {
  contactOf,
  formatFcfa,
  NETWORK_LABELS,
  StaffBrandOrder,
  staffBrandOrdersApi,
} from "@/lib/api";
import { ACCOUNT_FORMULAS, AGE_LABELS, GENDER_LABELS, MODES, PLANS } from "@/lib/brand-orders";
import { count, day, plural } from "@/lib/format";
import { PageHead } from "../../../_ui/page-head";
import { Row } from "../../../_ui/parts";
import { countryName } from "../../../country-select";
import { LoadingCard } from "../../../loading-card";
import { useAsk } from "../../../_ui/ask";
import { Desk, Facts, Tick } from "../../_sections/parts";
import { useQueue } from "../../_sections/use-queue";
import { useMember } from "../../_sections/use-staff";

const load = () => staffBrandOrdersApi.list("PENDING_REVIEW");

export default function BrandOrdersReviewPage() {
  const me = useMember();
  if (!me) return <LoadingCard />;
  return <Orders canDecide={me.moderates} refresh={me.refresh} />;
}

// Paid orders waiting for the team, as for a campaign, before creators see
// the missions.
function Orders({ canDecide, refresh }: { canDecide: boolean; refresh: () => void }) {
  const queue = useQueue(load, refresh);
  return (
    <div className="page">
      <PageHead
        title="Commandes de comptes à valider"
        hint={queue.items ? `${count(queue.items.length)} en attente` : undefined}
      />
      {queue.error && (
        <p className="note refused" role="alert">
          {queue.error}
        </p>
      )}
      <Desk
        label="Commandes de comptes à valider"
        items={queue.items}
        line={(o) => ({
          id: o.id,
          title: `${o.code} · ${o.niche}`,
          detail: `${plural(o.quantity, "compte")} ${NETWORK_LABELS[o.network]} · ${formatFcfa(o.total)} en garantie`,
        })}
        empty={{
          icon: "at",
          title: "Aucune commande à valider",
          text: "Une commande arrive ici dès que la marque l’a payée.",
        }}
      >
        {(o) => (
          <OrderFile
            order={o}
            busy={queue.busy}
            canDecide={canDecide}
            onApprove={() => queue.act(() => staffBrandOrdersApi.approve(o.id))}
            onReject={(reason) => queue.act(() => staffBrandOrdersApi.reject(o.id, reason))}
          />
        )}
      </Desk>
    </div>
  );
}

/** What the team checks before creators see an order. */
const CHECKS = [
  "Secteur autorisé (liste des secteurs refusés)",
  "La marque existe et le produit est réel",
  "Noms et bios sans promesse trompeuse",
  "Mention partenaire Viewzo présente dans chaque bio",
  "Aucun faux engagement demandé",
];

function OrderFile({
  order: o,
  busy,
  canDecide,
  onApprove,
  onReject,
}: {
  order: StaffBrandOrder;
  busy: boolean;
  canDecide: boolean;
  onApprove: () => void;
  onReject: (reason: string) => void;
}) {
  const [seen, setSeen] = useState<boolean[]>(CHECKS.map(() => false));
  const { ask, dialog } = useAsk();
  const left = seen.filter((x) => !x).length;
  const t = o.targeting;

  async function refuse() {
    const reason = await ask({
      title: "Refuser cette commande ?",
      text: `Les ${formatFcfa(o.total)} en garantie reviennent sur le solde de la marque.`,
      action: "Refuser et rembourser",
      danger: true,
      reason: { label: "Motif, lu par la marque" },
    });
    if (reason) onReject(reason);
  }

  return (
    <section className="panel file">
      {dialog}
      <div className="campaign-file">
        <div>
          <span className="group-title">Profils demandés</span>
          <ul className="list">
            {o.profiles.map((p, i) => (
              <Row key={i} title={p.name} detail={p.bio} />
            ))}
          </ul>
        </div>
        <div className="col">
          <h2>À contrôler</h2>
          <div className="ticks">
            {CHECKS.map((text, i) => (
              <Tick key={text} checked={seen[i]} onChange={(v) => setSeen(seen.map((x, j) => (j === i ? v : x)))}>
                {text}
              </Tick>
            ))}
          </div>
          <Facts
            lines={[
              ["Marque", o.brandName],
              ["Compte client", `${o.brand.name ?? "Sans nom"} · ${contactOf(o.brand)}`],
              ["Type de compte", `${ACCOUNT_FORMULAS[o.formula].title}, ${NETWORK_LABELS[o.network]}`],
              ["Pays", countryName(o.country)],
              ["Villes", o.cities.join(", ")],
              ["Niche", [o.niche, ...o.keywords].join(", ")],
              ["Langue", o.language],
              ["Formule", `${PLANS[o.plan].title}, ${MODES[o.payMode].title.toLowerCase()}`],
              ["Durée", plural(o.months, "mois", "mois")],
              ["Objectif de ventes", o.salesGoal ? `${o.salesGoal} par mois` : null],
              [
                "Créateurs ciblés",
                [
                  t.cities.join(", "),
                  t.languages.join(", "),
                  t.themes.join(", "),
                  t.genders.map((g) => GENDER_LABELS[g]).join(", "),
                  t.ageRanges.map((a) => AGE_LABELS[a]).join(", "),
                ]
                  .filter(Boolean)
                  .join(" · ") || "Tous",
              ],
              ["Contrat", o.contractVersion && `version ${o.contractVersion}, ${day(o.contractAcceptedAt!)}`],
              ["En garantie", formatFcfa(o.total)],
              ["Code", o.code],
            ]}
          />
        </div>
      </div>
      {canDecide ? (
        <>
          <hr />
          <div className="file-actions">
            <button type="button" className="small" disabled={busy || left > 0} onClick={onApprove}>
              Valider et suivant
            </button>
            <button type="button" className="link danger-link" disabled={busy} onClick={refuse}>
              Refuser et rembourser
            </button>
          </div>
          {left > 0 && <p className="muted">Coche les {left} points à contrôler pour valider.</p>}
        </>
      ) : (
        <p className="muted">Lecture seule pour ton rôle.</p>
      )}
    </section>
  );
}
