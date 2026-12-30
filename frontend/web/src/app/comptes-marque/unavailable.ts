import { ApiError } from "@/lib/api";

// The API answers 404 MODULE_OFF on every Comptes Marque route while the
// module is off.
export function isUnavailable(e: unknown) {
  return e instanceof ApiError && e.code === "MODULE_OFF";
}

export const UNAVAILABLE = "Les comptes marque ne sont pas disponibles pour le moment.";
