// Comptes marque, phase 8, step 71: the automatic check of a brand post
// before anyone in the team looks at it. Link, network, account, time,
// partner mention and "branded content" label. Pure: the route passes the
// post, its window, what was read on the capture (step 75) and the risk score.

import type { SocialNetwork } from "./generated/prisma/client";
import { linkMatchesNetwork } from "./risk";

export type CheckStatus = "OK" | "WARN" | "FAIL" | "SKIP";
export type PrecheckColor = "GREEN" | "ORANGE" | "RED";

export interface PrecheckInput {
  network: SocialNetwork;
  /** The brand account's handle, with or without @. */
  handle: string;
  postUrl: string | null;
  windowStart: Date;
  windowEnd: Date;
  /** When the post went online: from the capture, else when the link was sent. */
  publishedAt: Date;
  /** The creator ticked "contenu de marque" / "partenariat rémunéré". */
  brandedContentDeclared: boolean;
  /** Read on the capture (step 75): null when it could not be read. */
  read: { partnerMention: boolean | null; brandedLabel: boolean | null; handle: string | null } | null;
  /** The same screenshot was sent for another post. */
  duplicateImage: boolean;
  /** Existing fraud score (risk.ts), 0 to 100. */
  riskScore: number;
}

export interface PrecheckResult {
  color: PrecheckColor;
  late: boolean;
  checks: { code: string; status: CheckStatus; message: string }[];
}

/** Fraud score from which a post goes to the team's "Alertes fraude". */
export const RISK_ALERT = 50;

const norm = (h: string) => h.trim().replace(/^@/, "").toLowerCase();

/**
 * The account a post link names, where the network puts it in the link.
 * Instagram, Facebook and YouTube links usually do not: null, check skipped.
 */
export function handleFromUrl(network: SocialNetwork, url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const parts = u.pathname.split("/").filter(Boolean);
  switch (network) {
    case "TIKTOK":
    case "THREADS": {
      const at = parts.find((p) => p.startsWith("@"));
      return at ? norm(at) : null;
    }
    case "X":
      return parts.length >= 3 && parts[1] === "status" ? norm(parts[0]) : null;
    case "TELEGRAM":
      return parts.length >= 1 && parts[0] !== "c" && parts[0] !== "s" ? norm(parts[0]) : null;
    default:
      return null;
  }
}

export function precheck(i: PrecheckInput): PrecheckResult {
  const checks: PrecheckResult["checks"] = [];
  const add = (code: string, status: CheckStatus, message: string) => checks.push({ code, status, message });
  const isStatus = i.network === "WHATSAPP_STATUS";

  // Link and network.
  if (isStatus) {
    add("LINK", "SKIP", "Statut WhatsApp : pas de lien, la capture fait foi");
  } else if (!i.postUrl) {
    add("LINK", "FAIL", "Lien de la publication manquant");
  } else if (!linkMatchesNetwork(i.network, i.postUrl)) {
    add("LINK", "FAIL", "Le lien ne correspond pas au réseau du compte");
  } else {
    add("LINK", "OK", "Lien sur le bon réseau");
  }

  // Account: from the link, else from the capture.
  const fromLink = !isStatus && i.postUrl ? handleFromUrl(i.network, i.postUrl) : null;
  const seen = fromLink ?? (i.read?.handle ? norm(i.read.handle) : null);
  if (!seen) add("ACCOUNT", "SKIP", "Compte non lisible dans le lien ni sur la capture");
  else if (seen !== norm(i.handle)) add("ACCOUNT", "FAIL", `Publié sur @${seen} au lieu de @${norm(i.handle)}`);
  else add("ACCOUNT", "OK", `Publié sur @${seen}`);

  // Time: inside the window, else late (half pay) or early.
  const t = i.publishedAt.getTime();
  const late = t > i.windowEnd.getTime();
  if (t < i.windowStart.getTime()) add("TIME", "WARN", "Publié avant l'ouverture de la fenêtre");
  else if (late) add("TIME", "WARN", `Publié ${lateText(t - i.windowEnd.getTime())} après la fin de la fenêtre`);
  else add("TIME", "OK", "Publié dans la fenêtre");

  // Partner mention, read on the capture.
  const mention = i.read?.partnerMention ?? null;
  if (mention === false) add("MENTION", "FAIL", "Mention « Partenaire de… » absente de la capture");
  else if (mention === null) add("MENTION", "WARN", "Mention partenaire non lue, à vérifier");
  else add("MENTION", "OK", "Mention partenaire présente");

  // "Branded content" label: declared by the creator, seen on the capture when possible.
  if (isStatus) add("LABEL", "SKIP", "Pas d'étiquette « contenu de marque » sur WhatsApp");
  else if (!i.brandedContentDeclared) add("LABEL", "FAIL", "Étiquette « contenu de marque » non activée");
  else if (i.read?.brandedLabel === false) add("LABEL", "WARN", "Étiquette déclarée mais pas vue sur la capture");
  else add("LABEL", "OK", "Étiquette « contenu de marque » activée");

  if (i.duplicateImage) add("DUPLICATE", "FAIL", "Capture déjà envoyée pour une autre publication");
  if (i.riskScore >= RISK_ALERT) add("RISK", "WARN", `Score de fraude ${i.riskScore} sur 100`);

  const color: PrecheckColor = checks.some((c) => c.status === "FAIL")
    ? "RED"
    : checks.some((c) => c.status === "WARN")
      ? "ORANGE"
      : "GREEN";
  return { color, late, checks };
}

function lateText(ms: number) {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60}` : `${h} h`;
}
