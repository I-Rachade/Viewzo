"use client";

import { Logo } from "../logo";
import { Modal } from "../_ui/modal";
import { QrCode } from "../_ui/qr";

/** The shop's QR code, to print and put on the counter or on parcels. */
export function ShopPoster({
  name,
  slug,
  onClose,
}: {
  name: string;
  slug: string;
  onClose: () => void;
}) {
  const url = `${window.location.origin}/b/${slug}`;
  return (
    <Modal title="QR à imprimer" onClose={onClose}>
      <div className="poster">
        <strong>{name}</strong>
        <span>Scanne pour voir nos produits</span>
        <QrCode text={url} label={`QR code de la boutique ${name}`} />
        <span>{url.replace(/^https?:\/\//, "")}</span>
        <small>
          <Logo size={18} /> Viewzo Marché
        </small>
      </div>
      <p className="hint">
        Pose-le sur ton comptoir ou glisse-le dans tes colis.
      </p>
      <button type="button" onClick={() => window.print()}>
        Imprimer
      </button>
    </Modal>
  );
}
