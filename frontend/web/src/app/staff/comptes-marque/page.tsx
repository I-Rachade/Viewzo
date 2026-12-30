"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  BRAND_NETWORK_LABELS,
  PausedWarmup,
  ProfileToCheck,
  staffBrandReviewApi,
  WarmupToCheck,
} from "@/lib/brand-missions";
import { count } from "@/lib/format";
import { Filters } from "../../_ui/filters";
import { PageHead } from "../../_ui/page-head";
import { useAsk } from "../../_ui/ask";
import { countryName } from "../../country-select";
import { LoadingCard } from "../../loading-card";
import { Desk, Facts, Tick, Waiting } from "../_sections/parts";
import { useQueue } from "../_sections/use-queue";
import { useMember } from "../_sections/use-staff";

const FIX_IDEAS = [
  "Le code VZ manque dans la bio",
  "La mention « Partenaire de … » manque",
  "Le nom d’utilisateur ne correspond pas",
  "La photo de profil manque",
];
const REJECT_IDEAS = [
  "La capture ne montre pas le fil « Pour toi »",
  "La vidéo ne montre pas le compte de la marque",
  "La vidéo est illisible",
];

// Comptes Marque: the profiles to check (code VZ, partner mention) and the
// warm-up days with proofs (days 3 and 7), step 57.
export default function BrandReviewPage() {
  const me = useMember();
  const [view, setView] = useState<"profiles" | "warmups" | "paused">(
    "profiles",
  );
  const [data, setData] = useState<{
    profiles: ProfileToCheck[];
    warmups: WarmupToCheck[];
    paused: PausedWarmup[];
  } | null>(null);
  const loadProfiles = useCallback(
    () => staffBrandReviewApi.queue().then((d) => (setData(d), d.profiles)),
    [],
  );
  const loadWarmups = useCallback(
    () => staffBrandReviewApi.queue().then((d) => (setData(d), d.warmups)),
    [],
  );
  const loadPaused = useCallback(
    () => staffBrandReviewApi.queue().then((d) => (setData(d), d.paused)),
    [],
  );
  const profiles = useQueue(loadProfiles, me?.refresh);
  const warmups = useQueue(loadWarmups, me?.refresh);
  const paused = useQueue(loadPaused, me?.refresh);
  if (!me) return <LoadingCard />;
  const queue =
    view === "profiles" ? profiles : view === "warmups" ? warmups : paused;
  return (
    <div className="page">
      <PageHead
        title="Comptes marque"
        hint={
          data
            ? `${count(data.profiles.length)} profils et ${count(data.warmups.length)} sessions à vérifier`
            : undefined
        }
      />
      {queue.error && (
        <p className="note refused" role="alert">
          {queue.error}
        </p>
      )}
      <Filters
        label="À vérifier"
        value={view}
        onChange={setView}
        options={[
          { key: "profiles", label: "Profils créés" },
          { key: "warmups", label: "Échauffement avec preuves" },
          { key: "paused", label: "En pause" },
        ]}
      />
      {view === "profiles" ? (
        <Desk
          label="Profils"
          items={profiles.items}
          line={(p) => ({
            id: p.id,
            title: `${p.brandName} · ${BRAND_NETWORK_LABELS[p.network]} @${p.handle ?? "?"}`,
            detail: [p.city, p.creator?.firstName].filter(Boolean).join(" · "),
            badge: <Waiting at={p.sentAt} promised={48} />,
          })}
          empty={{
            icon: "shield",
            title: "Aucun profil à vérifier",
            text: "Ils arrivent ici dès qu’un créateur envoie le lien du compte.",
          }}
        >
          {(p) => (
            <ProfileFile
              p={p}
              busy={profiles.busy}
              canDecide={me.moderates}
              decide={(decision, reason) =>
                profiles.act(() =>
                  staffBrandReviewApi.decideProfile(p.id, decision, reason),
                )
              }
            />
          )}
        </Desk>
      ) : view === "paused" ? (
        <Desk
          label="En pause"
          items={paused.items}
          line={(a) => ({
            id: a.id,
            title: `${a.brandName} · ${BRAND_NETWORK_LABELS[a.network]} @${a.handle ?? "?"}`,
            detail: [a.creator?.firstName, a.pauseReason]
              .filter(Boolean)
              .join(" · "),
          })}
          empty={{
            icon: "clock",
            title: "Aucun échauffement en pause",
            text: "Un échauffement s’arrête ici après deux jours manqués de suite.",
          }}
        >
          {(a) => (
            <PausedFile
              a={a}
              busy={paused.busy}
              canDecide={me.moderates}
              resume={(reason) =>
                paused.act(() => staffBrandReviewApi.resume(a.id, reason))
              }
            />
          )}
        </Desk>
      ) : (
        <Desk
          label="Sessions"
          items={warmups.items}
          line={(w) => ({
            id: w.id,
            title: `${w.account.brandName} · jour ${w.day}`,
            detail: `@${w.account.handle ?? "?"} · ${w.minutes ?? 0} min${w.feedUrl && w.videoUrl ? "" : " · preuve manquante"}`,
            badge: <Waiting at={w.startedAt} promised={24} />,
          })}
          empty={{
            icon: "clock",
            title: "Aucune session à valider",
            text: "Seuls les jours avec preuves (3 et 7) passent par l’équipe.",
          }}
        >
          {(w) => (
            <WarmupFile
              w={w}
              busy={warmups.busy}
              canDecide={me.moderates}
              decide={(decision, reason) =>
                warmups.act(() =>
                  staffBrandReviewApi.decideWarmup(w.id, decision, reason),
                )
              }
            />
          )}
        </Desk>
      )}
    </div>
  );
}

