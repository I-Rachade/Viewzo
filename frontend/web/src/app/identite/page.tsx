"use client";

import Link from "next/link";
import { ReactNode, useEffect, useRef, useState } from "react";
import { api, identityApi, IdentityStatusView } from "@/lib/api";
import { day, stop } from "@/lib/format";
import { useRequireUser, useSession } from "../_shell/session";
import { PageHead } from "../_ui/page-head";
import { Empty } from "../_ui/parts";
import { QrCode } from "../_ui/qr";
import { LoadingCard } from "../loading-card";
import { Shooter } from "./shooter";
import { shrink } from "./shrink";

type Slot = "front" | "back" | "selfie";

const SLOTS: { key: Slot; name: string; title: string; hint: string }[] = [
  {
    key: "front",
    name: "Recto",
    title: "Prends le recto de ta pièce",
    hint: "Carte d’identité, passeport ou permis, en entier et à plat.",
  },
  {
    key: "back",
    name: "Verso",
    title: "Prends le verso",
    hint: "Retourne la pièce. Un passeport n’en a pas besoin.",
  },
  {
    key: "selfie",
    name: "Selfie",
    title: "Prends un selfie",
    hint: "De face, bien éclairé, sans lunettes ni casquette.",
  },
];

interface Photo {
  blob: Blob;
  url: string;
}

// Level 2: photos of the ID and a selfie, one per screen, sent to the identity
// check right away; the team decides when the check can't decide alone.
export default function IdentityPage() {
  const user = useRequireUser();
  // Only who it is matters below, not each change of the profile.
  const userId = user?.id;
  const { updateUser } = useSession();
  const [view, setView] = useState<IdentityStatusView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) return;
    identityApi.status().then(setView, (e) => setError((e as Error).message));
  }, [userId]);

  if (!view) return error ? <p className="error">{error}</p> : <LoadingCard />;
  const { check } = view;

  let state: ReactNode = null;
  if (view.verified) {
    state = (
      <Empty icon="shield" title="Ton identité est vérifiée">
        <p>
          {check?.fullName && `Au nom de ${check.fullName}. `}
          Les retraits et toutes les tâches sont ouverts.
        </p>
        <Link className="button" href="/portefeuille">
          Aller au portefeuille
        </Link>
      </Empty>
    );
  } else if (!view.available) {
    state = (
      <Empty icon="shield" title="La vérification ouvre bientôt">
        <p>Tu recevras une notification.</p>
      </Empty>
    );
  } else if (view.needsProfile) {
    state = (
      <Empty icon="user" title="Active d’abord un profil">
        <p>Créateur ou annonceur, selon ce que tu veux faire.</p>
        <Link className="button" href="/profil">
          Mon profil
        </Link>
      </Empty>
    );
  } else if (check?.status === "IN_REVIEW") {
    state = (
      <Empty icon="clock" title="L’équipe regarde ton dossier">
        <p>
          Envoyé le {stop(day(check.createdAt))} Réponse en général sous 48 heures,
          avec une notification.
        </p>
      </Empty>
    );
  } else if (view.retryAfter) {
    state = (
      <Empty icon="clock" title={`Réessaie à partir du ${day(view.retryAfter)}`}>
        <p>Trop d’essais refusés. {check?.reason}</p>
      </Empty>
    );
  }

  return (
    <div className="page">
      <PageHead
        title="Vérifier mon identité"
        hint={view.verified ? undefined : "Nécessaire pour retirer ton argent."}
      />
      {state ? (
        <section className="panel">{state}</section>
      ) : (
        <Capture
          again={
            check?.status === "DECLINED" || (check?.status === "ABANDONED" && check.reason)
              ? { asked: check.status === "ABANDONED", reason: check.reason ?? "" }
              : null
          }
          onSent={async () => {
            setView(await identityApi.status());
            updateUser(await api.me());
          }}
        />
      )}
    </div>
  );
}

