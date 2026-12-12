import { randomUUID } from "node:crypto";
import { auditStatement } from "./audit";
import { dbDate, insertStatement, prismaFor, sqlValue } from "./db";
import {
  advertiserCost,
  availableAt,
  billableViews,
  creatorEarning,
  LEVEL1_EARNINGS_CAP,
  MIN_PAID_VIEWS,
  payableViews,
} from "./earnings";
import type { Env } from "./env";
import { fail } from "./errors";
import { notify } from "./notifications";
import type { StaffActor } from "./staff";
import { assertCountry, assertNotSelf } from "./staff";

// The money of a post (backend/src/wallet/wallet.service.ts: recordViews,
// reverseEarnings, takeBackHeld, setFrozen). The backend reads under advisory
// locks; here the amounts are computed from one read and every write runs in
// one D1 batch behind a compare-and-set on what was read. If anything moved
// in between (another validation on the task, a new earning), the batch
// writes nothing and the computation starts again.

type Cond = { sql: string; params: unknown[] };
type Stmt = D1PreparedStatement;
const CURRENCY = "XOF";
const ATTEMPTS = 3;

/** Sum of the creator's completed earnings outside this post (level 1 cap). */
const OTHER_EARNINGS_SQL = `(SELECT COALESCE(SUM("amount"), 0) FROM "Transaction"
  WHERE "userId" = ? AND "type" = 'EARNING' AND "status" = 'COMPLETED' AND "assignmentId" IS NOT ?)`;
/** Validated views of the other posts of the task (they share its budget). */
const OTHER_VIEWS_SQL = `(SELECT COALESCE(SUM("validViews"), 0) FROM "TaskAssignment" WHERE "taskId" = ? AND "id" <> ?)`;

/** What the batch's first statement wrote, recognised by its stamp. */
const stamped = (id: string, stamp: string): Cond => ({
  sql: `EXISTS (SELECT 1 FROM "TaskAssignment" WHERE "id" = ? AND "reviewedAt" = ?)`,
  params: [id, stamp],
});

/** A new stamp for each attempt, so two batches never share one. */
function newStamp(last?: string) {
  let s = dbDate(new Date());
  while (s === last) s = dbDate(new Date(Date.now() + 1));
  return s;
}

async function loadPost(env: Env, assignmentId: string) {
  const a = await prismaFor(env).taskAssignment.findUnique({
    where: { id: assignmentId },
    include: {
      task: { include: { campaign: true, assignments: { select: { id: true, validViews: true } } } },
      creator: { select: { country: true, profiles: true } },
    },
  });
  if (!a) fail(404, "Not Found");
  return a;
}

/**
 * Records the validated views of a post and credits the creator. Validating
 * a refused post puts it back (reopen). Returns the batch's writes so the
 * caller can add its own lines, all behind the same compare-and-set.
 */
