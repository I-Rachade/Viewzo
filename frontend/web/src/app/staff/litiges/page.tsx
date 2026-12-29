"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import {
  DISPUTE_OUTCOME_LABELS,
  DisputeOutcome,
  formatFcfa,
  MIN_PAID_VIEWS,
  nameOf,
  NETWORK_LABELS,
  REVIEW_STATUS_LABELS,
  StaffDispute,
  staffDisputesApi,
} from "@/lib/api";
import { gain } from "@/lib/creator";
import { count, dayTime, plural } from "@/lib/format";
import { Icon } from "../../_shell/icons";
import { Filters } from "../../_ui/filters";
import { PageHead } from "../../_ui/page-head";
import { LoadingCard } from "../../loading-card";
import { Desk, Facts, StaffSearch, Waiting } from "../_sections/parts";
import { useQueue } from "../_sections/use-queue";
import { useMember } from "../_sections/use-staff";

// Promised to both sides.
const PROMISED_HOURS = 72;

export default function DisputesPage() {
  const me = useMember();
  if (!me) return <LoadingCard />;
  return <Disputes canDecide={me.moderates} refresh={me.refresh} />;
}

function Disputes({
  canDecide,
  refresh,
}: {
  canDecide: boolean;
  refresh: () => void;
}) {
  const [view, setView] = useState<"OPEN" | "RESOLVED">("OPEN");
  const load = useCallback(
    () => staffDisputesApi.list(view).then((r) => r.items),
    [view],
  );
  const queue = useQueue(load, refresh);
  return (
    <div className="page">
      <PageHead
        title="Litiges"
        hint={
          queue.items && view === "OPEN"
            ? plural(queue.items.length, "ouvert")
            : undefined
        }
      >
        <StaffSearch />
      </PageHead>
      {queue.error && (
        <p className="note refused" role="alert">
          {queue.error}
        </p>
      )}
      <Filters
        label="Litiges affichés"
        value={view}
        onChange={setView}
        options={[
          { key: "OPEN", label: "Ouverts" },
          { key: "RESOLVED", label: "Tranchés" },
        ]}
      />
      <Desk
        key={view}
        label="Litiges"
        items={queue.items}
        line={(d) => ({
          id: d.id,
          title: `${nameOf(d.post.creator)} · ${d.post.campaign.title}`,
          detail: NETWORK_LABELS[d.post.network],
          badge:
            d.status === "OPEN" ? (
              <Waiting at={d.createdAt} promised={PROMISED_HOURS} />
            ) : (
              <span className="pill neutral">
                {DISPUTE_OUTCOME_LABELS[d.outcome ?? "KEEP"]}
              </span>
            ),
        })}
        empty={
          view === "OPEN"
            ? {
                icon: "alert",
                title: "Aucun litige ouvert",
                text: "Un créateur ou un annonceur peut contester une décision. Sa demande arrive ici.",
              }
            : { icon: "alert", title: "Aucun litige tranché" }
        }
      >
        {(d) => (
          <DisputeFile
            dispute={d}
            busy={queue.busy}
            canDecide={canDecide}
            onDecide={(input) =>
              queue.act(() => staffDisputesApi.decide(d.id, input))
            }
          />
        )}
      </Desk>
    </div>
  );
}

const what = (d: StaffDispute) =>
  d.side === "ADVERTISER"
    ? "une publication"
    : d.post.reviewStatus === "REJECTED"
      ? "un refus"
      : "le nombre de vues";

