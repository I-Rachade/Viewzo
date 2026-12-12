"use client";

import { useState } from "react";
import type { DeliveryInput, DeliveryStatus, MarketDelivery } from "@/lib/api";

// Delivery by Zedeka in Lomé: the buyer's contact and drop-off point.

const SAVED = "viewzo.delivery";

export type DeliveryDraft = {
  name: string;
  phone: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
};

const EMPTY: DeliveryDraft = {
  name: "",
  phone: "",
  address: "",
  latitude: null,
  longitude: null,
};

/** The last drop-off point used on this device (never sent elsewhere). */
export function savedDelivery(): DeliveryDraft {
  if (typeof window === "undefined") return EMPTY;
  try {
    const raw = window.localStorage.getItem(SAVED);
    return raw ? { ...EMPTY, ...(JSON.parse(raw) as DeliveryDraft) } : EMPTY;
  } catch {
    return EMPTY;
  }
}

export function rememberDelivery(d: DeliveryDraft) {
  try {
    window.localStorage.setItem(SAVED, JSON.stringify(d));
  } catch {
    // Private browsing: nothing kept.
  }
}

/** Complete, or what is still missing. */
export function deliveryInput(d: DeliveryDraft): DeliveryInput | string {
  if (d.name.trim().length < 2) return "Indique ton prénom";
  if (d.phone.replace(/\D/g, "").length < 8) return "Indique ton numéro";
  if (d.address.trim().length < 5) return "Indique ton quartier et un repère";
  if (d.latitude == null || d.longitude == null) {
    return "Partage ta position pour le livreur";
  }
  return {
    name: d.name.trim(),
    phone: d.phone.trim(),
    address: d.address.trim(),
    latitude: d.latitude,
    longitude: d.longitude,
  };
}

export function DeliveryFields({
  value,
  onChange,
}: {
  value: DeliveryDraft;
  onChange: (d: DeliveryDraft) => void;
}) {
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const set = (patch: Partial<DeliveryDraft>) =>
    onChange({ ...value, ...patch });

  function locate() {
    if (!navigator.geolocation) {
      setGeoError("Ton navigateur ne donne pas ta position.");
      return;
    }
    setLocating(true);
    setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        set({
          latitude: Math.round(pos.coords.latitude * 1e6) / 1e6,
          longitude: Math.round(pos.coords.longitude * 1e6) / 1e6,
        });
      },
      () => {
        setLocating(false);
        setGeoError(
          "Position refusée : autorise-la dans ton navigateur, sur place, puis réessaie.",
        );
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  }

  const located = value.latitude != null && value.longitude != null;
  return (
    <div className="stack">
      <label>
        Prénom
        <input
          value={value.name}
          onChange={(e) => set({ name: e.target.value })}
          autoComplete="given-name"
          maxLength={60}
        />
      </label>
      <label>
        Numéro de téléphone
        <input
          value={value.phone}
          onChange={(e) => set({ phone: e.target.value })}
          inputMode="tel"
          autoComplete="tel"
          placeholder="90 00 00 00"
          maxLength={24}
        />
      </label>
      <label>
        Quartier et repère
        <input
          value={value.address}
          onChange={(e) => set({ address: e.target.value })}
          placeholder="Bè Kpota, près de la pharmacie"
          maxLength={200}
        />
      </label>
      <div className="actions">
        <button
          type="button"
          className="secondary"
          onClick={locate}
          disabled={locating}
        >
          {locating
            ? "Recherche de ta position…"
            : located
              ? "Position enregistrée ✓ (mettre à jour)"
              : "Partager ma position"}
        </button>
      </div>
      {geoError && <p className="error">{geoError}</p>}
    </div>
  );
}

export const DELIVERY_LABELS: Record<DeliveryStatus, string> = {
  PENDING: "En attente d’un livreur Zedeka",
  ACCEPTED: "Livreur en route vers la boutique",
  PICKED_UP: "Colis récupéré, en route vers toi",
  DELIVERED: "Livré",
  CANCELLED: "Livraison annulée",
  RELEASED: "Aucun livreur libre",
};

export const DELIVERY_PILL: Record<DeliveryStatus, string> = {
  PENDING: "pending",
  ACCEPTED: "pending",
  PICKED_UP: "pending",
  DELIVERED: "paid",
  CANCELLED: "refused",
  RELEASED: "refused",
};

/** One line for a delivery, for the shop and the buyer. */
export function DeliveryLine({
  d,
  forShop = false,
}: {
  d: MarketDelivery;
  forShop?: boolean;
}) {
  const label =
    forShop && d.status === "ACCEPTED"
      ? "Livreur en route vers toi"
      : forShop && d.status === "PICKED_UP"
        ? "Colis récupéré, en livraison"
        : DELIVERY_LABELS[d.status];
  return (
    <span className={`pill ${DELIVERY_PILL[d.status]}`}>
      {label}
      {d.courier && d.status !== "DELIVERED" ? ` · ${d.courier}` : ""}
    </span>
  );
}
