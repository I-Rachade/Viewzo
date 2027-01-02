"use client";

import { useCallback, useEffect, useState } from "react";
import { AiFeatureKey, aiSettingsApi, AiSettingsView } from "@/lib/api";
import { day, hour } from "@/lib/format";
import { IconName } from "../../_shell/icons";
import { Row } from "../../_ui/parts";
import { Switch } from "../../_ui/switch";
import { Toast } from "../../toast";

const ICONS: Record<AiFeatureKey, IconName> = {
  "live-intent": "live",
  "brand-replies": "chat",
  capture: "photo",
  "brand-ideas": "user",
  "fraud-capture": "shield",
  eval: "chart",
};

const dollars = (usd: number) => `${usd.toLocaleString("fr-FR", { maximumFractionDigits: 2 })}\u00a0$`;
const when = (at: string) => `${day(at)} à ${hour(at)}`;

type Target = { key: AiFeatureKey | "ALL"; name: string; fallback: string };

/**
 * Réglages → Intelligence artificielle: a switch per use of the AI and one for
 * all of them. Switched off, a use falls back to what it does without the AI.
 * Back-office only: customers are never told that an AI is at work.
 */
export function AiSettings() {
  const [view, setView] = useState<AiSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState<Target | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(
    () =>
      aiSettingsApi.get().then(
        (v) => setView(v),
        (e) => setError((e as Error).message),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function set(target: Target, enabled: boolean) {
    setBusy(true);
    setError(null);
    try {
      await aiSettingsApi.set(target.key, enabled);
      await load();
      setToast(`${target.name} : ${enabled ? "IA activée" : "IA coupée"}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setLeaving(null);
    }
  }

  const all: Target = { key: "ALL", name: "Toute l’IA", fallback: "chaque tâche passe à sa solution sans IA" };
  const share = view && view.capUsd > 0 ? Math.min(100, Math.round((view.spentUsd / view.capUsd) * 100)) : 0;
  const names = new Map(view?.features.map((f) => [f.key, f.name]) ?? []);

  return (
    <>
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
      <section className="panel ai-settings">
        <h2>Intelligence artificielle</h2>
        <p className="muted">
          Chaque tâche peut tourner avec ou sans l’IA. Coupée, elle passe à sa solution sans IA : rien ne s’arrête, et les
          clients ne voient pas la différence. Un changement s’applique en 30 secondes au plus.
        </p>
        {error && (
          <p className="note refused" role="alert">
            {error}
          </p>
        )}
        {!view && !error && <div className="skeleton" />}
        {view && (
          <>
            {!view.keySet && (
              <p className="note pending">La clé de l’IA n’est pas installée sur ce serveur : toutes les tâches tournent déjà sans IA.</p>
            )}
            <ul className="list ai-master">
              <Row
                icon="toggle"
                tone={view.enabled ? "accent" : "neutral"}
                title="Utiliser l’IA sur Viewzo"
                detail={
                  view.enabled
                    ? "Coupe toutes les tâches d’un coup."
                    : `Toute l’IA est coupée${view.updatedBy ? ` par ${view.updatedBy}` : ""}${view.updatedAt ? `, ${when(view.updatedAt)}` : ""}.`
                }
              >
                <Switch
                  label="Utiliser l’IA sur Viewzo"
                  checked={view.enabled}
                  disabled={busy}
                  onChange={(on) => (on ? void set(all, true) : setLeaving(all))}
                />
              </Row>
            </ul>
            <div className="ai-budget">
              <span className="muted">Dépense du mois</span>
              <strong>
                {dollars(view.spentUsd)} <span className="muted">sur {dollars(view.capUsd)} de plafond</span>
              </strong>
              <div className="progress" aria-hidden="true">
                <span style={{ width: `${share}%` }} />
              </div>
            </div>
          </>
        )}
      </section>

      {leaving && (
        <section className="panel leaving" aria-live="polite">
          <h2>Couper l’IA pour « {leaving.name} » ?</h2>
          <p className="muted">Sans IA : {leaving.fallback}. Tu peux la rallumer à tout moment.</p>
          <div className="modal-actions">
            <button type="button" className="danger" disabled={busy} onClick={() => void set(leaving, false)}>
              Couper l’IA
            </button>
            <button type="button" className="secondary" onClick={() => setLeaving(null)}>
              Annuler
            </button>
          </div>
        </section>
      )}

      {view && (
        <section className="panel">
          <h2>Tâches</h2>
          <ul className="list">
            {view.features.map((f) => {
              const on = view.enabled && f.enabled;
              return (
                <Row
                  key={f.key}
                  icon={ICONS[f.key]}
                  tone={on ? "accent" : "neutral"}
                  title={f.name}
                  detail={
                    <>
                      {f.description}
                      <span className="ai-facts">
                        <span className="ai-chip">Sans IA : {f.fallback}</span>
                        <span className="ai-chip">Ce mois : {dollars(f.spentUsd)}</span>
                        {!f.enabled && (
                          <span className="ai-chip off">
                            Coupée{f.updatedBy ? ` par ${f.updatedBy}` : ""}
                            {f.updatedAt ? `, ${when(f.updatedAt)}` : ""}
                          </span>
                        )}
                        {f.enabled && !view.enabled && <span className="ai-chip off">Coupée avec toute l’IA</span>}
                      </span>
                    </>
                  }
                >
                  <Switch
                    label={f.name}
                    checked={f.enabled}
                    disabled={busy || !view.enabled}
                    onChange={(next) => (next ? void set(f, true) : setLeaving(f))}
                  />
                </Row>
              );
            })}
          </ul>
        </section>
      )}

      {view && view.log.length > 0 && (
        <section className="panel">
          <h2>Derniers changements de l’IA</h2>
          <ul className="ai-log">
            {view.log.map((l) => (
              <li key={`${l.at}-${l.feature}`}>
                <span className="muted">{when(l.at)}</span> · {l.by ?? "Quelqu’un de l’équipe"} a {l.enabled ? "rallumé" : "coupé"}{" "}
                {l.feature === "ALL" ? "toute l’IA" : `« ${names.get(l.feature) ?? l.feature} »`}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
