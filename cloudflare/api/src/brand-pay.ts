// Comptes marque, phase 8: what a brand post pays the creator and costs the
// brand (steps 72 and 74). Pure functions: the module's routes and jobs pass
// everything in, so every franc can be checked by a test.
//
// Default amounts from the "Comptes Marque" plan, part 8. They are FCFA and
// can be changed per country in the back-office (settings of phase 4), which
// passes its own rates in place of these.

export type BrandPlan = "TRIAL" | "GROWTH";

export interface CreatorRates {
  /** Paid for a post made inside its window. */
  post: number;
  /** Share of the post price paid when it was late. */
  latePayPercent: number;
  /** For 1 000 verified views. */
  viewBonusPer1000: number;
  /** Most view bonus one post can earn, null for none. */
  viewBonusCap: number | null;
  /** Extra share of the month's pay when every post of the month was on time. */
  regularityBonusPercent: number;
}

// No cap on the bonus by default: the brand pays every view above what its
// plan includes at 400 per 1 000, more than the creator's 150, so a post that
// does well never costs Viewzo money (phase 1, "Pourquoi un seuil à 3 000 vues").
export const DEFAULT_CREATOR_RATES: Record<BrandPlan, CreatorRates> = {
  TRIAL: { post: 250, latePayPercent: 50, viewBonusPer1000: 150, viewBonusCap: null, regularityBonusPercent: 10 },
  GROWTH: { post: 400, latePayPercent: 50, viewBonusPer1000: 150, viewBonusCap: null, regularityBonusPercent: 10 },
};

export interface BrandRates {
  /** Paid for each post (trial), 0 when the monthly price covers it. */
  post: number;
  per1000: number;
  /** Views of a post the plan already covers. */
  includedViews: number;
  /** Most the brand pays for the views of one post, null for none. */
  viewsCap: number | null;
}

/**
 * Prices before tax, Togo and Benin (phase 1). Côte d'Ivoire and Senegal pay
 * 960 and 480: the country settings pass their own rates.
 * Trial: every post and every view. Growth: the monthly price covers the
 * posts and their first 3 000 views; views beyond are paid on top.
 */
export const DEFAULT_BRAND_RATES: Record<BrandPlan, BrandRates> = {
  TRIAL: { post: 800, per1000: 400, includedViews: 0, viewsCap: null },
  GROWTH: { post: 0, per1000: 400, includedViews: 3_000, viewsCap: null },
};

/** A post earns views for this many days after it went online, then its pay is fixed. */
export const EARNING_WINDOW_DAYS = 30;
const DAY = 24 * 3600 * 1000;
const HOUR = 3600 * 1000;

export function earningWindowEnd(publishedAt: Date) {
  return new Date(publishedAt.getTime() + EARNING_WINDOW_DAYS * DAY);
}

export function isEarningClosed(publishedAt: Date, now = new Date()) {
  return now.getTime() >= earningWindowEnd(publishedAt).getTime();
}

/**
 * Views that count for a post: the highest verified reading taken inside its
 * 30 days (the team's count or the platform's, never the AI's reading of a
 * capture). Readings after day 30 are ignored, so a late count cannot raise a
 * fixed pay, and a lower later reading cannot take money back.
 */
export function countedViews(
  readings: { views: number; takenAt: Date; source?: string }[],
  publishedAt: Date,
  until: Date = earningWindowEnd(publishedAt),
) {
  const end = until.getTime();
  // Once the team has counted, its number wins over any reading taken before it.
  let staffAt = -Infinity;
  for (const r of readings) if (r.source === "STAFF" && r.takenAt.getTime() > staffAt) staffAt = r.takenAt.getTime();
  let best = 0;
  for (const r of readings) {
    // A number the AI read on a capture is only a hint for the team: it never pays.
    if (r.source === "AI") continue;
    const t = r.takenAt.getTime();
    if (t < staffAt) continue;
    if (t >= publishedAt.getTime() && t <= end && r.views > best) best = Math.floor(r.views);
  }
  return best;
}

export interface CreatorPostPay {
  base: number;
  viewBonus: number;
  total: number;
}

/** A post's pay: the post price (half when late, by default) plus the capped view bonus. */
export function creatorPostPay(
  input: { views: number; late: boolean },
  rates: CreatorRates,
): CreatorPostPay {
  const base = input.late ? Math.floor((rates.post * rates.latePayPercent) / 100) : rates.post;
  const views = Math.max(0, Math.floor(input.views));
  const bonus = Math.floor((views * rates.viewBonusPer1000) / 1000);
  const viewBonus = rates.viewBonusCap === null ? bonus : Math.min(rates.viewBonusCap, bonus);
  return { base, viewBonus, total: base + viewBonus };
}

/**
 * The month's regularity bonus: a share of the month's pay when every post
 * was on time. No posts, or a single late one, means no bonus.
 */
export function regularityBonus(
  posts: { late: boolean; pay: number }[],
  rates: Pick<CreatorRates, "regularityBonusPercent">,
) {
  if (posts.length === 0 || posts.some((p) => p.late)) return 0;
  const total = posts.reduce((s, p) => s + p.pay, 0);
  return Math.floor((total * rates.regularityBonusPercent) / 100);
}

/** What one post costs the brand, beyond its plan's monthly price. */
export function brandPostCharge(plan: BrandPlan, views: number, rates = DEFAULT_BRAND_RATES[plan]) {
  const extra = Math.max(0, Math.floor(views) - rates.includedViews);
  const forViews = Math.round((extra * rates.per1000) / 1000);
  return rates.post + (rates.viewsCap === null ? forViews : Math.min(rates.viewsCap, forViews));
}

/**
 * Step 74: estimates are refreshed every hour. Views are read every 10
 * minutes; a post whose estimate is an hour old (or never made) is due.
 */
export function estimateDue(estimatedAt: Date | null, publishedAt: Date, now = new Date(), windowEnd = earningWindowEnd(publishedAt)) {
  if (now >= windowEnd && estimatedAt && estimatedAt >= windowEnd) return false;
  return !estimatedAt || now.getTime() - estimatedAt.getTime() >= HOUR;
}

/** The creator's live estimate of one post, as shown in the app. */
export function estimateCreatorPay(
  input: { readings: { views: number; takenAt: Date }[]; publishedAt: Date; late: boolean },
  rates: CreatorRates,
  now = new Date(),
) {
  const views = countedViews(input.readings, input.publishedAt);
  return {
    views,
    ...creatorPostPay({ views, late: input.late }, rates),
    closed: isEarningClosed(input.publishedAt, now),
    windowEndsAt: earningWindowEnd(input.publishedAt),
  };
}
