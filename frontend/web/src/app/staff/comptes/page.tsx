"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";
import {
  ACCOUNT_STATUS_LABELS,
  AccountStatus,
  AUTO_REJECTION_LABELS,
  contactOf,
  FOLLOWERS_SOURCE_LABELS,
  nameOf,
  NETWORK_LABELS,
  SocialNetwork,
  StaffAccount,
  staffApi,
} from "@/lib/api";
import { count, plural } from "@/lib/format";
import { Icon } from "../../_shell/icons";
import { Filters } from "../../_ui/filters";
import { PageHead } from "../../_ui/page-head";
import { countryName } from "../../country-select";
import { LoadingCard } from "../../loading-card";
import { Reason, useAsk } from "../_sections/ask";
import { Desk, Facts, Tick, Waiting } from "../_sections/parts";
import { useQueue } from "../_sections/use-queue";
import { useMember } from "../_sections/use-staff";

type Decision = Exclude<AccountStatus, "PENDING">;
interface Review {
  status: Decision;
  reason?: string;
  followers?: number;
  avgStatusViews?: number;
}

const ANONYMOUS = "Compte anonyme";
const LOST = "Compte introuvable";
const TOO_FEW = "Abonnés insuffisants";
const NO_CODE = "Code absent de la bio";

const isStatus = (n: SocialNetwork) => n === "WHATSAPP_STATUS";
/** The least an account needs (src/creators.ts of the API). */
const minimum = (n: SocialNetwork) => (isStatus(n) ? 300 : 1000);
const unit = (n: SocialNetwork, v: number) =>
  isStatus(n) ? `${count(v)} vues par statut` : plural(v, "abonné");
const title = (a: StaffAccount) =>
  `${NETWORK_LABELS[a.network]} · ${isStatus(a.network) ? nameOf(a.user) : `@${a.handle.replace(/^@/, "")}`}`;

const LOADERS = {
  queue: staffApi.accounts,
  auto: staffApi.autoRejectedAccounts,
};

export default function AccountsPage() {
  const me = useMember();
  if (!me) return <LoadingCard />;
  return <Accounts canDecide={me.moderates} refresh={me.refresh} />;
}

function Accounts({
  canDecide,
  refresh,
}: {
  canDecide: boolean;
  refresh: () => void;
}) {
  const [view, setView] = useState<keyof typeof LOADERS>("queue");
  const queue = useQueue(LOADERS[view], refresh);
  const [code, setCode] = useState("");
  const [found, setFound] = useState<StaffAccount | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  async function search(e: FormEvent) {
    e.preventDefault();
    setSearchError(null);
    setFound(null);
    if (!code.trim()) return;
    try {
      setFound(await staffApi.accountByCode(code.trim()));
    } catch (err) {
      setSearchError((err as Error).message);
    }
  }

  const file = (a: StaffAccount) => (
    <AccountFile
      account={a}
      busy={queue.busy}
      canDecide={canDecide}
      single={!!found}
      onReview={(input) =>
        queue.act(async () => {
          await staffApi.reviewAccount(a.id, input);
          if (found) setFound(await staffApi.accountByCode(a.verificationCode));
        })
      }
    />
  );

  return (
    <div className="page">
      <PageHead
        title="Comptes réseaux"
        hint={
          queue.items && view === "queue"
            ? `${count(queue.items.length)} à vérifier`
            : undefined
        }
      >
        <form className="search-box slim" role="search" onSubmit={search}>
          <Icon name="search" size={18} />
          <input
            type="search"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              if (!e.target.value) {
                setFound(null);
                setSearchError(null);
              }
            }}
            placeholder="Code VZ reçu sur WhatsApp"
            aria-label="Code VZ reçu sur WhatsApp"
          />
        </form>
      </PageHead>
      {searchError && (
        <p className="note refused" role="alert">
          {searchError}
        </p>
      )}
      {queue.error && (
        <p className="note refused" role="alert">
          {queue.error}
        </p>
      )}
      {found ? (
        <>
          <button
            type="button"
            className="link"
            onClick={() => {
              setFound(null);
              setCode("");
            }}
          >
            Revenir à la file
          </button>
          <div className="desk-single" key={`${found.id}-${found.status}`}>
            {file(found)}
          </div>
        </>
      ) : (
        <>
          <Filters
            label="Comptes affichés"
            value={view}
            onChange={setView}
            options={[
              { key: "queue", label: "À vérifier" },
              { key: "auto", label: "Refus automatiques" },
            ]}
          />
          <Desk
            key={view}
            label="Comptes"
            items={queue.items}
            line={(a) => {
              const n = a.declaredFollowers ?? a.followers ?? a.avgStatusViews;
              return {
                id: a.id,
                title: title(a),
                detail: [
                  isStatus(a.network) ? contactOf(a.user) : nameOf(a.user),
                  n !== null && `${count(n)} déclarés`,
                ]
                  .filter(Boolean)
                  .join(" · "),
                badge: <Waiting at={a.submittedAt} />,
              };
            }}
            empty={
              view === "queue"
                ? {
                    icon: "at",
                    title: "Aucun compte à vérifier",
                    text: "Les prochains arrivent ici dès qu’un créateur ajoute un compte.",
                  }
                : { icon: "at", title: "Aucun refus automatique" }
            }
          >
            {file}
          </Desk>
        </>
      )}
    </div>
  );
}

