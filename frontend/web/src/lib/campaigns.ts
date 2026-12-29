import {
  CampaignObjective,
  CampaignPackage,
  CampaignStatus,
  CampaignView,
  ContentCase,
  ContentType,
  NoAssetsChoice,
  SocialNetwork,
} from "./api";
import type { IconName } from "../app/_shell/icons";
import type { Tone } from "../app/_ui/parts";

export const CAMPAIGN_TONES: Record<CampaignStatus, Tone> = {
  DRAFT: "neutral",
  PENDING_PAYMENT: "pending",
  PENDING_REVIEW: "pending",
  ACTIVE: "paid",
  PAUSED: "neutral",
  REJECTED: "refused",
  COMPLETED: "neutral",
};

export const OBJECTIVES: Record<
  CampaignObjective,
  { title: string; hint: string; icon: IconName }
> = {
  AWARENESS: { title: "Être connu", hint: "Beaucoup de vues", icon: "megaphone" },
  SALES: {
    title: "Vendre",
    hint: "Des messages et des commandes",
    icon: "shop",
  },
  DOWNLOADS: {
    title: "Des téléchargements",
    hint: "Faire installer ton app",
    icon: "down",
  },
  TRAFFIC: { title: "Des visites", hint: "Envoyer vers ton site", icon: "globe" },
};

export const CONTENT_CASES: Record<
  ContentCase,
  { title: string; hint: string; icon: IconName }
> = {
  READY: {
    title: "Tout est prêt",
    hint: "Les créateurs publient tes visuels tels quels",
    icon: "photo",
  },
  PARTIAL: {
    title: "Une partie",
    hint: "Logo, photos ou rushes à monter",
    icon: "list",
  },
  NONE: {
    title: "Rien encore",
    hint: "Les créateurs filment d’après ton brief",
    icon: "play",
  },
};

// The limits of the API (cloudflare/api/src/pricing.ts and campaigns.ts).
export const UNVERIFIED_MAX = 100_000;
export const MIN_TOP_UP = 5_000;
const PACKAGE_MAX: [CampaignPackage, number][] = [
  ["BASIC", 1],
  ["PRO", 3],
  ["PREMIUM", 6],
];

/** The smallest package that takes this many networks. */
export const packageFor = (networks: number): CampaignPackage =>
  PACKAGE_MAX.find(([, max]) => networks <= max)?.[0] ?? "ELITE";

/** Ways to begin, with a price and what to expect of it. */
export const MODELS = {
  boutique: {
    title: "Faire connaître ma boutique",
    text: "Des créateurs publient ton visuel sur TikTok.",
    icon: "shop",
    objective: "AWARENESS",
    contentCase: "READY",
    network: "TIKTOK",
    contentType: "PROVIDED_ASSETS",
    budget: 25_000,
    views: 25_000,
  },
  produit: {
    title: "Montrer un produit",
    text: "Des créateurs en parlent face caméra sur Instagram.",
    icon: "play",
    objective: "SALES",
    contentCase: "NONE",
    noAssetsChoice: "CREATOR_VIDEOS",
    network: "INSTAGRAM",
    contentType: "FACECAM",
    budget: 65_000,
    views: 50_000,
  },
  contacts: {
    title: "Toucher les contacts",
    text: "Ton visuel dans des statuts WhatsApp.",
    icon: "chat",
    objective: "SALES",
    contentCase: "READY",
    network: "WHATSAPP_STATUS",
    contentType: "PROVIDED_ASSETS",
    budget: 20_000,
    views: 20_000,
  },
} satisfies Record<
  string,
  {
    title: string;
    text: string;
    icon: IconName;
    objective: CampaignObjective;
    contentCase: ContentCase;
    noAssetsChoice?: NoAssetsChoice;
    network: SocialNetwork;
    contentType: ContentType;
    budget: number;
    views: number;
  }
>;

export const STEPS = [
  "But et dates",
  "Ton contenu",
  "Réseaux et budget",
  "Consignes",
  "Vérifier et payer",
] as const;

/** The first step a draft still needs, from 1 to 5. */
export function nextStep(c: CampaignView) {
  if (c.title.trim().length < 3) return 1;
  if (
    c.contentCase !== "NONE" &&
    !c.assetUrls.length &&
    !c.files.some((f) => f.purpose === "ASSET")
  ) {
    return 2;
  }
  if (!c.platforms.length) return 3;
  if ((c.keyMessage ?? "").trim().length < 3) return 4;
  return 5;
}

/** Not paid yet, and still payable. */
export const isToPay = (c: CampaignView) =>
  !c.fundedAt &&
  ["PENDING_PAYMENT", "PENDING_REVIEW", "ACTIVE"].includes(c.status);

export const creatorsOf = (c: CampaignView) =>
  c.platforms.reduce((sum, p) => sum + p.creators, 0);

export const costPer1000 = (c: CampaignView) =>
  c.verifiedViews ? Math.round((c.spent * 1000) / c.verifiedViews) : null;

/** How much of [whole] is used, for a bar. */
export const share = (part: number, whole: number) =>
  whole > 0 ? `${Math.min(100, Math.round((part / whole) * 100))}%` : "0%";
