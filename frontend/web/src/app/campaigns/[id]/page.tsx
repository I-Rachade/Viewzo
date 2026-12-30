"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  CampaignReport,
  campaignsApi,
  formatFcfa,
  NETWORK_LABELS,
  reportApi,
  STATUS_LABELS,
} from "@/lib/api";
import { CAMPAIGN_TONES } from "@/lib/campaigns";
import { downloadCsv } from "@/lib/csv";
import { count, day, plural } from "@/lib/format";
import { DisputeBox } from "../../dispute-box";
import { LoadingCard } from "../../loading-card";
import { Toast } from "../../toast";
import { useRequireUser } from "../../_shell/session";
import { PageHead } from "../../_ui/page-head";
import { Empty, Kpi } from "../../_ui/parts";
import { TaskThumb } from "../../_ui/task";
import { SealNote, VerifiedTag } from "../../_ui/verified-seal";
import { ResultPanels } from "../results";
import { ShareReport } from "../share";
import { TopUp } from "../top-up";

/** Validated posts as a spreadsheet the advertiser can keep. */
const exportPosts = (report: CampaignReport) =>
  downloadCsv(`viewzo-${report.code}`, [
    ["Réseau", "Pays", "Compte", "Lien", "Vues vérifiées", "Publié le"],
    ...report.gallery.map((p) => [
      NETWORK_LABELS[p.network],
      p.country,
      p.handle,
      p.postUrl,
      p.views,
      p.submittedAt?.slice(0, 10) ?? null,
    ]),
  ]);

