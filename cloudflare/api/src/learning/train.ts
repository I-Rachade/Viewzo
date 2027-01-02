// The nightly training (src/jobs.ts, around 03:00 UTC): for each task, learn a
// new version from the last 90 days, test it on examples kept aside, keep it
// only if it does at least as well as the version in use, then move the tier
// from what the journal measured over 30 days (src/learning/tiers.ts).

import type { Env } from "../env";
import { report } from "../alerts";
import { dbDate } from "../db";
import { feedD1 } from "../shards";
import { liveExamples, TASK as LIVE } from "./live-intent";
import { normalizeText, predict, trainNaiveBayes, type Example, type NaiveBayesModel } from "./naive-bayes";
import { forgetActive, forgetOldDecisions, journalStats, LEARNING_TASKS, readState, writeState, type LearningTask } from "./store";
import { calibrate, NEVER, nextTier, type Scored } from "./tiers";

/** Fewer examples than this teach nothing worth testing. */
export const MIN_EXAMPLES = 300;
/** A new version may do this much worse than the one in use on the same test and still replace it (noise). */
const TOLERANCE = 0.005;
/** The weights are one D1 row: under 1 MB, well below its limit. */
const MAX_WEIGHTS_BYTES = 1_000_000;

const EXAMPLES: Record<LearningTask, (env: Env, now: Date) => Promise<Example[]>> = {
  [LIVE]: liveExamples,
};

/** A fixed share of the texts is kept aside: the same text always on the same side, so it is never learned and tested at once. */
export function keptAside(text: string) {
  let h = 2166136261;
  for (const ch of normalizeText(text)) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619);
  return (h >>> 0) % 5 === 0;
}

function score(model: NaiveBayesModel, test: Example[]): Scored[] {
  return test.map((e) => {
    const p = predict(model, e.text);
    return { confidence: p.confidence, right: p.label === e.label };
  });
}

const pct = (x: number) => `${(Math.round(x * 1000) / 10).toLocaleString("fr-FR")}\u00a0%`;

export interface TrainResult {
  task: string;
  examples: number;
  version?: number;
  kept?: boolean;
  accuracy?: number;
  threshold?: number;
  coverage?: number;
  tier: number;
  note: string;
}

export async function trainTask(env: Env, task: LearningTask, now = new Date()): Promise<TrainResult> {
  const rules = LEARNING_TASKS[task].rules;
  const examples = await EXAMPLES[task](env, now);
  let state = await readState(env, task);
  const notes: string[] = [];
  let result: Partial<TrainResult> = {};

  if (examples.length < MIN_EXAMPLES) {
    notes.push(`Pas encore assez d'exemples : ${examples.length} sur ${MIN_EXAMPLES}.`);
  } else {
    const train = examples.filter((e) => !keptAside(e.text));
    const test = examples.filter((e) => keptAside(e.text));
    let model = trainNaiveBayes(train);
    if (JSON.stringify(model).length > MAX_WEIGHTS_BYTES) model = trainNaiveBayes(train, { maxFeatures: 2500 });
    const scored = score(model, test);
    const cal = calibrate(scored, rules.target);

    const d1 = feedD1(env);
    const active =
      state.activeVersion == null
        ? null
        : await d1
            .prepare(`SELECT "weights" FROM "LearnedModel" WHERE "task" = ? AND "version" = ?`)
            .bind(task, state.activeVersion)
            .first<{ weights: string }>();
    let kept = true;
    if (active) {
      const before = score(JSON.parse(active.weights) as NaiveBayesModel, test);
      const beforeAccuracy = before.length ? before.filter((s) => s.right).length / before.length : 0;
      kept = cal.accuracy >= beforeAccuracy - TOLERANCE;
      if (!kept) notes.push(`Nouvelle version écartée : ${pct(cal.accuracy)} contre ${pct(beforeAccuracy)} pour celle en place.`);
    }
    const last = await d1.prepare(`SELECT MAX("version") AS v FROM "LearnedModel" WHERE "task" = ?`).bind(task).first<{ v: number | null }>();
    const version = (last?.v ?? 0) + 1;
    const statements = [
      d1
        .prepare(
          `INSERT INTO "LearnedModel" ("id", "task", "version", "status", "weights", "trained", "tested", "accuracy", "threshold", "coverage", "surePrecision", "createdAt")
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          task,
          version,
          kept ? "ACTIVE" : "REJECTED",
          // Only the version in use keeps its weights: the others keep their figures.
          kept ? JSON.stringify(model) : "{}",
          train.length,
          test.length,
          cal.accuracy,
          cal.threshold,
          cal.coverage,
          cal.precision,
          dbDate(now),
        ),
    ];
    if (kept && state.activeVersion != null) {
      statements.unshift(
        d1.prepare(`UPDATE "LearnedModel" SET "status" = 'RETIRED', "weights" = '{}' WHERE "task" = ? AND "status" = 'ACTIVE'`).bind(task),
      );
    }
    await d1.batch(statements);
    if (kept) {
      state = await writeState(env, task, { activeVersion: version }, now);
      notes.push(
        `Version ${version} : ${pct(cal.accuracy)} de réponses justes sur ${test.length} exemples de test` +
          (cal.threshold < NEVER ? `, sûre pour ${pct(cal.coverage)} d'entre eux (${pct(cal.precision)} justes).` : ", pas encore assez sûre pour prendre la main."),
      );
    }
    result = { version, kept, accuracy: cal.accuracy, threshold: cal.threshold, coverage: cal.coverage };
  }

  // The tier, from what happened in real lives over 30 days.
  const threshold = await currentThreshold(env, task, state.activeVersion);
  const stats = await journalStats(env, task, new Date(now.getTime() - 30 * 24 * 3600 * 1000), threshold);
  const move = nextTier(
    { tier: state.tier, ceiling: state.ceiling, tierSince: new Date(state.tierSince) },
    { sure: stats.sure, sureRight: stats.sureRight, coverage: stats.total ? stats.sureAll / stats.total : 0 },
    rules,
    now,
  );
  let tier = state.tier;
  if (move) {
    tier = move.tier;
    notes.push(`Palier ${state.tier} → ${move.tier} : ${move.why}.`);
    if (move.tier < state.tier) {
      await report(env, `apprentissage.${task}.baisse`, `Apprentissage « ${LEARNING_TASKS[task].name} » : retour au palier ${move.tier} (${move.why})`, now);
    }
  }
  const note = notes.join(" ");
  await writeState(env, task, { tier, ...(move ? { tierSince: dbDate(now) } : {}), trainedAt: dbDate(now), lastNote: note.slice(0, 1000) }, now);
  forgetActive(task);
  return { task, examples: examples.length, ...result, tier, note };
}

async function currentThreshold(env: Env, task: string, version: number | null) {
  if (version == null) return NEVER;
  const row = await feedD1(env)
    .prepare(`SELECT "threshold" FROM "LearnedModel" WHERE "task" = ? AND "version" = ?`)
    .bind(task, version)
    .first<{ threshold: number }>();
  return row?.threshold ?? NEVER;
}

/** Each night around 03:00 UTC, every task. */
export async function nightlyLearning(env: Env, now = new Date()) {
  if (now.getUTCHours() !== 3 || now.getUTCMinutes() >= 10) return "not now";
  const out: TrainResult[] = [];
  for (const task of Object.keys(LEARNING_TASKS) as LearningTask[]) out.push(await trainTask(env, task, now));
  const forgotten = await forgetOldDecisions(env, now);
  return `${out.map((r) => `${r.task}: palier ${r.tier}, ${r.examples} exemples`).join(" ; ")} ; ${forgotten} décisions oubliées`;
}