function ProfileFile({
  p,
  busy,
  canDecide,
  decide,
}: {
  p: ProfileToCheck;
  busy: boolean;
  canDecide: boolean;
  decide: (d: "VALIDATE" | "FIX", reason?: string) => void;
}) {
  const [code, setCode] = useState(false);
  const [mention, setMention] = useState(false);
  const [name, setName] = useState(false);
  const { ask, dialog } = useAsk();
  async function fix() {
    const reason = await ask({
      title: "Renvoyer au créateur ?",
      text: "Il corrige le compte puis le renvoie. Rien n’est payé avant la validation.",
      action: "Renvoyer",
      reason: {
        label: "Ce qu’il faut corriger, lu par le créateur",
        ideas: FIX_IDEAS,
      },
    });
    if (reason) decide("FIX", reason);
  }
  return (
    <section className="panel file">
      {dialog}
      <div className="panel-head">
        <div>
          <h2>
            {p.brandName} · {BRAND_NETWORK_LABELS[p.network]}
          </h2>
          <p className="muted">
            {p.creator?.firstName ?? "Créateur"} · {countryName(p.country)}
            {p.city ? ` · ${p.city}` : ""}
            {p.creator && (
              <>
                {" "}
                ·{" "}
                <Link href={`/staff/createurs/${p.creator.id}`}>
                  voir le dossier
                </Link>
              </>
            )}
          </p>
        </div>
        {p.profileUrl && (
          <a
            className="button small secondary"
            href={p.profileUrl}
            target="_blank"
            rel="noreferrer"
          >
            Ouvrir le profil
          </a>
        )}
      </div>
      <Facts
        lines={[
          ["Compte", p.handle ? `@${p.handle}` : null],
          ["Nom affiché attendu", p.displayName],
          ["Bio attendue", p.expectedBio],
          ["Code VZ", p.verificationCode],
          [
            "Formule",
            p.mode === "INVITE"
              ? "Compte de la marque, invitation"
              : "Créé par le créateur pour la marque",
          ],
        ]}
      />
      {canDecide ? (
        <>
          <div className="file-checks">
            <Tick checked={code} onChange={setCode}>
              {p.verificationCode} est dans la bio
            </Tick>
            <Tick checked={mention} onChange={setMention}>
              « Partenaire de {p.brandName} » est visible
            </Tick>
            <Tick checked={name} onChange={setName}>
              Nom et photo de la marque
            </Tick>
          </div>
          <div className="file-actions">
            <button
              type="button"
              className="small"
              disabled={busy || !(code && mention && name)}
              onClick={() => decide("VALIDATE")}
            >
              Valider et lancer l’échauffement
            </button>
            <button
              type="button"
              className="small secondary"
              disabled={busy}
              onClick={fix}
            >
              À corriger
            </button>
          </div>
        </>
      ) : (
        <p className="muted">Lecture seule pour ton rôle.</p>
      )}
    </section>
  );
}

/** Reads a proof with the member's token, shown on the page. */
function useProof(path: string | null) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!path) return;
    let made: string | null = null;
    staffBrandReviewApi.proof(path).then(
      (b) => setUrl((made = URL.createObjectURL(b))),
      (e) => setError((e as Error).message),
    );
    return () => {
      if (made) URL.revokeObjectURL(made);
    };
  }, [path]);
  return { url, error };
}

