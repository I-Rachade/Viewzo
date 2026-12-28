// The legal pages (/conditions, /confidentialite, /mentions-legales).

/**
 * Date of the terms people agree to. The API records it with each agreement
 * (TERMS_VERSION in cloudflare/api/src/terms.ts): change both together, and
 * everybody is asked once more.
 */
export const TERMS_VERSION = "2026-12-28";

/** True until a lawyer has read the texts: the pages then say so. */
export const LEGAL_DRAFT = true;

/**
 * Who runs Viewzo. Null shows "À compléter" on the pages: never guess these.
 */
export const PUBLISHER: Record<
  | "name"
  | "legalForm"
  | "address"
  | "registration"
  | "director"
  | "email"
  | "phone",
  string | null
> = {
  name: null,
  legalForm: null,
  address: null,
  registration: null,
  director: null,
  email: null,
  phone: null,
};

/**
 * How long Didit keeps the identity photos, as set in its console (Application
 * settings, Data and privacy, Data retention). Null shows "À compléter".
 */
export const DIDIT_KEEPS: string | null = null;

/** The pages, for the headers and footers that link to them. */
export const LEGAL_LINKS = [
  { href: "/conditions", label: "Conditions" },
  { href: "/confidentialite", label: "Confidentialité" },
  { href: "/mentions-legales", label: "Mentions légales" },
] as const;

const LEGAL_PATHS: string[] = [
  ...LEGAL_LINKS.map((l) => l.href),
  "/supprimer-mon-compte",
];

export const isLegalPath = (path: string) => LEGAL_PATHS.includes(path);
