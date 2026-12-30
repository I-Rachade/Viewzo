import type { NotificationType } from "./generated/prisma/client";
import { isBoolean, type Spec } from "./validate";

// What each person hears about, and where: in Viewzo (the bell) and by
// e-mail. WhatsApp needs a WhatsApp Business sender, which Viewzo has not.

export const GROUPS = ["ACTIONS", "MONEY", "TASKS", "LIVES"] as const;
export type NotificationGroup = (typeof GROUPS)[number];
export type NotificationSettings = Record<NotificationGroup, { app: boolean; email: boolean }>;

export const DEFAULT_SETTINGS: NotificationSettings = {
  ACTIONS: { app: true, email: false },
  MONEY: { app: true, email: true },
  TASKS: { app: true, email: false },
  LIVES: { app: true, email: false },
};

const GROUP_OF: Record<NotificationType, NotificationGroup | null> = {
  PROOF_REMINDER: "ACTIONS",
  POST_NEEDS_FIX: "ACTIONS",
  POST_REJECTED: "ACTIONS",
  ACCOUNT_REVIEWED: "ACTIONS",
  CAMPAIGN_REVIEWED: "ACTIONS",
  IDENTITY_REVIEWED: "ACTIONS",
  DISPUTE_UPDATED: "ACTIONS",
  MARKET_DELIVERY: "ACTIONS",
  SHOP_QUESTION: "ACTIONS",
  BRAND_UPDATE: "ACTIONS",
  POST_VALIDATED: "MONEY",
  WITHDRAWAL_UPDATED: "MONEY",
  CAMPAIGN_COMPLETED: "MONEY",
  NEW_TASK: "TASKS",
  LIVE_UPDATED: "LIVES",
  LIVE_REMINDER: "LIVES",
  // The team writes to one person, about their account: always shown.
  TEAM_MESSAGE: null,
  // Nobody of the team can silence these; they have their own e-mail.
  OPS_ALERT: null,
};

/** Unreadable or missing choices fall back to the defaults, one by one. */
export function readSettings(text: string | null): NotificationSettings {
  let saved: Partial<Record<string, { app?: unknown; email?: unknown }>> = {};
  try {
    saved = JSON.parse(text ?? "{}") ?? {};
  } catch {
    // The defaults.
  }
  const pick = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
  return Object.fromEntries(
    GROUPS.map((g) => [
      g,
      { app: pick(saved[g]?.app, DEFAULT_SETTINGS[g].app), email: pick(saved[g]?.email, DEFAULT_SETTINGS[g].email) },
    ]),
  ) as NotificationSettings;
}

/** Where a notification of this type goes for somebody with these settings. */
export function channelsFor(type: NotificationType, settings: string | null) {
  const group = GROUP_OF[type];
  return group ? readSettings(settings)[group] : { app: true, email: false };
}

export const settingSpec: Spec = {
  group: { rules: [(v, f) => (GROUPS.includes(v as never) ? null : `${f} must be one of the following values: ${GROUPS.join(", ")}`)] },
  app: { optional: true, rules: [isBoolean] },
  email: { optional: true, rules: [isBoolean] },
};
