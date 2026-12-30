"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { NETWORK_LABELS } from "@/lib/api";
import { brandPostsApi, CreatorPost, isModuleOff, windowLabel } from "@/lib/brand-publish";
import { dayTime } from "@/lib/format";
import { useRequireUser } from "../../_shell/session";
import { CopyButton } from "../../_ui/copy";
import { FileInput } from "../../_ui/file-input";
import { PageHead } from "../../_ui/page-head";
import { Empty } from "../../_ui/parts";
import { LoadingCard } from "../../loading-card";
import "../../comptes-marque/brand-publish.css";

// Step 68: publish in four steps (download, copy the caption, switch on the
// network's boxes, send link and screenshot). Step 70: replies to comments.
export default function GuidedPublishPage() {
  const user = useRequireUser();
  const { id } = useParams<{ id: string }>();
  const [post, setPost] = useState<CreatorPost | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      brandPostsApi.list().then(
        (list) => setPost(list.find((p) => p.id === id) ?? null),
        (e) => setError(isModuleOff(e) ? "Les comptes marque ne sont pas encore ouverts." : (e as Error).message),
      ),
    [id],
  );
  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  if (error || post === null) {
    return (
      <div className="page">
        <PageHead title="Publication" />
        <section className="panel">
          <Empty icon="at" title={error ?? "Cette publication n’est plus à faire"}>
            <Link className="button secondary" href="/publications-marque">
              Publications du jour
            </Link>
          </Empty>
        </section>
      </div>
    );
  }
  if (!post) return <LoadingCard />;

  const published = post.status === "PUBLISHED" || post.status === "VERIFIED";
  return (
    <div className="page">
      <PageHead
        title={`Publier · @${post.account.handle ?? "compte"}`}
        hint={`${NETWORK_LABELS[post.account.network]} · Partenaire de ${post.account.brand} · fenêtre ${windowLabel(post.windowStart, post.windowEnd)}`}
      >
        <Link className="button secondary small" href="/publications-marque">
          Toutes
        </Link>
      </PageHead>
      {post.status === "LATE" && (
        <p className="note pending">
          En retard : la fenêtre est passée. Publie dès que possible, elle sera payée à moitié prix.
          {post.reassignAt && ` Après le ${dayTime(post.reassignAt)}, le compte sera confié à un autre créateur.`}
        </p>
      )}
      {published ? <Replies post={post} onChange={load} /> : <Guide post={post} onDone={load} />}
    </div>
  );
}