function AccountFile({
  account: a,
  busy,
  canDecide,
  single,
  onReview,
}: {
  account: StaffAccount;
  busy: boolean;
  canDecide: boolean;
  single: boolean;
  onReview: (input: Review) => void;
}) {
  const status = isStatus(a.network);
  const least = minimum(a.network);
  const saved = status ? a.avgStatusViews : a.followers;
  // The count read or confirmed so far, else what the creator declared.
  const [audience, setAudience] = useState(
    String(saved ?? a.declaredFollowers ?? ""),
  );
  const [codeSeen, setCodeSeen] = useState(false);
  const [personSeen, setPersonSeen] = useState(false);
  const [written, setWritten] = useState<string | null>(null);
  const { ask, dialog } = useAsk();

  const n = audience === "" ? null : Number(audience);
  const few = n !== null && n < least;
  // The first rule that is not met says what to answer; the text can change.
  const reason = written ?? (few ? TOO_FEW : "");
  const ready = !few && n !== null && codeSeen && personSeen;

  function review(decision: Decision, why = reason) {
    onReview({
      status: decision,
      ...(decision !== "ELIGIBLE" && why.trim() ? { reason: why.trim() } : {}),
      ...(n === null ? {} : status ? { avgStatusViews: n } : { followers: n }),
    });
  }

  async function suspend() {
    const why = await ask({
      title: "Suspendre ce compte réseau ?",
      text: `${title(a)} ne recevra plus de tâches. Les gains déjà acquis restent à la personne.`,
      action: "Suspendre",
      danger: true,
      reason: { label: "Motif, lu par la personne" },
    });
    if (why) review("SUSPENDED", why);
  }

  const next = single ? "" : " et suivant";
  const refuse = (
    <button
      key="no"
      type="button"
      className={`small${ready ? " secondary" : ""}`}
      disabled={busy || reason.trim().length < 3}
      onClick={() => review("NOT_ELIGIBLE")}
    >
      Refuser{ready ? "" : next}
    </button>
  );
  const accept = (
    <button
      key="yes"
      type="button"
      className={`small${ready ? "" : " secondary"}`}
      disabled={busy || few || n === null}
      onClick={() => review("ELIGIBLE")}
    >
      Éligible{ready ? next : ""}
    </button>
  );
  const fix = (
    <button
      key="fix"
      type="button"
      className="small secondary"
      disabled={busy || reason.trim().length < 3}
      onClick={() => review("NEEDS_FIX")}
    >
      À corriger
    </button>
  );

  return (
    <section className="panel file">
      {dialog}
      <div className="panel-head">
        <div>
          <h2>{title(a)}</h2>
          <p className="muted">
            {nameOf(a.user)}
            {a.user.firstName && ` · ${contactOf(a.user)}`} ·{" "}
            {countryName(a.user.country)} ·{" "}
            <Link href={`/staff/createurs/${a.user.id}`}>voir le dossier</Link>
          </p>
        </div>
        {a.profileUrl && (
          <a
            className="button small secondary"
            href={a.profileUrl}
            target="_blank"
            rel="noreferrer"
          >
            Ouvrir le profil {NETWORK_LABELS[a.network]}
          </a>
        )}
      </div>

      {a.autoRejection && (
        <p className="note refused">
          <b>Refus automatique :</b> {AUTO_REJECTION_LABELS[a.autoRejection]}
        </p>
      )}
      {few && (
        <p className="note pending">
          <b>
            {unit(a.network, n)}, il en faut {count(least)}.
          </b>{" "}
          Confirme le nombre sur le profil.
        </p>
      )}

      <Facts
        lines={[
          ["État", ACCOUNT_STATUS_LABELS[a.status]],
          ["Motif actuel", a.statusReason],
          [
            "Déclaré par le créateur",
            a.declaredFollowers !== null && unit(a.network, a.declaredFollowers),
          ],
          [
            "Dernier relevé",
            saved !== null &&
              `${unit(a.network, saved)}${
                a.followersSource
                  ? ` (${FOLLOWERS_SOURCE_LABELS[a.followersSource]})`
                  : ""
              }`,
          ],
          [
            "Anonyme ?",
            a.notAnonymousConfirmed && "La personne affirme que non",
          ],
          [
            "Autres comptes",
            a.otherAccounts
              .map(
                (o) =>
                  `${NETWORK_LABELS[o.network]} (${ACCOUNT_STATUS_LABELS[o.status].toLowerCase()})`,
              )
              .join(", "),
          ],
        ]}
      />

      {canDecide ? (
        <>
          <div className="file-checks">
            <div>
              <span className="field-name">
                {status ? "Code reçu" : "Code dans la bio"}
              </span>
              <Tick checked={codeSeen} onChange={setCodeSeen}>
                {a.verificationCode} est visible
              </Tick>
            </div>
            <label>
              {status ? "Vues par statut" : "Abonnés vus"}
              <input
                type="number"
                min={0}
                inputMode="numeric"
                value={audience}
                onChange={(e) => setAudience(e.target.value)}
              />
            </label>
            <div>
              <span className="field-name">Nom ou visage visible</span>
              <Tick checked={personSeen} onChange={setPersonSeen}>
                Oui
              </Tick>
            </div>
          </div>
          <Reason
            label="Motif envoyé au créateur, sauf si le compte est éligible"
            ideas={[ANONYMOUS, LOST, TOO_FEW, NO_CODE]}
            value={reason}
            onChange={setWritten}
          />
          <div className="file-actions">
            {ready ? [accept, fix, refuse] : [refuse, fix, accept]}
            {a.status !== "SUSPENDED" && (
              <button
                type="button"
                className="link danger-link"
                disabled={busy}
                onClick={suspend}
              >
                Suspendre
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="muted">Lecture seule pour ton rôle.</p>
      )}
    </section>
  );
}
