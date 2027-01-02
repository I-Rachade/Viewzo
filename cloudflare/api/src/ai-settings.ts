import { Hono } from "hono";
import { auditStatement } from "./audit";
import { requireAuth } from "./auth";
import { capMicros, monthOf } from "./ai-budget";
import { dbDate, prismaFor } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import { feedD1 } from "./shards";
import { requireStaff, type StaffVars } from "./staff";
import { body, isBoolean } from "./validate";

// Back-office switches for each use of the AI ("Réglages → Intelligence
// artificielle"). A use that is switched off does what it does once the
// monthly cap is reached: its fallback without the AI. aiAllowed() (the one
// door every call to Claude goes through) asks here first, so no use can
// slip past a switch. Staff only: nothing of this reaches the customers, who
// never see that an AI is at work.

/** The uses of the AI, as counted in "AiUsage", with what each does without it. */
export const AI_FEATURES = {
  "live-intent": {
    name: "Vente en live : repérer les acheteurs",
    description: "Lit les commentaires du live, repère les acheteurs et remplit les paniers.",
    fallback: "mots-clés",
  },
  "brand-replies": {
    name: "Comptes marque : réponses aux commentaires",
    description: "Propose des réponses que le créateur relit avant de les copier.",
    fallback: "réponses types de la marque",
  },
  capture: {
    name: "Comptes marque : lire les vues sur les captures",
    description: "Lit les vues, l’heure, le compte et les mentions sur la capture ; l’équipe valide toujours.",
    fallback: "l’équipe lit à la main",
  },
  "brand-ideas": {
    name: "Comptes marque : idées de noms et de bios",
    description: "Suggère des noms de comptes et des bios quand une marque commande.",
    fallback: "idées préremplies",
  },
  // FRAUD_FEATURE of src/fraud-reading.ts.
  "fraud-capture": {
    name: "Campagnes : lire les preuves anti-fraude",
    description: "Lit les captures des preuves et signale les retouches ; une personne décide toujours.",
    fallback: "contrôle par l’équipe",
  },
  eval: {
    name: "Test des modèles (bêta seulement)",
    description: "Compare les modèles d’IA sur des exemples, quand l’équipe le demande.",
    fallback: "test sauté",
  },
} as const;

export type AiFeatureKey = keyof typeof AI_FEATURES;
/** The master switch's key. */
export const ALL = "ALL";

const isKnown = (key: string): key is AiFeatureKey | typeof ALL =>
  key === ALL || Object.prototype.hasOwnProperty.call(AI_FEATURES, key);

// The switched-off uses, kept 30 s per Worker instance like the modules: the
// instance that changes a switch forgets them at once, the others within 30 s.
let cacheMs = 30_000;
let cached: { until: number; off: Promise<Set<string>> } | null = null;

/** Tests change switches straight in D1 and need the change seen at once. */
export function setAiSettingsCacheMs(ms: number) {
  cacheMs = ms;
  cached = null;
}

export function forgetAiSettings() {
  cached = null;
}

function switchedOff(env: Pick<Env, "DB">) {
  const now = Date.now();
  if (cached && cached.until > now) return cached.off;
  const off = env.DB.prepare(`SELECT "feature" FROM "AiSetting" WHERE "enabled" = 0`)
    .all<{ feature: string }>()
    .then((r) => new Set((r.results ?? []).map((row) => row.feature)));
  // A failed read is not kept: the next call asks again.
  off.catch(() => {
    if (cached?.off === off) cached = null;
  });
  cached = cacheMs > 0 ? { until: now + cacheMs, off } : null;
  return off;
}

/** False when a super admin switched this use, or the whole AI, off. A base that fails to answer lets the call go. */
export async function aiFeatureOn(env: Pick<Env, "DB">, feature: string) {
  try {
    const off = await switchedOff(env);
    return !off.has(ALL) && !off.has(feature);
  } catch (e) {
    console.error("AI settings not read", e);
    return true;
  }
}

// ---- Back-office ------------------------------------------------------------

export const staffAiSettings = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffAiSettings.use("*", requireAuth);

const ACTIONS = ["ai.enable", "ai.disable"];