function Capture({
  again,
  onSent,
}: {
  // Why the last try has to be made again: refused, or asked by the team.
  again: { asked: boolean; reason: string } | null;
  onSent: () => Promise<void>;
}) {
  const [step, setStep] = useState(0);
  const [photos, setPhotos] = useState<Partial<Record<Slot, Photo>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Every preview made here is freed when the page closes.
  const previews = useRef<string[]>([]);
  useEffect(() => {
    const made = previews.current;
    return () => made.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const slot = SLOTS[step];
  const photo = photos[slot.key];
  const last = step === SLOTS.length - 1;

  async function submit() {
    const { front, back, selfie } = photos;
    if (!front || !selfie) return;
    setBusy(true);
    setError(null);
    try {
      const [a, b, c] = await Promise.all([
        shrink(front.blob),
        back && shrink(back.blob),
        shrink(selfie.blob),
      ]);
      await identityApi.submit({ front: a, back: b, selfie: c });
      await onSent();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {again && (
        <p className="note refused" role="status">
          {again.asked
            ? "L’équipe a besoin de nouvelles photos."
            : "Ta dernière demande a été refusée."}{" "}
          {again.reason} Reprends les photos ci-dessous.
        </p>
      )}
      <div className="split">
        <section className="panel" aria-busy={busy}>
          <ol className="photo-steps">
            {SLOTS.map((s, i) => (
              <li
                key={s.key}
                className={i < step ? "done" : i === step ? "now" : ""}
                aria-current={i === step ? "step" : undefined}
              >
                {i + 1}. {s.name}
              </li>
            ))}
          </ol>
          <div>
            <h2>{slot.title}</h2>
            <p className="hint">{slot.hint}</p>
          </div>
          <Shooter
            key={slot.key}
            selfie={slot.key === "selfie"}
            photo={photo?.url}
            onPhoto={(blob) => {
              setError(null);
              const url = URL.createObjectURL(blob);
              previews.current.push(url);
              setPhotos({ ...photos, [slot.key]: { blob, url } });
            }}
          />
          {photo && (
            <button
              type="button"
              className={last ? "coral" : undefined}
              disabled={busy || (last && !photos.front)}
              onClick={last ? submit : () => setStep(step + 1)}
            >
              {busy
                ? "Vérification en cours…"
                : last
                  ? "Envoyer pour vérification"
                  : "Elle est nette, continuer"}
            </button>
          )}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="panel-head">
            {step > 0 ? (
              <button
                type="button"
                className="link"
                disabled={busy}
                onClick={() => setStep(step - 1)}
              >
                Revenir
              </button>
            ) : (
              <span />
            )}
            {slot.key === "back" && !photo && (
              <button
                type="button"
                className="link"
                onClick={() => setStep(step + 1)}
              >
                J’ai un passeport, passer
              </button>
            )}
          </div>
        </section>

        <div className="col">
          <section className="panel">
            <h2>Une bonne photo</h2>
            <div className="samples">
              {["good", "bad"].map((kind) => (
                <figure key={kind} className={kind}>
                  <span aria-hidden="true">
                    <i />
                  </span>
                  <figcaption>
                    {kind === "good" ? "Nette, en entier" : "Floue ou coupée"}
                  </figcaption>
                </figure>
              ))}
            </div>
          </section>
          <section className="panel on-phone">
            <QrCode
              text={`${location.origin}/identite`}
              label="Code à scanner avec ton téléphone"
            />
            <div>
              <h3>Continuer sur ton téléphone</h3>
              <p className="hint">
                Scanne ce code : la caméra du téléphone est plus nette.
              </p>
            </div>
          </section>
          <section className="panel">
            <h3>Tes photos</h3>
            <p className="hint">
              Elles vont chez Didit, notre prestataire de vérification. Viewzo
              garde seulement le résultat.
            </p>
          </section>
        </div>
      </div>
    </>
  );
}
