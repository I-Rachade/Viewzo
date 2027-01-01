import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { fillContacts } from "./accounts";
import { auditStatement } from "./audit";
import { requireAuth, type AuthVars } from "./auth";
import { onlineCheckDue } from "./captures";
import { accountReviewStatement, SKILL_LISTS } from "./creators";
import { dbDate, insertStatement, prismaFor, type Db } from "./db";
import { creatorEarning } from "./earnings";
import type { Env } from "./env";
import { fail } from "./errors";
import type { DisputeOutcome, DisputeStatus, PostReviewAction, PostReviewStatus, Prisma, SocialNetwork } from "./generated/prisma/client";
import { parseHandle, profileUrl } from "./handle";
import { accountDb } from "./shards";
import { balance } from "./wallet";
import { verifiedNames } from "./identity";
import { peopleNames } from "./journal";
import { notify } from "./notifications";
import { halfPhone, notesOf } from "./people";
import { recordViews, setFrozenStatement, takeBackStatements } from "./post-money";
import { disputeView, proofView } from "./proof-views";
import { storedReading } from "./fraud-reading";
import { refreshRisk } from "./proofs";
import { assertCountry, assertNotSelf, countryScope, MODERATION, requireStaff, type StaffActor, type StaffVars } from "./staff";
import { jsonList } from "./users";
import { body, check, isEnum, isInt, isString, length, max, maxLength, min, uuidParam } from "./validate";
import { count as spaced, fcfa } from "./french";

// Back-office for published posts and disputes (backend/src/posts:
// staff-posts.service.ts, disputes.service.ts). Each decision is one D1 batch
// behind a compare-and-set on the post (or the dispute), so a double click or
// two moderators at once decide only once.

const CONTACT = { id: true, firstName: true, phone: true, email: true, country: true } as const;
const NETWORKS: SocialNetwork[] = [
  "TIKTOK",
  "INSTAGRAM",
  "FACEBOOK",
  "YOUTUBE",
  "SNAPCHAT",
  "X",
  "LINKEDIN",
  "THREADS",
  "TELEGRAM",
  "WHATSAPP_STATUS",
];
const REVIEW_STATUSES: PostReviewStatus[] = ["TO_REVIEW", "NEEDS_FIX", "VALIDATED", "REJECTED"];
const POST_DECISIONS = ["VALIDATE", "NEEDS_FIX", "REJECT", "SUSPEND_ACCOUNT", "STILL_ONLINE", "REMOVED"] as const;
type PostDecision = (typeof POST_DECISIONS)[number];
const OUTCOMES: DisputeOutcome[] = ["KEEP", "SET_VIEWS", "REJECT_POST"];
const DISPUTE_STATUSES: DisputeStatus[] = ["OPEN", "RESOLVED"];

const HOUR = 3600 * 1000;
// An open dispute older than this is flagged in the back-office.
export const DISPUTE_OVERDUE_MS = 72 * HOUR;

export const DISPUTE_OUTCOME_LABELS: Record<DisputeOutcome, string> = {
  KEEP: "décision maintenue",
  SET_VIEWS: "vues corrigées",
  REJECT_POST: "publication refusée",
};

const REVIEW_LABELS: Record<PostReviewAction, string> = {
  VIEWS: "Vues validées",
  VALIDATE: "Publication validée",
  NEEDS_FIX: "Correction demandée",
  REJECT: "Publication refusée",
  SUSPEND_ACCOUNT: "Compte suspendu",
  STILL_ONLINE: "Toujours en ligne à J+30",
  REMOVED: "Supprimée avant J+30",
};

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// How a team member is named in the audit trail.
const contacts = peopleNames;

/** A creator in a list: enough to recognise them, not to call them. */
const halfHidden = <T extends { phone: string | null; email: string | null }>(u: T) => ({
  ...u,
  phone: halfPhone(u.phone),
  email: u.phone ? null : u.email,
});

// ---- Back-office posts (mounted on /staff) -----------------------------------

export const staffPosts = new Hono<{ Bindings: Env; Variables: StaffVars }>();

