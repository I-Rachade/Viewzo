"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  ACCOUNT_STATUS_LABELS,
  contactOf,
  formatFcfa,
  MIN_PAID_VIEWS,
  nameOf,
  NETWORK_LABELS,
  PostDecision,
  PostDossier,
  ProofView,
  REVIEW_STATUS_LABELS,
  REVIEW_STATUS_TONES,
  staffPostsApi,
} from "@/lib/api";
import { gain, TASK_LABELS } from "@/lib/creator";
import { count, day, dayTime, plural } from "@/lib/format";
import { Icon } from "../../../_shell/icons";
import { PageHead } from "../../../_ui/page-head";
import { countryName } from "../../../country-select";
import { LoadingCard } from "../../../loading-card";
import { Toast } from "../../../toast";
import { ViewsChart } from "../../../views-chart";
import { useAsk } from "../../../_ui/ask";
import { Facts, RiskPill, Tick } from "../../_sections/parts";
import { useMember } from "../../_sections/use-staff";

const SOURCE_LABELS = {
  CREATOR: "capture",
  STAFF: "validé par l’équipe",
  API: "relevé automatique",
} as const;

const FIXES = [
  "La capture est illisible",
  "Le hashtag manque",
  "Le nombre de vues n’est pas visible",
  "La publication est introuvable",
];

type Shot = ProofView & { fileUrl: string };

export default function PostDossierPage() {
  const { id } = useParams<{ id: string }>();
  const me = useMember();
  if (!me) return <LoadingCard />;
  return (
    <Dossier key={id} id={id} canDecide={me.moderates} refresh={me.refresh} />
  );
}

