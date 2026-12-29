"use client";

import Link from "next/link";
import { useState } from "react";
import {
  contactOf,
  nameOf,
  PROFILE_LABELS,
  staffApi,
  StaffIdentityCheck,
} from "@/lib/api";
import { count, dayTime } from "@/lib/format";
import { PageHead } from "../../_ui/page-head";
import { countryName } from "../../country-select";
import { LoadingCard } from "../../loading-card";
import { Reason, useAsk } from "../_sections/ask";
import { Desk, StaffSearch, Waiting } from "../_sections/parts";
import { useQueue } from "../_sections/use-queue";
import { useMember } from "../_sections/use-staff";

type Decision = "APPROVE" | "DECLINE" | "RETRY";

const USED = "Pièce déjà utilisée";
const REASONS = ["Visage peu visible", "Pièce illisible", "Pièce expirée", USED];
// Under it a score deserves a look. Didit decides alone above its own limit.
const GOOD = 80;
const DIDIT = "https://business.didit.me";

// Didit names the papers in English.
const PAPERS: Record<string, string> = {
  "Identity Card": "Carte d’identité",
  Passport: "Passeport",
  "Driver's License": "Permis de conduire",
  "Residence Permit": "Titre de séjour",
};

const documentOf = (c: StaffIdentityCheck) =>
  [
    PAPERS[c.documentType ?? ""] ?? c.documentType ?? "Pièce d’identité",
    c.documentCountry && countryOf(c.documentCountry),
  ]
    .filter(Boolean)
    .join(" · ");

// Didit gives three letters; the names go by two.
const TWO_LETTERS: Record<string, string> = {
  TGO: "TG", BEN: "BJ", CIV: "CI", GHA: "GH", NGA: "NG", SEN: "SN",
  BFA: "BF", MLI: "ML", NER: "NE", CMR: "CM", GAB: "GA", COG: "CG",
  COD: "CD", GIN: "GN", TCD: "TD", FRA: "FR",
};
function countryOf(code: string) {
  const two = TWO_LETTERS[code] ?? code;
  return two.length === 2 ? countryName(two) : code;
}

const BIRTH = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeZone: "UTC" });

export default function IdentityPage() {
  const me = useMember();
  if (!me) return <LoadingCard />;
  return <Identities canDecide={me.moderates} refresh={me.refresh} />;
}

function Identities({
  canDecide,
  refresh,
}: {
  canDecide: boolean;
  refresh: () => void;
}) {
  const queue = useQueue(staffApi.identityChecks, refresh);
  return (
    <div className="page">
      <PageHead
        title="Identités"
        hint={queue.items ? `${count(queue.items.length)} à revoir` : undefined}
      >
        <StaffSearch />
      </PageHead>
      {queue.error && (
        <p className="note refused" role="alert">
          {queue.error}
        </p>
      )}
      <Desk
        label="Identités à revoir"
        items={queue.items}
        line={(c) => ({
          id: c.id,
          title: c.fullName ?? nameOf(c.user),
          detail: documentOf(c),
          badge: <Waiting at={c.createdAt} />,
        })}
        empty={{
          icon: "shield",
          title: "Aucune identité à revoir",
          text: "Didit tranche presque toutes les vérifications. Les cas qui hésitent arrivent ici.",
        }}
      >
        {(c) => (
          <IdentityFile
            check={c}
            busy={queue.busy}
            canDecide={canDecide}
            onReview={(decision, reason) =>
              queue.act(() =>
                staffApi.reviewIdentity(c.id, {
                  decision,
                  ...(reason ? { reason } : {}),
                }),
              )
            }
          />
        )}
      </Desk>
    </div>
  );
}

function Score({ label, value }: { label: string; value: number | null }) {
  const good = value !== null && value >= GOOD;
  return (
    <div className="score">
      <div>
        <strong>{label}</strong>
        <span className={`pill ${good ? "paid" : "pending"}`}>
          {value === null ? "Inconnu" : good ? "Bon" : "À regarder"}
        </span>
      </div>
      <b>{value === null ? "–" : `${Math.round(value)} / 100`}</b>
      <div className={`progress ${good ? "good" : "mid"}`}>
        <span style={{ width: `${Math.min(100, Math.max(0, value ?? 0))}%` }} />
      </div>
      {!good && <small>Sous {GOOD} : l’équipe tranche.</small>}
    </div>
  );
}