staffPosts.get("/posts", requireAuth, requireStaff(), async (c) => {
  const f = check<{ status?: string; network?: SocialNetwork; country?: string; q?: string; sort?: "risk" | "date" }>(
    c.req.query(),
    {
      // ONLINE_CHECK: validated posts due for their 30-day check.
      status: { optional: true, rules: [isEnum([...REVIEW_STATUSES, "ALL", "ONLINE_CHECK"])] },
      network: { optional: true, rules: [isEnum(NETWORKS)] },
      country: { optional: true, rules: [isString, length(2, 2)] },
      // Campaign code (#VZ123), creator number or e-mail.
      q: { optional: true, rules: [isString, maxLength(100)] },
      sort: { optional: true, rules: [isEnum(["risk", "date"])] },
    },
  );
  const status = f.status ?? "TO_REVIEW";
  const q = f.q?.trim().replace(/^#/, "");
  const scope = countryScope(c.var.staff);
  const inScope: Prisma.TaskAssignmentWhereInput = scope ? { creator: { country: { in: scope } } } : {};
  const where: Prisma.TaskAssignmentWhereInput = {
    AND: [inScope, status === "ONLINE_CHECK" ? onlineCheckDue() : {}, f.network ? { task: { network: f.network } } : {}],
    status: "SUBMITTED",
    ...(status !== "ALL" && status !== "ONLINE_CHECK" ? { reviewStatus: status as PostReviewStatus } : {}),
    ...(f.country ? { creator: { country: f.country.toUpperCase() } } : {}),
    // SQLite's LIKE ignores the case of e-mails; codes are upper case.
    ...(q
      ? {
          OR: [
            { task: { campaign: { code: q.toUpperCase() } } },
            { creator: { phone: { contains: q } } },
            { creator: { email: { contains: q } } },
            { creator: { firstName: { contains: q } } },
            { creator: { accounts: { some: { handle: { contains: q.replace(/^@/, "") } } } } },
          ],
        }
      : {}),
  };
  const db = prismaFor(c.env);
  const rows = await db.taskAssignment.findMany({
    where,
    orderBy: f.sort === "date" ? [{ submittedAt: "desc" }] : [{ riskScore: "desc" }, { submittedAt: "asc" }],
    take: 200,
    include: {
      creator: { select: { ...CONTACT, accounts: { select: { network: true, handle: true } } } },
      task: { include: { campaign: { select: { id: true, code: true, title: true } } } },
      snapshots: { orderBy: { takenAt: "desc" }, take: 1 },
      _count: { select: { proofs: true } },
    },
  });
  await fillContacts(c.env, rows.map((r) => r.creator));
  const [counts, onlineChecks] = await Promise.all([
    db.taskAssignment.groupBy({ by: ["reviewStatus"], where: { status: "SUBMITTED", ...inScope }, _count: true }),
    db.taskAssignment.count({ where: { AND: [inScope, onlineCheckDue()], status: "SUBMITTED" } }),
  ]);
  return c.json({
    counts: {
      ...Object.fromEntries(REVIEW_STATUSES.map((s) => [s, counts.find((r) => r.reviewStatus === s)?._count ?? 0])),
      ONLINE_CHECK: onlineChecks,
    },
    items: rows.map(({ creator: { accounts, ...creator }, ...a }) => ({
      id: a.id,
      network: a.task.network,
      contentType: a.task.contentType,
      campaign: a.task.campaign,
      creator: halfHidden(creator),
      handle: accounts.find((x) => x.network === a.task.network)?.handle ?? null,
      postUrl: a.postUrl,
      submittedAt: a.submittedAt,
      latestViews: a.snapshots[0]?.views ?? null,
      validViews: a.validViews,
      proofs: a._count.proofs,
      riskScore: a.riskScore,
      reviewStatus: a.reviewStatus,
    })),
  });
});

staffPosts.get("/posts/:id", requireAuth, requireStaff(), async (c) =>
  c.json(await dossier(c.env, c.var.staff, uuidParam(c.req.param("id")))),
);

/** Everything known about one post, for the back-office file. */
async function dossier(env: Env, actor: StaffActor, id: string) {
  const db = prismaFor(env);
  const a = await db.taskAssignment.findUnique({
    where: { id },
    include: {
      task: { include: { campaign: true } },
      creator: { select: { ...CONTACT, createdAt: true, profiles: true } },
      proofs: { orderBy: { uploadedAt: "asc" } },
      snapshots: { orderBy: { takenAt: "asc" } },
      reviews: { orderBy: { createdAt: "asc" } },
      disputes: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!a) fail(404, "Not Found");
  assertCountry(actor, a.creator.country);
  await fillContacts(env, [a.creator]);
  const { task, creator } = a;
  const campaign = task.campaign;
  const [risk, account, history, reviewers, due] = await Promise.all([
    refreshRisk(env, a.id),
    db.socialAccount.findUnique({ where: { userId_network: { userId: a.creatorId, network: task.network } } }),
    db.taskAssignment.groupBy({ by: ["reviewStatus"], where: { creatorId: a.creatorId, status: "SUBMITTED" }, _count: true }),
    contacts(env, [
      ...a.reviews.map((r) => r.reviewerId),
      ...a.disputes.flatMap((d) => (d.decidedById ? [d.openedById, d.decidedById] : [d.openedById])),
      ...a.snapshots.map((s) => s.recordedById).filter((x): x is string => !!x),
    ]),
    db.taskAssignment.count({ where: { id: a.id, ...onlineCheckDue() } }),
  ]);
  const shared = risk.sharedCreatorIds.length
    ? await db.user.findMany({ where: { id: { in: risk.sharedCreatorIds } }, select: CONTACT })
    : [];
  await fillContacts(env, shared);
  const latest = a.snapshots.at(-1)?.views ?? 0;
  const name = account ? parseHandle(task.network, account.handle)?.name : null;
  const count = (s: PostReviewStatus) => history.find((h) => h.reviewStatus === s)?._count ?? 0;
  const timeline = [
    { at: a.acceptedAt, label: "Tâche acceptée" },
    ...a.proofs.map((p) => ({
      at: p.uploadedAt,
      label:
        p.kind === "LINK"
          ? "Lien envoyé"
          : `Capture envoyée${p.declaredViews !== null ? ` (${spaced(p.declaredViews)} vues)` : ""}`,
    })),
    ...a.snapshots
      .filter((s) => s.source === "API")
      .map((s) => ({ at: s.takenAt, label: `Relevé automatique : ${spaced(s.views)} vues` })),
    ...a.disputes.flatMap((d) => [
      {
        at: d.createdAt,
        label: `Litige ouvert par ${d.side === "CREATOR" ? "le créateur" : "l’annonceur"} · ${d.reason}`,
        by: reviewers.get(d.openedById) ?? null,
      },
      ...(d.decidedAt
        ? [
            {
              at: d.decidedAt,
              label: `Litige tranché : ${DISPUTE_OUTCOME_LABELS[d.outcome!]} · ${d.decisionReason}`,
              by: reviewers.get(d.decidedById!) ?? null,
            },
          ]
        : []),
    ]),
    ...a.reviews.map((r) => ({
      at: r.createdAt,
      label: `${REVIEW_LABELS[r.action]}${r.views !== null ? ` · ${spaced(r.views)} vues` : ""}${r.reason ? ` · ${r.reason}` : ""}`,
      by: reviewers.get(r.reviewerId) ?? null,
    })),
  ].sort((x, y) => x.at.getTime() - y.at.getTime());

  return {
    id: a.id,
    reviewStatus: a.reviewStatus,
    reviewReason: a.reviewReason,
    reviewedAt: a.reviewedAt,
    riskScore: risk.score,
    signals: risk.signals,
    network: task.network,
    contentType: task.contentType,
    postUrl: a.postUrl,
    acceptedAt: a.acceptedAt,
    submittedAt: a.submittedAt,
    validViews: a.validViews,
    earned: a.earned,
    onlineCheckedAt: a.onlineCheckedAt,
    stillOnline: a.stillOnline,
    onlineCheckDue: a.reviewStatus === "VALIDATED" && !a.onlineCheckedAt && due > 0,
    disputes: a.disputes,
    latestViews: latest,
    // What the creator would earn if every declared view were validated.
    expectedEarning: creatorEarning(latest, task.creatorRatePer1000),
    creatorRatePer1000: task.creatorRatePer1000,
    taskBudget: task.budget,
    campaign: {
      id: campaign.id,
      code: campaign.code,
      title: campaign.title,
      keyMessage: campaign.keyMessage,
      callToAction: campaign.callToAction,
      caption: campaign.caption,
      endsAt: campaign.endsAt,
      language: campaign.language,
      faceRequired: campaign.faceRequired,
      minDurationSec: campaign.minDurationSec,
      maxDurationSec: campaign.maxDurationSec,
      mandatoryElements: jsonList(campaign.mandatoryElements),
      forbiddenElements: jsonList(campaign.forbiddenElements),
      assetUrls: jsonList(campaign.assetUrls),
    },
    creator: {
      ...creator,
      level: creator.profiles.find((p) => p.type === "CREATOR")?.level ?? 1,
      account: account && {
        id: account.id,
        handle: account.handle,
        status: account.status,
        followers: account.followers,
        avgStatusViews: account.avgStatusViews,
      },
      profileUrl: account && name ? profileUrl(task.network, name) : null,
      history: {
        validated: count("VALIDATED"),
        rejected: count("REJECTED"),
        toReview: count("TO_REVIEW"),
        needsFix: count("NEEDS_FIX"),
      },
      sharedDevice: shared,
    },
    proofs: a.proofs.map((p) => ({ ...proofView(env, p), sha256: p.sha256, deviceId: p.deviceId, ip: p.ip, aiReading: storedReading(p.aiReading) })),
    snapshots: a.snapshots.map((s) => ({
      views: s.views,
      source: s.source,
      takenAt: s.takenAt,
      by: s.recordedById ? (reviewers.get(s.recordedById) ?? null) : null,
    })),
    timeline,
  };
}

/** The post's own history row, for a batch. */
function postReviewStatement(
  env: Env,
  r: { assignmentId: string; reviewerId: string; action: PostReviewAction; views?: number | null; reason?: string | null },
  when: { sql: string; params: unknown[] },
  at: string,
) {
  return insertStatement(
    env,
    "PostReview",
    { id: randomUUID(), views: null, reason: null, ...r, createdAt: at },
    when.sql,
    when.params,
  );
}

staffPosts.post("/posts/:id/review", requireAuth, requireStaff(MODERATION), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const raw = (await c.req.raw.clone().json().catch(() => ({}))) as { decision?: string };
  const needsViews = raw.decision === "VALIDATE";
  const needsReason = raw.decision !== "VALIDATE" && raw.decision !== "STILL_ONLINE";
  const dto = await body<{ decision: PostDecision; views?: number; reason?: string }>(c, {
    decision: { rules: [isEnum(POST_DECISIONS)] },
    // Total validated views, required to validate.
    views: { optional: !needsViews, rules: needsViews ? [isInt, min(0), max(1_000_000_000)] : [] },
    // Shown to the creator; required for everything but a validation.
    reason: { optional: !needsReason, rules: needsReason ? [isString, maxLength(500)] : [] },
  });
  const env = c.env;
  const actor = c.var.staff;
  await reviewPost(env, actor, id, dto);
  return c.json(await dossier(env, actor, id));
});

async function reviewPost(env: Env, actor: StaffActor, id: string, dto: { decision: PostDecision; views?: number; reason?: string }) {
  const db = prismaFor(env);
  const a = await db.taskAssignment.findUnique({
    where: { id },
    include: { task: { include: { campaign: true } }, creator: { select: { country: true } } },
  });
  if (!a || a.status !== "SUBMITTED") fail(404, "Not Found");
  assertCountry(actor, a.creator.country);
  assertNotSelf(actor, a.creatorId);
  const reason = typeof dto.reason === "string" ? dto.reason.trim() || null : null;
  const code = `#${a.task.campaign.code}`;
  const before = { reviewStatus: a.reviewStatus, validViews: a.validViews };
  const requireReason = () => {
    if (!reason) fail(400, "Indique la raison");
  };
  const now = dbDate(new Date());
  // A plain decision: the post row changes only if it is still as read.
  const decide = async (status: PostReviewStatus, action: PostReviewAction, extra: { views?: number } = {}) => {
    const stamp = now;
    const mine = {
      sql: `EXISTS (SELECT 1 FROM "TaskAssignment" WHERE "id" = ? AND "reviewedAt" = ? AND "reviewStatus" = ?)`,
      params: [id, stamp, status],
    };
    const [claimed] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE "TaskAssignment" SET "reviewStatus" = ?, "reviewReason" = ?, "reviewedAt" = ?
         WHERE "id" = ? AND "reviewStatus" = ? AND "validViews" = ?`,
      ).bind(status, status === "VALIDATED" ? null : reason, stamp, id, a.reviewStatus, a.validViews),
      postReviewStatement(env, { assignmentId: id, reviewerId: actor.userId, action, views: extra.views, reason }, mine, stamp),
      auditStatement(
        env,
        {
          actor,
          action: `POST_${action}`,
          entity: "TaskAssignment",
          entityId: id,
          before,
          after: { reviewStatus: status, validViews: a.validViews },
          reason,
        },
        { when: mine },
      ),
    ]);
    if (claimed.meta.changes !== 1) fail(409, "Publication modifiée entre-temps, recharge la page");
  };

  switch (dto.decision) {
    case "VALIDATE": {
      const views = dto.views!;
      if (views < a.validViews) fail(400, `Déjà ${a.validViews} vues validées pour cette publication`);
      if (views > a.validViews) {
        // Pays the creator, logs the views and notifies them; a refused post
        // is re-opened by the same batch.
        await recordViews(env, id, views, actor, true);
      } else {
        await decide("VALIDATED", "VALIDATE", { views });
        await notify(env, a.creatorId, {
          type: "POST_VALIDATED",
          title: `Publication validée · ${code}`,
          body: `${spaced(views)} vues validées.`,
          link: "/resultats",
        });
      }
      break;
    }
    case "NEEDS_FIX":
      requireReason();
      await decide("NEEDS_FIX", "NEEDS_FIX");
      await notify(env, a.creatorId, {
        type: "POST_NEEDS_FIX",
        title: `Publication à corriger · ${code}`,
        body: reason!,
        link: "/resultats",
      });
      break;
    case "REJECT": {
      requireReason();
      await rejectPost(env, actor, id, reason!, "REJECT", before);
      await notify(env, a.creatorId, {
        type: "POST_REJECTED",
        title: `Publication refusée · ${code}`,
        body: reason!,
        link: "/resultats",
      });
      break;
    }
    case "STILL_ONLINE":
    case "REMOVED": {
      if (a.reviewStatus !== "VALIDATED" || a.onlineCheckedAt) {
        fail(400, "Seule une publication validée et pas encore contrôlée peut l’être");
      }
      const removed = dto.decision === "REMOVED";
      if (removed) requireReason();
      // Deleted early: what is still held goes back, what was already free
      // to withdraw stays with the creator.
      const back = await takeBackStatements(
        env,
        id,
        false,
        {
          onlineCheckedAt: now,
          stillOnline: !removed,
          ...(removed ? { reviewStatus: "REJECTED", reviewReason: reason } : {}),
        },
        { sql: `"onlineCheckedAt" IS NULL`, params: [] },
      );
      const action = removed ? "REMOVED" : "STILL_ONLINE";
      const [claimed] = await env.DB.batch([
        ...back.statements,
        postReviewStatement(env, { assignmentId: id, reviewerId: actor.userId, action, reason }, back.mine, back.stamp),
        auditStatement(
          env,
          {
            actor,
            action: `POST_${action}`,
            entity: "TaskAssignment",
            entityId: id,
            before,
            after: { reviewStatus: removed ? "REJECTED" : a.reviewStatus, taken: back.taken },
            reason,
          },
          { when: back.mine },
        ),
      ]);
      if (claimed.meta.changes !== 1) fail(400, "Contrôle déjà fait");
      if (removed) {
        await notify(env, a.creatorId, {
          type: "POST_REJECTED",
          title: `Publication supprimée · ${code}`,
          body: back.taken > 0 ? `${reason} ${fcfa(back.taken)} encore retenus ont été repris.` : reason!,
          link: "/resultats",
        });
      }
      break;
    }
    case "SUSPEND_ACCOUNT": {
      requireReason();
      const account = await db.socialAccount.findUnique({
        where: { userId_network: { userId: a.creatorId, network: a.task.network } },
      });
      if (!account) fail(404, "Compte réseau introuvable");
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE "SocialAccount" SET "status" = 'SUSPENDED', "statusReason" = ?, "updatedAt" = ? WHERE "id" = ? AND "status" <> 'SUSPENDED'`,
        ).bind(reason, now, account.id),
        accountReviewStatement(
          env,
          {
            accountId: account.id,
            userId: a.creatorId,
            network: account.network,
            reviewerId: actor.userId,
            status: "SUSPENDED",
            reason,
          },
          now,
        ),
        postReviewStatement(
          env,
          { assignmentId: id, reviewerId: actor.userId, action: "SUSPEND_ACCOUNT", reason },
          { sql: "1 = 1", params: [] },
          now,
        ),
        auditStatement(env, {
          actor,
          action: "POST_SUSPEND_ACCOUNT",
          entity: "TaskAssignment",
          entityId: id,
          before: { ...before, accountStatus: account.status },
          after: before,
          reason,
        }),
      ]);
      await notify(env, a.creatorId, {
        type: "ACCOUNT_REVIEWED",
        title: `Compte ${account.handle} suspendu`,
        body: reason!,
        link: "/comptes",
      });
      break;
    }
  }
}