// The advertiser's live report: verified views, cost and the posts behind them.
export default function CampaignReportPage() {
  const { id } = useParams<{ id: string }>();
  const user = useRequireUser();
  const [report, setReport] = useState<CampaignReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [open, setOpen] = useState<"BUDGET" | "SHARE" | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      reportApi
        .campaign(id)
        .then(setReport, (e) => setError((e as Error).message)),
    [id],
  );
  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  if (!report) {
    return error ? <p className="error">{error}</p> : <LoadingCard />;
  }

  async function act(action: () => Promise<unknown>, message: string) {
    setBusy(true);
    try {
      await action();
      await load();
      setToast(message);
    } catch (e) {
      setToast((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const running = report.status === "ACTIVE" || report.status === "PAUSED";
  const left = report.budget - report.spent - report.refunded;
  const { posts } = report;

  return (
    <div className="page">
      <Link className="back" href="/campaigns">
        ← Campagnes
      </Link>
      <PageHead
        title={
          <span className="with-pill">
            {report.title}
            <span className={`pill ${CAMPAIGN_TONES[report.status]}`}>
              {STATUS_LABELS[report.status]}
            </span>
          </span>
        }
      >
        {report.status === "ACTIVE" && (
          <button
            className="secondary small"
            disabled={busy}
            onClick={() =>
              act(() => campaignsApi.pause(id), "Campagne en pause")
            }
          >
            Mettre en pause
          </button>
        )}
        {report.status === "PAUSED" && (
          <button
            className="secondary small"
            disabled={busy}
            onClick={() =>
              act(() => campaignsApi.resume(id), "La campagne a repris")
            }
          >
            Reprendre
          </button>
        )}
        {(running || report.status === "COMPLETED") && (
          <button className="secondary small" onClick={() => setOpen("SHARE")}>
            <span>
              Partager<span className="wide-only"> le rapport</span>
            </span>
          </button>
        )}
        {running && (
          <button className="small" onClick={() => setOpen("BUDGET")}>
            Ajouter du budget
          </button>
        )}
        {report.status === "COMPLETED" && (
          <Link className="button small" href={`/campaigns/new?corriger=${id}`}>
            Refaire
          </Link>
        )}
      </PageHead>

      {report.status === "PENDING_REVIEW" && (
        <p className="note">
          Payée : {formatFcfa(report.budget)} sont en séquestre. L’équipe vérifie
          la campagne, puis les créateurs la voient. Tu reçois une notification.
        </p>
      )}
      {report.status === "PAUSED" && (
        <p className="note">
          Aucun nouveau créateur ne prend de tâche. Les publications déjà
          commencées continuent.
        </p>
      )}
      {report.completedAt && (
        <p className="note paid">
          Terminée le {day(report.completedAt)}.
          {report.refunded > 0 &&
            ` ${formatFcfa(report.refunded)} non utilisés sont revenus sur ton solde.`}
        </p>
      )}

      <div className="kpis">
        <Kpi
          dark
          label="Vues vérifiées"
          value={count(report.verifiedViews)}
          hint={
            report.unbilledViews > 0
              ? `${count(report.unbilledViews)} autres déclarées, non facturées`
              : "par l’équipe Viewzo"
          }
        />
        <Kpi
          label="Dépensé"
          value={formatFcfa(report.spent)}
          hint={`sur ${formatFcfa(report.budget)}`}
        />
        <Kpi
          label="Coût pour 1 000 vues"
          value={report.costPer1000 ? formatFcfa(report.costPer1000) : "–"}
          hint="tu ne paies que le vérifié"
        />
        <Kpi
          label="Publications"
          value={plural(posts.validated, "validée")}
          hint={
            posts.toReview
              ? `${count(posts.toReview)} en vérification`
              : posts.rejected
                ? plural(posts.rejected, "refusée")
                : "aucune en attente"
          }
        />
      </div>
      <SealNote />

      <ResultPanels report={report}>
        {running && (
          <p className="hint part-foot">
            Budget restant : <strong>{formatFcfa(left)}</strong>. Ce qui n’est pas
            utilisé te revient à la fin.
          </p>
        )}
      </ResultPanels>

      <div className="panel-head">
        <h2 className="section">Publications</h2>
        {report.gallery.length > 0 && (
          <span className="hint">
            Meilleures d’abord ·{" "}
            <button className="link" onClick={() => exportPosts(report)}>
              Exporter en CSV
            </button>
          </span>
        )}
      </div>
      {report.gallery.length === 0 ? (
        <section className="panel">
          <Empty icon="photo" title="Pas encore de publication validée">
            <p>Elles arrivent ici dès que l’équipe a vérifié leurs vues.</p>
          </Empty>
        </section>
      ) : (
        <div className="cards posts">
          {report.gallery.map((p) => (
            <article key={p.id} className="panel post-card">
              {p.imageUrl ? (
                <a href={p.imageUrl} target="_blank" rel="noreferrer">
                  {/* Signed links from the API; next/image can't optimize them. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.imageUrl} alt="Capture des vues" loading="lazy" />
                </a>
              ) : (
                <TaskThumb network={p.network} />
              )}
              <div>
                <h3>
                  {NETWORK_LABELS[p.network]}
                  {p.handle && ` · ${p.handle.replace(/^@/, "")}`}
                </h3>
                <strong className="big">{count(p.views)}</strong>
                <VerifiedTag />
                <div className="post-links">
                  {p.postUrl && (
                    <a href={p.postUrl} target="_blank" rel="noreferrer">
                      Voir la publication
                    </a>
                  )}
                  <DisputeBox
                    postId={p.id}
                    dispute={p.dispute}
                    canOpen={
                      !p.dispute ||
                      (p.dispute.status === "RESOLVED" &&
                        p.dispute.side !== "ADVERTISER")
                    }
                    prompt="Qu’est-ce qui ne respecte pas tes consignes ?"
                    onOpened={(message) => {
                      setToast(message);
                      void load();
                    }}
                  />
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {open === "BUDGET" && (
        <TopUp
          campaign={report}
          onClose={() => setOpen(null)}
          onDone={(message) => {
            setOpen(null);
            setToast(message);
            void load();
          }}
        />
      )}
      {open === "SHARE" && (
        <ShareReport
          id={id}
          title={report.title}
          onClose={() => setOpen(null)}
        />
      )}
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
    </div>
  );
}
