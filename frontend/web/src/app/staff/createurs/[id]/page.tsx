"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  ACCOUNT_STATUS_LABELS,
  contactOf,
  CreatorFile,
  CreatorSpecialty,
  DISPUTE_OUTCOME_LABELS,
  formatFcfa,
  NETWORK_LABELS,
  PAYMENT_STATUS_LABELS,
  PostAction,
  SPECIALTY_LABELS,
  staffApi,
  staffPostsApi,
  STATUS_LABELS,
} from "@/lib/api";
import { CAMPAIGN_TONES } from "@/lib/campaigns";
import { count, day, nearDay, plural } from "@/lib/format";
import { IconName } from "../../../_shell/icons";
import { Filters } from "../../../_ui/filters";
import { PageHead } from "../../../_ui/page-head";
import { Kpi, Row, Tone } from "../../../_ui/parts";
import { countryName } from "../../../country-select";
import { LoadingCard } from "../../../loading-card";
import { Toast } from "../../../toast";
import { useAsk } from "../../_sections/ask";
import { Facts, StaffSearch } from "../../_sections/parts";
import { useMember } from "../../_sections/use-staff";

export default function PersonPage() {
  const { id } = useParams<{ id: string }>();
  const me = useMember();
  if (!me) return <LoadingCard />;
  return (
    <Person
      key={id}
      id={id}
      canDecide={me.moderates && id !== me.id}
      refresh={me.refresh}
    />
  );
}

type Part = "ALL" | "POSTS" | "MONEY" | "DECISIONS";
interface Event {
  key: string;
  at: string;
  part: Exclude<Part, "ALL">;
  icon: IconName;
  tone: Tone;
  title: string;
  detail: string;
  link?: string;
}

const REVIEWS: Record<PostAction, [string, Tone]> = {
  VIEWS: ["Vues validées", "paid"],
  VALIDATE: ["Publication validée", "paid"],
  NEEDS_FIX: ["Correction demandée", "pending"],
  REJECT: ["Publication refusée", "refused"],
  SUSPEND_ACCOUNT: ["Compte réseau suspendu", "refused"],
  STILL_ONLINE: ["Toujours en ligne à 30 jours", "paid"],
  REMOVED: ["Publication supprimée avant 30 jours", "refused"],
};

const IDENTITY: Record<string, [string, Tone]> = {
  APPROVED: ["Identité vérifiée", "paid"],
  DECLINED: ["Identité refusée", "refused"],
  IN_REVIEW: ["Identité à revoir par l’équipe", "pending"],
  ABANDONED: ["Vérification d’identité à refaire", "pending"],
};

