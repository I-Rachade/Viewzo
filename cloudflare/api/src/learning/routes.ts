// Back-office "Apprentissage": for each task, its tier, how much the model
// decides without the AI, how often it agrees with the AI, what the AI cost
// this month and what the model saved. Super admins only, like the AI
// switches: customers never learn how their comments are read.

import { Hono } from "hono";
import { monthOf } from "../ai-budget";
import { record } from "../audit";
import { requireAuth } from "../auth";
import { dbDate } from "../db";
import type { Env } from "../env";
import { fail } from "../errors";
import { feedD1 } from "../shards";
import { requireStaff, type StaffVars } from "../staff";
import { body, isInt } from "../validate";
import { isLearningTask, journalStats, LEARNING_TASKS, readState, writeState, type LearningTask } from "./store";
import { ceilingAllowed, NEVER, tierAfterCeiling } from "./tiers";
import { trainTask } from "./train";

export const staffLearning = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffLearning.use("*", requireAuth);

const DAY = 24 * 3600 * 1000;
const ratio = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 1000 : null);
const usd = (micros: number) => Math.round(micros / 10_000) / 100;

interface VersionRow {
  version: number;
  status: string;
  trained: number;
  tested: number;
  accuracy: number;
  threshold: number;
  coverage: number;
  surePrecision: number;
  createdAt: string;
}

async function taskView(env: Env, task: LearningTask, now: Date) {
  const state = await readState(env, task);
  const d1 = feedD1(env);
  const versions =
    (
      await d1
        .prepare(
          `SELECT "version", "status", "trained", "tested", "accuracy", "threshold", "coverage", "surePrecision", "createdAt"
           FROM "LearnedModel" WHERE "task" = ? ORDER BY "version" DESC LIMIT 10`,
        )
        .bind(task)
        .all<VersionRow>()
    ).results ?? [];
  const active = versions.find((v) => v.version === state.activeVersion) ?? null;
  const threshold = active?.threshold ?? NEVER;
  const month = monthOf(now);
  const monthStart = new Date(`${month}-01T00:00:00Z`);
  const [last30, thisMonth, usage] = await Promise.all([
    journalStats(env, task, new Date(now.getTime() - 30 * DAY), threshold),
    journalStats(env, task, monthStart, threshold),
    d1
      .prepare(`SELECT "calls", "costMicros" FROM "AiUsage" WHERE "month" = ? AND "feature" = ?`)
      .bind(month, task)
      .first<{ calls: number; costMicros: number }>(),
  ]);
  const spent = usage?.costMicros ?? 0;
  // What one case read by the AI cost this month, times the cases the model read instead.
  const perCase = thisMonth.byAi ? spent / thisMonth.byAi : 0;
  const { name, rules } = LEARNING_TASKS[task];
  return {
    key: task,
    name,
    tier: state.tier,
    ceiling: state.ceiling,
    tierSince: state.tierSince,
    trainedAt: state.trainedAt,
    note: state.lastNote,
    rules,
    model: active && {
      version: active.version,
      trained: active.trained,
      tested: active.tested,
      accuracy: active.accuracy,
      threshold: active.threshold < NEVER ? active.threshold : null,
      coverage: active.coverage,
      surePrecision: active.surePrecision,
      createdAt: active.createdAt,
    },
    last30: {
      cases: last30.total,
      byModel: last30.byModel,
      byAi: last30.byAi,
      byRules: last30.byRules,
      // Share of the cases decided without the AI.
      withoutAi: ratio(last30.byModel + last30.byRules, last30.total),
      // How often the model and the AI said the same, all cases, then the sure ones.
      agreement: ratio(last30.agreed, last30.compared),
      compared: last30.compared,
      surePrecision: ratio(last30.sureRight, last30.sure),
      sure: last30.sure,
      sureShare: ratio(last30.sureAll, last30.total),
    },
    month: { spentUsd: usd(spent), aiCalls: usage?.calls ?? 0, savedUsd: usd(perCase * thisMonth.byModel), byModel: thisMonth.byModel },
    versions: versions.map((v) => ({ ...v, threshold: v.threshold < NEVER ? v.threshold : null })),
  };
}

staffLearning.get("/", requireStaff(["SUPER_ADMIN"]), async (c) => {
  const now = new Date();
  const tasks = await Promise.all((Object.keys(LEARNING_TASKS) as LearningTask[]).map((t) => taskView(c.env, t, now)));
  return c.json({ tasks });
});

/** The highest tier allowed. Lower: applies at once. 3: without the AI, only from tier 2. */
staffLearning.put("/:task/ceiling", requireStaff(["SUPER_ADMIN"]), async (c) => {
  const task = c.req.param("task");
  if (!isLearningTask(task)) fail(404, "Tâche inconnue");
  const dto = await body<{ ceiling: number }>(c, { ceiling: { rules: [isInt] } });
  const state = await readState(c.env, task);
  const current = { tier: state.tier, ceiling: state.ceiling, tierSince: new Date(state.tierSince) };
  const refused = ceilingAllowed(current, dto.ceiling);
  if (refused) fail(400, refused);
  const tier = tierAfterCeiling(current, dto.ceiling);
  const now = new Date();
  await writeState(c.env, task, { ceiling: dto.ceiling, tier, ...(tier !== state.tier ? { tierSince: dbDate(now) } : {}) }, now);
  await record(c.env, {
    actor: c.var.staff,
    action: "learning.ceiling",
    entity: "LearningState",
    entityId: task,
    before: { ceiling: state.ceiling, tier: state.tier },
    after: { ceiling: dto.ceiling, tier },
  });
  return c.json(await taskView(c.env, task, now));
});

/** Trains now, without waiting for the night. */
staffLearning.post("/:task/train", requireStaff(["SUPER_ADMIN"]), async (c) => {
  const task = c.req.param("task");
  if (!isLearningTask(task)) fail(404, "Tâche inconnue");
  const now = new Date();
  const result = await trainTask(c.env, task, now);
  await record(c.env, { actor: c.var.staff, action: "learning.train", entity: "LearningState", entityId: task, after: { version: result.version ?? null, kept: result.kept ?? null } });
  return c.json({ result, task: await taskView(c.env, task, now) });
});