export async function recordViews(
  env: Env,
  assignmentId: string,
  totalViews: number,
  actor: StaffActor,
  reopen = false,
) {
  let last: string | undefined;
  for (let attempt = 1; ; attempt++) {
    const a = await loadPost(env, assignmentId);
    assertCountry(actor, a.creator.country);
    assertNotSelf(actor, a.creatorId);
    const { task } = a;
    const campaign = task.campaign;
    if (a.status !== "SUBMITTED") fail(400, "Le lien de la publication n’a pas été envoyé");
    if (!campaign.fundedAt) fail(400, "Campagne non financée");
    if (campaign.status === "COMPLETED") fail(400, "Campagne clôturée : son budget restant a été rendu");
    if (a.reviewStatus === "REJECTED" && !reopen) fail(400, "Publication refusée");
    if (totalViews < a.validViews) fail(400, `Déjà ${a.validViews} vues validées pour cette publication`);

    const others = task.assignments.filter((o) => o.id !== a.id);
    const otherViews = others.reduce((s, o) => s + o.validViews, 0);
    const spentOnTask = others.reduce((s, o) => s + advertiserCost(billableViews(o.validViews), task.contentType), 0);
    // Views beyond the task budget are not paid.
    const views = Math.min(totalViews, payableViews(task.budget - spentOnTask, task.contentType));
    // Below the threshold the views are kept, but nothing is paid or billed.
    let earned = creatorEarning(billableViews(views), task.creatorRatePer1000);
    const level = a.creator.profiles.find((p) => p.type === "CREATOR")?.level ?? 1;
    let otherEarnings: number | null = null;
    if (level < 2) {
      const row = await env.DB.prepare(`SELECT ${OTHER_EARNINGS_SQL} AS total`).bind(a.creatorId, a.id).first<{ total: number }>();
      otherEarnings = row?.total ?? 0;
      earned = Math.min(earned, Math.max(0, LEVEL1_EARNINGS_CAP - otherEarnings));
      earned = Math.max(earned, a.earned);
    }
    const delta = earned - a.earned;
    const costDelta =
      advertiserCost(billableViews(views), task.contentType) - advertiserCost(billableViews(a.validViews), task.contentType);
    if (campaign.spent + costDelta > campaign.budget) fail(409, "Budget de la campagne épuisé");

    const stamp = newStamp(last);
    last = stamp;
    const mine = stamped(a.id, stamp);
    const statements: Stmt[] = [
      // The compare-and-set: the post, its task's other posts, the creator's
      // other earnings and the campaign's room are as read above.
      env.DB.prepare(
        `UPDATE "TaskAssignment" SET "validViews" = ?, "earned" = ?, "reviewStatus" = 'VALIDATED', "reviewReason" = NULL, "reviewedAt" = ?
         WHERE "id" = ? AND "status" = 'SUBMITTED' AND "validViews" = ? AND "earned" = ? AND "reviewStatus" = ?
           AND ${OTHER_VIEWS_SQL} = ?
           ${otherEarnings === null ? "" : `AND ${OTHER_EARNINGS_SQL} = ?`}
           AND EXISTS (SELECT 1 FROM "Campaign" WHERE "id" = ? AND "fundedAt" IS NOT NULL AND "status" <> 'COMPLETED' AND "spent" + ? <= "budget")`,
      ).bind(
        views,
        earned,
        stamp,
        a.id,
        a.validViews,
        a.earned,
        a.reviewStatus,
        task.id,
        a.id,
        otherViews,
        ...(otherEarnings === null ? [] : [a.creatorId, a.id, otherEarnings]),
        campaign.id,
        costDelta,
      ),
      // The views history and the audit trail of the post.
      insertStatement(
        env,
        "ViewSnapshot",
        { id: randomUUID(), assignmentId: a.id, views: totalViews, source: "STAFF", recordedById: actor.userId, takenAt: stamp },
        mine.sql,
        mine.params,
      ),
      insertStatement(
        env,
        "PostReview",
        { id: randomUUID(), assignmentId: a.id, reviewerId: actor.userId, action: "VIEWS", views: totalViews, createdAt: stamp },
        mine.sql,
        mine.params,
      ),
      auditStatement(
        env,
        {
          actor,
          action: "POST_VIEWS",
          entity: "TaskAssignment",
          entityId: a.id,
          before: { validViews: a.validViews, earned: a.earned, reviewStatus: a.reviewStatus },
          after: { validViews: views, earned, reviewStatus: "VALIDATED", declaredViews: totalViews, campaignCost: costDelta },
        },
        { when: mine },
      ),
    ];
    if (costDelta > 0) {
      statements.push(
        env.DB.prepare(`UPDATE "Campaign" SET "spent" = "spent" + ? WHERE "id" = ? AND ${mine.sql}`).bind(
          costDelta,
          campaign.id,
          ...mine.params,
        ),
      );
    }
    if (delta > 0) {
      // Frozen while a dispute on the post is open.
      statements.push(
        env.DB.prepare(
          `INSERT INTO "Transaction" ("id","userId","type","amount","currency","status","availableAt","frozen","campaignId","assignmentId","note","createdAt","updatedAt")
           SELECT ?, ?, 'EARNING', ?, ?, 'COMPLETED', ?,
                  EXISTS (SELECT 1 FROM "Dispute" WHERE "assignmentId" = ? AND "status" = 'OPEN'),
                  ?, ?, ?, ?, ?
           WHERE ${mine.sql}`,
        ).bind(
          randomUUID(),
          a.creatorId,
          delta,
          CURRENCY,
          dbDate(availableAt(level)),
          a.id,
          campaign.id,
          a.id,
          `${views} vues validées · #${campaign.code}`,
          stamp,
          stamp,
          ...mine.params,
        ),
      );
    }
    const [claimed] = await env.DB.batch(statements);
    if (claimed.meta.changes !== 1) {
      if (attempt < ATTEMPTS) continue;
      fail(409, "Publication modifiée pendant la validation, réessaie");
    }
    const result = { id: a.id, validViews: views, earned, unpaidViews: totalViews - views };
    await notify(env, a.creatorId, {
      type: "POST_VALIDATED",
      title: `Publication validée · #${campaign.code}`,
      body:
        result.validViews < MIN_PAID_VIEWS
          ? `${result.validViews.toLocaleString("fr-FR")} vues validées. Le paiement commence à ${MIN_PAID_VIEWS} vues validées.`
          : `${result.validViews.toLocaleString("fr-FR")} vues validées, ${result.earned.toLocaleString("fr-FR")} FCFA gagnés au total.`,
      link: "/resultats",
    });
    return result;
  }
}

/**
 * The writes that take back a post's earnings, behind a compare-and-set on
 * the post. `all`: a refused post loses everything, and the refusal fails
 * when some were already free to withdraw. Otherwise (deleted before its
 * 30-day check) only what is still held goes back.
 *
 * `set` is what the post row gets besides its new views and earnings (the
 * decision); `guard` adds conditions to the compare-and-set. Returns the
 * statements, the amount taken and the stamp condition the caller's own
 * writes should use.
 */