function DisputeFile({
  dispute: d,
  busy,
  canDecide,
  onDecide,
}: {
  dispute: StaffDispute;
  busy: boolean;
  canDecide: boolean;
  onDecide: (input: Parameters<typeof staffDisputesApi.decide>[1]) => void;
}) {
  const p = d.post;
  const creator = nameOf(p.creator);
  const brand = p.campaign.advertiser.firstName ?? "L’annonceur";
  const refused = p.reviewStatus === "REJECTED";
  // Only what can still be done, with what it does to the money.
  const outcomes: { key: DisputeOutcome; title: string; text: string }[] = [
    ...(p.canSetViews
      ? [
          {
            key: "SET_VIEWS" as const,
            title: refused ? "Rétablir les vues" : "Corriger les vues",
            text: "Tu indiques le total, le créateur est payé sur ce nombre.",
          },
        ]
      : []),
    {
      key: "KEEP",
      title: refused ? "Maintenir le refus" : "Maintenir la décision",
      text: refused
        ? "Rien n’est payé, l’annonceur garde son budget."
        : p.earned
          ? `Les ${formatFcfa(p.earned)} gelés reviennent au créateur.`
          : "Rien ne change pour l’argent.",
    },
    ...(refused
      ? []
      : [
          {
            key: "REJECT_POST" as const,
            title: "Refuser la publication",
            text: p.earned
              ? `Les ${formatFcfa(p.earned)} gelés retournent au budget de l’annonceur.`
              : "Rien n’est payé, l’annonceur garde son budget.",
          },
        ]),
  ];
  const [outcome, setOutcome] = useState<DisputeOutcome | null>(null);
  const [views, setViews] = useState(
    String(Math.max(p.latestViews ?? 0, p.validViews)),
  );
  const [reason, setReason] = useState("");
  const total = Number(views);
  const ready =
    outcome &&
    reason.trim().length >= 3 &&
    (outcome !== "SET_VIEWS" || total > p.validViews);

  return (
    <section className="panel file">
      <div className="panel-head">
        <div>
          <h2>
            {d.side === "CREATOR" ? creator : brand} conteste {what(d)}
          </h2>
          <p className="muted">
            {p.campaign.title} · {NETWORK_LABELS[p.network]} ·{" "}
            {formatFcfa(p.earned)} gelés ·{" "}
            <Link href={`/staff/publications/${p.id}`}>ouvrir le dossier</Link>
          </p>
        </div>
        {p.postUrl && (
          <a
            className="button small secondary"
            href={p.postUrl}
            target="_blank"
            rel="noreferrer"
          >
            Voir la publication
          </a>
        )}
      </div>

      <div className="versions">
        <div className="inset">
          <strong>
            Ce que dit {d.side === "CREATOR" ? "le créateur" : "l’annonceur"}
          </strong>
          <p>« {d.reason} »</p>
          <small className="muted">{dayTime(d.createdAt)}</small>
        </div>
        <div className="inset">
          <strong>Ce qu’a vu l’équipe</strong>
          <p>
            {p.reviewReason ??
              (refused
                ? "Publication refusée, sans motif écrit."
                : `${count(p.validViews)} vues validées.`)}
          </p>
          <small className="muted">
            {REVIEW_STATUS_LABELS[p.reviewStatus]} · {count(p.validViews)} vues
            validées
          </small>
        </div>
        <div className="inset">
          <strong>Dernière capture</strong>
          {p.proof?.fileUrl ? (
            <a
              className="version-shot"
              href={p.proof.fileUrl}
              target="_blank"
              rel="noreferrer"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.proof.fileUrl} alt="Dernière capture du créateur" />
            </a>
          ) : (
            <span className="no-picture">
              <Icon name="photo" size={28} />
              {p.proof?.fileErasedAt ? "Capture effacée" : "Aucune capture"}
            </span>
          )}
          <small className="muted">
            {p.latestViews !== null && `${count(p.latestViews)} vues déclarées`}
          </small>
        </div>
      </div>

      {d.status === "RESOLVED" ? (
        <Facts
          lines={[
            ["Décision", DISPUTE_OUTCOME_LABELS[d.outcome ?? "KEEP"]],
            ["Explication", d.decisionReason],
            ["Tranché le", d.decidedAt && dayTime(d.decidedAt)],
          ]}
        />
      ) : canDecide ? (
        <>
          <h2>Décider</h2>
          <div className="choices outcomes" role="group" aria-label="Décision">
            {outcomes.map((o) => (
              <button
                key={o.key}
                type="button"
                className="choice"
                aria-pressed={outcome === o.key}
                onClick={() => setOutcome(o.key)}
              >
                <strong>{o.title}</strong>
                <span>{o.text}</span>
              </button>
            ))}
          </div>
          {!p.canSetViews && (
            <p className="muted">
              Les vues ne changent plus : la campagne est finie et le reste du
              budget est rendu à l’annonceur.
            </p>
          )}
          {outcome === "SET_VIEWS" && (
            <label>
              Total de vues à payer
              <input
                type="number"
                min={p.validViews}
                inputMode="numeric"
                value={views}
                onChange={(e) => setViews(e.target.value)}
              />
              <span className="hint">
                {total > p.validViews && total < MIN_PAID_VIEWS
                  ? `Sous ${MIN_PAID_VIEWS} vues, rien n’est payé.`
                  : total > p.validViews
                  ? `Gain total : ${formatFcfa(gain(total, p.creatorRatePer1000))}, dont ${formatFcfa(p.earned)} déjà comptés.`
                  : `Il faut plus que les ${count(p.validViews)} vues déjà validées.`}
              </span>
            </label>
          )}
          <label>
            Explication, lue par les deux parties
            <textarea
              rows={3}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="file-actions">
            <button
              type="button"
              className="small"
              disabled={busy || !ready}
              onClick={() =>
                outcome &&
                onDecide({
                  outcome,
                  reason: reason.trim(),
                  ...(outcome === "SET_VIEWS" ? { views: total } : {}),
                })
              }
            >
              Envoyer la décision
            </button>
            <small className="muted">
              Réponse promise en {PROMISED_HOURS} h aux deux parties. Une
              décision envoyée est définitive.
            </small>
          </div>
        </>
      ) : (
        <p className="muted">Lecture seule pour ton rôle.</p>
      )}
    </section>
  );
}
