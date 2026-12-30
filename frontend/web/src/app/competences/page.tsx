"use client";

import Link from "next/link";
import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  ClosedTask,
  ContentType,
  creatorApi,
  CreatorSkills,
  CreatorSpecialty,
  CreatorTask,
  CreatorTaskType,
  SPECIALTY_LABELS,
} from "@/lib/api";
import { TASK_SPECIALTIES } from "@/lib/creator";
import { plural } from "@/lib/format";
import { useWork, Work } from "../_creator/use-creator";
import { useSession } from "../_shell/session";
import { Icon } from "../_shell/icons";
import { PageHead } from "../_ui/page-head";
import { Switch } from "../_ui/switch";
import { LoadingCard } from "../loading-card";
import { Toast } from "../toast";

const SPECIALTIES = Object.keys(SPECIALTY_LABELS) as CreatorSpecialty[];
const PROVIDED: CreatorTaskType[] = [
  "POST_PROVIDED_VISUAL",
  "POST_PROVIDED_VIDEO",
];
const MIN_LINKS = 3;
const MAX_LINKS = 5;

interface Form {
  provided: boolean;
  live: boolean;
  brand: boolean;
  face: boolean;
  specialties: CreatorSpecialty[];
  links: string[];
  languages: string;
  perWeek: string;
}

function toForm(s: CreatorSkills | null): Form {
  return {
    provided: s ? s.taskTypes.some((t) => PROVIDED.includes(t)) : true,
    live: s?.taskTypes.includes("LIVE_SELLING") ?? false,
    brand: s?.taskTypes.includes("BRAND_ACCOUNT") ?? false,
    face: s?.showsFace ?? false,
    specialties: s?.specialties ?? [],
    links: s?.exampleLinks.length ? s.exampleLinks : [""],
    languages: (s?.languages ?? ["Français"]).join(", "),
    perWeek: String(s?.tasksPerWeek ?? 3),
  };
}

/** Would these choices open the task? The rule of the API's needs(). */
function fits(f: Form, task: { type: ContentType; face: boolean }) {
  if (task.face && !f.face) return false;
  const wanted = TASK_SPECIALTIES[task.type];
  if (wanted === null) return f.provided;
  if (!f.specialties.length) return false;
  return !wanted.length || wanted.some((s) => f.specialties.includes(s));
}

const shape = (t: CreatorTask | ClosedTask) => ({
  type: t.contentType,
  face:
    "needs" in t
      ? t.faceRequired
      : t.campaign.faceRequired || t.contentType === "FACECAM",
});

/** Tasks only the choices of this page decide about. */
const inReach = ({ tasks, closed }: Work) => [
  ...tasks.filter((t) => !t.locked).map(shape),
  ...closed
    .filter((t) => t.hasAccount && !t.needs.includes("IDENTITY"))
    .map(shape),
];

