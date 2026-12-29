"use client";

import { FormEvent, useEffect, useState } from "react";
import {
  creatorApi,
  CreatorAssignment,
  MIN_PAID_VIEWS,
  NETWORK_LABELS,
} from "@/lib/api";
import { gain } from "@/lib/creator";
import { formatFcfa } from "@/lib/format";

function useSend(onSent: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onSent();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return { busy, error, send };
}

/** "J'ai publié": the address of the post. */
export function LinkForm({
  post,
  onSent,
}: {
  post: CreatorAssignment;
  onSent: () => void;
}) {
  const [link, setLink] = useState(post.postUrl ?? "");
  const { busy, error, send } = useSend(onSent);
  const typed = link.trim();
  return (
    <form
      className="stack"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void send(() => creatorApi.submitLink(post.id, typed));
      }}
    >
      <label>
        Lien de ta publication {NETWORK_LABELS[post.task.network]}
        <input
          type="url"
          inputMode="url"
          autoFocus
          required
          placeholder="https://…"
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
      </label>
      <p className="hint">
        Dans l’application, ouvre ta publication, appuie sur « Partager », puis
        « Copier le lien ».
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      <button disabled={busy || !typed || typed === post.postUrl}>
        {busy ? "Envoi…" : "Envoyer le lien"}
      </button>
    </form>
  );
}

/** A chosen screenshot, and the views one reads on it. */
export function CaptureForm({
  post,
  file,
  onSent,
}: {
  post: CreatorAssignment;
  file: File;
  onSent: () => void;
}) {
  const [views, setViews] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const { busy, error, send } = useSend(onSent);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const n = Number(views);
  return (
    <form
      className="stack"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void send(() => creatorApi.addScreenshot(post.id, file, n));
      }}
    >
      {preview && (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="capture" src={preview} alt="Ta capture" />
      )}
      <label>
        Combien de vues lis-tu sur la capture ?
        <input
          type="number"
          inputMode="numeric"
          min={0}
          autoFocus
          required
          value={views}
          onChange={(e) => setViews(e.target.value)}
        />
      </label>
      <p className="hint">
        {views !== "" && n >= MIN_PAID_VIEWS
          ? `Si l’équipe confirme : ${formatFcfa(gain(n, post.task.creatorRatePer1000))}.`
          : `Payé à partir de ${MIN_PAID_VIEWS} vues validées.`}
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      <button disabled={busy || views === ""}>
        {busy ? "Envoi…" : "Envoyer la capture"}
      </button>
    </form>
  );
}
