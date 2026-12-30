import { ApiError } from "@/lib/api";
import { BRAND_NETWORK_LABELS } from "@/lib/brand-missions";
import type { Tone } from "../_ui/parts";

// The API answers 404 MODULE_OFF while the module is off.
export const isOff = (e: unknown) =>
  e instanceof ApiError && e.code === "MODULE_OFF";
export const OFF = "Les comptes marque ne sont pas ouverts pour le moment.";

export const where = (network: string, city: string | null) =>
  [BRAND_NETWORK_LABELS[network] ?? network, city].filter(Boolean).join(" · ");

export const toneOf = (status: string): Tone =>
  status === "ACTIVE"
    ? "paid"
    : status === "PAUSED" || status === "FRAGILE" || status === "CREATING"
      ? "pending"
      : status === "REPLACED" || status === "CLOSED"
        ? "refused"
        : "accent";
