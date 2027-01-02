// The rules that decide how much of a task a learned model may take, kept pure
// so that each one is tested on its own (test/learning.test.ts).
//
//   tier 0  observation   the AI (or the rules) decides; the model answers in
//                         silence and both answers go into the journal
//   tier 1  sure cases    the model decides the cases it is sure of
//   tier 2  AI as backup  the model decides nearly everything; the AI only
//                         where it hesitates
//   tier 3  without AI    only a person sets it, from tier 2
//
// Up from 0 to 2 by itself, down by itself as soon as the model gets worse
// (new products, a new TikTok, a new kind of fraud). A share of the sure cases
// keeps going to the AI at random at tiers 1 and 2, or nobody would see it.

export interface TaskRules {
  /** Share of sure answers that must agree with the truth. */
  target: number;
  /** Sure cases compared with the truth before going from tier 0 to 1. */
  minSure: number;
  /** Share of all cases the model must be sure of to go from 1 to 2. */
  coverageFor2: number;
  /** Days at tier 1, precision held, before tier 2. */
  daysFor2: number;
  /** Share of sure cases still sent to the AI at random (tiers 1 and 2). */
  audit: number;
}

export interface Scored {
  confidence: number;
  right: boolean;
}

export interface Calibration {
  /** Confidence from which an answer counts as sure; above 1: never sure. */
  threshold: number;
  /** Share of the cases at or above it. */
  coverage: number;
  /** Share right among them. */
  precision: number;
  accuracy: number;
}

/** Sure answers below this many would make a threshold that means nothing. */
export const MIN_FOR_THRESHOLD = 50;
export const NEVER = 1.01;

/**
 * The lowest confidence from which the answers are right at least `target`
 * of the time, on cases kept aside. The lowest, so the model is sure of as
 * many cases as it can be without dropping under the target.
 */
export function calibrate(scored: Scored[], target: number, minSure = MIN_FOR_THRESHOLD): Calibration {
  const n = scored.length;
  const accuracy = n ? scored.filter((s) => s.right).length / n : 0;
  const sorted = [...scored].sort((a, b) => b.confidence - a.confidence);
  let right = 0;
  let best: Calibration = { threshold: NEVER, coverage: 0, precision: 0, accuracy };
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].right) right++;
    const count = i + 1;
    // Cut only between two different confidences.
    if (i + 1 < sorted.length && sorted[i + 1].confidence === sorted[i].confidence) continue;
    const precision = right / count;
    if (count >= minSure && precision >= target && sorted[i].confidence >= 0.5) {
      best = { threshold: sorted[i].confidence, coverage: count / n, precision, accuracy };
    }
  }
  return best;
}

export interface Measured {
  /** Cases where the model was sure and the truth is known (the AI answered too). */
  sure: number;
  sureRight: number;
  /** Share of all cases the model was sure of. */
  coverage: number;
}

export interface TierState {
  tier: number;
  ceiling: number;
  tierSince: Date;
}

export interface TierMove {
  tier: number;
  why: string;
}

const DAY = 24 * 3600 * 1000;
const pct = (x: number) => `${(Math.round(x * 1000) / 10).toLocaleString("fr-FR")}\u00a0%`;

/** What the nightly job does with the tier, from what the journal measured. Null: no change. */
export function nextTier(state: TierState, m: Measured, rules: TaskRules, now: Date): TierMove | null {
  const precision = m.sure ? m.sureRight / m.sure : 0;
  const limit = Math.min(state.ceiling, 2);
  // Tier 3 is a person's choice; a lowered ceiling applies at once.
  if (state.tier > state.ceiling) return { tier: state.ceiling, why: "plafond abaissé dans le back-office" };
  if (state.tier >= 3) return null;
  // Down first: 100 compared cases are enough to see a drop.
  if (state.tier >= 1 && m.sure >= 100 && precision < rules.target - 0.02) {
    return { tier: state.tier - 1, why: `précision tombée à ${pct(precision)} sur ${m.sure} cas sûrs (objectif ${pct(rules.target)})` };
  }
  if (state.tier === 0 && limit >= 1 && m.sure >= rules.minSure && precision >= rules.target) {
    return { tier: 1, why: `${pct(precision)} de réponses justes sur ${m.sure} cas sûrs` };
  }
  if (
    state.tier === 1 &&
    limit >= 2 &&
    now.getTime() - state.tierSince.getTime() >= rules.daysFor2 * DAY &&
    m.coverage >= rules.coverageFor2 &&
    m.sure >= 200 &&
    precision >= rules.target
  ) {
    return { tier: 2, why: `sûr de ${pct(m.coverage)} des cas, ${pct(precision)} de réponses justes, depuis ${rules.daysFor2} jours` };
  }
  return null;
}

/** Whether a person may set this ceiling now: tier 3 only once tier 2 is reached. */
export function ceilingAllowed(state: TierState, ceiling: number): string | null {
  if (!Number.isInteger(ceiling) || ceiling < 0 || ceiling > 3) return "Palier entre 0 et 3";
  if (ceiling === 3 && state.tier < 2) return "Le palier 3 (sans IA) s'ouvre seulement une fois le palier 2 atteint";
  return null;
}

/** The tier right after a person sets the ceiling: down at once, or up to 3 when asked. */
export function tierAfterCeiling(state: TierState, ceiling: number) {
  if (ceiling === 3) return 3;
  return Math.min(state.tier, ceiling);
}

/** Whether this sure case goes to the AI anyway, to keep measuring the model. */
export function isAudit(rules: TaskRules, tier: number, random = Math.random()) {
  return tier >= 1 && tier <= 2 && random < rules.audit;
}
