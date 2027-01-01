import { randomUUID } from "node:crypto";
import { auditStatement } from "./audit";
import { CAPTURE_STEPS, CAPTURE_WINDOW, dueCaptureStep } from "./captures";
import { dbDate, insertStatement, prismaFor } from "./db";
import type { Env } from "./env";
import type { CampaignStatus } from "./generated/prisma/client";
import { notify } from "./notifications";
import { notifier } from "./notify-queue";
import { STATUS_PROOF_STEPS } from "./proof-views";
import { refreshRisk } from "./proofs";
import { connectionsFor } from "./connections";
import { viewCounters, type ViewCounter } from "./view-counters";
import { queueOn, sendViewMessages, viewMessages } from "./view-queue";
import { fcfa } from "./french";

// The backend's posts.scheduler.ts and wallet.closeDueCampaigns, run by the
// Cron Trigger. Every step claims its row with a compare-and-set first, so
// an overlapping or retried run never sends or pays twice.

const HOUR = 3600 * 1000;
// A campaign closes this long after its end, once every post is decided.
const CLOSE_AFTER_MS = 48 * HOUR;

/** WhatsApp Statut: reminds the creator of the next screenshot (12 h, 23 h). */
export async function sendReminders(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const open = await db.taskAssignment.findMany({
    where: {
      status: "SUBMITTED",
      reviewStatus: { in: ["TO_REVIEW", "NEEDS_FIX"] },
      task: { network: "WHATSAPP_STATUS" },
      remindersSent: { lt: STATUS_PROOF_STEPS.length - 1 },
      submittedAt: { gt: new Date(now.getTime() - 26 * HOUR) },
    },
    include: {
      proofs: { where: { kind: "SCREENSHOT" }, select: { uploadedAt: true }, orderBy: { uploadedAt: "asc" } },
      task: { select: { campaign: { select: { code: true } } } },
    },
  });
  // Which reminder each post is due, then all claimed in batches of 100.
  const due = open.flatMap((a) => {
    const t0 = a.proofs[0]?.uploadedAt.getTime();
    if (t0 === undefined) return [];
    const step = STATUS_PROOF_STEPS[a.remindersSent + 1];
    if (now.getTime() < t0 + step.at * HOUR) return [];
    const alreadySent = a.proofs.some((p) => (p.uploadedAt.getTime() - t0) / HOUR >= step.from);
    return [{ a, step, alreadySent, claim: { id: a.id, from: a.remindersSent, to: a.remindersSent + 1 } }];
  });
  const claimed = await claimAll(env, "remindersSent", due.map((d) => d.claim));
  let sent = 0;
  const out = notifier(env);
  try {
    for (const { a, step, alreadySent } of due) {
      if (!claimed.has(a.id) || alreadySent) continue;
      await out.add(a.creatorId, {
        type: "PROOF_REMINDER",
        title: `Capture ${step.label.toLowerCase()} · #${a.task.campaign.code}`,
        body: "Ouvre la liste des vues de ton statut et envoie la capture avant qu’il disparaisse.",
        link: "/resultats",
      });
      sent++;
    }
  } finally {
    await out.flush();
  }
  return sent;
}

/**
 * Compare-and-set of a reminder counter on many posts, 100 statements per D1
 * batch instead of one query each: a run never claims a post that another run
 * has moved on. Returns the posts this run claimed.
 */
async function claimAll(env: Env, column: "remindersSent" | "captureRemindersSent", claims: { id: string; from: number; to: number }[]) {
  const claimed = new Set<string>();
  for (let i = 0; i < claims.length; i += 100) {
    const part = claims.slice(i, i + 100);
    const results = await env.DB.batch(
      part.map((c) =>
        env.DB.prepare(`UPDATE "TaskAssignment" SET "${column}" = ?1 WHERE "id" = ?2 AND "${column}" = ?3`).bind(c.to, c.id, c.from),
      ),
    );
    results.forEach((r, j) => r.meta.changes && claimed.add(part[j].id));
  }
  return claimed;
}

