import { call, parse, post, send } from "./api";

// Comptes Marque, creator side and the team's checks (module COMPTES_MARQUE).
// API: cloudflare/api/src/brand-missions.ts.

export type BrandNetwork =
  "TIKTOK" | "INSTAGRAM" | "FACEBOOK" | "WHATSAPP_STATUS";

export const BRAND_NETWORK_LABELS: Record<string, string> = {
  TIKTOK: "TikTok",
  INSTAGRAM: "Instagram",
  FACEBOOK: "Facebook",
  WHATSAPP_STATUS: "WhatsApp Statut",
};

export const BRAND_ACCOUNT_LABELS: Record<string, string> = {
  ASSIGNED: "À créer",
  CREATING: "En création",
  PROFILE_REVIEW: "Profil en vérification",
  WARMUP: "Échauffement",
  ACTIVE: "Actif",
  PAUSED: "En pause",
  FRAGILE: "Fragile",
  REPLACED: "Remplacé",
  CLOSED: "Clôturé",
  RETURNED: "Rendu à la marque",
};

export interface MissionPay {
  creation: number;
  warmupDay: number;
  warmupDays: number;
  total: number;
}

export interface BrandMission {
  id: string;
  brandName: string;
  network: BrandNetwork;
  city: string | null;
  mode: "CREATE" | "INVITE";
  pay: MissionPay;
  durationDays: number;
  placesLeft: number;
  /** Why the creator cannot take it; empty means they can. */
  reasons: string[];
}

export interface GuidedStep {
  key: "EMAIL" | "CREATE" | "BIO" | "PHOTO" | "LINK";
  title: string;
  body: string;
  copy?: string;
}

export interface Warmup {
  days: {
    date: string;
    status: "DONE" | "MISSED" | "IN_PROGRESS";
    warmupDay?: number;
  }[];
  completedDays: number;
  totalDays: number;
  currentDay: number | null;
  sessionsToday: number;
  sessionsPerDay: number;
  sessionMinutes: number;
  proofNeededToday: boolean;
  screenshotSent: boolean;
  videoSent: boolean;
  videoMaxSeconds: number;
  finished: boolean;
  lastRefusal: string | null;
  running: { id: string; startedAt: string } | null;
}

export interface BrandAccount {
  id: string;
  brandName: string;
  network: BrandNetwork;
  city: string | null;
  mode: "CREATE" | "INVITE";
  status: string;
  statusReason: string | null;
  profileUrl: string | null;
  photoUrl: string | null;
  inviteUrl: string | null;
  steps: GuidedStep[];
  pay: MissionPay;
  /** Creation and warm-up pay, out of pay.total. */
  earned: number;
  /** Everything the account paid, posts and bonuses included. */
  earnedTotal: number;
  warmup: Warmup | null;
}

export interface ProfileToCheck {
  id: string;
  brandName: string;
  network: BrandNetwork;
  country: string;
  city: string | null;
  handle: string | null;
  profileUrl: string | null;
  expectedBio: string;
  verificationCode: string;
  displayName: string | null;
  mode: "CREATE" | "INVITE";
  creator: {
    id: string;
    firstName: string | null;
    phone: string | null;
  } | null;
  sentAt: string;
}

export interface WarmupToCheck {
  id: string;
  day: number;
  date: string;
  minutes: number | null;
  startedAt: string;
  feedUrl: string | null;
  videoUrl: string | null;
  account: {
    id: string;
    brandName: string;
    handle: string | null;
    network: BrandNetwork;
    city: string | null;
    profileUrl: string | null;
  };
}

export interface PausedWarmup {
  id: string;
  brandName: string;
  network: BrandNetwork;
  city: string | null;
  handle: string | null;
  profileUrl: string | null;
  pausedAt: string | null;
  pauseReason: string | null;
  creator: {
    id: string;
    firstName: string | null;
    phone: string | null;
  } | null;
}

async function blob(path: string) {
  const res = await send(path, {});
  if (!res.ok) await parse(res);
  return res.blob();
}

async function upload<T>(path: string, form: FormData) {
  return parse<T>(await send(path, { method: "POST", body: form }));
}

export const brandMissionsApi = {
  home: () =>
    call<{ missions: BrandMission[]; mine: BrandAccount[] }>(
      "/me/brand-missions",
    ),
  account: (id: string) => call<BrandAccount>(`/me/brand-accounts/${id}`),
  accept: (missionId: string) =>
    call<BrandAccount>(`/me/brand-missions/${missionId}/accept`, post({})),
  sendProfile: (id: string, url: string) =>
    call<BrandAccount>(`/me/brand-accounts/${id}/profile`, post({ url })),
  startSession: (id: string) =>
    call<BrandAccount>(`/me/brand-accounts/${id}/sessions`, post({})),
  stopSession: (id: string, sessionId: string) =>
    call<BrandAccount>(
      `/me/brand-accounts/${id}/sessions/${sessionId}/stop`,
      post({}),
    ),
  sendProof: (id: string, kind: "SCREENSHOT" | "VIDEO", file: File) => {
    const form = new FormData();
    form.append("kind", kind);
    form.append("file", file);
    return upload<BrandAccount>(`/me/brand-accounts/${id}/warmup-proofs`, form);
  },
  photo: (id: string) => blob(`/me/brand-accounts/${id}/photo`),
};

export const staffBrandReviewApi = {
  queue: () =>
    call<{
      profiles: ProfileToCheck[];
      warmups: WarmupToCheck[];
      paused: PausedWarmup[];
    }>("/staff/brand-review"),
  resume: (id: string, reason: string) =>
    call<{ ok: true }>(
      `/staff/brand-review/accounts/${id}/resume`,
      post({ reason }),
    ),
  decideProfile: (id: string, decision: "VALIDATE" | "FIX", reason?: string) =>
    call<{ ok: true }>(
      `/staff/brand-review/profiles/${id}`,
      post({ decision, reason }),
    ),
  decideWarmup: (
    id: string,
    decision: "VALIDATE" | "REJECT",
    reason?: string,
  ) =>
    call<{ ok: true }>(
      `/staff/brand-review/warmups/${id}`,
      post({ decision, reason }),
    ),
  /** A proof, read with the member's token. */
  proof: (path: string) => blob(path),
};