export async function takeBackStatements(
  env: Env,
  assignmentId: string,
  all: boolean,
  set: Record<string, unknown>,
  guard: Cond = { sql: "1 = 1", params: [] },
  last?: string,
) {
  const db = prismaFor(env);
  const a = await db.taskAssignment.findUniqueOrThrow({ where: { id: assignmentId }, include: { task: true } });
  const now = new Date();
  const stamp = newStamp(last);
  const mine = stamped(a.id, stamp);
  const earnings =
    a.validViews === 0 && a.earned === 0
      ? []
      : await db.transaction.findMany({ where: { assignmentId, type: "EARNING", status: "COMPLETED" } });
  // Frozen earnings never reached the withdrawable balance since the freeze.
  const held = earnings.filter((t) => t.availableAt > now || t.frozen);
  if (all && held.length < earnings.length) fail(409, "Gains déjà disponibles pour le créateur, refus impossible");
  const taken = held.reduce((s, t) => s + t.amount, 0);
  const moves = !(a.validViews === 0 && a.earned === 0) && (all || taken > 0);
  const cost = advertiserCost(billableViews(a.validViews), a.task.contentType);
  // The share of the post taken back: all of it, or what was still held.
  const share = all || a.earned === 0 ? 1 : taken / a.earned;
  const values = moves
    ? { validViews: a.validViews - Math.round(a.validViews * share), earned: a.earned - taken }
    : { validViews: a.validViews, earned: a.earned };
  const cols = { ...set, ...values, reviewedAt: stamp };
  const keys = Object.keys(cols);
  const heldIds = held.map((t) => t.id);
  const marks = heldIds.map(() => "?").join(",");
  const nowSql = dbDate(now);
  const statements: Stmt[] = [
    env.DB.prepare(
      `UPDATE "TaskAssignment" SET ${keys.map((k) => `"${k}" = ?`).join(", ")}
       WHERE "id" = ? AND "validViews" = ? AND "earned" = ? AND "reviewStatus" = ? AND ${guard.sql}
         -- The post's completed earnings are still exactly the ones read.
         AND (SELECT COUNT(*) FROM "Transaction" WHERE "assignmentId" = ? AND "type" = 'EARNING' AND "status" = 'COMPLETED') = ?
         ${heldIds.length ? `AND (SELECT COUNT(*) FROM "Transaction" WHERE "id" IN (${marks}) AND "status" = 'COMPLETED' AND ("availableAt" > ? OR "frozen" = 1)) = ?` : ""}`,
    ).bind(
      ...keys.map((k) => sqlValue((cols as Record<string, unknown>)[k])),
      a.id,
      a.validViews,
      a.earned,
      a.reviewStatus,
      ...guard.params,
      a.id,
      earnings.length,
      ...(heldIds.length ? [...heldIds, nowSql, heldIds.length] : []),
    ),
  ];
  if (moves) {
    if (heldIds.length) {
      statements.push(
        env.DB.prepare(
          `UPDATE "Transaction" SET "status" = 'CANCELLED', "updatedAt" = ? WHERE "id" IN (${marks}) AND ${mine.sql}`,
        ).bind(nowSql, ...heldIds, ...mine.params),
      );
    }
    statements.push(
      env.DB.prepare(`UPDATE "Campaign" SET "spent" = "spent" - ?, "updatedAt" = ? WHERE "id" = ? AND ${mine.sql}`).bind(
        Math.round(cost * share),
        nowSql,
        a.task.campaignId,
        ...mine.params,
      ),
      // A closed campaign has no escrow left: the advertiser gets the cost back.
      env.DB.prepare(
        `INSERT INTO "Transaction" ("id","userId","type","amount","currency","status","availableAt","frozen","campaignId","note","createdAt","updatedAt")
         SELECT ?, "advertiserId", 'REFUND', "budget" - "spent" - "refunded", ?, 'COMPLETED', ?, 0, "id", 'Budget non dépensé #' || "code", ?, ?
         FROM "Campaign" WHERE "id" = ? AND "status" = 'COMPLETED' AND "fundedAt" IS NOT NULL
           AND "budget" - "spent" - "refunded" > 0 AND ${mine.sql}`,
      ).bind(randomUUID(), CURRENCY, nowSql, nowSql, nowSql, a.task.campaignId, ...mine.params),
      env.DB.prepare(
        `UPDATE "Campaign" SET "refunded" = "budget" - "spent"
         WHERE "id" = ? AND "status" = 'COMPLETED' AND "fundedAt" IS NOT NULL AND "budget" - "spent" - "refunded" > 0 AND ${mine.sql}`,
      ).bind(a.task.campaignId, ...mine.params),
    );
  }
  return { statements, taken: moves ? taken : 0, mine, stamp, before: a, after: values };
}

/** Freezes or releases a post's earnings, for a dispute (one statement for a batch). */
export function setFrozenStatement(env: Env, assignmentId: string, frozen: boolean, when?: Cond) {
  return env.DB.prepare(
    `UPDATE "Transaction" SET "frozen" = ?, "updatedAt" = ?
     WHERE "assignmentId" = ? AND "type" = 'EARNING' AND "status" = 'COMPLETED'${when ? ` AND ${when.sql}` : ""}`,
  ).bind(frozen ? 1 : 0, dbDate(new Date()), assignmentId, ...(when?.params ?? []));
}
