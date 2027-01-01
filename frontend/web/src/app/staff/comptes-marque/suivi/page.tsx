"use client";

import { useCallback, useEffect, useState } from "react";
import { brandMeasureApi, BrandWatch, NETWORK_LABELS } from "@/lib/api";
import { count, dayTime } from "@/lib/format";
import { useAsk } from "../../../_ui/ask";
import { PageHead } from "../../../_ui/page-head";
import { Empty } from "../../../_ui/parts";
import { LoadingCard } from "../../../loading-card";
import { Toast } from "../../../toast";
import { CheckPill, HealthPill } from "../../../comptes-marque/brand-ui";

// Back-office, Comptes marque: posts to verify (red and orange first, after
// the automatic check), paused accounts, guarantees waiting for a decision.
export default function BrandWatchPage() {
  const [data, setData] = useState<BrandWatch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const { ask, dialog } = useAsk();
  // The views the team counted, per post. The AI's reading only fills the box:
  // the team checks it on the network before validating.
  const [counted, setCounted] = useState<Record<string, string>>({});
  const suggested = (p: BrandWatch["posts"][number]) => String(p.check?.reading?.views ?? "");

  const load = useCallback(() => brandMeasureApi.watch().then(setData, (e) => setError((e as Error).message)), []);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(action: () => Promise<unknown>, done: string) {
    try {
      await action();
      setToast(done);
      await load();
    } catch (e) {
      setToast((e as Error).message);
    }
  }

  async function verify(post: BrandWatch["posts"][number], approve: boolean) {
    const typed = counted[post.id] ?? suggested(post);
    const views = typed.trim() === "" ? NaN : Number(typed);
    if (approve && (!Number.isInteger(views) || views < 0)) {
      setToast("Indique les vues que tu as comptées sur la publication");
      return;
    }
    const reason = await ask({
      title: approve ? "Valider la publication" : "Refuser la publication",
      text: approve
        ? `La paie de la publication est créditée au créateur maintenant, le bonus vues au bout de 30 jours, sur les ${count(views)} vues que tu as comptées.`
        : "Rien n’est payé. Le créateur lit ta raison.",
      action: approve ? "Valider" : "Refuser",
      danger: !approve,
      reason: {
        label: approve ? "Ce que tu as vérifié" : "Raison, lue par le créateur",
        ideas: approve
          ? ["Lien, mention et étiquette vérifiés"]
          : ["Mention « Partenaire de… » absente", "Mauvais compte", "Étiquette « contenu de marque » non activée", "Capture déjà utilisée"],
      },
    });
    if (reason === null) return;
    await run(() => brandMeasureApi.verify(post.id, approve ? { approve, views, reason } : { approve, reason }), approve ? "Publication validée" : "Publication refusée");
  }

  async function resume(id: string) {
    const reason = await ask({ title: "Sortir le compte de pause", action: "Reprendre", reason: { label: "Ce que tu as contrôlé", ideas: ["Contenu et compte vérifiés, on reprend"] } });
    if (reason !== null) await run(() => brandMeasureApi.resume(id, reason), "Compte repris");
  }

  async function decide(id: string, accept: boolean) {
    const reason = await ask({
      title: accept ? "Accorder la garantie" : "Refuser la garantie",
      text: accept
        ? "Le compte est remplacé par une nouvelle place offerte aux créateurs, et la marque récupère dans son wallet ce que ces publications lui ont coûté."
        : "Le compte reprend son travail. La marque lit ta raison.",
      action: accept ? "Accorder" : "Refuser",
      danger: !accept,
      reason: { label: "Raison, lue par la marque" },
    });
    if (reason !== null) await run(() => brandMeasureApi.decideGuarantee(id, accept, reason), accept ? "Garantie accordée" : "Garantie refusée");
  }

  if (!data) return error ? <p className="error">{error}</p> : <LoadingCard />;
  return (
    <div className="page">
      {dialog}
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
      <PageHead title="Comptes marque · suivi" hint="Publications à vérifier, comptes en pause et garanties à décider." />

      <section className="panel">
        <h2>Garanties à décider ({data.guarantees.length})</h2>
        {data.guarantees.length === 0 ? (
          <p className="hint">Aucune garantie en attente.</p>
        ) : (
          <table className="lines">
            <tbody>
              {data.guarantees.map((g) => (
                <tr key={g.id}>
                  <th scope="row">
                    @{g.account.handle ?? "–"} <small>· {NETWORK_LABELS[g.account.network]} · {g.account.city}</small>
                  </th>
                  <td data-label="Motif">
                    {g.reasonLabel} <small>· {g.postIds.length} publications · {dayTime(g.createdAt)}</small>
                  </td>
                  <td className="end">
                    <button className="small" onClick={() => void decide(g.id, true)}>
                      Accorder
                    </button>{" "}
                    <button className="small secondary" onClick={() => void decide(g.id, false)}>
                      Refuser
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="panel">
        <h2>Publications à vérifier ({data.posts.length})</h2>
        {data.posts.length === 0 ? (
          <Empty icon="check" title="Tout est vérifié" />
        ) : (
          <table className="lines">
            <tbody>
              {data.posts.map((p) => (
                <tr key={p.id}>
                  <th scope="row">
                    @{p.account.handle ?? "–"} <small>· {NETWORK_LABELS[p.account.network]} · {p.account.city}</small>
                    <br />
                    <small>
                      {p.publishedAt && dayTime(p.publishedAt)}
                      {(p.lateMinutes ?? 0) > 0 && ` · ${p.lateMinutes} min de retard`} · {count(p.views)} vues
                      {p.check?.risk ? ` · fraude ${p.check.risk}/100` : ""}
                    </small>
                  </th>
                  <td data-label="Contrôle">
                    <CheckPill color={p.checkResult} />
                    {p.check?.checks
                      ?.filter((c) => c.status === "FAIL" || c.status === "WARN")
                      .map((c) => (
                        <small key={c.code} style={{ display: "block" }}>
                          {c.message}
                        </small>
                      ))}
                  </td>
                  <td data-label="Vues comptées">
                    <input
                      type="number"
                      min={0}
                      inputMode="numeric"
                      aria-label={`Vues comptées pour @${p.account.handle ?? ""}`}
                      placeholder="Vues comptées"
                      value={counted[p.id] ?? suggested(p)}
                      onChange={(e) => setCounted((c) => ({ ...c, [p.id]: e.target.value }))}
                      style={{ width: "8rem" }}
                    />
                    {p.check?.reading?.views != null && <small style={{ display: "block" }}>Lu par l’IA : {count(p.check.reading.views)}, à vérifier</small>}
                  </td>
                  <td className="end">
                    {p.url && (
                      <a href={p.url} target="_blank" rel="noreferrer">
                        Voir
                      </a>
                    )}{" "}
                    <button className="small secondary" onClick={() => void run(() => brandMeasureApi.recheck(p.id), "Contrôle relancé")}>
                      Relancer le contrôle
                    </button>{" "}
                    <button className="small" onClick={() => void verify(p, true)}>
                      Valider
                    </button>{" "}
                    <button className="small danger" onClick={() => void verify(p, false)}>
                      Refuser
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="panel">
        <h2>Comptes en pause ({data.paused.length})</h2>
        {data.paused.length === 0 ? (
          <p className="hint">Aucun compte en pause.</p>
        ) : (
          <table className="lines">
            <tbody>
              {data.paused.map((a) => (
                <tr key={a.id}>
                  <th scope="row">
                    @{a.handle ?? "–"} <small>· {NETWORK_LABELS[a.network]} · {a.city}</small>
                  </th>
                  <td data-label="Raison">
                    <span className="pill pending">{a.statusLabel}</span> <HealthPill score={a.health} />
                    {a.pauseReason && <small style={{ display: "block" }}>{a.pauseReason}</small>}
                  </td>
                  <td className="end">
                    <button className="small secondary" onClick={() => void run(() => brandMeasureApi.networkBlock(a.id, true), "Blocage noté pour la santé")}>
                      Bloqué par le réseau
                    </button>{" "}
                    <button className="small" onClick={() => void resume(a.id)}>
                      Reprendre
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
