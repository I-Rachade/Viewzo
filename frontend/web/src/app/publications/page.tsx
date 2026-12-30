"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import {
  CreatorAssignment,
  NETWORK_LABELS,
  REVIEW_STATUS_LABELS,
  REVIEW_STATUS_TONES,
} from "@/lib/api";
import { captureSteps, groupOf, PostGroup } from "@/lib/creator";
import { count, day, formatFcfa, plural } from "@/lib/format";
import { CaptureForm, LinkForm } from "../_creator/send-post";
import { PostDetails, Steps } from "../_creator/post-details";
import { useWork } from "../_creator/use-creator";
import { useSession } from "../_shell/session";
import { CopyButton } from "../_ui/copy";
import { FileInput } from "../_ui/file-input";
import { Filters } from "../_ui/filters";
import { Modal } from "../_ui/modal";
import { PageHead } from "../_ui/page-head";
import { Empty } from "../_ui/parts";
import { BriefLines, Downloads } from "../_ui/task";
import { VerifiedTag } from "../_ui/verified-seal";
import { LoadingCard } from "../loading-card";
import { Toast } from "../toast";

const TABS: { key: PostGroup; label: string }[] = [
  { key: "todo", label: "À faire" },
  { key: "review", label: "En vérification" },
  { key: "valid", label: "Validées" },
  { key: "done", label: "Terminées" },
];

type Window =
  | { kind: "link" | "details"; post: CreatorAssignment }
  | { kind: "capture"; post: CreatorAssignment; file: File };

// "Mes publications": what needs an action first, the rest put away.
export default function PostsPage() {
  const router = useRouter();
  const query = useSearchParams();
  const { refreshUnread } = useSession();
  const { work, error, reload } = useWork();
  const [open, setOpen] = useState<Window | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const groups = useMemo(() => {
    const out: Record<PostGroup, CreatorAssignment[]> = {
      todo: [],
      review: [],
      valid: [],
      done: [],
    };
    for (const p of work?.posts ?? []) out[groupOf(p)].push(p);
    // To correct, then screenshots to send, then posts to make.
    const rank = (p: CreatorAssignment) =>
      p.reviewStatus === "NEEDS_FIX" ? 0 : p.status === "SUBMITTED" ? 1 : 2;
    out.todo.sort((a, b) => rank(a) - rank(b));
    return out;
  }, [work]);

  if (!work) return error ? <p className="error">{error}</p> : <LoadingCard />;

  const wanted = query.get("etat") as PostGroup | null;
  const accepted = query.get("acceptee") === "1";
  const tab =
    wanted && wanted in groups
      ? wanted
      : (TABS.find((t) => groups[t.key].length)?.key ?? "todo");

  function sent(message: string) {
    setOpen(null);
    setToast(message);
    refreshUnread();
    void reload();
  }

  const list = groups[tab];
  return (
    <div className="page">
      {(toast || accepted) && (
        <Toast
          message={toast ?? "Tâche acceptée. Elle est ici, à publier."}
          onDone={() => {
            setToast(null);
            if (accepted) router.replace("/publications", { scroll: false });
          }}
        />
      )}
      <PageHead
        title="Mes publications"
        hint={
          groups.todo.length
            ? `${groups.todo.length} ${groups.todo.length > 1 ? "demandent" : "demande"} une action`
            : work.posts.length
              ? "Rien à faire pour l’instant"
              : undefined
        }
      />

      {work.posts.length === 0 ? (
        <section className="panel">
          <Empty icon="list" title="Aucune publication pour l’instant">
            <p>
              Choisis une tâche et accepte-la : elle arrive ici, avec ce qu’il
              faut publier.
            </p>
            <Link className="button" href="/taches">
              Voir les tâches
            </Link>
          </Empty>
        </section>
      ) : (
        <Filters
          label="État"
          value={tab}
          onChange={(t) => router.replace(`/publications?etat=${t}`, { scroll: false })}
          options={TABS.map((t) => ({ ...t, count: groups[t.key].length }))}
        />
      )}

      {work.posts.length > 0 && list.length === 0 && (
        <section className="panel">
          <Empty
            icon="check"
            title={tab === "todo" ? "Tout est à jour" : "Rien ici pour l’instant"}
          />
        </section>
      )}

      {tab === "todo" ? (
        <div className="cards">
          {list.map((p) => (
            <TodoCard key={p.id} post={p} onOpen={setOpen} />
          ))}
        </div>
      ) : (
        list.length > 0 && (
          <PostTable posts={list} tab={tab} onOpen={(post) => setOpen({ kind: "details", post })} />
        )
      )}

      {open && (
        <Modal
          title={
            open.kind === "link"
              ? "Envoyer le lien"
              : open.kind === "capture"
                ? "Envoyer la capture"
                : open.post.task.campaign.title
          }
          onClose={() => setOpen(null)}
        >
          {open.kind === "link" && (
            <LinkForm post={open.post} onSent={() => sent("Lien envoyé. L’équipe regarde ta publication.")} />
          )}
          {open.kind === "capture" && (
            <CaptureForm
              post={open.post}
              file={open.file}
              onSent={() => sent("Capture envoyée")}
            />
          )}
          {open.kind === "details" && (
            <PostDetails
              post={open.post}
              onSent={sent}
              onLink={() => setOpen({ kind: "link", post: open.post })}
              onFile={(file) => setOpen({ kind: "capture", post: open.post, file })}
            />
          )}
        </Modal>
      )}
    </div>
  );
}