// What decides which tasks a creator gets.
export default function SkillsPage() {
  const { user, work, error, reload } = useWork();
  const { modules } = useSession();
  const [saved, setSaved] = useState<CreatorSkills | null | undefined>();
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    creatorApi.skills().then(
      (s) => {
        setSaved(s);
        setForm(toForm(s));
      },
      (e) => setFailed((e as Error).message),
    );
  }, [user]);

  const effect = useMemo(() => {
    if (!work || !form) return null;
    const near = inReach(work);
    const open = near.filter((t) => fits(form, t)).length;
    // The one specialty that would open the most.
    const best = SPECIALTIES.filter((s) => !form.specialties.includes(s))
      .map((s) => ({
        name: SPECIALTY_LABELS[s],
        more:
          near.filter((t) =>
            fits({ ...form, specialties: [...form.specialties, s] }, t),
          ).length - open,
      }))
      .sort((a, b) => b.more - a.more)[0];
    return { open, best: best?.more ? best : null };
  }, [work, form]);

  if (!work || !form || !effect) {
    const message = error ?? failed;
    return message ? <p className="error">{message}</p> : <LoadingCard />;
  }

  const set = (changes: Partial<Form>) => setForm({ ...form, ...changes });
  const links = form.links.map((l) => l.trim()).filter(Boolean);
  const needsLinks = form.specialties.length > 0;
  const missing = needsLinks ? Math.max(0, MIN_LINKS - links.length) : 0;
  const changed =
    saved === null || JSON.stringify(form) !== JSON.stringify(toForm(saved ?? null));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form || !user) return;
    setBusy(true);
    setFailed(null);
    const taskTypes: CreatorTaskType[] = [
      ...(form.provided ? PROVIDED : []),
      ...(form.specialties.length ? ["CREATE_ORIGINAL_VIDEO" as const] : []),
      ...(form.live ? ["LIVE_SELLING" as const] : []),
      ...(form.brand ? ["BRAND_ACCOUNT" as const] : []),
    ];
    try {
      if (!taskTypes.length) {
        throw new Error("Choisis au moins une chose que tu veux faire.");
      }
      const next = await creatorApi.saveSkills({
        // Filled in on the phone app: kept as they are.
        ...(saved && {
          phoneModel: saved.phoneModel ?? undefined,
          microphone: saved.microphone ?? undefined,
          lighting: saved.lighting ?? undefined,
          editingSoftware: saved.editingSoftware ?? undefined,
          cities: saved.cities,
          themes: saved.themes,
        }),
        countries: saved?.countries.length ? saved.countries : [user.country],
        taskTypes,
        specialties: form.specialties,
        showsFace: form.face,
        exampleLinks: links,
        languages: form.languages
          .split(",")
          .map((l) => l.trim())
          .filter(Boolean),
        tasksPerWeek: Number(form.perWeek),
      });
      setSaved(next);
      setForm(toForm(next));
      setToast("Compétences enregistrées");
      void reload();
    } catch (err) {
      setFailed((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="page" onSubmit={save}>
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
      <PageHead
        title="Mes compétences"
        hint="Elles décident des tâches que tu reçois"
      >
        <Link className="button secondary small" href="/comptes">
          Mes comptes
        </Link>
        <button className="small" disabled={busy || !changed || missing > 0}>
          {busy ? "Un instant…" : "Enregistrer"}
        </button>
      </PageHead>
      {failed && <p className="error" role="alert">{failed}</p>}
      <div className="split">
        <section className="panel">
          <h2>Ce que je sais faire</h2>
          <div className="filters wrap" role="group" aria-label="Spécialités">
            {SPECIALTIES.map((s) => {
              const on = form.specialties.includes(s);
              return (
                <button
                  key={s}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    set({
                      specialties: on
                        ? form.specialties.filter((x) => x !== s)
                        : [...form.specialties, s],
                    })
                  }
                >
                  {SPECIALTY_LABELS[s]}
                </button>
              );
            })}
          </div>
          <hr />
          <SwitchLine
            title="Je publie les visuels fournis"
            hint="La marque donne l’image ou la vidéo, tu la publies"
            on={form.provided}
            onChange={(provided) => set({ provided })}
          />
          <SwitchLine
            title="Je montre mon visage"
            hint="Ouvre les tâches face caméra"
            on={form.face}
            onChange={(face) => set({ face })}
          />
          {modules.includes("LIVE_SALES") && (
            <SwitchLine
              title="Je fais des lives de vente"
              hint="Sur TikTok, dès 1 000 abonnés"
              on={form.live}
              onChange={(live) => set({ live })}
            />
          )}
          {modules.includes("COMPTES_MARQUE") && (
            <SwitchLine
              title="Je tiens un compte de marque"
              hint="Tu publies pour une marque sur un compte à son nom, dès le niveau 2"
              on={form.brand}
              onChange={(brand) => set({ brand })}
            />
          )}
          <div className="row">
            <label>
              Langues
              <input
                required
                value={form.languages}
                onChange={(e) => set({ languages: e.target.value })}
                placeholder="Français, éwé"
              />
            </label>
            <label>
              Tâches par semaine
              <input
                type="number"
                inputMode="numeric"
                required
                min={1}
                max={100}
                value={form.perWeek}
                onChange={(e) => set({ perWeek: e.target.value })}
              />
            </label>
          </div>
        </section>

        <div className="col">
          <section className="panel tint" aria-live="polite">
            <strong className="big">
              {plural(effect.open, "tâche ouverte", "tâches ouvertes")}
            </strong>
            <p>
              avec ces choix.
              {effect.best &&
                ` Ajoute « ${effect.best.name} » pour en voir ${effect.best.more} de plus.`}
            </p>
          </section>
          <section className="panel">
            <div className="panel-head">
              <h2>Mes meilleures vidéos</h2>
              {form.links.length < MAX_LINKS && (
                <button
                  type="button"
                  className="link"
                  onClick={() => set({ links: [...form.links, ""] })}
                >
                  Ajouter
                </button>
              )}
            </div>
            <p className="hint">
              {missing
                ? `Pour créer des vidéos, il faut ${MIN_LINKS} liens : encore ${missing}.`
                : "Colle le lien de tes publications préférées, de 3 à 5."}
            </p>
            {form.links.map((link, i) => (
              <div key={i} className="link-line">
                <input
                  type="url"
                  inputMode="url"
                  aria-label={`Lien de la vidéo ${i + 1}`}
                  placeholder="https://…"
                  value={link}
                  onChange={(e) =>
                    set({
                      links: form.links.map((l, j) =>
                        j === i ? e.target.value : l,
                      ),
                    })
                  }
                />
                {form.links.length > 1 && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Enlever le lien ${i + 1}`}
                    onClick={() =>
                      set({ links: form.links.filter((_, j) => j !== i) })
                    }
                  >
                    <Icon name="close" size={18} />
                  </button>
                )}
              </div>
            ))}
          </section>
        </div>
      </div>
      <button className="phone-only" disabled={busy || !changed || missing > 0}>
        {busy ? "Un instant…" : "Enregistrer"}
      </button>
    </form>
  );
}

function SwitchLine({
  title,
  hint,
  on,
  onChange,
}: {
  title: string;
  hint: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="switch-line">
      <div>
        <strong>{title}</strong>
        <span className="hint muted">{hint}</span>
      </div>
      <Switch label={title} checked={on} onChange={onChange} />
    </div>
  );
}