/** Refuses a post and takes back all its earnings, in one batch (with extra writes). */
async function rejectPost(
  env: Env,
  actor: StaffActor,
  id: string,
  reason: string,
  action: "REJECT",
  before: object,
  extra: (mine: { sql: string; params: unknown[] }) => D1PreparedStatement[] = () => [],
  guard?: { sql: string; params: unknown[] },
) {
  const back = await takeBackStatements(env, id, true, { reviewStatus: "REJECTED", reviewReason: reason }, guard);
  const [claimed] = await env.DB.batch([
    ...back.statements,
    postReviewStatement(env, { assignmentId: id, reviewerId: actor.userId, action, reason }, back.mine, back.stamp),
    auditStatement(
      env,
      {
        actor,
        action: `POST_${action}`,
        entity: "TaskAssignment",
        entityId: id,
        before,
        after: { reviewStatus: "REJECTED", validViews: back.after.validViews },
        reason,
      },
      { when: back.mine },
    ),
    ...extra(back.mine),
  ]);
  if (claimed.meta.changes !== 1) fail(409, "Publication modifiée entre-temps, recharge la page");
}

/** Total validated views of a post so far (not the increase): pays the creator. */
staffPosts.post("/assignments/:id/views", requireAuth, requireStaff(MODERATION), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ totalViews: number }>(c, { totalViews: { rules: [isInt, min(0), max(1_000_000_000)] } });
  return c.json(await recordViews(c.env, id, dto.totalViews, c.var.staff));
});