/** A post that waits for its creator: the reason, where it stands, one action. */
function TodoCard({
  post,
  onOpen,
}: {
  post: CreatorAssignment;
  onOpen: (w: Window) => void;
}) {
  const { task } = post;
  const statut = task.network === "WHATSAPP_STATUS";
  const toPost = post.status === "ACCEPTED";
  const fix = post.reviewStatus === "NEEDS_FIX";
  const due = captureSteps(post).find((s) => s.state === "now");
  const capture = (label: string) => (
    <FileInput
      label={label}
      hint="Montre l’écran entier, avec le nombre de vues"
      accept="image/jpeg,image/png,image/webp"
      onFiles={([file]) => file && onOpen({ kind: "capture", post, file })}
    />
  );
  return (
    <article className={`panel${fix ? " alert" : ""}`}>
      <div className="panel-head">
        <h2>{task.campaign.title}</h2>
        <span className={`pill${fix ? " refused" : toPost ? "" : " pending"}`}>
          {fix ? "À corriger" : toPost ? "À publier" : "Capture à envoyer"}
        </span>
      </div>
      <p className="hint">
        {NETWORK_LABELS[task.network]} · {formatFcfa(task.creatorRatePer1000)}{" "}
        pour 1 000 vues
        {toPost && ` · jusqu’au ${day(task.campaign.endsAt)}`}
      </p>
      {post.reviewReason && fix && (
        <p className="note refused">
          <strong>{post.reviewReason}</strong>
        </p>
      )}

      {toPost ? (
        <>
          <ol className="todo-steps">
            <li>
              {task.contentType === "PROVIDED_ASSETS"
                ? "Télécharge le visuel"
                : "Prépare ta vidéo avec le brief"}
              <Downloads brief={task.campaign} />
            </li>
            <li>
              {statut ? "Publie-le dans ton statut" : "Publie avec ce hashtag"}
              {!statut && (
                <CopyButton text={task.campaign.hashtag}>
                  {task.campaign.hashtag}
                </CopyButton>
              )}
            </li>
            <li>{statut ? "Envoie une première capture" : "Envoie le lien ici"}</li>
          </ol>
          <Brief post={post} />
          {statut ? (
            capture("J’ai publié : envoyer ma capture")
          ) : (
            <button onClick={() => onOpen({ kind: "link", post })}>
              J’ai publié, envoyer le lien
            </button>
          )}
        </>
      ) : (
        <>
          <Steps post={post} />
          {capture(
            due
              ? `Envoyer la capture « ${due.name} »`
              : fix
                ? "Refaire la capture"
                : "Envoyer une capture",
          )}
          {fix && !statut && (
            <button
              className="link start"
              onClick={() => onOpen({ kind: "link", post })}
            >
              Changer le lien de la publication
            </button>
          )}
          <Brief post={post} />
        </>
      )}
    </article>
  );
}

