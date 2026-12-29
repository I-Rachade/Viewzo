"use client";

import { useState } from "react";
import { sellerMarketApi } from "@/lib/api";
import { Icon } from "../_shell/icons";
import { FileInput } from "../_ui/file-input";
import { shrinkPhoto } from "./shrink";
import styles from "./boutique.module.css";

export type Photo = { id: string; url: string };

const TYPES = "image/jpeg,image/png,image/webp";

/** Photos made lighter on the phone, then sent; one bad file stops there. */
function useUpload(onPhoto: (photo: Photo) => void) {
  const [sending, setSending] = useState(0);
  const [error, setError] = useState<string | null>(null);
  async function send(files: File[]) {
    setError(null);
    setSending(files.length);
    try {
      for (const file of files) {
        onPhoto(await sellerMarketApi.uploadImage(await shrinkPhoto(file)));
        setSending((n) => n - 1);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(0);
    }
  }
  return { sending, error, send };
}

/** The photos of a product, several at once; the first one is on the card. */
export function Photos({
  value,
  onChange,
  max = 8,
}: {
  value: Photo[];
  onChange: (update: (photos: Photo[]) => Photo[]) => void;
  max?: number;
}) {
  const { sending, error, send } = useUpload((photo) =>
    onChange((list) => (list.length < max ? [...list, photo] : list)),
  );
  const left = max - value.length;
  return (
    <div className={styles.photos}>
      {value.length > 0 && (
        <ul>
          {value.map((img, i) => (
            <li key={img.id}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={img.url} alt={`Photo ${i + 1}`} />
              {i === 0 ? (
                <small>Principale</small>
              ) : (
                <button
                  type="button"
                  className={styles.first}
                  onClick={() =>
                    onChange((list) => [
                      img,
                      ...list.filter((x) => x.id !== img.id),
                    ])
                  }
                >
                  En premier
                </button>
              )}
              <button
                type="button"
                className={styles.removePhoto}
                aria-label={`Retirer la photo ${i + 1}`}
                onClick={() =>
                  onChange((list) => list.filter((x) => x.id !== img.id))
                }
              >
                <Icon name="close" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {left > 0 && (
        <FileInput
          drop={value.length === 0}
          label={
            sending
              ? "Envoi des photos…"
              : value.length
                ? "Ajouter des photos"
                : "Ajoute tes photos"
          }
          hint="Plusieurs à la fois, allégées avant l’envoi"
          accept={TYPES}
          multiple
          disabled={sending > 0}
          onFiles={(files) => void send(files.slice(0, left))}
        />
      )}
      {error && <small className="error">{error}</small>}
    </div>
  );
}

/** One picture of the shop, sent at once. */
export function OnePhoto({
  label,
  photo,
  onChange,
  wide,
}: {
  label: string;
  photo: Photo | null;
  onChange: (photo: Photo) => void;
  wide?: boolean;
}) {
  const { sending, error, send } = useUpload(onChange);
  return (
    <div className={styles.onePhoto}>
      <span
        className={wide ? styles.widePhoto : undefined}
        style={photo ? { backgroundImage: `url("${photo.url}")` } : undefined}
      >
        {!photo && <Icon name="photo" />}
      </span>
      <FileInput
        label={sending ? "Envoi…" : `${label} : ${photo ? "changer" : "choisir"}`}
        accept={TYPES}
        disabled={sending > 0}
        onFiles={(files) => void send(files.slice(0, 1))}
      />
      {error && <small className="error">{error}</small>}
    </div>
  );
}
