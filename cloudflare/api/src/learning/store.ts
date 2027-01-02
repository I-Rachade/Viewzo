// Reads and writes of the learning tables (flux base, like AiUsage): the
// trained versions, where each task stands, and the decision journal.

import type { Env } from "../env";
import { dbDate } from "../db";
import { feedD1 } from "../shards";
import type { NaiveBayesModel } from "./naive-bayes";
import type { TaskRules } from "./tiers";

/** The tasks that learn, with their rules. The name is the one of AiUsage. */
export const LEARNING_TASKS = {
  "live-intent": {
    name: "Vente en live : repérer les acheteurs",
    rules: { target: 0.97, minSure: 500, coverageFor2: 0.8, daysFor2: 28, audit: 0.02 },
  },
} satisfies Record<string, { name: string; rules: TaskRules }>;

export type LearningTask = keyof typeof LEARNING_TASKS;
export const isLearningTask = (t: string): t is LearningTask => Object.prototype.hasOwnProperty.call(LEARNING_TASKS, t);

/** Kept in the journal this long: the nightly measure looks at 30 days. */
export const KEEP_DECISIONS_DAYS = 90;

export interface ActiveModel {
  version: number;
  threshold: number;
  tier: number;
  model: NaiveBayesModel;
}

interface StateRow {
  task: string;
  tier: number;
  ceiling: number;
  tierSince: string;
  activeVersion: number | null;
  trainedAt: string | null;
  lastNote: string | null;
}

export async function readState(env: Env, task: string): Promise<StateRow> {
  const row = await feedD1(env).prepare(`SELECT * FROM "LearningState" WHERE "task" = ?`).bind(task).first<StateRow>();
  return row ?? { task, tier: 0, ceiling: 2, tierSince: dbDate(new Date(0)), activeVersion: null, trainedAt: null, lastNote: null };
}

export async function writeState(env: Env, task: string, patch: Partial<Omit<StateRow, "task">>, now = new Date()) {
  const s = { ...(await readState(env, task)), ...patch };
  await feedD1(env)
    .prepare(
      `INSERT INTO "LearningState" ("task", "tier", "ceiling", "tierSince", "activeVersion", "trainedAt", "lastNote", "updatedAt")
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
       ON CONFLICT ("task") DO UPDATE SET "tier" = ?2, "ceiling" = ?3, "tierSince" = ?4, "activeVersion" = ?5,
         "trainedAt" = ?6, "lastNote" = ?7, "updatedAt" = ?8`,
    )
    .bind(task, s.tier, s.ceiling, s.tierSince, s.activeVersion, s.trainedAt, s.lastNote, dbDate(now))
    .run();
  forgetActive(task);
  return s;
}

// The model in use, kept 5 minutes per Worker: a live reads it before each batch.
const KEEP_MS = 5 * 60_000;
const kept = new Map<string, { until: number; active: Promise<ActiveModel | null> }>();

export function forgetActive(task?: string) {
  if (task) kept.delete(task);
  else kept.clear();
}

/** The version in use and the task's tier; null when nothing was trained yet. A base that fails to answer gives null. */
export function activeModel(env: Env, task: string): Promise<ActiveModel | null> {
  const now = Date.now();
  const hit = kept.get(task);
  if (hit && hit.until > now) return hit.active;
  const active = (async () => {
    const state = await readState(env, task);
    if (state.activeVersion == null) return null;
    const row = await feedD1(env)
      .prepare(`SELECT "version", "threshold", "weights" FROM "LearnedModel" WHERE "task" = ? AND "version" = ?`)
      .bind(task, state.activeVersion)
      .first<{ version: number; threshold: number; weights: string }>();
    if (!row) return null;
    return { version: row.version, threshold: row.threshold, tier: state.tier, model: JSON.parse(row.weights) as NaiveBayesModel };
  })().catch((e) => {
    console.error(`learning: ${task} not read`, e);
    kept.delete(task);
    return null;
  });
  kept.set(task, { until: now + KEEP_MS, active });
  return active;
}