function Brief({ post }: { post: CreatorAssignment }) {
  return (
    <details className="fold">
      <summary>Revoir ce que la marque attend</summary>
      <BriefLines brief={post.task.campaign} />
    </details>
  );
}

const DISPUTED = { OPEN: "Litige en cours", RESOLVED: "Litige tranché" } as const;

function PostTable({
  posts,
  tab,
  onOpen,
}: {
  posts: CreatorAssignment[];
  tab: PostGroup;
  onOpen: (post: CreatorAssignment) => void;
}) {
  return (
    <section className="panel">
      <table className="lines">
        <thead>
          <tr>
            <th scope="col">Campagne</th>
            <th scope="col">Réseau</th>
            <th scope="col">{tab === "review" ? "Vues envoyées" : "Vues validées"}</th>
            <th scope="col">{tab === "review" ? "Envoyée" : "Gagné"}</th>
            <th scope="col">
              {tab === "review" ? "Prochaine capture" : tab === "valid" ? "Contrôle 30 jours" : "État"}
            </th>
            <td />
          </tr>
        </thead>
        <tbody>
          {posts.map((p) => {
            const next = captureSteps(p).find((s) => s.state === "next");
            const expired = p.status === "ACCEPTED";
            return (
              <tr key={p.id}>
                <th scope="row">{p.task.campaign.title}</th>
                <td data-label="Réseau">{NETWORK_LABELS[p.task.network]}</td>
                <td data-label={tab === "review" ? "Vues envoyées" : "Vues validées"}>
                  {tab === "review"
                    ? p.declaredViews == null
                      ? "—"
                      : count(p.declaredViews)
                    : count(p.validViews)}
                </td>
                <td data-label={tab === "review" ? "Envoyée" : "Gagné"}>
                  {tab === "review" ? (
                    p.submittedAt && day(p.submittedAt)
                  ) : (
                    <span className={p.earned ? "money" : "muted"}>
                      {formatFcfa(p.earned)}
                    </span>
                  )}
                </td>
                <td
                  data-label={
                    tab === "review" ? "Prochaine capture" : tab === "valid" ? "Contrôle 30 jours" : "État"
                  }
                >
                  {p.dispute?.status === "OPEN" ? (
                    <span className="pill pending">{DISPUTED.OPEN}</span>
                  ) : tab === "review" ? (
                    (next?.hint ?? "—")
                  ) : tab === "valid" ? (
                    p.onlineCheck && `le ${day(p.onlineCheck.dueAt)}`
                  ) : expired ? (
                    <span className="pill neutral">Date dépassée</span>
                  ) : p.reviewStatus === "VALIDATED" ? (
                    <VerifiedTag />
                  ) : (
                    <span className={`pill ${REVIEW_STATUS_TONES[p.reviewStatus]}`}>
                      {REVIEW_STATUS_LABELS[p.reviewStatus]}
                    </span>
                  )}
                </td>
                <td className="end">
                  <button className="secondary small" onClick={() => onOpen(p)}>
                    Voir
                    <span className="sr-only"> {p.task.campaign.title}</span>
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
        {tab !== "review" && posts.length > 1 && (
          <tfoot>
            <tr>
              <th scope="row">{plural(posts.length, "publication")}</th>
              <td />
              <td data-label="Vues validées">
                {count(posts.reduce((n, p) => n + p.validViews, 0))}
              </td>
              <td data-label="Gagné" className="money">
                {formatFcfa(posts.reduce((n, p) => n + p.earned, 0))}
              </td>
              <td />
              <td />
            </tr>
          </tfoot>
        )}
      </table>
    </section>
  );
}