function IdentityFile({
  check: c,
  busy,
  canDecide,
  onReview,
}: {
  check: StaffIdentityCheck;
  busy: boolean;
  canDecide: boolean;
  onReview: (decision: Decision, reason?: string) => void;
}) {
  const others = c.sameDocumentUsers.length;
  const [reason, setReason] = useState(others ? USED : "");
  const { ask, dialog } = useAsk();
  const name = c.fullName ?? nameOf(c.user);
  const ready = reason.trim().length >= 3;

  async function decide(decision: "APPROVE" | "DECLINE") {
    const go = await ask(
      decision === "APPROVE"
        ? {
            title: `Valider l’identité de ${name} ?`,
            text: "Ses profils passent au niveau 2 et les retraits s’ouvrent.",
            action: "Valider",
          }
        : {
            title: "Refuser cette identité ?",
            text: `La personne lira : « ${reason.trim()} ». Elle peut recommencer, mais ce refus compte.`,
            action: "Refuser",
            danger: true,
          },
    );
    if (go !== null) {
      onReview(decision, decision === "DECLINE" ? reason.trim() : undefined);
    }
  }

  return (
    <section className="panel file">
      {dialog}
      <div className="panel-head">
        <div>
          <h2>{name}</h2>
          <p className="muted">
            {[
              c.dateOfBirth && `Né(e) le ${BIRTH.format(new Date(c.dateOfBirth))}`,
              documentOf(c),
              c.documentNumberLast4 && `pièce n° …${c.documentNumberLast4}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p className="muted">
            {contactOf(c.user)} · {countryName(c.user.country)} ·{" "}
            {c.user.profiles
              .map((p) => `${PROFILE_LABELS[p.type]} niveau ${p.level}`)
              .join(", ")}{" "}
            ·{" "}
            <Link href={`/staff/createurs/${c.userId}`}>voir le dossier</Link>
          </p>
        </div>
        <a
          className="button small secondary"
          href={DIDIT}
          target="_blank"
          rel="noreferrer"
        >
          Ouvrir Didit
        </a>
      </div>

      <div className="scores">
        <Score label="Personne réelle" value={c.livenessScore} />
        <Score label="Ressemblance" value={c.faceMatchScore} />
      </div>
      <p className={`note ${others ? "refused" : "paid"}`}>
        <b>
          {others
            ? `Cette pièce sert déjà à ${others > 1 ? `${others} autres comptes` : "un autre compte"}.`
            : "Cette pièce n’est utilisée par aucun autre compte."}
        </b>
      </p>
      {c.reason && (
        <p className="note pending">
          <b>Didit dit :</b> {c.reason}
        </p>
      )}
      <p className="muted">
        Envoyée le {dayTime(c.createdAt)}. Les photos restent chez Didit : cherche
        le dossier avec le nom.
      </p>

      {canDecide ? (
        <>
          <Reason
            label="Motif envoyé, sauf si tu valides"
            ideas={REASONS}
            value={reason}
            onChange={setReason}
          />
          <div className="file-actions">
            <button
              type="button"
              className="small"
              disabled={busy || !ready}
              onClick={() => onReview("RETRY", reason.trim())}
            >
              Demander un nouveau selfie
            </button>
            <button
              type="button"
              className="small secondary"
              disabled={busy}
              onClick={() => decide("APPROVE")}
            >
              Valider l’identité
            </button>
            <button
              type="button"
              className="link danger-link"
              disabled={busy || !ready}
              onClick={() => decide("DECLINE")}
            >
              Refuser
            </button>
          </div>
        </>
      ) : (
        <p className="muted">Lecture seule pour ton rôle.</p>
      )}
    </section>
  );
}