/** Every switch, the month's spending per use and the latest changes. */
staffAiSettings.get("/", requireStaff(["SUPER_ADMIN"]), async (c) => {
  const month = monthOf(new Date());
  const db = prismaFor(c.env);
  const [rows, usage, log] = await Promise.all([
    c.env.DB.prepare(`SELECT "feature", "enabled", "updatedBy", "updatedAt" FROM "AiSetting"`).all<{
      feature: string;
      enabled: number;
      updatedBy: string | null;
      updatedAt: string;
    }>(),
    feedD1(c.env)
      .prepare(`SELECT "feature", "calls", "costMicros" FROM "AiUsage" WHERE "month" = ?`)
      .bind(month)
      .all<{ feature: string; calls: number; costMicros: number }>()
      .catch(() => ({ results: [] as { feature: string; calls: number; costMicros: number }[] })),
    db.auditLog.findMany({
      where: { action: { in: ACTIONS }, entity: "AiSetting" },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: { actorId: true, action: true, entityId: true, createdAt: true },
    }),
  ]);
  const settings = rows.results ?? [];
  const spent = usage.results ?? [];
  const people = [...new Set([...settings.map((s) => s.updatedBy), ...log.map((l) => l.actorId)].filter((id): id is string => !!id))];
  const names = new Map(
    (people.length ? await db.user.findMany({ where: { id: { in: people } }, select: { id: true, firstName: true } }) : []).map((u) => [
      u.id,
      u.firstName,
    ]),
  );
  const row = (key: string) => settings.find((s) => s.feature === key);
  const change = (key: string) => {
    const r = row(key);
    return r ? { enabled: !!r.enabled, updatedAt: r.updatedAt, updatedBy: r.updatedBy ? (names.get(r.updatedBy) ?? null) : null } : { enabled: true, updatedAt: null, updatedBy: null };
  };
  const usd = (micros: number) => Math.round(micros / 10_000) / 100;
  const all = change(ALL);
  return c.json({
    month,
    enabled: all.enabled,
    updatedAt: all.updatedAt,
    updatedBy: all.updatedBy,
    // What the key and the cap allow, whatever the switches say.
    keySet: Boolean(c.env.ANTHROPIC_API_KEY),
    capUsd: usd(capMicros(c.env)),
    spentUsd: usd(spent.reduce((sum, u) => sum + u.costMicros, 0)),
    features: (Object.keys(AI_FEATURES) as AiFeatureKey[]).map((key) => {
      const used = spent.find((u) => u.feature === key);
      return { key, ...AI_FEATURES[key], ...change(key), calls: used?.calls ?? 0, spentUsd: usd(used?.costMicros ?? 0) };
    }),
    log: log.map((l) => ({
      at: l.createdAt,
      by: l.actorId ? (names.get(l.actorId) ?? null) : null,
      feature: l.entityId,
      enabled: l.action === "ai.enable",
    })),
  });
});

staffAiSettings.patch("/:feature", requireStaff(["SUPER_ADMIN"]), async (c) => {
  const feature = c.req.param("feature");
  const dto = await body<{ enabled: boolean }>(c, { enabled: { rules: [isBoolean] } });
  if (!isKnown(feature)) fail(404, "Tâche inconnue");
  const before = await c.env.DB.prepare(`SELECT "enabled" FROM "AiSetting" WHERE "feature" = ?`).bind(feature).first<{ enabled: number }>();
  const now = dbDate(new Date());
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO "AiSetting" ("feature","enabled","updatedBy","createdAt","updatedAt") VALUES (?,?,?,?,?)
       ON CONFLICT("feature") DO UPDATE SET "enabled" = excluded."enabled", "updatedBy" = excluded."updatedBy", "updatedAt" = excluded."updatedAt"`,
    ).bind(feature, dto.enabled ? 1 : 0, c.var.staff.userId, now, now),
    auditStatement(c.env, {
      actor: c.var.staff,
      action: dto.enabled ? "ai.enable" : "ai.disable",
      entity: "AiSetting",
      entityId: feature,
      before: { feature, enabled: before ? !!before.enabled : true },
      after: { feature, enabled: dto.enabled },
    }),
  ]);
  forgetAiSettings();
  return c.json({ feature, enabled: dto.enabled });
});