/** One creator on one page: accounts, posts, decisions, money, signals. */
staffPosts.get("/creators/:id", requireAuth, requireStaff(), async (c) => {
  const userId = uuidParam(c.req.param("id"));
  const db = prismaFor(c.env);
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      ...CONTACT,
      createdAt: true,
      deletedAt: true,
      priorityRank: true,
      profiles: true,
      skills: true,
      accounts: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!user || user.deletedAt) fail(404, "Not Found");
  assertCountry(c.var.staff, user.country);
  await fillContacts(c.env, [user]);
  const [posts, accountReviews, earnings, payouts, identityChecks, disputes, campaigns, reviews, available, names, notes] =
    await Promise.all([
    db.taskAssignment.findMany({
      where: { creatorId: userId },
      orderBy: { acceptedAt: "desc" },
      take: 100,
      include: {
        task: { include: { campaign: { select: { id: true, code: true, title: true } } } },
        snapshots: { orderBy: { takenAt: "desc" }, take: 1 },
      },
    }),
    db.accountReview.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 50 }),
    db.transaction.aggregate({ where: { userId, type: "EARNING", status: "COMPLETED" }, _sum: { amount: true } }),
    db.payment.findMany({
      where: { userId, kind: "PAYOUT" },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, amount: true, status: true, operator: true, phone: true, failureReason: true, createdAt: true },
    }),
    accountDb(c.env, userId).identityCheck.findMany({
      where: { userId, status: { not: "STARTED" } },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, status: true, reason: true, reviewedAt: true, updatedAt: true },
    }),
    db.dispute.findMany({
      where: { assignment: { creatorId: userId } },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        side: true,
        status: true,
        outcome: true,
        reason: true,
        createdAt: true,
        decidedAt: true,
        assignment: { select: { task: { select: { campaign: { select: { title: true } } } } } },
      },
    }),
    db.campaign.findMany({
      where: { advertiserId: userId, status: { not: "DRAFT" } },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, code: true, title: true, status: true, budget: true, spent: true, fundedAt: true, createdAt: true, statusReason: true },
    }),
    db.postReview.findMany({
      where: { assignment: { creatorId: userId }, action: { not: "VIEWS" } },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: { id: true, action: true, reason: true, reviewerId: true, assignmentId: true, createdAt: true },
    }),
    balance(db, userId),
    verifiedNames(c.env, [userId]),
    notesOf(c.env, userId),
  ]);
  const devices = await db.postProof.findMany({
    where: { assignment: { creatorId: userId }, deviceId: { not: null } },
    select: { deviceId: true },
    distinct: ["deviceId"],
  });
  const sharedWith = devices.length
    ? await db.postProof.findMany({
        where: { deviceId: { in: devices.map((d) => d.deviceId!) }, assignment: { creatorId: { not: userId } } },
        select: { assignment: { select: { creator: { select: CONTACT } } } },
        distinct: ["assignmentId"],
        take: 50,
      })
    : [];
  await fillContacts(c.env, sharedWith.map((s) => s.assignment?.creator));
  const reviewers = await contacts(
    c.env,
    [...accountReviews, ...reviews].map((r) => r.reviewerId).filter((x): x is string => !!x),
  );
  const sharedById = new Map(sharedWith.flatMap((s) => (s.assignment ? [[s.assignment.creator.id, s.assignment.creator] as const] : [])));
  const skills = user.skills
    ? { ...user.skills, ...Object.fromEntries(SKILL_LISTS.map((k) => [k, jsonList(user.skills![k])])) }
    : null;
  return c.json({
    ...user,
    skills,
    verifiedName: names.get(userId) ?? null,
    earned: earnings._sum.amount ?? 0,
    available,
    identityChecks,
    disputes: disputes.map(({ assignment, ...d }) => ({ ...d, campaign: assignment.task.campaign.title })),
    campaigns,
    notes,
    reviews: reviews.map(({ reviewerId, ...r }) => ({ ...r, by: reviewers.get(reviewerId) ?? null })),
    devices: devices.length,
    sharedDevice: [...sharedById.values()],
    posts: posts.map((a) => ({
      id: a.id,
      network: a.task.network,
      campaign: a.task.campaign,
      status: a.status,
      reviewStatus: a.reviewStatus,
      reviewReason: a.reviewReason,
      riskScore: a.riskScore,
      latestViews: a.snapshots[0]?.views ?? null,
      validViews: a.validViews,
      earned: a.earned,
      acceptedAt: a.acceptedAt,
      submittedAt: a.submittedAt,
    })),
    accountReviews: accountReviews.map((r) => ({ ...r, by: r.reviewerId ? (reviewers.get(r.reviewerId) ?? null) : null })),
    payouts,
  });
});

