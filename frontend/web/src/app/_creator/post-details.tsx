"use client";

import { CreatorAssignment, NETWORK_LABELS } from "@/lib/api";
import { captureSteps } from "@/lib/creator";
import { count, day, formatFcfa, stop } from "@/lib/format";
import { FileInput } from "../_ui/file-input";
import { BriefLines } from "../_ui/task";
import { DisputeBox } from "../dispute-box";

const SAID = { done: "envoyée", now: "à envoyer", missed: "manquée", next: "à venir" };

/** The dated screenshots, as a row of bars. */
export function Steps({ post }: { post: CreatorAssignment }) {
  const steps = captureSteps(post);
  if (!steps.length) return null;
  return (
    <ol className="capture-steps" aria-label="Captures à envoyer">
      {steps.map((s) => (
        <li key={s.name} className={s.state}>
          <strong>{s.name}</strong>
          <span>
            {s.hint}
            {!Object.values(SAID).includes(s.hint) && (
              <span className="sr-only">, {SAID[s.state]}</span>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Everything about a post already sent. */
export function PostDetails({
  post,
  onSent,
  onLink,
  onFile,
}: {
  post: CreatorAssignment;
  onSent: (message: string) => void;
  onLink: () => void;
  onFile: (file: File) => void;
}) {
  const refused = post.reviewStatus === "REJECTED";
  const decided = refused || post.reviewStatus === "VALIDATED";
  const statut = post.task.network === "WHATSAPP_STATUS";
  const open = post.status === "SUBMITTED" && !refused;
  const shots = post.proofs.filter((p) => p.fileUrl);
  // A screenshot can come while a step is still to come.
  const waiting = captureSteps(post).some((s) => s.state === "next" || s.state === "now");
  return (
    <div className="stack">
      <dl className="kv">
        <div>
          <dt>Réseau</dt>
          <dd>
            {post.postUrl ? (
              <a href={post.postUrl} target="_blank" rel="noreferrer">
                Voir sur {NETWORK_LABELS[post.task.network]}
              </a>
            ) : (
              NETWORK_LABELS[post.task.network]
            )}
          </dd>
        </div>
        <div>
          <dt>Tarif</dt>
          <dd>{formatFcfa(post.task.creatorRatePer1000)} pour 1 000 vues</dd>
        </div>
        {post.declaredViews != null && (
          <div>
            <dt>Vues envoyées</dt>
            <dd>{count(post.declaredViews)}</dd>
          </div>
        )}
        {decided && (
          <div>
            <dt>Vues validées</dt>
            <dd>{count(post.validViews)}</dd>
          </div>
        )}
        {decided && (
          <div>
            <dt>Gagné</dt>
            <dd className="money">{formatFcfa(post.earned)}</dd>
          </div>
        )}
      </dl>
      {post.reviewReason && (
        <p className={`note${refused ? " refused" : ""}`}>{post.reviewReason}</p>
      )}
      {post.reviewStatus === "VALIDATED" && post.validViews < post.minPaidViews && (
        <p className="note pending">
          Le paiement commence à {count(post.minPaidViews)} vues validées.
        </p>
      )}
      <Steps post={post} />
      {post.capturePlan && !refused && (
        <p className="hint">
          Garde ta publication en ligne 30 jours. Si elle disparaît avant, les
          gains encore retenus sont perdus.
          {post.onlineCheck?.doneAt &&
            ` Contrôle fait le ${stop(day(post.onlineCheck.doneAt))}`}
        </p>
      )}
      {open && waiting && (
        <FileInput
          label="Envoyer une capture"
          hint="Montre l’écran entier, avec le nombre de vues"
          accept="image/jpeg,image/png,image/webp"
          onFiles={([file]) => file && onFile(file)}
        />
      )}
      {open && !statut && !decided && (
        <button className="link start" onClick={onLink}>
          Changer le lien de la publication
        </button>
      )}
      {shots.length > 0 && (
        <div className="shots">
          {shots.map((p) => (
            <a key={p.id} className="shot-link" href={p.fileUrl!} target="_blank" rel="noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.fileUrl!} alt="" loading="lazy" />
              <span>
                {p.declaredViews != null && `${count(p.declaredViews)} vues · `}
                {day(p.uploadedAt)}
              </span>
            </a>
          ))}
        </div>
      )}
      <details className="fold">
        <summary>Revoir ce que la marque attend</summary>
        <BriefLines brief={post.task.campaign} />
      </details>
      {post.status === "SUBMITTED" && (
        <DisputeBox
          postId={post.id}
          dispute={post.dispute}
          canOpen={
            decided &&
            (!post.dispute ||
              (post.dispute.status === "RESOLVED" &&
                post.dispute.side !== "CREATOR"))
          }
          prompt={
            refused
              ? "Pourquoi le refus n’est-il pas juste ?"
              : "Combien de vues as-tu, et où le voit-on ?"
          }
          onOpened={onSent}
        />
      )}
    </div>
  );
}
