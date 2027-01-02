"use client";

import { useCallback, useEffect, useState } from "react";
import { learningApi, LearningTaskView } from "@/lib/api";
import { dayTime, plural } from "@/lib/format";
import { PageHead } from "../../_ui/page-head";
import { Empty, Kpi } from "../../_ui/parts";
import { LoadingCard } from "../../loading-card";
import { Toast } from "../../toast";
import { useMember } from "../_sections/use-staff";

const TIERS: { name: string; hint: string }[] = [
  { name: "Observation", hint: "L’IA décide. Le modèle répond en silence et on compare." },
  { name: "Cas sûrs", hint: "Le modèle décide les cas dont il est sûr. L’IA pour le reste." },
  { name: "IA en secours", hint: "Le modèle décide presque tout. L’IA seulement quand il hésite." },
  { name: "Sans IA", hint: "Le modèle et les règles décident seuls. Réglé à la main uniquement." },
];

const pct = (x: number | null | undefined) =>
  x == null ? "–" : `${(Math.round(x * 1000) / 10).toLocaleString("fr-FR")}\u00a0%`;
const dollars = (usd: number) => `${usd.toLocaleString("fr-FR", { maximumFractionDigits: 2 })}\u00a0$`;
const number = (n: number) => n.toLocaleString("fr-FR").replace(/[\u202f\u00a0]/g, "\u00a0");

export default function LearningPage() {
  const me = useMember();
  if (!me) return <LoadingCard />;
  if (!me.admin) {
    return (
      <div className="page">
        <PageHead title="Apprentissage" />
        <section className="panel">
          <Empty icon="lock" title="Réservé aux super-admins" />
        </section>
      </div>
    );
  }
  return <Learning />;
}

/**
 * Back-office → Apprentissage: for each task the AI does, how far our own
 * model has come (its tier), how often it agrees with the AI, how much it
 * decides alone and what that saves. The tiers move by themselves each night;
 * a super admin sets the highest one allowed, and alone can choose "Sans IA".
 */
