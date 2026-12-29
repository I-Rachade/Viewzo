"use client";

import Link from "next/link";
import { ReactNode } from "react";
import { NETWORK_LABELS, UserView } from "@/lib/api";
import { TASK_LABELS } from "@/lib/creator";
import { day, formatFcfa, plural } from "@/lib/format";
import { Work } from "../_creator/use-creator";
import { Icon } from "../_shell/icons";
import { PageHead } from "../_ui/page-head";
import { Badge } from "../_ui/parts";
import { TaskThumb } from "../_ui/task";
import { FirstName } from "./first-name";

const COUNTRY_NAMES = new Intl.DisplayNames(["fr"], { type: "region" });

// What the lowest rate brings (CREATOR_RATE_PER_1000 in the API's pricing.ts).
const RATE = 450;
const EXAMPLE_VIEWS = 10_000;

interface Step {
  title: string;
  hint: string;
  done?: boolean;
  action?: ReactNode;
}

/** The home page until the first task is accepted: the way to the first pay. */
export function FirstSteps({ user, work }: { user: UserView; work: Work }) {
  const ready = work.accounts.some((a) => a.status === "ELIGIBLE");
  const checked = work.accounts.find((a) => a.status === "PENDING");
  const toFix = work.accounts.find((a) => a.status === "NEEDS_FIX");
  const verified = user.profiles.some((p) => p.level >= 2);
  const open = work.tasks.filter((t) => !t.locked);

  const steps: Step[] = [
    { title: "Créer ton compte", hint: "C’est fait", done: true },
    {
      title: "Ajouter un compte TikTok, Instagram ou WhatsApp",
      hint: ready
        ? "Il est vérifié"
        : toFix
          ? "Il y a une chose à corriger"
          : checked
            ? checked.reviewDueAt
              ? `L’équipe le vérifie, réponse au plus tard le ${day(checked.reviewDueAt)}`
              : "L’équipe le vérifie"
            : "2 minutes. L’équipe le vérifie sous 48 h.",
      done: ready,
      action:
        ready ? null : work.accounts.length ? (
          <Link
            className={`button small${toFix ? "" : " secondary"}`}
            href="/comptes"
          >
            {toFix ? "Corriger" : "Voir mon compte"}
          </Link>
        ) : (
          <Link className="button small" href="/comptes?ajouter=1">
            Ajouter mon compte
          </Link>
        ),
    },
    {
      title: "Accepter ta première tâche",
      hint: open.length
        ? `${plural(open.length, "tâche ouverte", "tâches ouvertes")} pour toi`
        : ready
          ? "Tu reçois une notification dès qu’il y en a une"
          : "S’ouvre dès que ton compte est vérifié",
      action: open.length > 0 && (
        <Link className="button small coral" href="/taches">
          Choisir
        </Link>
      ),
    },
    {
      title: "Vérifier ton identité",
      hint: verified ? "C’est fait" : "Nécessaire pour retirer ton argent",
      done: verified,
      action: !verified && (
        <Link className="button small secondary" href="/identite">
          Prendre de l’avance
        </Link>
      ),
    },
  ];
  const done = steps.filter((s) => s.done).length;
  const current = steps.findIndex((s) => !s.done);
  const waiting = [
    ...work.tasks.filter((t) => t.locked),
    ...work.closed,
  ].slice(0, 4);

  return (
    <div className="page">
      <PageHead
        title={user.firstName ? `Bienvenue ${user.firstName}` : "Bienvenue"}
        hint={
          <>
            Tu es le n° {user.priorityRank} au{" "}
            {COUNTRY_NAMES.of(user.country) ?? user.country}.{" "}
            {user.isFounder && <span className="pill">Badge Fondateur</span>}
          </>
        }
      />
      <FirstName />
      <div className="split wide-left">
        <section className="panel">
          <div className="panel-head">
            <h2>Ta première paie</h2>
            <span className="hint muted">
              {plural(done, "étape")} sur {steps.length}
            </span>
          </div>
          <div className="progress">
            <span style={{ width: `${(done / steps.length) * 100}%` }} />
          </div>
          <ol className="first-steps">
            {steps.map((s, i) => (
              <li
                key={s.title}
                className={s.done ? "done" : i === current ? "now" : ""}
                aria-current={i === current ? "step" : undefined}
              >
                <i aria-hidden="true">{s.done ? "✓" : i + 1}</i>
                <div>
                  <strong>{s.title}</strong>
                  <span>{s.hint}</span>
                </div>
                {s.action}
              </li>
            ))}
          </ol>
        </section>
        <div className="col">
          <section className="panel dark example">
            <span>Un exemple</span>
            <p>
              Tu publies le visuel d’une boutique sur TikTok et tu fais 10 000
              vues.
            </p>
            <strong className="big">
              {formatFcfa((EXAMPLE_VIEWS / 1000) * RATE)}
            </strong>
            <small>{formatFcfa(RATE)} pour 1 000 vues vérifiées</small>
          </section>
          <Link href="/aide" className="panel link-card">
            <Badge icon="help" />
            <div>
              <strong>Comment ça marche ?</strong>
              <span>Les réponses aux questions de tous</span>
            </div>
          </Link>
        </div>
      </div>
      {waiting.length > 0 && (
        <>
          <div className="panel-head">
            <h2 className="section">Ce qui t’attend</h2>
            <Link href="/taches">Voir ce qui les ouvre</Link>
          </div>
          <div className="cards">
            {waiting.map((t) => (
              <Link
                key={t.id}
                className="panel waiting-task"
                href={`/taches?reseau=${t.network}`}
              >
                <TaskThumb
                  network={t.network}
                  files={"files" in t.campaign ? t.campaign.files : []}
                  closed
                />
                <div>
                  <strong>{t.campaign.title}</strong>
                  <span>
                    {NETWORK_LABELS[t.network]} · {TASK_LABELS[t.contentType]}
                  </span>
                </div>
                <p>
                  <strong className="money">
                    {formatFcfa(t.creatorRatePer1000)}
                  </strong>
                  <span>pour 1 000 vues</span>
                </p>
                <Icon name="lock" size={18} />
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
