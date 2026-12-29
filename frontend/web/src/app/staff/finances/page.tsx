"use client";

import { useEffect, useState } from "react";
import {
  BookCheckKey,
  BookLine,
  formatFcfa,
  staffApi,
  StaffFinances,
} from "@/lib/api";
import { downloadCsv } from "@/lib/csv";
import { capital, count, dayTime, nearDayTime, plural } from "@/lib/format";
import { PageHead } from "../../_ui/page-head";
import { Empty, Kpi, Row } from "../../_ui/parts";
import { LoadingCard } from "../../loading-card";
import { monthName, MonthPicker } from "../_sections/month";
import { useMember } from "../_sections/use-staff";

const CHECK_NAMES: Record<BookCheckKey, string> = {
  payins: "Chaque paiement reçu est sur un compte",
  payouts: "Chaque retrait a quitté un compte une seule fois",
  campaigns: "Aucune campagne ne dépasse son budget",
  posts: "Chaque publication est payée au bon montant",
  lives: "Aucun live ne dépasse son budget",
  balances: "Aucun solde n’est négatif",
};

const KINDS: Record<BookLine["kind"], string> = {
  PAYIN: "Entrée",
  PAYOUT: "Sortie",
  COMMISSION: "Commission Viewzo",
};

export default function FinancesPage() {
  const me = useMember();
  if (!me) return <LoadingCard />;
  if (!me.pays) {
    return (
      <div className="page">
        <PageHead title="Finances" />
        <section className="panel">
          <Empty icon="lock" title="Réservé à la finance">
            <p>Seuls les membres « Finance » et les super-admins voient ces chiffres.</p>
          </Empty>
        </section>
      </div>
    );
  }
  return <Finances />;
}

function Finances() {
  const [data, setData] = useState<StaffFinances | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  useEffect(() => {
    staffApi.finances().then(setData, (e) => setError((e as Error).message));
  }, []);
  if (!data) {
    return error ? (
      <p className="note refused" role="alert">
        {error}
      </p>
    ) : (
      <LoadingCard />
    );
  }
  const month = data.months[data.months.length - 1];
  const wrong = data.checks.filter((c) => c.problems);

  return (
    <div className="page">
      <PageHead title="Finances" hint={capital(monthName(month.month))}>
        <button
          type="button"
          className="small secondary"
          onClick={() => setExporting(true)}
        >
          Exporter pour le comptable
        </button>
      </PageHead>
      {exporting && (
        <MonthPicker
          title="Exporter pour le comptable"
          onClose={() => setExporting(false)}
          onPick={exportMonth}
        />
      )}
      {wrong.length > 0 && (
        <p className="note refused" role="alert">
          <b>
            {plural(wrong.length, "contrôle montre", "contrôles montrent")} un
            écart.
          </b>{" "}
          Regarde les références plus bas avant d’envoyer de l’argent.
        </p>
      )}
      <div className="kpis">
        <Kpi
          dark
          label="Entrées"
          value={formatFcfa(month.in)}
          hint={`${plural(month.inCount, "paiement reçu", "paiements reçus")} ce mois-ci`}
        />
        <Kpi
          label="Payé aux personnes"
          value={formatFcfa(month.out)}
          hint={plural(month.outCount, "retrait")}
        />
        <Kpi
          label="En séquestre"
          value={formatFcfa(data.escrow.campaigns + data.escrow.lives)}
          hint={
            data.escrow.lives
              ? `dont ${formatFcfa(data.escrow.lives)} pour les lives`
              : "campagnes et lives"
          }
        />
        <Kpi
          label="Commission Viewzo"
          value={formatFcfa(month.commission)}
          hint="sur les vues et les lives validés ce mois-ci"
        />
      </div>
      <div className="split">
        <div className="col">
          <InAndOut months={data.months} />
          <section className="panel">
            <h2>Sur les comptes</h2>
            <dl className="facts">
              <div>
                <dt>Disponible pour les personnes</dt>
                <dd>{formatFcfa(data.wallets.available)}</dd>
              </div>
              <div>
                <dt>Gains en attente ou gelés</dt>
                <dd>{formatFcfa(data.wallets.held)}</dd>
              </div>
              <div>
                <dt>
                  Retraits demandés
                  {data.requested.count > 0 && ` (${data.requested.count})`}
                </dt>
                <dd>{formatFcfa(data.requested.amount)}</dd>
              </div>
            </dl>
          </section>
        </div>
        <section className="panel">
          <div className="panel-head">
            <h2>Contrôle du jour</h2>
            <span className="muted">{nearDayTime(data.checkedAt)}</span>
          </div>
          <ul className="list">
            {data.checks.map((c) => (
              <Row
                key={c.key}
                icon={c.problems ? "alert" : "check"}
                tone={c.problems ? "refused" : "paid"}
                title={CHECK_NAMES[c.key]}
                detail={
                  c.problems
                    ? `À regarder : ${c.examples.join(", ")}${c.problems > c.examples.length ? "…" : ""}`
                    : undefined
                }
              >
                <span className={`pill ${c.problems ? "refused" : "paid"}`}>
                  {c.problems ? plural(c.problems, "écart") : "Juste"}
                </span>
              </Row>
            ))}
            <Row
              icon="bell"
              title="En cas d’écart"
              detail="Le contrôle repasse chaque nuit. L’équipe est prévenue par e-mail."
            />
          </ul>
        </section>
      </div>
    </div>
  );
}