function Guide({ post, onDone }: { post: CreatorPost; onDone: () => void }) {
  const [downloaded, setDownloaded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [branded, setBranded] = useState(false);
  const [aiLabel, setAiLabel] = useState(false);
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const c = post.content;
  const ai = !!c?.aiGenerated;
  const caption = [c?.hook, c?.caption].filter(Boolean).join("\n\n");
  const boxes = branded && (!ai || aiLabel);

  async function send() {
    if (!file) return;
    setBusy(true);
    setFailed(null);
    try {
      await brandPostsApi.publish(post.id, { url: url.trim(), brandedContent: branded, aiLabel, file });
      onDone();
    } catch (e) {
      setFailed((e as Error).message);
      setBusy(false);
    }
  }

  if (!post.canPublish) {
    return <p className="note refused">Cette publication n’est plus ouverte.</p>;
  }

  return (
    <ol className="guide">
      <li className={downloaded ? "done" : ""}>
        <h3>
          <i>{downloaded ? "✓" : 1}</i>Télécharger
        </h3>
        {c?.files.map((f) => (
          <a key={f.id} className="button secondary small" href={f.url} download={f.name} onClick={() => setDownloaded(true)}>
            {f.name} · {f.sizeBytes < 1024 * 1024 ? `${Math.max(1, Math.round(f.sizeBytes / 1024))} ko` : `${Math.round(f.sizeBytes / 1024 / 1024)} Mo`}
          </a>
        ))}
        {c?.sound && <p className="hint">Son à utiliser : {c.sound}</p>}
      </li>
      <li className={copied ? "done" : ""}>
        <h3>
          <i>{copied ? "✓" : 2}</i>Copier la légende
        </h3>
        <p className="caption-text">{caption || "Pas de légende : publie la vidéo seule."}</p>
        {caption && (
          <span onClick={() => setCopied(true)}>
            <CopyButton text={caption}>Copier la légende</CopyButton>
          </span>
        )}
      </li>
      <li className={boxes ? "done" : ""}>
        <h3>
          <i>{boxes ? "✓" : 3}</i>Activer sur {NETWORK_LABELS[post.account.network]}
        </h3>
        <label className="check">
          <input type="checkbox" checked={branded} onChange={(e) => setBranded(e.target.checked)} />
          J’ai activé « contenu de marque » (partenariat rémunéré)
        </label>
        {ai && (
          <label className="check">
            <input type="checkbox" checked={aiLabel} onChange={(e) => setAiLabel(e.target.checked)} />
            J’ai activé l’étiquette « contenu généré par IA »
          </label>
        )}
        <p className="hint">La capture doit montrer ces mentions : l’équipe les vérifie.</p>
      </li>
      <li>
        <h3>
          <i>4</i>Envoyer la preuve
        </h3>
        <label>
          Lien de la publication
          <input
            inputMode="url"
            placeholder={post.account.network === "TIKTOK" ? `https://www.tiktok.com/@${post.account.handle ?? ""}/video/…` : "https://…"}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <FileInput label="Capture de l’écran publié" hint="JPEG, PNG ou WebP, 8 Mo au plus" accept="image/*" onFiles={(f) => setFile(f[0] ?? null)} />
        {failed && <p className="error">{failed}</p>}
        <button type="button" className="button coral" disabled={busy || !boxes || !url.trim() || !file} onClick={send}>
          Envoyer
        </button>
      </li>
    </ol>
  );
}

function Replies({ post, onChange }: { post: CreatorPost; onChange: () => void }) {
  const [comment, setComment] = useState("");
  const [replies, setReplies] = useState<string[] | null>(null);
  const [by, setBy] = useState<"IA" | "MODELES" | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function suggest() {
    setBusy(true);
    setFailed(null);
    try {
      const r = await brandPostsApi.suggest(post.id, comment.trim());
      setReplies(r.replies);
      setBy(r.by);
    } catch (e) {
      setFailed((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function done() {
    try {
      await brandPostsApi.replied(post.id);
      setComment("");
      setReplies(null);
      onChange();
    } catch (e) {
      setFailed((e as Error).message);
    }
  }

  return (
    <section className="panel stack">
      <p className="note paid">
        Publication envoyée. Réponds aux vrais commentaires dans la voix de {post.account.brand}
        {post.repliesUntil ? ` jusqu’au ${dayTime(post.repliesUntil)}` : ""}. {post.replies ? `${post.replies} réponse(s) comptée(s).` : ""}
      </p>
      <label>
        Commentaire reçu
        <textarea rows={3} maxLength={1000} value={comment} placeholder="Colle ici le commentaire" onChange={(e) => setComment(e.target.value)} />
      </label>
      <button type="button" className="button" disabled={busy || !comment.trim()} onClick={suggest}>
        Proposer des réponses
      </button>
      {failed && <p className="error">{failed}</p>}
      {replies && (
        <>
          <p className="hint">{by === "IA" ? "Proposées par l’IA : relis avant de copier." : "Réponses types de la marque."} Tu réponds toi-même sur le réseau, Viewzo ne publie rien à ta place.</p>
          {replies.map((r) => (
            <div key={r} className="suggestion">
              <span>{r}</span>
              <CopyButton text={r}>Copier</CopyButton>
            </div>
          ))}
          <button type="button" className="button secondary small" onClick={done}>
            J’ai répondu
          </button>
        </>
      )}
    </section>
  );
}
