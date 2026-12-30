"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { CampaignFile } from "@/lib/api";
import {
  brandContentApi,
  Content,
  CONTENT_LABELS,
  isModuleOff,
  LANGUAGES,
  POST_LABELS,
  PostStatus,
} from "@/lib/brand-publish";
import { sendCampaignFile, UploadCancelled } from "@/lib/campaign-upload";
import { plural } from "@/lib/format";
import { useRequireUser } from "../../../_shell/session";
import { FileInput } from "../../../_ui/file-input";
import { Modal } from "../../../_ui/modal";
import { Empty } from "../../../_ui/parts";
import { LoadingCard } from "../../../loading-card";
import { BrandNav, OFF, Unavailable } from "../brand-nav";

const MAX_CAPTION = 2200;
const TONE: Record<Content["status"], string> = {
  DRAFT: "neutral",
  TO_VALIDATE: "pending",
  APPROVED: "paid",
  REJECTED: "refused",
  ARCHIVED: "neutral",
};

// Steps 61, 62 and 66: the brand sends its videos, writes caption and sound,
// adds variants, and nothing leaves before its "Valider".
export default function ContentsPage() {
  const user = useRequireUser();
  const { id: orderId } = useParams<{ id: string }>();
  const [contents, setContents] = useState<Content[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [checking, setChecking] = useState<Content | null>(null);
  const [variantFor, setVariantFor] = useState<Content | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const load = useCallback(
    () =>
      brandContentApi.list(orderId).then(setContents, (e) => setError(isModuleOff(e) ? OFF : (e as Error).message)),
    [orderId],
  );
  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  if (error) return <Unavailable message={error} />;
  if (!contents) return <LoadingCard />;

  async function act(fn: () => Promise<unknown>) {
    setFailed(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setFailed((e as Error).message);
    }
  }

  const approved = contents.filter((c) => c.status === "APPROVED").length;

  return (
    <div className="page">
      <BrandNav
        orderId={orderId}
        title="Contenus"
        hint={`${plural(contents.length, "contenu")}, ${plural(approved, "validé")}. Rien ne part sans ta validation.`}
      >
        <button type="button" className="button coral small" onClick={() => setAdding(true)}>
          Ajouter une vidéo
        </button>
      </BrandNav>

      {failed && <p className="error">{failed}</p>}

      {adding && <ContentForm orderId={orderId} onDone={() => { setAdding(false); void load(); }} onCancel={() => setAdding(false)} />}

      {contents.length === 0 && !adding && (
        <section className="panel">
          <Empty icon="play" title="Aucun contenu pour l’instant">
            <p>Dépose une vidéo ou des images, ajoute la légende et le son. Tu valides ensuite chaque contenu avant qu’il parte.</p>
            <button type="button" className="button" onClick={() => setAdding(true)}>
              Ajouter une vidéo
            </button>
          </Empty>
        </section>
      )}

      {contents.map((c) => (
        <article key={c.id} className="panel stack">
          <div className="panel-head">
            <div>
              <h2>{c.title}</h2>
              <p className="hint">
                {plural(c.variants.length, "variante")}
                {c.aiGenerated ? " · vidéo IA" : ""}
                {c.sound ? ` · son : ${c.sound}` : ""}
              </p>
            </div>
            <span className={`pill ${TONE[c.status]}`}>{CONTENT_LABELS[c.status]}</span>
          </div>
          <Files files={c.files} />
          {c.caption && <p className="caption-text">{c.caption}</p>}
          {c.statusReason && c.status === "REJECTED" && <p className="note refused">{c.statusReason}</p>}
          {Object.keys(c.posts).length > 0 && (
            <p className="hint">
              {Object.entries(c.posts)
                .map(([s, n]) => `${POST_LABELS[s as PostStatus]} : ${n}`)
                .join(" · ")}
            </p>
          )}
          {c.variants.length > 0 && (
            <ul className="list">
              {c.variants.map((v) => (
                <li key={v.id} className="list-row">
                  <div className="list-text">
                    <strong>
                      {v.label}
                      {v.language ? ` · ${LANGUAGES[v.language] ?? v.language}` : ""}
                    </strong>
                    <span>{[v.hook && `Accroche : ${v.hook}`, v.subtitles && `Sous-titres : ${v.subtitles}`, v.files.length ? "fichier propre" : null].filter(Boolean).join(" · ") || "Même fichier et même légende"}</span>
                  </div>
                  <span className={`pill ${TONE[v.status]}`}>{CONTENT_LABELS[v.status]}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="actions">
            {c.status !== "ARCHIVED" &&
              (c.status !== "APPROVED" || c.variants.some((v) => v.status !== "APPROVED")) && (
                <button type="button" className="button small" onClick={() => setChecking(c)}>
                  Vérifier et valider
                </button>
              )}
            {c.status !== "ARCHIVED" && (
              <button type="button" className="button secondary small" onClick={() => setVariantFor(c)}>
                Ajouter une variante
              </button>
            )}
            {c.status === "APPROVED" && (
              <button type="button" className="button secondary small" onClick={() => act(() => brandContentApi.copy(orderId, c.id))}>
                Modifier (copie en brouillon)
              </button>
            )}
            <button
              type="button"
              className="secondary danger-link"
              onClick={() =>
                window.confirm("Archiver ce contenu ? Ses publications encore en file seront retirées.") &&
                act(() => brandContentApi.archive(orderId, c.id))
              }
            >
              Archiver
            </button>
          </div>
        </article>
      ))}

      {checking && (
        <Modal title="Vérifier avant de valider" onClose={() => setChecking(null)}>
          <div className="stack">
            <Files files={checking.files} />
            <p>
              <strong>Légende :</strong> {checking.caption || "aucune"}
            </p>
            <p>
              <strong>Son :</strong> {checking.sound || "celui de la vidéo"}
            </p>
            <p>
              <strong>Vidéo IA :</strong>{" "}
              {checking.aiGenerated ? "oui, le créateur devra activer l’étiquette IA du réseau" : "non"}
            </p>
            <p className="hint">
              {checking.variants.filter((v) => v.status !== "APPROVED").length
                ? `Les variantes en brouillon seront validées aussi : ${checking.variants
                    .filter((v) => v.status !== "APPROVED")
                    .map((v) => v.label)
                    .join(", ")}.`
                : "Sans variante, la vidéo part telle quelle sur chaque compte."}{" "}
              Une fois validé, le contenu ne se modifie plus : tu en fais une copie.
            </p>
            <div className="modal-actions">
              <button type="button" className="button secondary" onClick={() => setChecking(null)}>
                Pas encore
              </button>
              <button
                type="button"
                className="button coral"
                onClick={() => {
                  const c = checking;
                  setChecking(null);
                  void act(() => brandContentApi.approve(orderId, c.id));
                }}
              >
                Valider
              </button>
            </div>
          </div>
        </Modal>
      )}

      {variantFor && (
        <Modal title={`Variante de « ${variantFor.title} »`} onClose={() => setVariantFor(null)}>
          <VariantForm orderId={orderId} content={variantFor} onDone={() => { setVariantFor(null); void load(); }} />
        </Modal>
      )}
    </div>
  );
}

function Files({ files }: { files: CampaignFile[] }) {
  if (!files.length) return null;
  return (
    <div className="downloads">
      {files.map((f) =>
        f.kind === "VIDEO" ? (
          <video key={f.id} src={f.url} controls preload="metadata" className="thumb" style={{ maxWidth: 220, borderRadius: 12 }} />
        ) : f.kind === "IMAGE" ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={f.id} src={f.url} alt={f.name} className="thumb" style={{ maxWidth: 160, borderRadius: 12 }} />
        ) : (
          <a key={f.id} href={f.url} className="link">
            {f.name}
          </a>
        ),
      )}
    </div>
  );
}

/** Sends the files in parts (resumed after a cut), then saves the draft. */
function useUploads() {
  const [files, setFiles] = useState<CampaignFile[]>([]);
  const [progress, setProgress] = useState<{ name: string; percent: number; waiting: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  async function add(chosen: File[]) {
    setError(null);
    for (const file of chosen) {
      if (file.size > 100 * 1024 * 1024) {
        setError(`${file.name} : 100 Mo maximum`);
        continue;
      }
      abort.current = new AbortController();
      try {
        const sent = await sendCampaignFile(
          file,
          "ASSET",
          (p) => setProgress({ name: file.name, ...p }),
          abort.current.signal,
        );
        setFiles((list) => [...list, sent]);
      } catch (e) {
        if (!(e instanceof UploadCancelled)) setError((e as Error).message);
      } finally {
        setProgress(null);
      }
    }
  }
  return { files, setFiles, progress, error, add };
}

function UploadState({ progress, error }: { progress: { name: string; percent: number; waiting: boolean } | null; error: string | null }) {
  return (
    <>
      {progress && (
        <p className="hint">
          {progress.name} : {progress.waiting ? "connexion perdue, l’envoi reprend tout seul…" : `${Math.round(progress.percent)} %`}
          <progress className="progress" max={100} value={progress.percent} />
        </p>
      )}
      {error && <p className="error">{error}</p>}
    </>
  );
}

function ContentForm({ orderId, onDone, onCancel }: { orderId: string; onDone: () => void; onCancel: () => void }) {
  const uploads = useUploads();
  const [title, setTitle] = useState("");
  const [caption, setCaption] = useState("");
  const [sound, setSound] = useState("");
  const [ai, setAi] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setFailed(null);
    try {
      await brandContentApi.create(orderId, {
        title,
        fileIds: uploads.files.map((f) => f.id),
        caption: caption || undefined,
        sound: sound || undefined,
        aiGenerated: ai,
      });
      onDone();
    } catch (e) {
      setFailed((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <section className="panel stack">
      <h2>Nouveau contenu</h2>
      <FileInput
        label="Choisir une vidéo ou des images"
        hint="Vidéo jusqu’à 100 Mo, envoyée par morceaux : une coupure ne fait pas tout recommencer"
        accept="video/*,image/*"
        multiple
        drop
        onFiles={(f) => void uploads.add(f)}
      />
      <UploadState progress={uploads.progress} error={uploads.error} />
      {uploads.files.length > 0 && (
        <ul className="list">
          {uploads.files.map((f) => (
            <li key={f.id} className="list-row">
              <div className="list-text">
                <strong>{f.name}</strong>
                <span>{Math.round(f.sizeBytes / 1024 / 1024)} Mo</span>
              </div>
              <button type="button" className="link" onClick={() => uploads.setFiles((l) => l.filter((x) => x.id !== f.id))}>
                Retirer
              </button>
            </li>
          ))}
        </ul>
      )}
      <label>
        Titre (pour toi)
        <input value={title} maxLength={120} placeholder="Promo fin d’année" onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label>
        Légende et hashtags
        <textarea value={caption} maxLength={MAX_CAPTION} rows={4} placeholder="Fin d’année chez Kiosque, livraison gratuite à Lomé… #lome #togo" onChange={(e) => setCaption(e.target.value)} />
        <small className="hint">{caption.length} / {MAX_CAPTION}</small>
      </label>
      <label>
        Son à utiliser (facultatif)
        <input value={sound} maxLength={300} placeholder="Nom du son ou lien" onChange={(e) => setSound(e.target.value)} />
      </label>
      <label className="check">
        <input type="checkbox" checked={ai} onChange={(e) => setAi(e.target.checked)} />
        Vidéo générée par IA : le créateur activera l’étiquette IA du réseau
      </label>
      {failed && <p className="error">{failed}</p>}
      <div className="actions">
        <button type="button" className="button secondary" onClick={onCancel}>
          Annuler
        </button>
        <button type="button" className="button" disabled={busy || !!uploads.progress || !uploads.files.length || !title.trim()} onClick={save}>
          Enregistrer en brouillon
        </button>
      </div>
    </section>
  );
}

function VariantForm({ orderId, content, onDone }: { orderId: string; content: Content; onDone: () => void }) {
  const uploads = useUploads();
  const [label, setLabel] = useState("");
  const [language, setLanguage] = useState("");
  const [hook, setHook] = useState("");
  const [subtitles, setSubtitles] = useState("");
  const [caption, setCaption] = useState("");
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setFailed(null);
    try {
      await brandContentApi.addVariant(orderId, content.id, {
        label: label || `Variante ${content.variants.length + 1}`,
        language: language || undefined,
        hook: hook || undefined,
        subtitles: subtitles || undefined,
        caption: caption || undefined,
        fileIds: uploads.files.map((f) => f.id),
      });
      onDone();
    } catch (e) {
      setFailed((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="hint">Chaque compte reçoit la variante de sa langue, puis les autres tournent : deux comptes voisins ne publient pas la même version.</p>
      <div className="fields two">
        <label>
          Nom
          <input value={label} maxLength={60} placeholder="Accroche prix" onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label>
          Langue
          <select value={language} onChange={(e) => setLanguage(e.target.value)}>
            <option value="">Toutes</option>
            {Object.entries(LANGUAGES).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Accroche
        <input value={hook} maxLength={300} placeholder="Tu payes encore la livraison ?" onChange={(e) => setHook(e.target.value)} />
      </label>
      <div className="fields two">
        <label>
          Sous-titres
          <input value={subtitles} maxLength={20} placeholder="Français" onChange={(e) => setSubtitles(e.target.value)} />
        </label>
        <label>
          Légende propre (facultatif)
          <input value={caption} maxLength={MAX_CAPTION} onChange={(e) => setCaption(e.target.value)} />
        </label>
      </div>
      <FileInput label="Fichier propre (facultatif)" hint="Sinon, la vidéo du contenu" accept="video/*,image/*" onFiles={(f) => void uploads.add(f)} />
      <UploadState progress={uploads.progress} error={uploads.error} />
      {failed && <p className="error">{failed}</p>}
      <div className="modal-actions">
        <button type="button" className="button" disabled={busy || !!uploads.progress} onClick={save}>
          Ajouter en brouillon
        </button>
      </div>
    </div>
  );
}
