"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { brandMeasureApi, BrandReportLine, BrandReportView, formatFcfa, NETWORK_LABELS, SocialNetwork } from "@/lib/api";
import { count, day, stop } from "@/lib/format";
import { PageHead } from "../../../_ui/page-head";
import { Empty, Kpi } from "../../../_ui/parts";
import { LoadingCard } from "../../../loading-card";
import { HealthPill } from "../../brand-ui";

const iso = (d: Date) => d.toISOString().slice(0, 10);

// Step 79: what the brand's accounts brought, their health, and every guarantee with its reason.
export default function BrandReportPage() {
  const { id } = useParams<{ id: string }>();
  const [from, setFrom] = useState(() => iso(new Date(Date.now() - 30 * 86_400_000)));
  const [to, setTo] = useState(() => iso(new Date()));
  const [data, setData] = useState<BrandReportView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () => brandMeasureApi.report(id, from, to).then(setData, (e) => setError((e as Error).message)),
    [id, from, to],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function exportCsv() {
    const blob = await brandMeasureApi.reportCsv(id, from, to);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `viewzo-comptes-marque-${from}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (!data) return error ? <p className="error">{error}</p> : <LoadingCard />;
  const { report, order } = data;
  const t = report.total;
  return (
    <div className="page">
      <PageHead title={`Rapport · ${order.brandName}`} hint={`Du ${day(report.from)} au ${stop(day(new Date(new Date(report.to).getTime() - 86_400_000)))} Seules les vues vérifiées par l’équipe comptent.`}>
        <button className="secondary small" onClick={() => void exportCsv()}>
          Exporter en CSV
        </button>
        <button className="secondary small" onClick={() => window.print()}>
          Imprimer ou PDF
        </button>
      </PageHead>
      <div className="filters wrap" role="group" aria-label="Période">
        <label className="field">
          <span className="field-name">Du</span>
          <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-name">Au</span>
          <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      <div className="kpis">
        <Kpi dark label="Vues vérifiées" value={count(t.views)} hint={`${count(t.posts)} publications`} />
        <Kpi label="Coût pour 1 000 vues" value={t.costPer1000 === null ? "–" : formatFcfa(t.costPer1000)} />
        <Kpi label="Messages WhatsApp" value={count(t.messages)} hint="avec les codes VZ, bientôt" />
        <Kpi label="Dépensé" value={formatFcfa(order.spent)} hint={`sur ${formatFcfa(order.budget)}${order.refunded ? `, ${formatFcfa(order.refunded)} rendus` : ""}`} />
      </div>

      <section className="panel">
        <h2>Comptes et santé</h2>
        <p className="hint">
          Santé sur 100 : vues médianes des 14 derniers jours, retards, alertes de fraude et blocages. Pause après 2 publications de suite sous 50 vues ;
          garantie après 3 sous 100 sans faute du créateur, si l’équipe l’accepte, le compte est remplacé et les crédits rendus.
        </p>
        {data.accounts.length === 0 ? (
          <Empty icon="users" title="Pas encore de compte actif" />
        ) : (
          <table className="lines">
            <thead>
              <tr>
                <th>Compte</th>
                <th>Ville</th>
                <th>État</th>
                <th>Santé</th>
              </tr>
            </thead>
            <tbody>
              {data.accounts.map((a) => (
                <tr key={a.id}>
                  <th scope="row">
                    @{a.handle ?? "en création"} <small>· {NETWORK_LABELS[a.network]}</small>
                  </th>
                  <td data-label="Ville">{a.city ?? "–"}</td>
                  <td data-label="État">
                    <span className="pill neutral">{a.statusLabel}</span>
                    {a.pauseReason && <small> {a.pauseReason}</small>}
                  </td>
                  <td data-label="Santé">
                    <HealthPill score={a.health} />
                    {a.healthHistory.length > 1 && (
                      <small> · {a.healthHistory.map((h) => h.score).join(" → ")}</small>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <Breakdown
        title="Par compte"
        lines={report.byAccount}
        name={(k) => k.replace(/ · ([A-Z_]+)$/, (_, n: string) => ` · ${NETWORK_LABELS[n as SocialNetwork] ?? n}`)}
      />
      <Breakdown title="Par ville" lines={report.byCity} />
      <Breakdown title="Par réseau" lines={report.byNetwork} name={(k) => NETWORK_LABELS[k as SocialNetwork] ?? k} />

      <section className="panel">
        <h2>Garanties</h2>
        {data.guarantees.length === 0 ? (
          <p className="hint">Aucune garantie demandée. Les critères sont publics et chaque décision est motivée.</p>
        ) : (
          <table className="lines">
            <thead>
              <tr>
                <th>Compte</th>
                <th>Motif</th>
                <th>Décision</th>
                <th>Rendu</th>
              </tr>
            </thead>
            <tbody>
              {data.guarantees.map((g) => (
                <tr key={g.id}>
                  <th scope="row">@{g.handle ?? "–"}</th>
                  <td data-label="Motif">
                    {g.reasonLabel} <small>· {day(g.createdAt)}</small>
                  </td>
                  <td data-label="Décision">
                    <span className={`pill ${g.status === "ACCEPTED" ? "paid" : g.status === "REFUSED" ? "refused" : "pending"}`}>{g.statusLabel}</span>
                    {g.decisionReason && <small> {g.decisionReason}</small>}
                  </td>
                  <td data-label="Rendu">{g.refunded ? formatFcfa(g.refunded) : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function Breakdown({ title, lines, name = (k) => k }: { title: string; lines: BrandReportLine[]; name?: (key: string) => string }) {
  if (lines.length === 0) return null;
  return (
    <section className="panel">
      <h2>{title}</h2>
      <table className="lines">
        <thead>
          <tr>
            <th></th>
            <th>Publications</th>
            <th>Vues vérifiées</th>
            <th>Coût</th>
            <th>Pour 1 000 vues</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.key}>
              <th scope="row">{name(l.key)}</th>
              <td data-label="Publications">{count(l.posts)}</td>
              <td data-label="Vues vérifiées">{count(l.views)}</td>
              <td data-label="Coût">{formatFcfa(l.cost)}</td>
              <td data-label="Pour 1 000 vues">{l.costPer1000 === null ? "–" : formatFcfa(l.costPer1000)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