// ---- Disputes ---------------------------------------------------------------

/** POST /me/posts/:id/disputes: the post's creator or the campaign's advertiser. */
export const disputes = new Hono<{ Bindings: Env; Variables: AuthVars }>();

disputes.post("/:id/disputes", requireAuth, async (c) => {
  const assignmentId = uuidParam(c.req.param("id"));
  const dto = await body<{ reason: string }>(c, { reason: { rules: [isString, length(5, 500)] } });
  const env = c.env;
  const userId = c.var.userId;
  const db = prismaFor(env);
  const a = await db.taskAssignment.findUnique({
    where: { id: assignmentId },
    include: { task: { select: { campaign: { select: { advertiserId: true, code: true } } } } },
  });
  if (!a || a.status !== "SUBMITTED") fail(404, "Not Found");
  const side = a.creatorId === userId ? "CREATOR" : a.task.campaign.advertiserId === userId ? "ADVERTISER" : null;
  if (!side) fail(404, "Not Found");
  if (side === "CREATOR" && a.reviewStatus !== "REJECTED" && a.reviewStatus !== "VALIDATED") {
    fail(400, "Seul un refus ou un nombre de vues validé peut être contesté");
  }
  if (side === "ADVERTISER" && a.reviewStatus !== "VALIDATED") fail(400, "Seule une publication validée peut être contestée");
  const reason = dto.reason.trim();
  if (reason.length < 5) fail(400, "Explique le litige");
  const previous = await db.dispute.findMany({ where: { assignmentId } });
  if (previous.some((d) => d.status === "OPEN")) fail(409, "Un litige est déjà ouvert sur cette publication");
  if (previous.some((d) => d.side === side)) fail(409, "Tu as déjà contesté cette publication");

  // One open dispute per post, one per side: checked by the INSERT itself.
  const id = randomUUID();
  const now = dbDate(new Date());
  const created = { sql: `EXISTS (SELECT 1 FROM "Dispute" WHERE "id" = ?)`, params: [id] };
  const [inserted] = await env.DB.batch([
    insertStatement(
      env,
      "Dispute",
      { id, assignmentId, openedById: userId, side, reason, status: "OPEN", createdAt: now },
      `NOT EXISTS (SELECT 1 FROM "Dispute" WHERE "assignmentId" = ? AND ("status" = 'OPEN' OR "side" = ?))`,
      [assignmentId, side],
    ),
    setFrozenStatement(env, assignmentId, true, created),
    auditStatement(
      env,
      {
        actor: { userId },
        action: "dispute.open",
        entity: "Dispute",
        entityId: id,
        after: { assignmentId, side },
        reason,
      },
      { when: created },
    ),
  ]);
  if (inserted.meta.changes !== 1) {
    const again = await db.dispute.findMany({ where: { assignmentId } });
    if (again.some((d) => d.status === "OPEN")) fail(409, "Un litige est déjà ouvert sur cette publication");
    fail(409, "Tu as déjà contesté cette publication");
  }
  if (side === "ADVERTISER") {
    await notify(env, a.creatorId, {
      type: "DISPUTE_UPDATED",
      title: `Publication contestée · #${a.task.campaign.code}`,
      body: "L’annonceur conteste ta publication. Ses gains sont gelés le temps que l’équipe tranche.",
      link: "/resultats",
    });
  }
  return c.json(disputeView(await db.dispute.findUniqueOrThrow({ where: { id } })), 201);
});

