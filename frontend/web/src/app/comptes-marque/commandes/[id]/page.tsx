"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { BrandOrderView, brandOrdersApi, formatFcfa, NETWORK_LABELS } from "@/lib/api";
import { PLANS, MODES, STATUS_LABELS } from "@/lib/brand-orders";
import { day, plural, stop } from "@/lib/format";
import { countryName } from "../../../country-select";
import { LoadingCard } from "../../../loading-card";
import { useRequireUser } from "../../../_shell/session";
import { PageHead } from "../../../_ui/page-head";
import { Empty, Kpi, Row } from "../../../_ui/parts";
import { isUnavailable, UNAVAILABLE } from "../../unavailable";

export default function BrandOrderPage() {
  return (
    <Suspense fallback={<LoadingCard />}>
      <BrandOrder />
    </Suspense>
  );
}

// One order: places, money in escrow, the team's decision and invoices.
function BrandOrder() {
  const user = useRequireUser();
  const { id } = useParams<{ id: string }>();
  const paid = useSearchParams().get("paye") === "1";
  const [order, setOrder] = useState<BrandOrderView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ending, setEnding] = useState<"ask" | "busy" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    brandOrdersApi.get(id).then(setOrder, (e) =>
      setError(isUnavailable(e) ? UNAVAILABLE : (e as Error).message),
    );
  }, [user, id]);

  if (error) {
    return (
      <div className="page">
        <PageHead title="Commande" />
        <section className="panel">
          <Empty icon="at" title={error}>
            <Link className="button secondary" href="/comptes-marque/commandes">
              Mes commandes
            </Link>
          </Empty>
        </section>
      </div>
    );
  }
  if (!order) return <LoadingCard />;

  const held = order.fundedAt ? order.total - order.spent - order.refunded : 0;

  async function end() {
    setEnding("busy");
    setProblem(null);
    try {
      setOrder(await brandOrdersApi.end(order!.id));
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setEnding(null);
    }
  }

  return (
    <div className="page">
      <PageHead
        title={`Commande ${order.code}`}
        hint={`${plural(order.quantity, "compte")} ${NETWORK_LABELS[order.network]} · ${countryName(order.country)} · ${STATUS_LABELS[order.status]}`}
      >
        {["DRAFT", "PENDING_PAYMENT"].includes(order.status) && (
          <Link className="button coral" href={`/comptes-marque/commander?id=${order.id}`}>
            Terminer et payer
          </Link>
        )}
        {order.status === "ACTIVE" && !order.endRequestedAt && ending === null && (
          <button type="button" className="secondary" onClick={() => setEnding("ask")}>
            Terminer la commande
          </button>
        )}
      </PageHead>

      {ending && (
        <div className="note stack">
          <p>
            <strong>Terminer la commande ?</strong> Elle s’arrête dans 7 jours (préavis du contrat). Les publications
            prévues après sont annulées et les comptes te sont remis. Ce qui reste en garantie revient sur ton
            solde 15 jours après la fin, ou quand les dernières publications ont fini de compter leurs vues.
          </p>
          <div className="actions">
            <button type="button" className="secondary" disabled={ending === "busy"} onClick={() => setEnding(null)}>
              Garder la commande
            </button>
            <button type="button" className="coral" disabled={ending === "busy"} onClick={end}>
              {ending === "busy" ? "Un instant…" : "Oui, terminer dans 7 jours"}
            </button>
          </div>
        </div>
      )}
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      {order.status === "ACTIVE" && order.endsAt && (
        <p className="note">
          {order.endRequestedAt ? "Fin demandée : la" : "La"} commande se termine le {day(order.endsAt)}. Ce qui reste
          en garantie te revient 15 jours après, ou quand les dernières publications ont fini de compter leurs vues.
        </p>
      )}
      {order.status === "COMPLETED" && (
        <p className="note">
          Commande terminée.{" "}
          {order.settledAt
            ? `Le reste de la garantie est revenu sur ton solde le ${day(order.settledAt)}.`
            : "Le reste de la garantie revient sur ton solde 15 jours après la fin, ou quand les dernières publications ont fini de compter leurs vues."}
        </p>
      )}

      {paid && order.status === "PENDING_REVIEW" && (
        <p className="note">
          Paiement reçu. L’argent est en garantie ; l’équipe vérifie ta commande, puis les créateurs voient la
          mission.
        </p>
      )}
      {order.status === "REJECTED" && order.statusReason && (
        <p className="note refused">
          <strong>Refusée par l’équipe :</strong> {stop(order.statusReason)}{" "}
          {order.refunded > 0 && `${formatFcfa(order.refunded)} sont revenus sur ton solde.`}
        </p>
      )}

      <div className="kpis">
        <Kpi label="Comptes attribués" value={`${order.places.assigned} sur ${order.places.ordered}`} />
        <Kpi label="Places à pourvoir" value={order.places.remaining} />
        <Kpi label="En garantie" value={formatFcfa(held)} hint="dans ton portefeuille" />
        <Kpi label="Déjà payé aux créateurs" value={formatFcfa(order.spent)} />
      </div>

      <div className="split">
        <section className="panel">
          <h2>Ce que tu as commandé</h2>
          <dl className="check-list">
            <div>
              <dt>Villes</dt>
              <dd>{order.cities.join(", ")}</dd>
            </div>
            <div>
              <dt>Niche</dt>
              <dd>
                {order.niche}
                {order.keywords.length ? ` · ${order.keywords.join(", ")}` : ""}
              </dd>
            </div>
            <div>
              <dt>Langue</dt>
              <dd>{order.language}</dd>
            </div>
            {order.sectorLabel && (
              <div>
                <dt>Secteur</dt>
                <dd>
                  {order.sectorLabel}
                  {order.licenseNumber ? ` · agrément ${order.licenseNumber}` : ""}
                </dd>
              </div>
            )}
            <div>
              <dt>Connexion des comptes</dt>
              <dd>
                {order.loginChoice === "BRAND"
                  ? `Tes e-mails et numéros : ${order.profiles.map((p) => `${p.name} ${p.loginEmail ?? ""} ${p.loginPhone ?? ""}`).join(" · ")}`
                  : order.viewzoEmails.length
                    ? `E-mails créés par Viewzo : ${order.viewzoEmails.join(", ")}`
                    : "E-mails créés par Viewzo, remis à ta marque"}
              </dd>
            </div>
            <div>
              <dt>Prix</dt>
              <dd>
                {formatFcfa(order.total)} hors taxes + {formatFcfa(order.vat)} de TVA = {formatFcfa(order.toPay)}
              </dd>
            </div>
            <div>
              <dt>Formule</dt>
              <dd>
                {PLANS[order.plan].title}, {MODES[order.payMode].title.toLowerCase()},{" "}
                {plural(order.months, "mois", "mois")}
                {order.salesGoal ? ` · objectif ${plural(order.salesGoal, "vente")} par mois` : ""}
              </dd>
            </div>
            <div>
              <dt>Profils</dt>
              <dd>{order.profiles.map((p) => p.name).join(", ")}</dd>
            </div>
            {order.contractAcceptedAt && (
              <div>
                <dt>Contrat</dt>
                <dd>
                  Version {order.contractVersion}, acceptée le {day(order.contractAcceptedAt)}
                </dd>
              </div>
            )}
          </dl>
        </section>
        <section className="panel">
          <h2>Factures</h2>
          {order.invoices.length ? (
            <ul className="list">
              {order.invoices.map((inv) => (
                <Row
                  key={inv.number}
                  icon="file"
                  title={<Link href={`/comptes-marque/facture/${inv.number}`}>{inv.number}</Link>}
                  detail={`${day(inv.issuedAt)} · ${formatFcfa(inv.amount)}`}
                />
              ))}
            </ul>
          ) : (
            <p className="hint">La facture arrive ici dès le paiement.</p>
          )}
        </section>
      </div>
    </div>
  );
}
