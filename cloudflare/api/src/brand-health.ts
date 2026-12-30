// Comptes marque, phase 8: breakouts (step 76), account health (step 77),
// pauses and guarantees (step 78). Pure functions, the rules in one place so
// that the brand, the creator and the team read the same criteria.

/** A post is judged on its views this long after it went online. */
export const JUDGED_AFTER_HOURS = 48;

export function median(values: number[]) {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

// ---- Step 76 · Breakouts ----------------------------------------------------

export const BREAKOUT = { factor: 3, minViews: 1_000, history: 10, minHistory: 3 };

/**
 * A breakout: a post far above its account's usual posts. Compared with the
 * median of the account's last 10 judged posts (at least 3, else unknown).
 */
export function detectBreakout(views: number, previousViews: number[]) {
  const recent = previousViews.slice(-BREAKOUT.history);
  if (recent.length < BREAKOUT.minHistory) return null;
  const usual = median(recent);
  if (views < BREAKOUT.minViews || views <= usual * BREAKOUT.factor) return null;
  const ratio = usual > 0 ? Math.round((views / usual) * 10) / 10 : null;
  return {
    usual,
    ratio,
    message: ratio
      ? `${fr(views)} vues, ${String(ratio).replace(".", ",")} fois la médiane du compte (${fr(usual)})`
      : `${fr(views)} vues, le compte faisait presque rien jusqu'ici`,
  };
}

// ---- Step 77 · Health score -------------------------------------------------

export interface HealthInput {
  /** Median views of the account's posts judged in the last 14 days. */
  medianViews: number;
  /** Views the country setting expects from a healthy account. */
  targetViews: number;
  posts: number;
  latePosts: number;
  /** Posts of the period with a fraud score from 50. */
  fraudAlerts: number;
  /** Warnings from the network (content removed, reduced reach). */
  networkWarnings: number;
  /** Times the network blocked or suspended the account. */
  networkBlocks: number;
}

export type HealthColor = "GREEN" | "ORANGE" | "RED";

export function healthScore(h: HealthInput) {
  const views = h.targetViews > 0 ? Math.min(40, Math.round((40 * Math.max(0, h.medianViews)) / h.targetViews)) : 40;
  const punctuality = h.posts > 0 ? Math.round(20 * (1 - Math.min(h.latePosts, h.posts) / h.posts)) : 20;
  const fraud = Math.max(0, 20 - 10 * h.fraudAlerts);
  const network = Math.max(0, 20 - 20 * h.networkBlocks - 10 * h.networkWarnings);
  const score = views + punctuality + fraud + network;
  const color: HealthColor = score >= 70 ? "GREEN" : score >= 40 ? "ORANGE" : "RED";
  return { score, color, parts: { views, punctuality, fraud, network } };
}

// ---- Step 78 · Pauses and guarantees ---------------------------------------

export const PAUSE_RULE: { posts: number; below: number } = { posts: 2, below: 50 };
export const GUARANTEE_RULE: { posts: number; below: number } = { posts: 3, below: 100 };

export interface JudgedPost {
  id: string;
  views: number;
  /** The creator broke a rule on this post: late, mention missing, video changed. */
  creatorFault: boolean;
  /** What the brand paid for it (trial plan), 0 on growth. */
  charge: number;
}

export type AccountVerdict =
  | { action: "NONE" }
  | { action: "PAUSE"; postIds: string[]; reason: string }
  | { action: "GUARANTEE"; postIds: string[]; refund: number; reason: string }
  | { action: "REPLACE_CREATOR"; postIds: string[]; reason: string };

/**
 * What the account's last judged posts (oldest first) call for. The guarantee
 * is looked at first: 3 posts in a row under 100 views replace the account and
 * give the brand its credits back, unless the creator was at fault, in which
 * case the creator is replaced instead. Otherwise 2 posts in a row under 50
 * views pause the account until the team has checked it.
 *
 * Pass only the posts judged since the account last resumed or changed
 * hands, so that posts already acted on never count twice.
 */
export function accountVerdict(
  posts: JudgedPost[],
  rules: { pause: typeof PAUSE_RULE; guarantee: typeof GUARANTEE_RULE } = { pause: PAUSE_RULE, guarantee: GUARANTEE_RULE },
): AccountVerdict {
  const PAUSE = rules.pause;
  const GUARANTEE = rules.guarantee;
  const last = (n: number) => (posts.length >= n ? posts.slice(-n) : null);
  const g = last(GUARANTEE.posts);
  if (g && g.every((p) => p.views < GUARANTEE.below)) {
    const ids = g.map((p) => p.id);
    const views = g.map((p) => fr(p.views)).join(", ");
    if (g.some((p) => p.creatorFault)) {
      return {
        action: "REPLACE_CREATOR",
        postIds: ids,
        reason: `${GUARANTEE.posts} publications de suite sous ${GUARANTEE.below} vues (${views}) avec une faute du créateur : le créateur est remplacé, pas de garantie`,
      };
    }
    return {
      action: "GUARANTEE",
      postIds: ids,
      refund: g.reduce((s, p) => s + p.charge, 0),
      reason: `${GUARANTEE.posts} publications de suite sous ${GUARANTEE.below} vues (${views}) sans faute du créateur : garantie demandée, l'équipe décide sous 24 h`,
    };
  }
  const p = last(PAUSE.posts);
  if (p && p.every((x) => x.views < PAUSE.below)) {
    return {
      action: "PAUSE",
      postIds: p.map((x) => x.id),
      reason: `${PAUSE.posts} publications de suite sous ${PAUSE.below} vues (${p.map((x) => fr(x.views)).join(", ")}) : pause, contrôle de l'équipe sous 24 h`,
    };
  }
  return { action: "NONE" };
}

function fr(n: number) {
  return n.toLocaleString("fr-FR").replace(/\u202f|\u00a0/g, " ");
}
