import {
  AccountStatus,
  ClosedTask,
  ContentType,
  CreatorAssignment,
  CreatorSpecialty,
  CreatorTask,
  MyAccount,
  NETWORK_LABELS,
  SocialNetwork,
  TaskNeed,
} from "./api";
import { day } from "./format";

/** The kind of post, said to the person who makes it. */
export const TASK_LABELS: Record<ContentType, string> = {
  PROVIDED_ASSETS: "Publier le visuel fourni",
  VIDEO_WITH_POSTERS: "Vidéo avec les affiches de la marque",
  FACECAM: "Vidéo face caméra",
  VLOG_DEMO_UNBOXING: "Vlog, démo ou unboxing",
  FULL_EDITING: "Montage complet",
  MOTION_DESIGN: "Motion design",
  FREE_BRIEF: "Vidéo libre",
};

/** The specialties a kind of post asks for: one is enough, [] for any, null
 * for posting what is provided (cloudflare/api/src/pricing.ts). */
export const TASK_SPECIALTIES: Record<ContentType, CreatorSpecialty[] | null> = {
  PROVIDED_ASSETS: null,
  VIDEO_WITH_POSTERS: [],
  FACECAM: ["FACECAM"],
  VLOG_DEMO_UNBOXING: ["VLOG", "PRODUCT_DEMO", "UNBOXING"],
  FULL_EDITING: ["FULL_EDITING"],
  MOTION_DESIGN: ["MOTION_DESIGN"],
  FREE_BRIEF: [],
};

/** "TikTok", but "WhatsApp" for an account: "ton compte WhatsApp". */
export const accountName = (n: SocialNetwork) =>
  n === "WHATSAPP_STATUS" ? "WhatsApp" : NETWORK_LABELS[n];

export const gain = (views: number, ratePer1000: number) =>
  Math.floor((views * ratePer1000) / 1000);

/**
 * How many views this person can expect on a network: those of their last
 * validated post there, else the average they have on their statuts. Null
 * when nothing is known: no promise is made then.
 */
export function usualViews(
  network: SocialNetwork,
  posts: CreatorAssignment[],
  accounts: MyAccount[],
): { views: number; from: string } | null {
  const last = posts
    .filter(
      (p) =>
        p.task.network === network &&
        p.reviewStatus === "VALIDATED" &&
        p.validViews > 0,
    )
    .sort((a, b) => (b.submittedAt ?? "").localeCompare(a.submittedAt ?? ""))[0];
  if (last) {
    return {
      views: last.validViews,
      from:
        network === "WHATSAPP_STATUS"
          ? "comme ton dernier statut"
          : `comme ta dernière publication ${NETWORK_LABELS[network]}`,
    };
  }
  const average = accounts.find((a) => a.network === network)?.avgStatusViews;
  return network === "WHATSAPP_STATUS" && average
    ? { views: average, from: "ta moyenne par statut" }
    : null;
}

export interface Lock {
  // "Ton compte Instagram est en vérification"
  reason: string;
  action: string;
  href: string;
}

const ACCOUNT_LOCK: Partial<Record<AccountStatus, string>> = {
  PENDING: "est en vérification",
  NEEDS_FIX: "est à corriger",
  NOT_ELIGIBLE: "n’est pas encore éligible",
  SUSPENDED: "est suspendu",
};

/** Why a task cannot be taken for want of an account, and what to do. */
export function accountLock(network: SocialNetwork, accounts: MyAccount[]): Lock {
  const account = accounts.find((a) => a.network === network);
  const why = account && ACCOUNT_LOCK[account.status];
  if (!account || !why) {
    return {
      reason: `Ajoute ton compte ${accountName(network)}`,
      action: "Ajouter",
      href: `/comptes?ajouter=${network}`,
    };
  }
  return {
    reason: `Ton compte ${accountName(network)} ${why}`,
    action: "Voir mon compte",
    href: "/comptes",
  };
}

/** Why a closed task is closed: the first thing to do about it. */
export function needLock(task: ClosedTask, accounts: MyAccount[]): Lock {
  const has = (n: TaskNeed) => task.needs.includes(n);
  if (has("ORIGINAL") || has("SPECIALTY") || has("FACE") || has("PROVIDED")) {
    const reason = has("PROVIDED")
      ? "Coche « Je publie les visuels fournis »"
      : !has("ORIGINAL") && !has("SPECIALTY")
        ? "Il faut montrer son visage"
        : "Dis d’abord ce que tu sais faire";
    return { reason, action: "Mes compétences", href: "/competences" };
  }
  if (!task.hasAccount) return accountLock(task.network, accounts);
  return {
    reason: "Vérifie d’abord ton identité",
    action: "Vérifier",
    href: "/identite",
  };
}

/** Best paid first with the person's own views, else by rate. */
export function byGain(posts: CreatorAssignment[], accounts: MyAccount[]) {
  const worth = (t: CreatorTask) =>
    gain(usualViews(t.network, posts, accounts)?.views ?? 1000, t.creatorRatePer1000);
  return (a: CreatorTask, b: CreatorTask) =>
    worth(b) - worth(a) || a.campaign.endsAt.localeCompare(b.campaign.endsAt);
}

const STEP_NAMES: Record<string, string> = {
  "H+1": "1 heure",
  "J+1": "1 jour",
  "J+7": "7 jours",
  "J+30": "30 jours",
};
// When each step's window closes, in hours (captures.ts, proof-views.ts).
const POST_CLOSES = [12, 4 * 24, 18 * 24, 32 * 24];
const STATUS_CLOSES = [11, 20, 25];

export interface Step {
  name: string;
  hint: string;
  state: "done" | "now" | "missed" | "next";
}

/** The dated screenshots of a post: "1 heure, 1 jour, 7 jours, 30 jours". */
export function captureSteps(post: CreatorAssignment, now = new Date()): Step[] {
  const statut = post.task.network === "WHATSAPP_STATUS";
  const plan = post.proofPlan ?? post.capturePlan;
  const start = plan?.steps[0].dueAt
    ? new Date(plan.steps[0].dueAt).getTime() - (statut ? 0 : 3600_000)
    : null;
  return (plan?.steps ?? []).map((s, i) => {
    const name = STEP_NAMES[s.label] ?? s.label;
    if (s.doneAt) return { name, hint: day(s.doneAt, now), state: "done" };
    if (start === null || !s.dueAt) {
      return { name, hint: "à venir", state: i === 0 ? "now" : "next" };
    }
    const closes = start + (statut ? STATUS_CLOSES : POST_CLOSES)[i] * 3600_000;
    if (now.getTime() >= closes) return { name, hint: "manquée", state: "missed" };
    return new Date(s.dueAt) <= now
      ? { name, hint: "à envoyer", state: "now" }
      : { name, hint: day(s.dueAt, now), state: "next" };
  });
}

export type PostGroup = "todo" | "review" | "valid" | "done";

/** Under which tab of "Mes publications" a post goes. */
export function groupOf(post: CreatorAssignment, now = new Date()): PostGroup {
  const over = new Date(post.task.campaign.endsAt) <= now;
  if (post.status === "ACCEPTED") return over ? "done" : "todo";
  if (post.reviewStatus === "REJECTED") return "done";
  if (post.reviewStatus === "NEEDS_FIX") return "todo";
  if (captureSteps(post, now).some((s) => s.state === "now")) return "todo";
  if (post.reviewStatus === "TO_REVIEW") return "review";
  return post.onlineCheck && !post.onlineCheck.doneAt ? "valid" : "done";
}
