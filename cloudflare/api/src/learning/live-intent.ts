// The live comments (task "live-intent"): the AI reads them today and keeps,
// on each comment, the intent it found ("by" = "IA"). Those are the examples
// the model learns from every night. During a live, the model guesses every
// comment too; what it may do with its guess depends on the task's tier
// (src/learning/tiers.ts):
//
//   tier 0  nothing: its guess only goes into the journal beside the AI's
//   tier 1  it reads the comments it is sure are chit-chat ("autre"), and the
//           price questions about a product it finds in the list, answered
//           with the list's price
//   tier 2  also stock questions and simple purchases: one product of the
//           list named, no colour, size or "moi aussi" that needs context
//   tier 3  everything it is sure of; the rest goes to the keyword rules
//
// Only the AI's own answers are used to learn, never the model's: a model
// that learned from itself would only grow surer of its mistakes.

import type { Env } from "../env";
import { dbDate } from "../db";
import { matchProduct } from "../live-cart";
import type { CatalogEntry, Intent, IntentResult, LiveCommentIn } from "../live-intent";
import { INTENTS } from "../live-intent";
import { feedD1 } from "../shards";
import { predict, type Example, type Prediction } from "./naive-bayes";
import { activeModel, LEARNING_TASKS, recordDecisions, type DecisionIn } from "./store";
import { isAudit } from "./tiers";

export const TASK = "live-intent";
const RULES = LEARNING_TASKS[TASK].rules;

/** Comments learned from: the most recent ones read by the AI, over 90 days at most. */
export const MAX_EXAMPLES = 40_000;

export async function liveExamples(env: Env, now = new Date()): Promise<(Example & { at: string })[]> {
  const since = new Date(now.getTime() - 90 * 24 * 3600 * 1000);
  const rows = await feedD1(env)
    .prepare(
      `SELECT "text", "intent", "at" FROM "LiveComment"
       WHERE "by" = 'IA' AND "intent" IS NOT NULL AND "at" >= ? ORDER BY "at" DESC LIMIT ${MAX_EXAMPLES}`,
    )
    .bind(dbDate(since))
    .all<{ text: string; intent: string; at: string }>();
  return (rows.results ?? [])
    .filter((r) => (INTENTS as readonly string[]).includes(r.intent))
    .map((r) => ({ text: r.text, label: r.intent, at: r.at }));
}

// Words that make a purchase depend on more than the comment: a colour, a
// size, a model, or an earlier comment ("moi aussi", "plutôt le rouge").
const NEEDS_CONTEXT =
  /\b(aussi|pareil|meme|plutot|ajoute|enleve|retire|change|taille|pointure|couleur|modele|rouge|bleu|noir|blanc|vert|jaune|rose|gris|marron|violet|orange|beige|grand|petit|moyen|xs|xl|xxl)\b/;

const plain = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const money = (n: number) => `${n.toLocaleString("fr-FR").replace(/[\u202f\u00a0]/g, "\u00a0")}\u00a0F`;

export interface Guess extends Prediction {
  version: number;
}

/**
 * What the model does with one comment at this tier: its result, or null when
 * the comment goes to the AI (or to the keywords at tier 3). Pure.
 */
export function modelResult(
  tier: number,
  threshold: number,
  c: LiveCommentIn,
  guess: Guess,
  catalog: CatalogEntry[],
): IntentResult | null {
  if (tier < 1 || guess.confidence < threshold) return null;
  const intent = guess.label as Intent;
  const result = (reply: string | null): IntentResult => ({ id: c.id, intent, reply, by: "modèle" });
  if (tier >= 3) return result(null);
  if (intent === "autre") return result(null);
  const product = matchProduct(
    catalog.map((p) => ({ id: p.id, name: p.nom, price: p.prix, left: p.stock_restant })),
    c.text,
  );
  if (!product) return null;
  if (intent === "question_prix") return result(`@${c.user} ${product.name} : ${money(product.price)}`);
  if (tier < 2) return null;
  if (intent === "question_produit") {
    if (product.left === 0) return result(`@${c.user} ${product.name} est épuisé pour ce live`);
    return result(`@${c.user} ${product.name} est disponible${product.left != null ? ` (encore ${product.left})` : ""}`);
  }
  if (intent === "achat" && !NEEDS_CONTEXT.test(plain(c.text))) {
    // Sold out: the AI explains it better than a silent refusal.
    if (product.left === 0) return null;
    return result(null);
  }
  return null;
}

export interface Split {
  /** Comments the model answers. */
  taken: IntentResult[];
  /** Comments for the AI (or the keywords at tier 3). */
  rest: LiveCommentIn[];
  /** The model's guesses, for the journal. */
  guesses: Map<string, Guess>;
  audits: Set<string>;
  tier: number;
}

/** Everything the live reader (src/live-intent.ts) needs from the learned model. */
export interface LiveLearner {
  split(batch: LiveCommentIn[], catalog: () => Promise<CatalogEntry[]>): Promise<Split>;
  record(split: Split, fromAi: Map<string, IntentResult> | null): Promise<void>;
}

export function liveLearner(env: Env, random: () => number = Math.random): LiveLearner {
  return {
    async split(batch, catalog) {
      const active = await activeModel(env, TASK);
      const guesses = new Map<string, Guess>();
      const audits = new Set<string>();
      if (!active) return { taken: [], rest: batch, guesses, audits, tier: 0 };
      for (const c of batch) guesses.set(c.id, { ...predict(active.model, c.text), version: active.version });
      const taken: IntentResult[] = [];
      const rest: LiveCommentIn[] = [];
      const list = active.tier >= 1 ? await catalog() : [];
      for (const c of batch) {
        const r = modelResult(active.tier, active.threshold, c, guesses.get(c.id)!, list);
        if (r && isAudit(RULES, active.tier, random())) audits.add(c.id);
        if (r && !audits.has(c.id)) taken.push(r);
        else rest.push(c);
      }
      // A purchase of a customer who also has a comment for the AI in this
      // batch goes to the AI too: the AI rewrites that customer's whole cart
      // and would not see what the model just added.
      const toAi = new Set(rest.map((c) => c.user));
      const byId = new Map(batch.map((c) => [c.id, c]));
      const kept = taken.filter((r) => {
        const c = byId.get(r.id)!;
        if ((r.intent === "achat" || r.intent === "annulation") && toAi.has(c.user)) {
          rest.push(c);
          return false;
        }
        return true;
      });
      rest.sort((a, b) => batch.indexOf(a) - batch.indexOf(b));
      return { taken: kept, rest, guesses, audits, tier: active.tier };
    },
    async record(split, fromAi) {
      const taken = new Set(split.taken.map((r) => r.id));
      const rows: DecisionIn[] = [];
      for (const [key, g] of split.guesses) {
        const ai = fromAi?.get(key);
        rows.push({
          key,
          modelVersion: g.version,
          modelAnswer: g.label,
          confidence: Math.round(g.confidence * 10_000) / 10_000,
          aiAnswer: ai?.by === "IA" ? ai.intent : null,
          chosen: taken.has(key) ? "model" : ai?.by === "IA" ? "ai" : "rules",
          audit: split.audits.has(key),
        });
      }
      await recordDecisions(env, TASK, rows);
    },
  };
}