/** Dated screenshots of the other networks: H+1, J+1, J+7 and J+30. */
export async function sendCaptureReminders(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const open = await db.taskAssignment.findMany({
    where: {
      status: "SUBMITTED",
      reviewStatus: { not: "REJECTED" },
      task: { network: { not: "WHATSAPP_STATUS" } },
      captureRemindersSent: { lt: CAPTURE_STEPS.length },
      submittedAt: { gt: new Date(now.getTime() - CAPTURE_WINDOW) },
    },
    include: {
      proofs: { where: { kind: "SCREENSHOT" }, select: { uploadedAt: true } },
      task: { select: { campaign: { select: { code: true } } } },
    },
  });
  const due = open.flatMap((a) => {
    const step = dueCaptureStep(a.submittedAt!, now);
    // A step missed while jobs were not running is skipped, not sent late.
    if (step < a.captureRemindersSent) return [];
    const from = a.submittedAt!.getTime() + (step === 0 ? 0 : CAPTURE_STEPS[step - 1].until);
    const alreadySent = a.proofs.some((p) => p.uploadedAt.getTime() >= from);
    return [{ a, step, alreadySent, claim: { id: a.id, from: a.captureRemindersSent, to: step + 1 } }];
  });
  const claimed = await claimAll(env, "captureRemindersSent", due.map((d) => d.claim));
  let sent = 0;
  const out = notifier(env);
  try {
    for (const { a, step, alreadySent } of due) {
      if (!claimed.has(a.id) || alreadySent) continue;
      await out.add(a.creatorId, {
        type: "PROOF_REMINDER",
        title: `Capture ${CAPTURE_STEPS[step].label} · #${a.task.campaign.code}`,
        body: "Envoie une capture de ta publication avec son nombre de vues : elle prouve qu’elle est toujours en ligne.",
        link: "/resultats",
      });
      sent++;
    }
  } finally {
    await out.flush();
  }
  return sent;
}

/** Reads view counts from the platforms that allow it, at most hourly per post. */
/** Posts claimed per run when the queue reads them (200 when the cron reads them itself). */
export const QUEUE_TAKE = 10_000;

export async function fetchViews(env: Env, now = new Date(), counters: ViewCounter[] = viewCounters(env, connectionsFor(env))) {
  const enabled = counters.filter((c) => c.enabled);
  if (!enabled.length) return 0;
  const db = prismaFor(env);
  const queued = queueOn(env);
  const due = await db.taskAssignment.findMany({
    where: {
      status: "SUBMITTED",
      reviewStatus: { not: "REJECTED" },
      postUrl: { not: null },
      task: {
        network: { in: enabled.map((c) => c.network) },
        campaign: { endsAt: { gt: new Date(now.getTime() - 7 * 24 * HOUR) } },
      },
      OR: [{ viewsFetchedAt: null }, { viewsFetchedAt: { lt: new Date(now.getTime() - HOUR) } }],
    },
    select: { id: true, creatorId: true, postUrl: true, task: { select: { network: true } } },
    orderBy: { viewsFetchedAt: { sort: "asc", nulls: "first" } },
    // A Worker run has a subrequest budget: fewer posts per run than the
    // backend. With the queue, the run only claims and sends.
    take: queued ? QUEUE_TAKE : 200,
  });
  if (queued) {
    if (!due.length) return 0;
    // Claimed first, so the next run does not send them again.
    await db.taskAssignment.updateMany({ where: { id: { in: due.map((a) => a.id) } }, data: { viewsFetchedAt: now } });
    const messages = viewMessages(
      due.map((a) => ({ assignmentId: a.id, creatorId: a.creatorId, url: a.postUrl!, network: a.task.network })),
      now,
    );
    const unsent = await sendViewMessages(env.JOBS, messages);
    if (unsent.length) {
      // Given back: the next run sends them first.
      await db.taskAssignment.updateMany({ where: { id: { in: unsent } }, data: { viewsFetchedAt: null } });
      throw new Error(`${unsent.length} posts could not be put in the queue`);
    }
    return due.length;
  }
  let read = 0;
  for (const counter of enabled) {
    const posts = due.filter((a) => a.task.network === counter.network);
    if (!posts.length) continue;
    let counts = new Map<string, number>();
    try {
      counts = await counter.count(posts.map((a) => ({ assignmentId: a.id, creatorId: a.creatorId, url: a.postUrl! })));
    } catch (e) {
      console.warn(`${counter.network} views: ${(e as Error).message}`);
    }
    await db.taskAssignment.updateMany({ where: { id: { in: posts.map((a) => a.id) } }, data: { viewsFetchedAt: now } });
    for (const [assignmentId, views] of counts) {
      await db.viewSnapshot.create({ data: { assignmentId, views, source: "API", takenAt: now } });
      await refreshRisk(env, assignmentId);
      read++;
    }
  }
  return read;
}