function WarmupFile({
  w,
  busy,
  canDecide,
  decide,
}: {
  w: WarmupToCheck;
  busy: boolean;
  canDecide: boolean;
  decide: (d: "VALIDATE" | "REJECT", reason?: string) => void;
}) {
  const feed = useProof(w.feedUrl);
  const video = useProof(w.videoUrl);
  const { ask, dialog } = useAsk();
  async function reject() {
    const reason = await ask({
      title: `Refuser la session du jour ${w.day} ?`,
      text: "Le jour ne compte pas et n’est pas payé ; le créateur le refait.",
      action: "Refuser",
      danger: true,
      reason: { label: "Pourquoi, lu par le créateur", ideas: REJECT_IDEAS },
    });
    if (reason) decide("REJECT", reason);
  }
  return (
    <section className="panel file">
      {dialog}
      <div className="panel-head">
        <div>
          <h2>
            {w.account.brandName} · jour {w.day}
          </h2>
          <p className="muted">
            @{w.account.handle} · {BRAND_NETWORK_LABELS[w.account.network]} ·{" "}
            {w.date} · {w.minutes ?? 0} min
          </p>
        </div>
        {w.account.profileUrl && (
          <a
            className="button small secondary"
            href={w.account.profileUrl}
            target="_blank"
            rel="noreferrer"
          >
            Ouvrir le profil
          </a>
        )}
      </div>
      <div
        className="grid-2"
        style={{
          display: "grid",
          gap: 12,
          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
        }}
      >
        <figure>
          <figcaption className="muted">Capture du fil « Pour toi »</figcaption>
          {!w.feedUrl ? (
            <p className="note pending">
              Pas encore envoyée (elle est sur une autre session du jour).
            </p>
          ) : feed.url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={feed.url}
              alt="Capture du fil Pour toi"
              style={{ maxWidth: "100%", borderRadius: 12 }}
            />
          ) : (
            <p className="muted">{feed.error ?? "Chargement…"}</p>
          )}
        </figure>
        <figure>
          <figcaption className="muted">Vidéo d’écran</figcaption>
          {!w.videoUrl ? (
            <p className="note pending">
              Pas encore envoyée (elle est sur une autre session du jour).
            </p>
          ) : video.url ? (
            <video
              src={video.url}
              controls
              style={{ maxWidth: "100%", borderRadius: 12 }}
            />
          ) : (
            <p className="muted">{video.error ?? "Chargement…"}</p>
          )}
        </figure>
      </div>
      {canDecide ? (
        <div className="file-actions">
          <button
            type="button"
            className="small"
            disabled={busy}
            onClick={() => decide("VALIDATE")}
          >
            Valider la session
          </button>
          <button
            type="button"
            className="small secondary"
            disabled={busy}
            onClick={reject}
          >
            Refuser
          </button>
        </div>
      ) : (
        <p className="muted">Lecture seule pour ton rôle.</p>
      )}
    </section>
  );
}

function PausedFile({
  a,
  busy,
  canDecide,
  resume,
}: {
  a: PausedWarmup;
  busy: boolean;
  canDecide: boolean;
  resume: (reason: string) => void;
}) {
  const { ask, dialog } = useAsk();
  async function takeBack() {
    const reason = await ask({
      title: "Reprendre l’échauffement ?",
      text: "Il reprend là où il s’était arrêté ; les jours manqués avant aujourd’hui ne comptent plus pour la pause.",
      action: "Reprendre",
      reason: {
        label: "Ce que le créateur t’a dit",
        ideas: ["Joint au téléphone, il reprend aujourd’hui"],
      },
    });
    if (reason) resume(reason);
  }
  return (
    <section className="panel file">
      {dialog}
      <div className="panel-head">
        <div>
          <h2>
            {a.brandName} · {BRAND_NETWORK_LABELS[a.network]} @{a.handle}
          </h2>
          <p className="muted">
            {[a.city, a.pauseReason].filter(Boolean).join(" · ")}
          </p>
        </div>
        {a.profileUrl && (
          <a
            className="button small secondary"
            href={a.profileUrl}
            target="_blank"
            rel="noreferrer"
          >
            Ouvrir le profil
          </a>
        )}
      </div>
      <Facts
        lines={[
          ["Créateur", a.creator?.firstName ?? "—"],
          ["Téléphone", a.creator?.phone ?? "—"],
        ]}
      />
      {canDecide ? (
        <div className="file-actions">
          <button
            type="button"
            className="small"
            disabled={busy}
            onClick={takeBack}
          >
            Reprendre l’échauffement
          </button>
        </div>
      ) : (
        <p className="muted">Lecture seule pour ton rôle.</p>
      )}
    </section>
  );
}
