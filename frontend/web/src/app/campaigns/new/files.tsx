"use client";

import { useEffect, useRef, useState } from "react";
import { CampaignFile, CampaignFilePurpose } from "@/lib/api";
import {
  sendCampaignFile,
  UploadCancelled,
  UploadProgress,
} from "@/lib/campaign-upload";
import { Icon, IconName } from "../../_shell/icons";
import { FileInput } from "../../_ui/file-input";

const KIND_ICONS: Record<CampaignFile["kind"], IconName> = {
  IMAGE: "photo",
  VIDEO: "play",
  AUDIO: "live",
  PDF: "file",
};

const sizeText = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} Mo`
    : `${Math.max(1, Math.round(bytes / 1024))} Ko`;

/** Files sent as soon as they are chosen, one after the other. */
export function Files({
  purpose,
  label,
  hint,
  accept,
  max,
  files,
  onChange,
  onBusy,
}: {
  purpose: CampaignFilePurpose;
  label: string;
  hint: string;
  accept: string;
  max?: number;
  files: CampaignFile[];
  // Gets a function: files can arrive while others are taken off.
  onChange: (change: (files: CampaignFile[]) => CampaignFile[]) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [sending, setSending] = useState<
    (UploadProgress & { name: string }) | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const cancel = useRef<AbortController | null>(null);
  useEffect(() => () => cancel.current?.abort(), []);

  async function add(picked: File[]) {
    if (!picked.length || cancel.current) return;
    const stop = new AbortController();
    cancel.current = stop;
    setError(null);
    onBusy(true);
    try {
      for (const file of picked.slice(0, max ? max - files.length : undefined)) {
        setSending({ name: file.name, percent: 0, waiting: false });
        const sent = await sendCampaignFile(
          file,
          purpose,
          (p) => setSending({ ...p, name: file.name }),
          stop.signal,
        );
        onChange((list) => [...list, sent]);
      }
    } catch (e) {
      if (!(e instanceof UploadCancelled)) setError((e as Error).message);
    } finally {
      cancel.current = null;
      setSending(null);
      onBusy(false);
    }
  }

  return (
    <div className="stack">
      {!sending && (!max || files.length < max) && (
        <FileInput
          drop
          multiple={max !== 1}
          label={label}
          hint={hint}
          accept={accept}
          onFiles={add}
        />
      )}
      {sending && (
        <div className="sent-file" role="status">
          <span className="thumb" aria-hidden="true">
            <Icon name="up" size={22} />
          </span>
          <div>
            <strong>{sending.name}</strong>
            <div className="progress">
              <span style={{ width: `${sending.percent}%` }} />
            </div>
            <span className="hint">
              {sending.waiting
                ? "Connexion coupée : l’envoi reprend tout seul."
                : `${sending.percent} %`}
            </span>
          </div>
          <button
            type="button"
            className="link"
            onClick={() => cancel.current?.abort()}
          >
            Annuler
          </button>
        </div>
      )}
      {files.map((f) => (
        <div key={f.id} className="sent-file">
          <span className="thumb" aria-hidden="true">
            {f.kind === "IMAGE" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={f.url} alt="" />
            ) : (
              <Icon name={KIND_ICONS[f.kind]} size={22} />
            )}
          </span>
          <div>
            <a href={f.url} target="_blank" rel="noreferrer">
              {f.name}
            </a>
            <span className="hint">{sizeText(f.sizeBytes)}</span>
          </div>
          <button
            type="button"
            className="link"
            onClick={() => onChange((list) => list.filter((x) => x.id !== f.id))}
          >
            Retirer
          </button>
        </div>
      ))}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