/** Everything that happened, newest first. */
function eventsOf(file: CreatorFile): Event[] {
  const said = (...parts: (string | null | false | undefined)[]) =>
    parts.filter(Boolean).join(" · ");
  const posts = new Map(file.posts.map((p) => [p.id, p]));
  return [
    ...file.posts
      .filter((p) => p.submittedAt)
      .map((p) => ({
        key: `p-${p.id}`,
        at: p.submittedAt!,
        part: "POSTS" as const,
        icon: "list" as const,
        tone: "accent" as const,
        title: "Publication envoyée",
        detail: said(
          p.campaign.title,
          NETWORK_LABELS[p.network],
          p.latestViews !== null && `${count(p.latestViews)} vues déclarées`,
        ),
        link: `/staff/publications/${p.id}`,
      })),
    ...file.reviews.map((r) => {
      const p = posts.get(r.assignmentId);
      const [title, tone] = REVIEWS[r.action];
      return {
        key: `r-${r.id}`,
        at: r.createdAt,
        part: "POSTS" as const,
        icon: tone === "paid" ? ("check" as const) : ("photo" as const),
        tone,
        title,
        detail: said(
          p?.campaign.title,
          r.action === "VALIDATE" && p && `${count(p.validViews)} vues`,
          r.reason,
          r.by && `par ${r.by}`,
        ),
        link: `/staff/publications/${r.assignmentId}`,
      };
    }),
    ...file.payouts.map((p) => ({
      key: `w-${p.id}`,
      at: p.createdAt,
      part: "MONEY" as const,
      icon: "card" as const,
      tone:
        p.status === "SUCCEEDED"
          ? ("paid" as const)
          : p.status === "REJECTED" || p.status === "FAILED"
            ? ("refused" as const)
            : ("pending" as const),
      title: `Retrait · ${PAYMENT_STATUS_LABELS[p.status].toLowerCase()}`,
      detail: said(
        `${formatFcfa(p.amount)} vers ${[p.operator, p.phone].filter(Boolean).join(" ")}`,
        p.failureReason,
      ),
    })),
    ...file.campaigns
      .filter((c) => c.fundedAt)
      .map((c) => ({
        key: `c-${c.id}`,
        at: c.fundedAt!,
        part: "MONEY" as const,
        icon: "megaphone" as const,
        tone: "accent" as const,
        title: "Campagne payée",
        detail: said(c.title, formatFcfa(c.budget)),
      })),
    ...file.accountReviews.map((r) => ({
      key: `a-${r.id}`,
      at: r.createdAt,
      part: "DECISIONS" as const,
      icon: "at" as const,
      tone:
        r.status === "ELIGIBLE"
          ? ("paid" as const)
          : r.status === "NEEDS_FIX" || r.status === "PENDING"
            ? ("pending" as const)
            : ("refused" as const),
      title: `Compte ${NETWORK_LABELS[r.network]} · ${ACCOUNT_STATUS_LABELS[r.status].toLowerCase()}`,
      detail: said(r.reason, r.by ? `par ${r.by}` : "décidé par Viewzo"),
    })),
    ...file.identityChecks.map((i) => {
      const [title, tone] = IDENTITY[i.status] ?? ["Vérification d’identité", "neutral"];
      return {
        key: `i-${i.id}`,
        at: i.reviewedAt ?? i.updatedAt,
        part: "DECISIONS" as const,
        icon: "shield" as const,
        tone,
        title,
        detail: said(i.reason),
      };
    }),
    ...file.disputes.map((d) => ({
      key: `d-${d.id}`,
      at: d.decidedAt ?? d.createdAt,
      part: "DECISIONS" as const,
      icon: "alert" as const,
      tone: d.status === "OPEN" ? ("pending" as const) : ("neutral" as const),
      title:
        d.status === "OPEN"
          ? "Litige ouvert"
          : `Litige · ${DISPUTE_OUTCOME_LABELS[d.outcome ?? "KEEP"].toLowerCase()}`,
      detail: said(d.campaign, d.reason),
    })),
  ].sort((a, b) => b.at.localeCompare(a.at));
}

