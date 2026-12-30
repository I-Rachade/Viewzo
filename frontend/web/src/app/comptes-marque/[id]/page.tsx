"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  BRAND_ACCOUNT_LABELS,
  BrandAccount,
  brandMissionsApi,
  Warmup,
} from "@/lib/brand-missions";
import { formatFcfa } from "@/lib/format";
import { LoadingCard } from "../../loading-card";
import { Icon } from "../../_shell/icons";
import { useRequireUser } from "../../_shell/session";
import { CopyButton } from "../../_ui/copy";
import { FileInput } from "../../_ui/file-input";
import { PageHead } from "../../_ui/page-head";
import { Timeline } from "../../_ui/parts";
import { isOff, OFF, where } from "../parts";

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

// One brand account: guided creation, then the warm-up with its timer and
// its proofs, then what it earned (steps 55, 56 and 59).
export default function BrandAccountPage() {
  const { id } = useParams<{ id: string }>();
  const user = useRequireUser();
  const [a, setA] = useState<BrandAccount | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(
    () =>
      brandMissionsApi
        .account(id)
        .then(setA, (e) => setError(isOff(e) ? OFF : (e as Error).message)),
    [id],
  );
  useEffect(() => {
    if (user) load();
  }, [user, load]);
  const running = a?.warmup?.running;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  async function act(action: () => Promise<BrandAccount>) {
    setBusy(true);
    setError(null);
    try {
      setA(await action());
      setNow(Date.now());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function savePhoto() {
    try {
      const url = URL.createObjectURL(await brandMissionsApi.photo(id));
      const el = document.createElement("a");
      el.href = url;
      el.download = `photo-${a?.brandName ?? "marque"}.jpg`;
      el.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function sendLink(e: FormEvent) {
    e.preventDefault();
    if (link.trim()) act(() => brandMissionsApi.sendProfile(id, link.trim()));
  }

  if (!user || (!a && !error)) return <LoadingCard />;
  if (!a) {
    return (
      <div className="page">
        <p className="note refused" role="alert">
          {error}
        </p>
      </div>
    );
  }
  const toCreate = a.status === "ASSIGNED" || a.status === "CREATING";
  const fix = a.status === "CREATING" && a.statusReason;
  return (
    <div className="page">
      <PageHead
        title={a.brandName}
        hint={`${where(a.network, a.city)} · ${BRAND_ACCOUNT_LABELS[a.status] ?? a.status}`}
      >
        <Link className="button small secondary" href="/comptes-marque">
          <Icon name="back" size={17} /> Tous mes comptes
        </Link>
      </PageHead>
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
      <section className="panel">
        <p>
          Création et échauffement : <strong>{formatFcfa(a.earned)}</strong> sur{" "}
          {formatFcfa(a.pay.total)} ({formatFcfa(a.pay.creation)} à la création,{" "}
          {formatFcfa(a.pay.warmupDay)} par jour d’échauffement validé).
        </p>
        {a.earnedTotal > a.earned && (
          <p>
            Publications et bonus :{" "}
            <strong>{formatFcfa(a.earnedTotal - a.earned)}</strong>. Total gagné
            sur ce compte : <strong>{formatFcfa(a.earnedTotal)}</strong>.
          </p>
        )}
        {a.profileUrl && (
          <a
            className="button small secondary"
            href={a.profileUrl}
            target="_blank"
            rel="noreferrer"
          >
            Ouvrir le compte
          </a>
        )}
      </section>
      {fix && (
        <p className="note pending">
          <b>À corriger :</b> {a.statusReason}
        </p>
      )}
      {(a.status === "PAUSED" || a.status === "FRAGILE") && a.statusReason && (
        <p className="note pending">{a.statusReason}</p>
      )}

      {toCreate && (
        <section className="panel">
          <h2>{a.inviteUrl ? "Accepter l’invitation" : "Créer le compte"}</h2>
          {a.inviteUrl ? (
            <p>
              {a.brandName} possède déjà ce compte.{" "}
              <a href={a.inviteUrl} target="_blank" rel="noreferrer">
                Ouvre l’invitation
              </a>
              , accepte-la, puis colle ici le lien du compte.
            </p>
          ) : (
            <ol className="track">
              {a.steps.map((s, i) => (
                <li key={s.key} className="now">
                  <i aria-hidden="true">{i + 1}</i>
                  <div>
                    <strong>{s.title}</strong>
                    <span>{s.body}</span>
                    {s.copy && (
                      <span className="copy-box" style={{ marginTop: 6 }}>
                        <strong>{s.copy}</strong>
                        <CopyButton text={s.copy} className="link">
                          Copier
                        </CopyButton>
                      </span>
                    )}
                    {s.key === "PHOTO" && a.photoUrl && (
                      <button
                        type="button"
                        className="link"
                        onClick={savePhoto}
                      >
                        Enregistrer la photo
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}
          <form onSubmit={sendLink} className="stack">
            <label>
              Lien du compte créé
              <input
                type="url"
                value={link}
                onChange={(e) => setLink(e.target.value)}
                placeholder="https://www.tiktok.com/@kiosque.lome"
                required
              />
            </label>
            <button type="submit" disabled={busy}>
              Envoyer pour vérification
            </button>
          </form>
        </section>
      )}
      {a.status === "PROFILE_REVIEW" && (
        <p className="note">
          L’équipe vérifie le nom, la bio et ton code VZ, en général sous 48
          heures. L’échauffement commence ensuite.
        </p>
      )}
      {a.warmup && (
        <WarmupPanel a={a} w={a.warmup} busy={busy} act={act} now={now} />
      )}
    </div>
  );
}

function WarmupPanel({
  a,
  w,
  busy,
  act,
  now,
}: {
  a: BrandAccount;
  w: Warmup;
  busy: boolean;
  act: (f: () => Promise<BrandAccount>) => void;
  now: number;
}) {
  const elapsed = w.running
    ? Math.max(0, now - new Date(w.running.startedAt).getTime())
    : 0;
  const minutes = Math.floor(elapsed / 60_000);
  const done = w.days.filter((d) => d.status === "DONE").length;
  return (
    <>
      <section className="panel">
        <h2>
          Échauffement ·{" "}
          {w.finished ? "terminé" : `jour ${w.currentDay} sur ${w.totalDays}`}
        </h2>
        <Timeline
          steps={Array.from({ length: w.totalDays }, (_, i) => ({
            label: `Jour ${i + 1}`,
            state: i < done ? "done" : i === done ? "now" : "next",
          }))}
        />
        {w.days.some((d) => d.status === "MISSED") && (
          <p className="note pending">
            Jours manqués : {w.days.filter((d) => d.status === "MISSED").length}
            . Chaque jour manqué allonge l’échauffement d’un jour ; deux de
            suite le mettent en pause.
          </p>
        )}
        {w.lastRefusal && (
          <p className="note pending">
            <b>À refaire :</b> {w.lastRefusal}
          </p>
        )}
        {!w.finished && (
          <>
            <p className="muted">
              {w.sessionsPerDay} sessions de {w.sessionMinutes} minutes par
              jour, sur le téléphone : fais défiler, regarde et suis des comptes
              de la niche, à la main. Aujourd’hui : {w.sessionsToday} sur{" "}
              {w.sessionsPerDay}.
            </p>
            {w.running ? (
              <div className="stack">
                <strong style={{ fontSize: 40 }} aria-live="off">
                  {clock(elapsed)}
                </strong>
                {minutes < w.sessionMinutes && (
                  <span className="muted">
                    Encore {w.sessionMinutes - minutes} min pour que la session
                    compte.
                  </span>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    act(() => brandMissionsApi.stopSession(a.id, w.running!.id))
                  }
                >
                  Terminer la session
                </button>
              </div>
            ) : (
              w.sessionsToday < w.sessionsPerDay && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => act(() => brandMissionsApi.startSession(a.id))}
                >
                  Commencer une session
                </button>
              )
            )}
          </>
        )}
        {w.finished && (
          <p className="note paid">
            Échauffement terminé. L’équipe le valide, puis les premières
            publications arrivent.
          </p>
        )}
      </section>
      {w.proofNeededToday && (
        <section className="panel">
          <h2>Preuves du jour {w.currentDay}</h2>
          <p className="muted">
            Une capture de ton fil « Pour toi » et une vidéo d’écran de{" "}
            {w.videoMaxSeconds} secondes au plus. Seule l’équipe les voit ; la
            vidéo est effacée après 90 jours.
          </p>
          <FileInput
            label={
              w.screenshotSent
                ? "Capture envoyée (la remplacer)"
                : "Capture du fil"
            }
            accept="image/png,image/jpeg,image/webp"
            disabled={busy}
            onFiles={([f]) =>
              f && act(() => brandMissionsApi.sendProof(a.id, "SCREENSHOT", f))
            }
          />
          <FileInput
            label={
              w.videoSent ? "Vidéo envoyée (la remplacer)" : "Vidéo d’écran"
            }
            accept="video/mp4,video/quicktime,video/webm"
            disabled={busy}
            onFiles={([f]) =>
              f && act(() => brandMissionsApi.sendProof(a.id, "VIDEO", f))
            }
          />
        </section>
      )}
    </>
  );
}