/**
 * Closes the campaigns that are over: 48 h after their end, once the team
 * has decided on every post, or as soon as their budget is used up. What is
 * left in escrow goes back to the advertiser's wallet.
 */
export async function closeDueCampaigns(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const candidates = await db.campaign.findMany({
    where: { status: { in: ["ACTIVE", "PAUSED"] } },
    select: { id: true, status: true, budget: true, spent: true, endsAt: true, fundedAt: true },
  });
  const due = candidates.filter(
    (c) => c.endsAt.getTime() + CLOSE_AFTER_MS <= now.getTime() || (c.fundedAt !== null && c.spent >= c.budget),
  );
  let closed = 0;
  for (const c of due) {
    const waiting = await db.taskAssignment.count({
      where: { task: { campaignId: c.id }, status: "SUBMITTED", reviewStatus: { in: ["TO_REVIEW", "NEEDS_FIX"] } },
    });
    // Posts still waiting for the team keep the campaign open, unless no
    // money is left to pay them.
    if (waiting > 0 && c.spent < c.budget) continue;
    if (await closeCampaign(env, c.id, c.status, now)) closed += 1;
  }
  return closed;
}

async function closeCampaign(env: Env, campaignId: string, status: CampaignStatus, now: Date) {
  const db = prismaFor(env);
  const campaign = await db.campaign.findUniqueOrThrow({ where: { id: campaignId } });
  if (campaign.status !== status) return false;
  const remaining = campaign.fundedAt ? Math.max(0, campaign.budget - campaign.spent - campaign.refunded) : 0;
  const stamp = dbDate(now);
  const mine = {
    sql: `EXISTS (SELECT 1 FROM "Campaign" WHERE "id" = ? AND "status" = 'COMPLETED' AND "completedAt" = ?)`,
    params: [campaignId, stamp],
  };
  // The money read above stays true: the close only happens if spent,
  // refunded and the budget did not move (a validation or more budget landing
  // at the same time).
  const statements = [
    env.DB.prepare(
      `UPDATE "Campaign" SET "status" = 'COMPLETED', "completedAt" = ?, "refunded" = "refunded" + ?, "updatedAt" = ?
       WHERE "id" = ? AND "status" = ? AND "spent" = ? AND "refunded" = ? AND "budget" = ?`,
    ).bind(stamp, remaining, stamp, campaignId, status, campaign.spent, campaign.refunded, campaign.budget),
    auditStatement(
      env,
      {
        actor: null,
        action: "campaign.complete",
        entity: "Campaign",
        entityId: campaignId,
        before: { status },
        after: { status: "COMPLETED", refunded: remaining },
      },
      { when: mine },
      now,
    ),
  ];
  if (remaining > 0) {
    statements.push(
      insertStatement(
        env,
        "Transaction",
        {
          id: randomUUID(),
          userId: campaign.advertiserId,
          type: "REFUND",
          amount: remaining,
          currency: "XOF",
          status: "COMPLETED",
          availableAt: stamp,
          frozen: false,
          campaignId,
          note: `Budget non dépensé #${campaign.code}`,
          createdAt: stamp,
          updatedAt: stamp,
        },
        mine.sql,
        mine.params,
      ),
    );
  }
  const [claimed] = await env.DB.batch(statements);
  // Changed meanwhile: the next run looks again.
  if (claimed.meta.changes !== 1) return false;
  await notify(env, campaign.advertiserId, {
    type: "CAMPAIGN_COMPLETED",
    title: `Campagne terminée · #${campaign.code}`,
    body:
      remaining > 0
        ? `${fcfa(remaining)} non dépensés sont revenus sur ton solde. Le rapport final est disponible.`
        : "Tout le budget a été utilisé. Le rapport final est disponible.",
    link: `/campaigns/${campaign.id}`,
  });
  return true;
}