function Learning() {
  const [tasks, setTasks] = useState<LearningTaskView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(
    () =>
      learningApi.get().then(
        (r) => setTasks(r.tasks),
        (e) => setError((e as Error).message),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const replace = (t: LearningTaskView) => setTasks((all) => all?.map((x) => (x.key === t.key ? t : x)) ?? null);

  async function setCeiling(t: LearningTaskView, ceiling: number) {
    setBusy(t.key);
    setError(null);
    try {
      replace(await learningApi.setCeiling(t.key, ceiling));
      setToast(`${t.name} : palier maximum ${ceiling} (${TIERS[ceiling].name})`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function train(t: LearningTaskView) {
    setBusy(t.key);
    setError(null);
    try {
      replace((await learningApi.train(t.key)).task);
      setToast(`${t.name} : entraînement terminé`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="page learning">
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
      <PageHead
        title="Apprentissage"
        hint="Nos propres modèles apprennent les tâches de l’IA, puis la remplacent palier par palier"
      />
      <section className="panel">
        <p className="muted">
          Chaque nuit, le modèle de chaque tâche réapprend à partir de ce que l’IA a décidé, et n’est gardé que s’il fait au
          moins aussi bien que la version en place. Il monte de palier seul quand les vrais cas prouvent sa précision, et
          redescend seul dès qu’il se trompe plus souvent. Une petite part des cas dont il est sûr repart toujours à l’IA,
          au hasard, pour continuer à le mesurer. Les clients ne voient jamais qui a décidé.
        </p>
      </section>
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      {!tasks && !error && <div className="skeleton" />}
      {tasks?.map((t) => (
        <TaskPanel
          key={t.key}
          task={t}
          busy={busy === t.key}
          onCeiling={(c) => void setCeiling(t, c)}
          onTrain={() => void train(t)}
        />
      ))}
    </div>
  );
}

function TaskPanel({
  task: t,
  busy,
  onCeiling,
  onTrain,
}: {
  task: LearningTaskView;
  busy: boolean;
  onCeiling: (ceiling: number) => void;
  onTrain: () => void;
}) {
  const l = t.last30;
  return (
    <section className="panel learning-task">
      <div className="learning-title">
        <h2>{t.name}</h2>
        <span className={`pill${t.tier === 0 ? " neutral" : t.tier >= 2 ? " paid" : ""}`}>
          Palier {t.tier} · {TIERS[t.tier].name}
        </span>
      </div>

      {/* Numbered from 0 like the tiers, so the circle says the tier. */}
      <ol className="track">
        {TIERS.map((tier, i) => {
          const state = i < t.tier ? "done" : i === t.tier ? "now" : "next";
          return (
            <li key={i} className={state} aria-current={state === "now" ? "step" : undefined}>
              <i aria-hidden="true">{state === "done" ? "✓" : i}</i>
              <div>
                <strong>
                  {tier.name}
                  {i > t.ceiling ? " (bloqué)" : ""}
                </strong>
                <span>{tier.hint}</span>
              </div>
            </li>
          );
        })}
      </ol>

      <div className="kpis">
        <Kpi
          dark
          label="Décidé sans IA"
          value={pct(l.withoutAi)}
          hint={l.cases ? `${plural(l.cases, "cas", "cas")} sur 30 jours` : "Aucun cas sur 30 jours"}
        />
        <Kpi
          label="D’accord avec l’IA"
          value={pct(l.agreement)}
          hint={`${plural(l.compared, "cas comparé", "cas comparés")}`}
        />
        <Kpi
          label="Juste quand il est sûr"
          value={pct(l.surePrecision)}
          hint={`Objectif ${pct(t.rules.target)} · ${plural(l.sure, "cas vérifié", "cas vérifiés")}`}
        />
        <Kpi
          label="Économisé ce mois"
          value={dollars(t.month.savedUsd)}
          hint={`Dépense IA du mois : ${dollars(t.month.spentUsd)}`}
        />
      </div>

      <div className="learning-facts">
        <p>
          <strong>Modèle en place : </strong>
          {t.model ? (
            <>
              version {t.model.version}, appris sur {plural(t.model.trained, "exemple")} et testé sur{" "}
              {number(t.model.tested)} autres : {pct(t.model.accuracy)} de réponses justes.{" "}
              {t.model.threshold != null
                ? `Sûr de lui pour ${pct(t.model.coverage)} des cas, justes à ${pct(t.model.surePrecision)}.`
                : "Pas encore assez sûr de lui pour prendre la main."}
            </>
          ) : (
            "pas encore de modèle. Il apprend dès que l’IA a lu assez de cas."
          )}
        </p>
        <p className="muted">
          {t.trainedAt ? `Dernier entraînement : ${dayTime(t.trainedAt)}. ` : "Jamais entraîné. "}
          {t.note}
        </p>
        <p className="muted">
          Pour passer au palier 1 : {pct(t.rules.target)} de réponses justes sur {number(t.rules.minSure)} cas sûrs
          vérifiés. Au palier 2 : sûr de {pct(t.rules.coverageFor2)} des cas pendant {t.rules.daysFor2} jours. Contrôle au
          hasard : {pct(t.rules.audit)} des cas sûrs.
        </p>
      </div>

      <div className="learning-actions">
        <label>
          Palier maximum
          <select value={t.ceiling} disabled={busy} onChange={(e) => onCeiling(Number(e.target.value))}>
            {TIERS.map((tier, i) => (
              <option key={i} value={i} disabled={i === 3 && t.tier < 2}>
                {i} · {tier.name}
                {i === 3 && t.tier < 2 ? " (après le palier 2)" : ""}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="secondary small" disabled={busy} onClick={onTrain}>
          {busy ? "Entraînement…" : "Entraîner maintenant"}
        </button>
      </div>

      {t.versions.length > 0 && (
        <details className="learning-versions">
          <summary>Versions ({t.versions.length})</summary>
          <table>
            <thead>
              <tr>
                <th>Version</th>
                <th>État</th>
                <th>Exemples</th>
                <th>Justes</th>
                <th>Sûr pour</th>
                <th>Date</th>
              </tr>
            </thead>
            <tbody>
              {t.versions.map((v) => (
                <tr key={v.version}>
                  <td>{v.version}</td>
                  <td>{v.status === "ACTIVE" ? "En place" : v.status === "RETIRED" ? "Remplacée" : "Écartée"}</td>
                  <td>{number(v.trained)}</td>
                  <td>{pct(v.accuracy)}</td>
                  <td>{v.threshold != null ? pct(v.coverage) : "–"}</td>
                  <td>{dayTime(v.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}
