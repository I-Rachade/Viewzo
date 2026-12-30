"use client";

import { useEffect, useState } from "react";
import { PaymentView } from "@/lib/api";
import {
  drawStatusReceipt,
  ReceiptTheme,
  shareImage,
} from "@/lib/status-receipt";
import { operatorLabel } from "@/lib/wallet";

/**
 * "Partager sur mon statut": the receipt as an image for WhatsApp, TikTok or
 * Instagram. Light or dark, amount shown or hidden. No number, no family name.
 */
export function StatusShare({
  payment,
  firstName,
}: {
  payment: PaymentView;
  firstName: string | null;
}) {
  const [theme, setTheme] = useState<ReceiptTheme>("clair");
  const [hideAmount, setHideAmount] = useState(false);
  const [image, setImage] = useState<{ blob: Blob; url: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);

  // The last preview's address, freed when a new one replaces it or on leaving.
  useEffect(() => () => setImage((last) => {
    if (last) URL.revokeObjectURL(last.url);
    return null;
  }), []);

  useEffect(() => {
    let gone = false;
    drawStatusReceipt({
      amount: payment.amount,
      hideAmount,
      // First name only, never the family name.
      firstName: firstName?.trim().split(/\s+/)[0] || null,
      operator: operatorLabel(payment.operator),
      paidAt: payment.completedAt ?? payment.createdAt,
      reference: payment.reference,
      theme,
    }).then(
      (blob) => {
        if (gone) return;
        const url = URL.createObjectURL(blob);
        setImage((last) => {
          if (last) URL.revokeObjectURL(last.url);
          return { blob, url };
        });
        setNote(null);
      },
      () => setNote("L’image n’a pas pu être créée sur cet appareil."),
    );
    return () => {
      gone = true;
    };
  }, [payment, firstName, theme, hideAmount]);

  async function share() {
    if (!image) return;
    const done = await shareImage(image.blob, `viewzo-recu-${payment.reference}.png`);
    setNote(
      done === "saved"
        ? "Image enregistrée. Ajoute-la à ton statut depuis ta galerie."
        : null,
    );
  }

  return (
    <section className="panel status-share">
      <div className="panel-head">
        <h2>Partager sur mon statut</h2>
      </div>
      <p className="hint">
        Ni ton numéro ni ton nom de famille n’apparaissent. Avec le montant
        affiché, le numéro du reçu permet à chacun de vérifier qu’il est vrai.
      </p>
      <div className="status-share-body">
        {image ? (
          // A local image just drawn; next/image has nothing to optimize.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={image.url} alt="Aperçu du reçu à partager" width={180} height={320} />
        ) : (
          <div className="status-share-wait" aria-hidden="true" />
        )}
        <div className="stack">
          <div className="filters" role="group" aria-label="Fond de l’image">
            {(["clair", "sombre"] as const).map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={theme === t}
                onClick={() => setTheme(t)}
              >
                {t === "clair" ? "Clair" : "Sombre"}
              </button>
            ))}
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={hideAmount}
              onChange={(e) => setHideAmount(e.target.checked)}
            />
            <span>Cacher le montant</span>
          </label>
          <button onClick={share} disabled={!image}>
            Partager l’image
          </button>
          {note && <p className="hint">{note}</p>}
        </div>
      </div>
    </section>
  );
}
