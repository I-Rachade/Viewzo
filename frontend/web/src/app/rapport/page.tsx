"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { formatFcfa, NETWORK_LABELS, reportApi, SharedReport } from "@/lib/api";
import { count, day, plural } from "@/lib/format";
import { PublicHead } from "../_shell/public-head";
import { PageHead } from "../_ui/page-head";
import { Empty, Kpi } from "../_ui/parts";
import { ResultPanels } from "../campaigns/results";
import { LoadingCard } from "../loading-card";
import { SealNote } from "../_ui/verified-seal";

// A campaign's results, for whoever got the link from the advertiser.
export default function SharedReportPage() {
  return (
    <>
      <PublicHead always />
      <main className="public-page">
        <Suspense fallback={<LoadingCard />}>
          <Report />
        </Suspense>
      </main>
    </>
  );
}

function Report() {
  const token = useSearchParams().get("lien");
  const [report, setReport] = useState<SharedReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    reportApi
      .shared(token ?? "-")
      .then(setReport, (e) => setError((e as Error).message));
  }, [token]);

  if (!report) {
    return error ? (
      <section className="panel">
        <Empty icon="link" title={error}>
          <p>Demande un nouveau lien à la personne qui te l’a envoyé.</p>
        </Empty>
      </section>
    ) : (
      <LoadingCard />
    );
  }
  const { money } = report;
  return (
    <div className="page">
      <PageHead
        title={report.title}
        hint={
          report.completedAt
            ? `Rapport final, campagne terminée le ${day(report.completedAt)}`
            : `Campagne du ${day(report.startsAt)} au ${day(report.endsAt)}, chiffres d’aujourd’hui`
        }
      >
        <button className="secondary small" onClick={() => window.print()}>
          Imprimer ou enregistrer en PDF
        </button>
      </PageHead>
      <div className="kpis">
        <Kpi
          dark
          label="Vues vérifiées"
          value={count(report.verifiedViews)}
          hint="une par une, par l’équipe Viewzo"
        />
        <Kpi
          label="Publications"
          value={count(report.posts)}
          hint={plural(report.byNetwork.length, "réseau", "réseaux")}
        />
        {money && (
          <>
            <Kpi
              label="Dépensé"
              value={formatFcfa(money.spent)}
              hint={`sur ${formatFcfa(money.budget)}`}
            />
            <Kpi
              label="Coût pour 1 000 vues"
              value={money.costPer1000 ? formatFcfa(money.costPer1000) : "–"}
            />
          </>
        )}
      </div>
      <SealNote />
      <ResultPanels report={report} />
      {report.gallery.length > 0 && (
        <section className="panel">
          <h2>Publications</h2>
          <table className="lines">
            <thead>
              <tr>
                <th>Réseau</th>
                <th>Compte</th>
                <th>Vues vérifiées</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {report.gallery.map((p, i) => (
                <tr key={i}>
                  <th scope="row">{NETWORK_LABELS[p.network]}</th>
                  <td data-label="Compte">{p.handle?.replace(/^@/, "") ?? "–"}</td>
                  <td data-label="Vues vérifiées">{count(p.views)}</td>
                  <td className="end">
                    {p.postUrl && (
                      <a href={p.postUrl} target="_blank" rel="noreferrer">
                        Voir la publication
                      </a>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