/** Back-office queue (mounted on /staff/disputes): open disputes oldest first, flagged after 72 h. */
export const staffDisputes = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffDisputes.use("*", requireAuth);

staffDisputes.get("/", requireStaff(), async (c) => {
  const f = check<{ status?: DisputeStatus }>(c.req.query(), {
    status: { optional: true, rules: [isEnum(DISPUTE_STATUSES)] },
  });
  const status = f.status ?? "OPEN";
  const scope = countryScope(c.var.staff);
  const inScope: Prisma.DisputeWhereInput = scope ? { assignment: { creator: { country: { in: scope } } } } : {};
  const overdueBefore = new Date(Date.now() - DISPUTE_OVERDUE_MS);
  const db = prismaFor(c.env);
  const [rows, open, overdue] = await Promise.all([
    db.dispute.findMany({
      where: { ...inScope, status },
      orderBy: status === "OPEN" ? { createdAt: "asc" } : { decidedAt: "desc" },
      take: 200,
      include: {
        assignment: {
          include: {
            creator: { select: CONTACT },
            task: {
              select: {
                network: true,
                creatorRatePer1000: true,
                campaign: {
                  select: { id: true, code: true, title: true, status: true, advertiser: { select: { firstName: true } } },
                },
              },
            },
            snapshots: { orderBy: { takenAt: "desc" }, take: 1, select: { views: true } },
            proofs: { where: { kind: "SCREENSHOT" }, orderBy: { uploadedAt: "desc" }, take: 1 },
            // What the team last said about the post, before the dispute.
            reviews: { where: { reason: { not: null } }, orderBy: { createdAt: "desc" }, take: 1 },
          },
        },
      },
    }),
    db.dispute.count({ where: { ...inScope, status: "OPEN" } }),
    db.dispute.count({ where: { ...inScope, status: "OPEN", createdAt: { lte: overdueBefore } } }),
  ]);
  await fillContacts(c.env, rows.map((r) => r.assignment.creator));
  return c.json({
    open,
    overdue,
    items: rows.map((d) => ({
      ...disputeView(d)!,
      overdue: d.status === "OPEN" && d.createdAt <= overdueBefore,
      post: {
        id: d.assignment.id,
        network: d.assignment.task.network,
        campaign: d.assignment.task.campaign,
        creator: d.assignment.creator,
        postUrl: d.assignment.postUrl,
        reviewStatus: d.assignment.reviewStatus,
        reviewReason: d.assignment.reviewReason ?? d.assignment.reviews[0]?.reason ?? null,
        latestViews: d.assignment.snapshots[0]?.views ?? null,
        proof: d.assignment.proofs[0] ? proofView(c.env, d.assignment.proofs[0]) : null,
        creatorRatePer1000: d.assignment.task.creatorRatePer1000,
        // A closed campaign gave its budget back: no view can be paid any more.
        canSetViews: d.assignment.task.campaign.status !== "COMPLETED",
        validViews: d.assignment.validViews,
        earned: d.assignment.earned,
      },
    })),
  });
});

