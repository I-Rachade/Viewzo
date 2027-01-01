"use client";

import { useEffect, useState } from "react";
import { BrandAppeals, brandAppealsApi, brandMeasureApi, BrandEarnings, formatFcfa, NETWORK_LABELS } from "@/lib/api";
import { count, day } from "@/lib/format";
import { PageHead } from "../../_ui/page-head";
import { Empty, Kpi } from "../../_ui/parts";
import { LoadingCard } from "../../loading-card";
import { CheckPill, minutesAgo } from "../brand-ui";

// Step 74: the creator sees the earnings of their brand posts move, refreshed every hour.
export default function BrandEarningsPage() {
  const [data, setData] = useState<BrandEarnings | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = () => brandMeasureApi.earnings().then(setData, (e) => setError((e as Error).message));
    void load();
    // Estimates change every hour; a page left open follows them.
    const timer = setInterval(load, 10 * 60_000);
    return () => clearInterval(timer);
  }, []);

  if (!data) return error ? <p className="error">{error}</p> : <LoadingCard />;
  return (
    <div className="page">
      <PageHead
        title="Mes gains comptes marque"
        hint="Chaque publication rapporte sa paie, puis un bonus pour ses vues vérifiées pendant 30 jours."
      />
      <div className="kpis">
        <Kpi dark label="Déjà crédité" value={formatFcfa(data.credited)} hint="dans ton wallet" />
        <Kpi
          label="Encore à gagner, estimé"
          value={formatFcfa(data.estimated)}
          hint={data.refreshedAt ? `mis à jour ${minutesAgo(data.refreshedAt)}` : "calculé chaque heure"}
        />
        <Kpi label="Publications" value={count(data.posts.length)} />
      </div>
      <section className="panel">
        <h2>Mes publications</h2>
        {data.posts.length === 0 ? (
          <Empty icon="megaphone" title="Pas encore de publication">
            <p>Tes gains apparaissent ici dès ta première publication pour une marque.</p>
          </Empty>
        ) : (
          <table className="lines">
            <thead>
              <tr>
                <th>Compte</th>
                <th>Publiée</th>
                <th>Vues</th>
                <th>Gain</th>
                <th>État</th>
              </tr>
            </thead>
            <tbody>
              {data.posts.map((p) => {
                const running = p.status === "PUBLISHED" || p.status === "VERIFIED";
                return (
                  <tr key={p.id}>
                    <th scope="row">
                      @{p.account.handle ?? "–"}
                      <small> · {NETWORK_LABELS[p.account.network]}</small>
                    </th>
                    <td data-label="Publiée">
                      {day(p.publishedAt)}
                      {p.late && <small> · en retard, moitié prix</small>}
                    </td>
                    <td data-label="Vues">{count(p.views)}</td>
                    <td data-label="Gain">
                      {running && p.estimated !== null ? (
                        <>
                          {formatFcfa(p.estimated)} <small>estimé {minutesAgo(p.estimatedAt)}</small>
                        </>
                      ) : (
                        formatFcfa(p.earned)
                      )}
                      {running && p.countsUntil && <small> · vues comptées jusqu’au {day(p.countsUntil)}</small>}
                    </td>
                    <td data-label="État">
                      <span className="pill neutral">{p.statusLabel}</span>{" "}
                      {p.status === "PUBLISHED" && <CheckPill color={p.checkResult} />}
                      {p.statusReason && <small> {p.statusReason}</small>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <Appeals />
    </div>
  );
}

const APPEAL_STATUS = { OPEN: "En attente", UPHELD: "Refus maintenu", OVERTURNED: "Acceptée" } as const;

/** Contract, article 11: contest a refusal within 7 days; another member of the team settles it. */
function Appeals() {
  const [data, setData] = useState<BrandAppeals | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const load = () => brandAppealsApi.mine().then(setData, () => {});
  useEffect(() => {
    void load();
  }, []);
  if (!data || (!data.contestable.length && !data.appeals.length)) return null;

  async function send(entity: BrandAppeals["contestable"][number]["entity"], entityId: string) {
    setBusy(true);
    setProblem(null);
    try {
      await brandAppealsApi.send(entity, entityId, reason.trim());
      setOpen(null);
      setReason("");
      await load();
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel stack">
      <h2>Contester une décision</h2>
      <p className="hint">
        Tu as {data.days} jours pour contester un refus. Une autre personne de l’équipe relit et tranche.
      </p>
      {data.contestable.length > 0 && (
        <ul className="list">
          {data.contestable.map((x) => (
            <li key={x.entityId} className="stack">
              <div>
                <strong>{x.label}</strong>
                {x.reason && <small> · {x.reason}</small>}
                <small> · jusqu’au {day(x.until)}</small>
              </div>
              {open === x.entityId ? (
                <>
                  <label>
                    Pourquoi ce refus est une erreur
                    <textarea rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
                  </label>
                  {problem && (
                    <p className="error" role="alert">
                      {problem}
                    </p>
                  )}
                  <div className="actions">
                    <button type="button" className="secondary small" onClick={() => setOpen(null)}>
                      Annuler
                    </button>
                    <button
                      type="button"
                      className="small"
                      disabled={busy || reason.trim().length < 10}
                      onClick={() => send(x.entity, x.entityId)}
                    >
                      {busy ? "Un instant…" : "Envoyer"}
                    </button>
                  </div>
                </>
              ) : (
                <button type="button" className="secondary small" onClick={() => (setOpen(x.entityId), setReason(""), setProblem(null))}>
                  Contester
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {data.appeals.length > 0 && (
        <>
          <h3>Mes contestations</h3>
          <ul className="list">
            {data.appeals.map((a) => (
              <li key={a.id}>
                <span className={`pill ${a.status === "OVERTURNED" ? "paid" : a.status === "UPHELD" ? "refused" : "neutral"}`}>
                  {APPEAL_STATUS[a.status]}
                </span>{" "}
                {day(a.createdAt)} · {a.reason}
                {a.decisionReason && <small> · réponse : {a.decisionReason}</small>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