async function exportMonth(month: string) {
  const lines = await staffApi.bookLines(month);
  downloadCsv(`viewzo-comptes-${month}`, [
    ["Date", "Type", "Référence", "Opérateur", "Nom", "Libellé", "Montant (FCFA)"],
    ...lines.map((l) => [
      dayTime(l.at),
      KINDS[l.kind],
      l.reference,
      l.provider ?? "",
      l.name ?? "",
      l.label ?? "",
      // Money that left is written with a minus.
      l.kind === "PAYOUT" ? -l.amount : l.amount,
    ]),
  ]);
}

const SHORT = new Intl.DateTimeFormat("fr-FR", { month: "short", timeZone: "UTC" });
const shortMonth = (m: string) =>
  capital(SHORT.format(new Date(`${m}-15T00:00:00Z`)));

/** A round top for the scale: 1, 2, 2.5 or 5 times a power of ten. */
function roundTop(n: number) {
  if (n <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(n));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((x) => x >= n)!;
}
const TICK = new Intl.NumberFormat("fr-FR", {
  notation: "compact",
  maximumFractionDigits: 1,
});

/** Money in and money out, six months side by side. */
function InAndOut({ months }: { months: StaffFinances["months"] }) {
  const [on, setOn] = useState<number | null>(null);
  const top = roundTop(Math.max(...months.flatMap((m) => [m.in, m.out])));
  const height = (n: number) => `${top ? (n / top) * 100 : 0}%`;
  const m = on === null ? null : months[on];
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Entrées et sorties</h2>
        <span className="chart-legend">
          <span>
            <i className="in" />
            entrées
          </span>
          <span>
            <i className="out" />
            sorties
          </span>
        </span>
      </div>
      {top ? (
        <>
          <div
            className="bars"
            aria-hidden="true"
            onPointerLeave={() => setOn(null)}
          >
            <div className="bars-scale">
              {[1, 0.5, 0].map((k) => (
                <span key={k}>{TICK.format(top * k)}</span>
              ))}
            </div>
            {months.map((x, i) => (
              <div
                key={x.month}
                className={`bars-month${on === i ? " on" : ""}`}
                onPointerEnter={() => setOn(i)}
              >
                <div>
                  <i className="in" style={{ height: height(x.in) }} />
                  <i className="out" style={{ height: height(x.out) }} />
                </div>
                <span>{shortMonth(x.month)}</span>
              </div>
            ))}
          </div>
          <p className="muted" aria-hidden="true">
            {m
              ? `${capital(monthName(m.month))} : ${formatFcfa(m.in)} entrés, ${formatFcfa(m.out)} sortis`
              : "En FCFA. Passe sur un mois pour lire ses montants."}
          </p>
          <details className="more-options">
            <summary>
              <span>Voir les chiffres</span>
            </summary>
            <table className="lines">
              <thead>
                <tr>
                  <th>Mois</th>
                  <th className="end">Entrées</th>
                  <th className="end">Sorties</th>
                  <th className="end">Commission</th>
                </tr>
              </thead>
              <tbody>
                {[...months].reverse().map((x) => (
                  <tr key={x.month}>
                    <td>{capital(monthName(x.month))}</td>
                    <td className="end" data-label="Entrées">
                      <span>{count(x.in)}</span>
                    </td>
                    <td className="end" data-label="Sorties">
                      <span>{count(x.out)}</span>
                    </td>
                    <td className="end" data-label="Commission">
                      <span>{count(x.commission)}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      ) : (
        <Empty icon="chart" title="Aucun mouvement sur six mois">
          <p>Les recharges et les retraits réussis apparaîtront ici.</p>
        </Empty>
      )}
    </section>
  );
}