staffDisputes.post("/:id/decide", requireStaff(MODERATION), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const raw = (await c.req.raw.clone().json().catch(() => ({}))) as { outcome?: string };
  const needsViews = raw.outcome === "SET_VIEWS";
  const dto = await body<{ outcome: DisputeOutcome; reason: string; views?: number }>(c, {
    outcome: { rules: [isEnum(OUTCOMES)] },
    // Shown to both sides.
    reason: { rules: [isString, length(3, 500)] },
    // New total of validated views, for SET_VIEWS.
    views: { optional: !needsViews, rules: needsViews ? [isInt, min(0), max(1_000_000_000)] : [] },
  });
  const env = c.env;
  const actor = c.var.staff;
  const db = prismaFor(env);
  const d = await db.dispute.findUnique({
    where: { id },
    include: {
      assignment: {
        include: {
          creator: { select: { country: true } },
          task: { select: { campaign: { select: { id: true, advertiserId: true, code: true } } } },
        },
      },
    },
  });
  if (!d) fail(404, "Not Found");
  if (d.status !== "OPEN") fail(409, "Litige déjà tranché");
  const a = d.assignment;
  const { campaign } = a.task;
  assertCountry(actor, a.creator.country);
  assertNotSelf(actor, a.creatorId);
  assertNotSelf(actor, campaign.advertiserId);
  const reason = dto.reason.trim();
  if (!reason) fail(400, "Indique la raison");

  // Pays the extra views first; their earnings arrive frozen and are
  // released with the others below.
  if (dto.outcome === "SET_VIEWS") await recordViews(env, a.id, dto.views!, actor, true);
  const now = dbDate(new Date());
  const resolve = env.DB.prepare(
    `UPDATE "Dispute" SET "status" = 'RESOLVED', "outcome" = ?, "decisionReason" = ?, "decidedById" = ?, "decidedAt" = ?
     WHERE "id" = ? AND "status" = 'OPEN'`,
  ).bind(dto.outcome, reason, actor.userId, now, id);
  const decided = {
    sql: `EXISTS (SELECT 1 FROM "Dispute" WHERE "id" = ? AND "decidedAt" = ? AND "decidedById" = ?)`,
    params: [id, now, actor.userId],
  };
  const audit = (when: { sql: string; params: unknown[] }) =>
    auditStatement(
      env,
      {
        actor,
        action: "dispute.decide",
        entity: "Dispute",
        entityId: id,
        before: { status: "OPEN", reviewStatus: a.reviewStatus },
        after: { status: "RESOLVED", outcome: dto.outcome, views: dto.views },
        reason,
      },
      { when },
    );
  if (dto.outcome === "REJECT_POST") {
    // The post refusal is the compare-and-set; the dispute closes with it,
    // only if still open.
    await rejectPost(
      env,
      actor,
      a.id,
      reason,
      "REJECT",
      { reviewStatus: a.reviewStatus, validViews: a.validViews },
      (mine) => [
        env.DB.prepare(
          `UPDATE "Dispute" SET "status" = 'RESOLVED', "outcome" = ?, "decisionReason" = ?, "decidedById" = ?, "decidedAt" = ?
           WHERE "id" = ? AND "status" = 'OPEN' AND ${mine.sql}`,
        ).bind(dto.outcome, reason, actor.userId, now, id, ...mine.params),
        audit(mine),
      ],
      { sql: `EXISTS (SELECT 1 FROM "Dispute" WHERE "id" = ? AND "status" = 'OPEN')`, params: [id] },
    ).catch(async (e) => {
      const now2 = await db.dispute.findUnique({ where: { id } });
      if (now2?.status !== "OPEN") fail(409, "Litige déjà tranché");
      throw e;
    });
  } else {
    const [claimed] = await env.DB.batch([resolve, setFrozenStatement(env, a.id, false, decided), audit(decided)]);
    if (claimed.meta.changes !== 1) fail(409, "Litige déjà tranché");
  }
  const message = {
    type: "DISPUTE_UPDATED" as const,
    title: `Litige tranché · #${campaign.code}`,
    body: `${capitalize(DISPUTE_OUTCOME_LABELS[dto.outcome])} : ${reason}`,
  };
  await notify(env, a.creatorId, { ...message, link: "/resultats" });
  if (d.side === "ADVERTISER") await notify(env, campaign.advertiserId, { ...message, link: `/campaigns/${campaign.id}` });
  return c.json(await db.dispute.findUniqueOrThrow({ where: { id } }));
});