/** Everything the team knows about one person. */
function Person({
  id,
  canDecide,
  refresh,
}: {
  id: string;
  canDecide: boolean;
  refresh: () => void;
}) {
  const [file, setFile] = useState<CreatorFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [part, setPart] = useState<Part>("ALL");
  const [shown, setShown] = useState(15);
  const { ask, dialog } = useAsk();

  const load = useCallback(
    () =>
      staffPostsApi.creator(id).then(setFile, (e) => setError((e as Error).message)),
    [id],
  );
  useEffect(() => {
    void load();
  }, [load]);

  if (!file) {
    return error ? (
      <div className="page">
        <PageHead title="Dossier">
          <StaffSearch />
        </PageHead>
        <p className="note refused" role="alert">
          {error}
        </p>
      </div>
    ) : (
      <LoadingCard />
    );
  }

  async function run(action: () => Promise<unknown>, done: string) {
    setError(null);
    try {
      await action();
      await load();
      refresh();
      setToast(done);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const name = file.verifiedName ?? file.firstName ?? contactOf(file);
  const creator = file.profiles.find((p) => p.type === "CREATOR");
  const advertiser = file.profiles.find((p) => p.type === "ADVERTISER");
  const sent = file.posts.filter((p) => p.status === "SUBMITTED");
  const valid = sent.filter((p) => p.reviewStatus === "VALIDATED").length;
  const judged = valid + sent.filter((p) => p.reviewStatus === "REJECTED").length;
  const views = file.posts.reduce((sum, p) => sum + p.validViews, 0);
  const risk = Math.max(0, ...sent.slice(0, 10).map((p) => p.riskScore));
  const suspended =
    file.accounts.length > 0 && file.accounts.every((a) => a.status === "SUSPENDED");
  const identity =
    file.identityChecks.find((i) => i.status === "APPROVED") ?? file.identityChecks[0];
  const [idText, idTone] = identity
    ? (IDENTITY[identity.status] ?? ["Identité non vérifiée", "neutral"])
    : ["Identité non vérifiée", "neutral"];
  const events = eventsOf(file).filter((e) => part === "ALL" || e.part === part);
  const spent = file.campaigns.reduce((sum, c) => sum + c.spent, 0);

  async function write() {
    const text = await ask({
      title: `Écrire à ${file!.firstName ?? name}`,
      text: "Le message arrive dans ses notifications Viewzo, signé par l’équipe.",
      action: "Envoyer",
      reason: { label: "Message" },
    });
    if (text) void run(() => staffApi.writeTo(id, text), "Message envoyé");
  }
  async function note() {
    const text = await ask({
      title: "Ajouter une note",
      text: "Seule l’équipe la lit dans Viewzo. Elle fait partie de ses données : la personne la reçoit si elle demande une copie.",
      action: "Ajouter",
      reason: { label: "Note" },
    });
    if (text) void run(() => staffApi.addNote(id, text), "Note ajoutée");
  }
  async function suspend() {
    const text = await ask(
      suspended
        ? {
            title: "Lever la suspension ?",
            text: "Ses comptes réseaux repassent en vérification.",
            action: "Lever la suspension",
            reason: { label: "Raison, gardée au journal" },
          }
        : {
            title: `Suspendre ${name} ?`,
            text: "Tous ses comptes réseaux s’arrêtent : plus aucune tâche. Ses gains restent à la personne.",
            action: "Suspendre",
            danger: true,
            reason: { label: "Motif, lu par la personne" },
          },
    );
    if (!text) return;
    void run(
      () => (suspended ? staffApi.restore(id, text) : staffApi.suspend(id, text)),
      suspended ? "Suspension levée" : "Personne suspendue",
    );
  }

  return (
    <div className="page">
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
      {dialog}
      <PageHead
        title={name}
        hint={
          <span className="with-pill">
            {[
              creator && `Créateur niveau ${creator.level}`,
              advertiser && `Annonceur niveau ${advertiser.level}`,
              `n° ${file.priorityRank} (${countryName(file.country)})`,
              contactOf(file),
              `inscrit le ${day(file.createdAt)}`,
            ]
              .filter(Boolean)
              .join(" · ")}
            <span className={`pill ${idTone}`}>{idText}</span>
            {suspended && <span className="pill refused">Suspendu</span>}
          </span>
        }
      >
        <button type="button" className="small secondary" onClick={write}>
          Écrire
        </button>
        <button type="button" className="small secondary" onClick={note}>
          Ajouter une note
        </button>
        {canDecide && file.accounts.length > 0 && (
          <button
            type="button"
            className={`small secondary${suspended ? "" : " danger-link"}`}
            onClick={suspend}
          >
            {suspended ? "Lever la suspension" : "Suspendre"}
          </button>
        )}
      </PageHead>
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}

      <div className="kpis">
        {creator || !advertiser ? (
          <>
            <Kpi
              label="Gagné"
              value={formatFcfa(file.earned)}
              hint={`${formatFcfa(file.available)} disponibles`}
            />
            <Kpi label="Vues validées" value={count(views)} />
            <Kpi
              label="Validées"
              value={judged ? `${valid} sur ${judged}` : "–"}
              hint={
                sent.length > judged
                  ? plural(sent.length - judged, "publication en cours", "publications en cours")
                  : undefined
              }
            />
            <Kpi
              label="Risque"
              value={
                !sent.length
                  ? "–"
                  : risk >= 50
                    ? "Élevé"
                    : risk >= 30
                      ? "Moyen"
                      : "Faible"
              }
              hint={
                file.devices
                  ? file.devices === 1
                    ? "1 seul appareil"
                    : `${file.devices} appareils`
                  : undefined
              }
            />
          </>
        ) : (
          <>
            <Kpi label="Solde" value={formatFcfa(file.available)} />
            <Kpi label="Campagnes" value={count(file.campaigns.length)} />
            <Kpi label="Dépensé" value={formatFcfa(spent)} />
            <Kpi
              label="Actives"
              value={count(file.campaigns.filter((c) => c.status === "ACTIVE").length)}
            />
          </>
        )}
      </div>

      {file.sharedDevice.length > 0 && (
        <p className="note refused">
          <b>Même téléphone ou même connexion que : </b>
          {file.sharedDevice.map((u, i) => (
            <span key={u.id}>
              {i > 0 && ", "}
              <Link href={`/staff/createurs/${u.id}`}>
                {u.firstName ?? contactOf(u)}
              </Link>
            </span>
          ))}
        </p>
      )}

      <div className="split">
        <div className="col">
          {file.notes.length > 0 && (
            <section className="panel">
              <h2>Notes de l’équipe</h2>
              <ol className="story">
                {file.notes.map((n) => (
                  <li key={n.id}>
                    <time>
                      {nearDay(n.at)}
                      {n.by && ` · ${n.by}`}
                    </time>
                    <span className="said">{n.body}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <section className="panel">
            <h2>Tout l’historique</h2>
            <Filters
              label="Historique affiché"
              value={part}
              onChange={(p) => {
                setPart(p);
                setShown(15);
              }}
              options={[
                { key: "ALL", label: "Tout" },
                { key: "POSTS", label: "Publications" },
                { key: "MONEY", label: "Argent" },
                { key: "DECISIONS", label: "Décisions" },
              ]}
            />
            {events.length ? (
              <ul className="list">
                {events.slice(0, shown).map((e) => (
                  <Row
                    key={e.key}
                    icon={e.icon}
                    tone={e.tone}
                    title={e.link ? <Link href={e.link}>{e.title}</Link> : e.title}
                    detail={e.detail}
                  >
                    <small className="muted">{nearDay(e.at)}</small>
                  </Row>
                ))}
              </ul>
            ) : (
              <p className="muted">Rien pour le moment.</p>
            )}
            {events.length > shown && (
              <button
                type="button"
                className="secondary"
                onClick={() => setShown(shown + 30)}
              >
                Voir plus
              </button>
            )}
          </section>
        </div>

        <div className="col">
          {(creator || file.accounts.length > 0) && (
            <section className="panel">
              <h2>Comptes</h2>
              {file.accounts.length ? (
                <ul className="list">
                  {file.accounts.map((a) => {
                    const n = a.network === "WHATSAPP_STATUS" ? a.avgStatusViews : a.followers;
                    return (
                      <Row
                        key={a.id}
                        title={`${NETWORK_LABELS[a.network]}${n !== null ? ` · ${count(n)}${a.network === "WHATSAPP_STATUS" ? " vues" : ""}` : ""}`}
                        detail={[
                          a.network !== "WHATSAPP_STATUS" && `@${a.handle.replace(/^@/, "")}`,
                          a.statusReason,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      >
                        <span
                          className={`pill ${
                            a.status === "ELIGIBLE"
                              ? "paid"
                              : a.status === "PENDING"
                                ? ""
                                : a.status === "NEEDS_FIX"
                                  ? "pending"
                                  : "refused"
                          }`}
                        >
                          {ACCOUNT_STATUS_LABELS[a.status]}
                        </span>
                      </Row>
                    );
                  })}
                </ul>
              ) : (
                <p className="muted">Aucun compte ajouté.</p>
              )}
            </section>
          )}
          {file.campaigns.length > 0 && (
            <section className="panel">
              <h2>Campagnes</h2>
              <ul className="list">
                {file.campaigns.slice(0, 10).map((c) => (
                  <Row
                    key={c.id}
                    title={c.title}
                    detail={`#${c.code} · ${formatFcfa(c.budget)}`}
                  >
                    <span className={`pill ${CAMPAIGN_TONES[c.status]}`}>
                      {STATUS_LABELS[c.status]}
                    </span>
                  </Row>
                ))}
              </ul>
            </section>
          )}
          {creator && (
            <section className="panel">
              <h2>Profil</h2>
              {file.skills ? (
                <Facts
                  lines={[
                    [
                      "Sait faire",
                      file.skills.specialties
                        .map((s) => SPECIALTY_LABELS[s as CreatorSpecialty] ?? s)
                        .join(", "),
                    ],
                    ["Parle", file.skills.languages.join(", ")],
                    ["Visage", file.skills.showsFace ? "se montre" : "ne se montre pas"],
                    [
                      "Zones",
                      [
                        ...file.skills.countries.map(countryName),
                        ...file.skills.cities,
                      ].join(", "),
                    ],
                    [
                      "Rythme",
                      `${plural(file.skills.tasksPerWeek, "tâche")} par semaine`,
                    ],
                  ]}
                />
              ) : (
                <p className="muted">Compétences pas encore remplies.</p>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