/** Everything about one post, and what the team can decide on it. */
function Dossier({
  id,
  canDecide,
  refresh,
}: {
  id: string;
  canDecide: boolean;
  refresh: () => void;
}) {
  const router = useRouter();
  const [post, setPost] = useState<PostDossier | null>(null);
  // The posts to review, to go from one to the next.
  const [line, setLine] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const { ask, dialog } = useAsk();

  const load = useCallback(
    () => staffPostsApi.get(id).then(setPost, (e) => setError((e as Error).message)),
    [id],
  );
  useEffect(() => {
    void load();
    staffPostsApi.list({ status: "TO_REVIEW" }).then(
      (r) => setLine(r.items.map((p) => p.id)),
      () => {},
    );
  }, [load]);

  if (!post) {
    return error ? (
      <p className="note refused" role="alert">
        {error}
      </p>
    ) : (
      <LoadingCard />
    );
  }

  const place = line.indexOf(id);
  const before = place > 0 ? line[place - 1] : null;
  const after = line.filter((x) => x !== id)[Math.max(place, 0)] ?? null;
  const open = (to: string) => router.push(`/staff/publications/${to}`);

  async function decide(
    decision: PostDecision,
    done: string,
    more: { views?: number; reason?: string } = {},
    goOn = false,
  ) {
    setBusy(true);
    setError(null);
    try {
      const updated = await staffPostsApi.review(id, { decision, ...more });
      refresh();
      if (goOn) {
        if (after) open(after);
        else router.push("/staff/publications");
        return;
      }
      setPost(updated);
      setToast(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const c = post.creator;
  const name = nameOf(c);
  const onStatus = post.network === "WHATSAPP_STATUS";
  const audience = onStatus ? c.account?.avgStatusViews : c.account?.followers;

  return (
    <div className="page">
      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
      {dialog}
      <PageHead
        title={`${name} · ${post.campaign.title}`}
        hint={
          <span className="with-pill">
            {[
              NETWORK_LABELS[post.network],
              !onStatus && c.account && `@${c.account.handle.replace(/^@/, "")}`,
              audience != null &&
                (onStatus
                  ? `${count(audience)} vues par statut`
                  : plural(audience, "abonné")),
            ]
              .filter(Boolean)
              .join(" · ")}
            <span className={`pill ${REVIEW_STATUS_TONES[post.reviewStatus]}`}>
              {REVIEW_STATUS_LABELS[post.reviewStatus]}
            </span>
          </span>
        }
      >
        <Link className="button small secondary" href="/staff/publications">
          Liste
        </Link>
        <button
          type="button"
          className="small secondary"
          disabled={!before}
          onClick={() => before && open(before)}
        >
          Précédent
        </button>
        <button
          type="button"
          className="small secondary"
          disabled={!after}
          onClick={() => after && open(after)}
        >
          Suivant
        </button>
      </PageHead>
      {post.reviewReason && (
        <p className="note pending">
          <b>Dernier motif :</b> {post.reviewReason}
        </p>
      )}

      <div className="post-file">
        <div className="col">
          <Compare post={post} />
          <div className="split even">
            <Evolution post={post} />
            <Asked post={post} />
          </div>
          <Technical post={post} />
          <section className="panel">
            <h2>Chronologie</h2>
            <ol className="story">
              {post.timeline.map((t, i) => (
                <li key={i}>
                  <time>{dayTime(t.at)}</time>
                  <span>
                    {t.label}
                    {t.by ? ` · ${t.by}` : ""}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <div className="col">
          {canDecide && (
            <Decision
              post={post}
              busy={busy}
              error={error}
              more={!!after}
              onDecide={decide}
              ask={ask}
            />
          )}
          <section className="panel">
            <div className="panel-head">
              <h2>{post.signals.length > 1 ? "Signaux à regarder" : "Signal à regarder"}</h2>
              <RiskPill score={post.riskScore} />
            </div>
            {post.signals.map((s) => (
              <p
                key={s.code}
                className={`note ${s.level === "HIGH" ? "refused" : "pending"}`}
              >
                {s.message}
              </p>
            ))}
            {!post.signals.length && (
              <p className="note paid">Aucun signal sur cette publication.</p>
            )}
            {c.sharedDevice.length > 0 && (
              <p>
                Même téléphone ou connexion que{" "}
                {c.sharedDevice.map((u, i) => (
                  <span key={u.id}>
                    {i > 0 && ", "}
                    <Link href={`/staff/createurs/${u.id}`}>{nameOf(u)}</Link>
                  </span>
                ))}
                .
              </p>
            )}
          </section>
          <section className="panel">
            <div className="panel-head">
              <h2>Créateur</h2>
              <Link href={`/staff/createurs/${c.id}`}>Ouvrir le dossier</Link>
            </div>
            <Facts
              lines={[
                ["Contact", contactOf(c)],
                ["Pays", countryName(c.country)],
                ["Niveau", String(c.level)],
                [
                  "Validées",
                  `${c.history.validated} sur ${c.history.validated + c.history.rejected}`,
                ],
                [
                  "En cours",
                  c.history.toReview + c.history.needsFix > 0 &&
                    String(c.history.toReview + c.history.needsFix),
                ],
                ["Compte", c.account && ACCOUNT_STATUS_LABELS[c.account.status]],
                ["Inscription", day(c.createdAt)],
              ]}
            />
            {c.profileUrl && (
              <a
                className="button small secondary"
                href={c.profileUrl}
                target="_blank"
                rel="noreferrer"
              >
                Ouvrir le profil {NETWORK_LABELS[post.network]}
              </a>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

/** Two screenshots side by side: the last two, or any two. */
function Compare({ post }: { post: PostDossier }) {
  const shots = post.proofs.filter((p): p is PostDossier["proofs"][number] & Shot => !!p.fileUrl);
  const [picked, setPicked] = useState<string[]>([]);
  const pair = picked.length
    ? shots.filter((s) => picked.includes(s.id))
    : shots.slice(-2);
  const erased = post.proofs.some((p) => p.fileErasedAt);
  const gap =
    pair.length === 2
      ? (new Date(pair[1].uploadedAt).getTime() -
          new Date(pair[0].uploadedAt).getTime()) /
        3_600_000
      : 0;

  function pick(id: string) {
    const now = pair.map((s) => s.id);
    if (now.includes(id)) return;
    // Takes the place of the older one.
    setPicked([...now.slice(-1), id]);
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{pair.length === 2 ? "Comparer deux captures" : "Capture"}</h2>
        <span className="muted">
          {[
            plural(shots.length, "capture"),
            pair.length === 2 &&
              (gap >= 1
                ? `${gap < 48 ? `${Math.round(gap)} h` : plural(Math.round(gap / 24), "jour")} entre les deux`
                : "moins d’1 h entre les deux"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      {post.postUrl && (
        <a
          className="button small secondary start"
          href={post.postUrl}
          target="_blank"
          rel="noreferrer"
        >
          <Icon name="link" size={17} />
          Voir la publication
        </a>
      )}
      {pair.length ? (
        <div className={`compare${pair.length === 1 ? " one" : ""}`}>
          {pair.map((s, i) => (
            <a
              key={s.id}
              className={i === pair.length - 1 ? "last" : ""}
              href={s.fileUrl}
              target="_blank"
              rel="noreferrer"
            >
              {/* Signed links from the API; next/image can't optimize them. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={s.fileUrl} alt={`Capture du ${dayTime(s.uploadedAt)}`} />
              <span>
                <strong>
                  {s.declaredViews === null
                    ? "Vues non dites"
                    : `${count(s.declaredViews)} vues`}
                </strong>
                <small>{dayTime(s.uploadedAt)}</small>
              </span>
            </a>
          ))}
        </div>
      ) : (
        <p className="muted">
          {erased
            ? "Captures effacées : la durée de conservation est passée. Les vues et les dates restent."
            : "Aucune capture envoyée."}
        </p>
      )}
      {shots.length > 2 && (
        <div className="shot-strip" role="group" aria-label="Autres captures">
          {shots.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={pair.some((p) => p.id === s.id)}
              onClick={() => pick(s.id)}
            >
              {day(s.uploadedAt)}
              {s.declaredViews !== null && <b>{count(s.declaredViews)}</b>}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function Evolution({ post }: { post: PostDossier }) {
  return (
    <section className="panel">
      <h2>Évolution</h2>
      {post.snapshots.length > 2 && (
        <ViewsChart
          label="Vues de la publication dans le temps"
          points={post.snapshots.map((s) => ({
            at: new Date(s.takenAt).getTime(),
            views: s.views,
            kind: s.source,
          }))}
          formatX={(t) => day(t)}
        />
      )}
      {post.snapshots.length ? (
        <dl className="facts">
          {post.snapshots.map((s, i) => (
            <div key={i}>
              <dt>
                {dayTime(s.takenAt)}
                <small> · {SOURCE_LABELS[s.source]}</small>
              </dt>
              <dd>{count(s.views)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="muted">Aucun relevé pour l’instant.</p>
      )}
    </section>
  );
}

/** The brief, to tick while looking at the post. Nothing is saved. */
function Asked({ post }: { post: PostDossier }) {
  const b = post.campaign;
  const length =
    b.minDurationSec && b.maxDurationSec
      ? `${b.minDurationSec} à ${b.maxDurationSec} secondes`
      : b.maxDurationSec
        ? `${b.maxDurationSec} secondes au plus`
        : b.minDurationSec
          ? `${b.minDurationSec} secondes au moins`
          : null;
  const lines = [
    ...b.mandatoryElements,
    b.faceRequired && "Visage visible",
    length,
    b.callToAction && `À la fin : ${b.callToAction}`,
    `Hashtag #${b.code}`,
    ...b.forbiddenElements.map((x) => `Sans : ${x}`),
  ].filter((x): x is string => !!x);
  const [seen, setSeen] = useState<string[]>([]);
  return (
    <section className="panel">
      <h2>Ce qui était demandé</h2>
      <p className="muted">{TASK_LABELS[post.contentType]}</p>
      {b.keyMessage && <p>« {b.keyMessage} »</p>}
      <div className="ticks">
        {lines.map((text) => (
          <Tick
            key={text}
            checked={seen.includes(text)}
            onChange={(on) =>
              setSeen(on ? [...seen, text] : seen.filter((x) => x !== text))
            }
          >
            {text}
          </Tick>
        ))}
      </div>
      {b.assetUrls.length > 0 && (
        <p>
          {b.assetUrls.map((u, i) => (
            <a key={u} href={u} target="_blank" rel="noreferrer nofollow">
              Fichier fourni {i + 1}{" "}
            </a>
          ))}
        </p>
      )}
    </section>
  );
}

/** What the AI read on a capture, next to what the creator declared. */
function aiSummary(p: PostDossier["proofs"][number]) {
  const r = p.aiReading;
  if (!r) return "–";
  const parts = [
    r.views === null ? "vues illisibles" : `${r.views.toLocaleString("fr-FR")} vues`,
    r.handle ? `@${r.handle}` : null,
    r.shownTime,
    r.isPostCapture === false ? "pas une capture de publication" : null,
    r.editSigns ? `retouche probable${r.editReason ? ` (${r.editReason})` : ""}` : null,
  ];
  return parts.filter(Boolean).join(" · ");
}

/** What only an investigation needs. */
function Technical({ post }: { post: PostDossier }) {
  if (!post.proofs.length) return null;
  return (
    <details className="panel more-options">
      <summary>
        <span>
          Détails techniques
          <span>Lecture IA, appareil, connexion et empreinte de chaque preuve</span>
        </span>
      </summary>
      <table className="lines">
        <thead>
          <tr>
            <th>Preuve</th>
            <th>Prise</th>
            <th>Lu par l’IA</th>
            <th>Appareil</th>
            <th>Connexion</th>
            <th>Empreinte</th>
          </tr>
        </thead>
        <tbody>
          {post.proofs.map((p) => (
            <tr key={p.id}>
              <td>
                {p.kind === "LINK" ? "Lien" : "Capture"} · {dayTime(p.uploadedAt)}
              </td>
              <td data-label="Prise">
                {p.capturedAt ? dayTime(p.capturedAt) : "–"}
              </td>
              <td data-label="Lu par l’IA">{aiSummary(p)}</td>
              <td data-label="Appareil">{p.deviceId?.slice(0, 8) ?? "–"}</td>
              <td data-label="Connexion">{p.ip ?? "–"}</td>
              <td data-label="Empreinte">{p.sha256?.slice(0, 10) ?? "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

function Decision({
  post,
  busy,
  error,
  more,
  onDecide,
  ask,
}: {
  post: PostDossier;
  busy: boolean;
  error: string | null;
  // Another post waits after this one.
  more: boolean;
  onDecide: (
    decision: PostDecision,
    done: string,
    more?: { views?: number; reason?: string },
    goOn?: boolean,
  ) => void;
  ask: ReturnType<typeof useAsk>["ask"];
}) {
  // The platform's own count when there is one, else the last one declared.
  const [views, setViews] = useState(() => {
    const read = post.snapshots.filter((s) => s.source === "API").at(-1);
    return String(Math.max(post.validViews, read?.views ?? post.latestViews));
  });
  const n = Number(views);
  const waiting = post.reviewStatus === "TO_REVIEW";
  const earned = n < MIN_PAID_VIEWS ? 0 : gain(n, post.creatorRatePer1000);
  const account = post.creator.account;

  async function fix() {
    const reason = await ask({
      title: "Demander une correction ?",
      text: "Le créateur peut renvoyer une capture ou un lien.",
      action: "Envoyer",
      reason: {
        label: "Ce qu’il faut corriger, lu par le créateur",
        ideas: FIXES,
      },
    });
    if (reason) onDecide("NEEDS_FIX", "Correction demandée", { reason }, waiting);
  }

  async function refuse() {
    const reason = await ask({
      title: "Refuser cette publication ?",
      text: "Les gains encore bloqués sont repris et le créateur ne peut plus rien envoyer pour elle.",
      action: "Refuser",
      danger: true,
      reason: { label: "Motif, lu par le créateur" },
    });
    if (reason) onDecide("REJECT", "Publication refusée", { reason }, waiting);
  }

  async function suspend() {
    const reason = await ask({
      title: `Suspendre le compte ${NETWORK_LABELS[post.network]} ?`,
      text: "Le créateur ne reçoit plus de tâches sur ce réseau.",
      action: "Suspendre",
      danger: true,
      reason: { label: "Motif, lu par le créateur" },
    });
    if (reason) onDecide("SUSPEND_ACCOUNT", "Compte suspendu", { reason });
  }

  async function removed() {
    const reason = await ask({
      title: "La publication a été supprimée ?",
      text: "Elle est refusée et ses gains encore retenus sont repris. Ceux déjà disponibles restent au créateur.",
      action: "Confirmer",
      danger: true,
      reason: {
        label: "Motif, lu par le créateur",
        ideas: ["La publication n’est plus en ligne avant 30 jours"],
      },
    });
    if (reason) onDecide("REMOVED", "Publication supprimée", { reason });
  }

  return (
    <section className="panel decision">
      <h2>Décision</h2>
      {post.onlineCheckDue && (
        <div className="stack">
          <p className="note">
            <b>Contrôle des 30 jours.</b> La publication est-elle encore en
            ligne ?
          </p>
          <div className="file-actions pair">
            <button
              type="button"
              className="small"
              disabled={busy}
              onClick={() => onDecide("STILL_ONLINE", "Contrôle enregistré")}
            >
              Oui, en ligne
            </button>
            <button
              type="button"
              className="small secondary danger-link"
              disabled={busy}
              onClick={removed}
            >
              Supprimée
            </button>
          </div>
        </div>
      )}
      {post.onlineCheckedAt && (
        <p className={`note ${post.stillOnline ? "paid" : "refused"}`}>
          {post.stillOnline ? "Toujours en ligne" : "Supprimée"}, contrôlé le{" "}
          {day(post.onlineCheckedAt)}.
        </p>
      )}
      <label>
        Vues à valider
        <input
          className="views-input"
          type="number"
          inputMode="numeric"
          min={post.validViews}
          value={views}
          onChange={(e) => setViews(e.target.value)}
        />
      </label>
      <p className="muted">
        {n >= post.validViews
          ? n < MIN_PAID_VIEWS
            ? `Rien n’est payé sous ${count(MIN_PAID_VIEWS)} vues.`
            : `Gain : ${formatFcfa(earned)}`
          : `Déjà ${plural(post.validViews, "vue validée", "vues validées")} : le total ne peut pas baisser.`}
        {post.earned > 0 && ` · ${formatFcfa(post.earned)} déjà comptés`}
      </p>
      <button
        type="button"
        disabled={busy || views === "" || n < post.validViews}
        onClick={() =>
          onDecide("VALIDATE", "Publication validée", { views: n }, waiting)
        }
      >
        {waiting && more ? "Valider et suivant" : "Valider"}
      </button>
      <div className="file-actions pair">
        <button
          type="button"
          className="small secondary"
          disabled={busy}
          onClick={fix}
        >
          À corriger
        </button>
        <button
          type="button"
          className="small secondary danger-link"
          disabled={busy}
          onClick={refuse}
        >
          Refuser
        </button>
      </div>
      {account && account.status !== "SUSPENDED" && (
        <button
          type="button"
          className="link danger-link"
          disabled={busy}
          onClick={suspend}
        >
          Suspendre le compte {NETWORK_LABELS[post.network]}
        </button>
      )}
      {error && (
        <p className="note refused" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