export interface DecisionIn {
  key: string;
  modelVersion: number | null;
  modelAnswer: string | null;
  confidence: number | null;
  aiAnswer: string | null;
  chosen: "model" | "ai" | "rules";
  audit?: boolean;
}

/** Writes a batch of decisions. Never throws: the journal must not stop a live. */
export async function recordDecisions(env: Env, task: string, rows: DecisionIn[], now = new Date()) {
  if (!rows.length) return;
  try {
    const d1 = feedD1(env);
    const at = dbDate(now);
    await d1.batch(
      rows.map((r) =>
        d1
          .prepare(
            `INSERT INTO "LearnedDecision" ("id", "task", "key", "modelVersion", "modelAnswer", "confidence", "aiAnswer", "chosen", "audit", "createdAt")
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(crypto.randomUUID(), task, r.key.slice(0, 100), r.modelVersion, r.modelAnswer, r.confidence, r.aiAnswer, r.chosen, r.audit ? 1 : 0, at),
      ),
    );
  } catch (e) {
    console.error(`learning: decisions of ${task} not recorded`, e);
  }
}

export interface JournalStats {
  total: number;
  byModel: number;
  byAi: number;
  byRules: number;
  /** Cases where the model was sure (at the given threshold) and the AI answered too. */
  sure: number;
  sureRight: number;
  /** Cases where the model was sure, AI asked or not. */
  sureAll: number;
  /** Cases where both answered, whatever the confidence. */
  compared: number;
  agreed: number;
}

/** What the journal says about a task since a date, the model's answers counted as sure from `threshold`. */
export async function journalStats(env: Env, task: string, since: Date, threshold: number): Promise<JournalStats> {
  const row = await feedD1(env)
    .prepare(
      `SELECT COUNT(*) AS total,
         SUM(CASE WHEN "chosen" = 'model' THEN 1 ELSE 0 END) AS byModel,
         SUM(CASE WHEN "chosen" = 'ai' THEN 1 ELSE 0 END) AS byAi,
         SUM(CASE WHEN "chosen" = 'rules' THEN 1 ELSE 0 END) AS byRules,
         SUM(CASE WHEN "confidence" >= ?3 AND "aiAnswer" IS NOT NULL AND "modelAnswer" IS NOT NULL THEN 1 ELSE 0 END) AS sure,
         SUM(CASE WHEN "confidence" >= ?3 AND "aiAnswer" IS NOT NULL AND "aiAnswer" = "modelAnswer" THEN 1 ELSE 0 END) AS sureRight,
         SUM(CASE WHEN "confidence" >= ?3 THEN 1 ELSE 0 END) AS sureAll,
         SUM(CASE WHEN "aiAnswer" IS NOT NULL AND "modelAnswer" IS NOT NULL THEN 1 ELSE 0 END) AS compared,
         SUM(CASE WHEN "aiAnswer" IS NOT NULL AND "aiAnswer" = "modelAnswer" THEN 1 ELSE 0 END) AS agreed
       FROM "LearnedDecision" WHERE "task" = ?1 AND "createdAt" >= ?2`,
    )
    .bind(task, dbDate(since), threshold)
    .first<Record<keyof JournalStats, number | null>>();
  const n = (k: keyof JournalStats) => row?.[k] ?? 0;
  return {
    total: n("total"),
    byModel: n("byModel"),
    byAi: n("byAi"),
    byRules: n("byRules"),
    sure: n("sure"),
    sureRight: n("sureRight"),
    sureAll: n("sureAll"),
    compared: n("compared"),
    agreed: n("agreed"),
  };
}

export async function forgetOldDecisions(env: Env, now = new Date()) {
  const before = new Date(now.getTime() - KEEP_DECISIONS_DAYS * 24 * 3600 * 1000);
  const res = await feedD1(env).prepare(`DELETE FROM "LearnedDecision" WHERE "createdAt" < ?`).bind(dbDate(before)).run();
  return res.meta.changes;
}
