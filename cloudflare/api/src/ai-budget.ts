import type { Env } from "./env";
import { report } from "./alerts";
import { dbDate } from "./db";
import { feedD1 } from "./shards";
import { aiFeatureOn } from "./ai-settings";

// A monthly cap on what the AI costs (audit, "réduire le coût de l'IA").
// Each call to Claude asks aiAllowed() first and hands its usage to
// recordAiUsage() after. The month's total lives in "AiUsage" (flux base),
// one row per month and use. At 80 % of AI_MONTHLY_CAP_USD the team gets an
// alert; at 100 % every use falls back to what it does without the AI
// (keywords, stock replies, the team's own check) until the next month.

/** The uses that call Claude, as they are counted in "AiUsage". */
export type AiFeature = "live-intent" | "brand-replies" | "capture" | "brand-ideas" | (string & {});

export const DEFAULT_CAP_USD = 300;

/** Dollars per million tokens: input, output. Cache writes cost 1.25 × input, cache reads 0.1 ×. */
const PRICES: Record<string, [number, number]> = {
  "claude-haiku-5-5": [0.1, 0.5],
  "claude-sonnet-5-6": [2, 10],
  "claude-sonnet-5-5": [2, 10],
  "claude-opus-5-6": [4, 20],
  "claude-opus-5-5": [4, 20],
};
// An unknown model is counted at the Opus price: better too high than unseen.
const UNKNOWN: [number, number] = [4, 20];

export interface AiUsageIn {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

const n = (v: number | null | undefined) => (typeof v === "number" && v > 0 ? v : 0);

/** What one call cost, in millionths of a dollar. */
export function costMicros(model: string, usage: AiUsageIn) {
  const [inPrice, outPrice] = PRICES[model] ?? UNKNOWN;
  // Dollars per million tokens is millionths of a dollar per token.
  return Math.ceil(
    n(usage.input_tokens) * inPrice +
      n(usage.cache_creation_input_tokens) * inPrice * 1.25 +
      n(usage.cache_read_input_tokens) * inPrice * 0.1 +
      n(usage.output_tokens) * outPrice,
  );
}

export function capMicros(env: Pick<Env, "AI_MONTHLY_CAP_USD">) {
  const cap = Number(env.AI_MONTHLY_CAP_USD ?? DEFAULT_CAP_USD);
  return Math.round((Number.isFinite(cap) && cap >= 0 ? cap : DEFAULT_CAP_USD) * 1_000_000);
}

export const monthOf = (now: Date) => now.toISOString().slice(0, 7);

// The month's total, kept a little in each Worker so a busy live does not
// read the base before every batch. Each record adds what it spent.
const TTL_MS = 30_000;
let cached: { month: string; micros: number; at: number } | null = null;

/** Forgets the kept total (tests). */
export function forgetAiTotal() {
  cached = null;
}

export async function monthTotalMicros(env: Env, now = new Date()) {
  const month = monthOf(now);
  if (cached && cached.month === month && now.getTime() - cached.at < TTL_MS) return cached.micros;
  const row = await feedD1(env)
    .prepare(`SELECT COALESCE(SUM("costMicros"), 0) AS total FROM "AiUsage" WHERE "month" = ?`)
    .bind(month)
    .first<{ total: number }>();
  cached = { month, micros: row?.total ?? 0, at: now.getTime() };
  return cached.micros;
}

/**
 * True while the use is switched on in the back-office (src/ai-settings.ts)
 * and the month's spending is under the cap. A base that fails to answer lets
 * the call go.
 */
export async function aiAllowed(env: Env, feature: AiFeature, now = new Date()) {
  if (!(await aiFeatureOn(env, feature))) return false;
  try {
    const total = await monthTotalMicros(env, now);
    if (total < capMicros(env)) return true;
    await report(env, `ia.plafond.${monthOf(now)}`, `Plafond IA du mois atteint : l'app fonctionne sans IA jusqu'au mois prochain (dernier usage refusé : ${feature})`, now);
    return false;
  } catch (e) {
    console.error("AI budget not read", e);
    return true;
  }
}

/** Adds one call to the month's count, and warns the team when it crosses 80 % of the cap. Never throws. */
export async function recordAiUsage(env: Env, feature: AiFeature, model: string, usage: AiUsageIn | null | undefined, now = new Date()) {
  if (!usage) return;
  const cost = costMicros(model, usage);
  const month = monthOf(now);
  try {
    const before = await monthTotalMicros(env, now);
    await feedD1(env)
      .prepare(
        `INSERT INTO "AiUsage" ("month", "feature", "calls", "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "costMicros", "updatedAt")
         VALUES (?1, ?2, 1, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT ("month", "feature") DO UPDATE SET
           "calls" = "calls" + 1, "inputTokens" = "inputTokens" + ?3, "outputTokens" = "outputTokens" + ?4,
           "cacheReadTokens" = "cacheReadTokens" + ?5, "cacheWriteTokens" = "cacheWriteTokens" + ?6,
           "costMicros" = "costMicros" + ?7, "updatedAt" = ?8`,
      )
      .bind(month, feature, n(usage.input_tokens), n(usage.output_tokens), n(usage.cache_read_input_tokens), n(usage.cache_creation_input_tokens), cost, dbDate(now))
      .run();
    const after = before + cost;
    if (cached && cached.month === month) cached.micros = after;
    const warnAt = capMicros(env) * 0.8;
    if (before < warnAt && after >= warnAt) {
      await report(env, `ia.plafond80.${month}`, `Dépense IA du mois à 80 % du plafond (${Math.round(after / 1_000_000)} $ sur ${Math.round(capMicros(env) / 1_000_000)} $)`, now);
    }
  } catch (e) {
    console.error("AI usage not recorded", e);
  }
}
