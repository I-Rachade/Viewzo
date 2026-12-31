import { Hono } from "hono";
import { cardToAccount, fillContacts } from "./accounts";
import { auditStatement } from "./audit";
import { requireAuth } from "./auth";
import { checkBooks, moneyHeld } from "./books";
import { prismaFor } from "./db";
import { ownerOf } from "./directory";
import type { Env } from "./env";
import { fail } from "./errors";
import type { Prisma, StaffRole } from "./generated/prisma/client";
import { inReview } from "./identity";
import { lastDecisions } from "./journal";
import { isModuleEnabled } from "./modules";
import { revokeAllSessions } from "./sessions";
import { countryScope, FINANCE, MODERATION, requireStaff, type StaffActor, type StaffVars } from "./staff";
import { assertCountriesAllowed, jsonList, parsePhone } from "./users";
import { arrayMaxSize, body, each, isArray, isEnum, isString, length, maxLength, uuidParam } from "./validate";
import { dbDate } from "./db";

// Back-office home and team management, as backend/src/staff.

// From this risk score on, a post counts as a fraud alert.
export const ALERT_SCORE = 50;
// A dispute open longer than this is shown in red (DISPUTE_OVERDUE_MS).
export const DISPUTE_OVERDUE_MS = 72 * 3600_000;

const STAFF_ROLES: StaffRole[] = ["SUPER_ADMIN", "COUNTRY_MANAGER", "MODERATOR", "FINANCE", "SUPPORT"];

const MEMBER_SELECT = {
  id: true,
  firstName: true,
  phone: true,
  email: true,
  country: true,
  staffRole: true,
  staffCountries: true,
  createdAt: true,
} as const;

type MemberRow = Prisma.UserGetPayload<{ select: typeof MEMBER_SELECT }>;
// staffCountries is JSON text in D1; the API keeps answering a list.
const memberView = (m: MemberRow) => ({ ...m, staffCountries: jsonList(m.staffCountries) });

/** Filter on the user (creator, owner) for members limited to some countries. */
export function userInScope(actor: StaffActor): Prisma.UserWhereInput | undefined {
  const scope = countryScope(actor);
  return scope ? { country: { in: scope } } : undefined;
}

export const team = new Hono<{ Bindings: Env; Variables: StaffVars }>();
// Mounted on /staff next to other /staff routers: no catch-all middleware here.

// What is waiting for the team in their countries, one counter per queue.
team.get("/overview", requireAuth, requireStaff(), async (c) => {
  const actor = c.var.staff;
  const db = prismaFor(c.env);
  const user = userInScope(actor);
  const scope = countryScope(actor);
  const overdueBefore = new Date(Date.now() - DISPUTE_OVERDUE_MS);
  const toReview = { status: "SUBMITTED", reviewStatus: "TO_REVIEW", creator: user } as const;
  const [accounts, campaigns, withdrawals, assignments, alerts, identity, disputes, overdueDisputes] = await Promise.all([
    db.socialAccount.count({ where: { status: "PENDING", user } }),
    countCampaignsToReview(c.env, scope),
    // One on hold waits for something else than the team.
    db.payment.count({ where: { kind: "PAYOUT", status: "REQUESTED", heldAt: null, user } }),
    db.taskAssignment.count({ where: toReview }),
    // Posts to review that the fraud rules flag.
    db.taskAssignment.count({ where: { ...toReview, riskScore: { gte: ALERT_SCORE } } }),
    // In the base of each account (src/shards.ts).
    inReview(c.env, user).then((r) => r.count),
    db.dispute.count({ where: { status: "OPEN", assignment: { creator: user } } }),
    // Open for more than 72 h: shown in red.
    db.dispute.count({ where: { status: "OPEN", createdAt: { lte: overdueBefore }, assignment: { creator: user } } }),
  ]);
  return c.json({
    accounts,
    identity,
    campaigns,
    withdrawals,
    assignments,
    alerts,
    disputes,
    overdueDisputes,
    // What the web shows and hides for this member.
    me: { staffRole: actor.role, countries: scope ?? [] },
  });
});

/**
 * The first page of the back-office: how long each queue has waited, what it
 * holds, the money of the platform and the last decisions.
 */
team.get("/home", requireAuth, requireStaff(), async (c) => {
  const actor = c.var.staff;
  const env = c.env;
  const db = prismaFor(env);
  const scope = countryScope(actor);
  const user = userInScope(actor);
  const finance = FINANCE.includes(actor.role);
  const oldest = { orderBy: { createdAt: "asc" }, select: { createdAt: true } } as const;
  const toReview = { status: "SUBMITTED", reviewStatus: "TO_REVIEW", creator: user } as const;
  const payouts = { kind: "PAYOUT", status: "REQUESTED", heldAt: null, user } as const;
  const [liveOn, marketOn, post, account, check, campaign, dispute, frozen, withdrawal, asked, declared, lives, audiences, reports] =
    await Promise.all([
      isModuleEnabled(db, "LIVE_SALES"),
      isModuleEnabled(db, "MARKETPLACE"),
      db.taskAssignment.findFirst({ where: toReview, orderBy: { submittedAt: "asc" }, select: { submittedAt: true } }),
      db.socialAccount.findFirst({ where: { status: "PENDING", user }, orderBy: { submittedAt: "asc" }, select: { submittedAt: true } }),
      inReview(env, user).then((r) => r.oldest),
      firstCampaign(env, scope),
      db.dispute.findFirst({ where: { status: "OPEN", assignment: { creator: user } }, ...oldest }),
      db.transaction.aggregate({ where: { frozen: true, status: "COMPLETED", type: "EARNING", user }, _sum: { amount: true } }),
      db.payment.findFirst({ where: payouts, ...oldest }),
      db.payment.aggregate({ where: payouts, _sum: { amount: true } }),
      declaredViews(env, scope),
      db.liveSale.count({ where: { status: "PENDING_REVIEW", seller: user } }),
      db.liveSession.count({ where: { payout: "TO_REVIEW", creator: user } }),
      db.marketReport.count({ where: { resolvedAt: null, ...(scope ? { shop: { country: { in: scope } } } : {}) } }),
    ]);
  const [money, checks, decisions] = await Promise.all([
    finance ? moneyHeld(env, actor) : null,
    finance ? checkBooks(env) : null,
    lastDecisions(c.env, actor),
  ]);
  return c.json({
    posts: { oldest: post?.submittedAt ?? null, views: declared },
    accounts: { oldest: account?.submittedAt ?? null },
    identity: { oldest: check?.updatedAt ?? null, liveness: check?.livenessScore ?? null, faceMatch: check?.faceMatchScore ?? null },
    campaigns: { oldest: campaign.oldest, paid: campaign.paid },
    disputes: { oldest: dispute?.createdAt ?? null, frozen: frozen._sum.amount ?? 0 },
    withdrawals: { oldest: withdrawal?.createdAt ?? null, amount: finance ? (asked._sum.amount ?? 0) : null },
    // Null while the module is off: nothing to show.
    lives: liveOn ? lives + audiences : null,
    reports: marketOn ? reports : null,
    money,
    checks,
    decisions,
  });
});

async function firstCampaign(env: Env, scope: string[] | null) {
  const row = await env.DB.prepare(
    `SELECT MIN("createdAt") AS oldest, SUM(CASE WHEN "fundedAt" IS NOT NULL THEN "budget" ELSE 0 END) AS paid
     FROM "Campaign" WHERE "status" = 'PENDING_REVIEW'${campaignScope(scope)}`,
  )
    .bind(...(scope ?? []))
    .first<{ oldest: string | null; paid: number | null }>();
  return { oldest: row?.oldest ?? null, paid: row?.paid ?? 0 };
}

/** The views creators declared on the posts waiting for the team (last reading of each). */
async function declaredViews(env: Env, scope: string[] | null) {
  const row = await env.DB.prepare(
    `SELECT SUM((SELECT s."views" FROM "ViewSnapshot" s WHERE s."assignmentId" = a."id" ORDER BY s."takenAt" DESC LIMIT 1)) AS n
     FROM "TaskAssignment" a JOIN "User" u ON u."id" = a."creatorId"
     WHERE a."status" = 'SUBMITTED' AND a."reviewStatus" = 'TO_REVIEW'${scope ? ` AND u."country" IN (${scope.map(() => "?").join(",")})` : ""}`,
  )
    .bind(...(scope ?? []))
    .first<{ n: number | null }>();
  return row?.n ?? 0;
}

// Campaign.countries is a JSON list in D1: "hasSome" becomes json_each.
const campaignScope = (scope: string[] | null) =>
  scope
    ? ` AND EXISTS (SELECT 1 FROM json_each("Campaign"."countries") WHERE value IN (${scope.map(() => "?").join(",")}))`
    : "";

async function countCampaignsToReview(env: Env, scope: string[] | null) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM "Campaign" WHERE "status" = 'PENDING_REVIEW'${campaignScope(scope)}`,
  )
    .bind(...(scope ?? []))
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// Published posts whose views the team still enters by hand.
team.get("/assignments", requireAuth, requireStaff(MODERATION), async (c) => {
  const rows = await prismaFor(c.env).taskAssignment.findMany({
    where: { status: "SUBMITTED", creator: userInScope(c.var.staff) },
    orderBy: { submittedAt: "asc" },
    take: 100,
    include: {
      creator: { select: { id: true, phone: true, email: true, country: true } },
      task: { include: { campaign: { select: { id: true, code: true, title: true } } } },
    },
  });
  await fillContacts(c.env, rows.map((a) => a.creator));
  return c.json(
    rows.map((a) => ({
      id: a.id,
      postUrl: a.postUrl,
      submittedAt: a.submittedAt,
      validViews: a.validViews,
      earned: a.earned,
      network: a.task.network,
      contentType: a.task.contentType,
      taskBudget: a.task.budget,
      campaign: a.task.campaign,
      creator: a.creator,
    })),
  );
});

// Only super admins see and change who is on the team.
team.get("/members", requireAuth, requireStaff(["SUPER_ADMIN"]), async (c) => {
  const rows = await prismaFor(c.env).user.findMany({
    where: { role: "STAFF" },
    orderBy: { createdAt: "asc" },
    select: MEMBER_SELECT,
  });
  await fillContacts(c.env, rows);
  return c.json(rows.map(memberView));
});

interface Rights {
  staffRole: StaffRole;
  countries?: string[];
}

const RIGHTS = {
  staffRole: { rules: [isEnum(STAFF_ROLES)] },
  // ISO country codes; empty or missing: every country.
  countries: { optional: true, rules: [isArray, arrayMaxSize(60), each(isString), each(length(2, 2))] },
};

// The person must have logged in once, so the account exists.
team.post("/members", requireAuth, requireStaff(["SUPER_ADMIN"]), async (c) => {
  const dto = await body<Rights & { phone: string }>(c, {
    ...RIGHTS,
    phone: { rules: [isString, maxLength(30)] },
  });
  const { e164 } = parsePhone(dto.phone, c.env.DEFAULT_REGION ?? "TG");
  const userId = await ownerOf(c.env, { kind: "phone", value: e164 });
  const user = userId ? await prismaFor(c.env).user.findUnique({ where: { id: userId }, select: { id: true } }) : null;
  if (!user) fail(404, "Aucun compte avec ce numéro, la personne doit d’abord se connecter");
  return c.json(await setRights(c.env, c.var.staff, user.id, "STAFF_ADD", dto), 201);
});

team.patch("/members/:id", requireAuth, requireStaff(["SUPER_ADMIN"]), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<Rights>(c, RIGHTS);
  if (c.var.staff.userId === id) fail(400, "Tu ne peux pas changer tes propres droits");
  const user = await prismaFor(c.env).user.findUnique({ where: { id }, select: { role: true } });
  if (user?.role !== "STAFF") fail(404, "Not Found");
  return c.json(await setRights(c.env, c.var.staff, id, "STAFF_UPDATE", dto));
});

team.delete("/members/:id", requireAuth, requireStaff(["SUPER_ADMIN"]), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const actor = c.var.staff;
  if (actor.userId === id) fail(400, "Tu ne peux pas te retirer toi-même");
  const user = await prismaFor(c.env).user.findUnique({ where: { id }, select: MEMBER_SELECT });
  if (!user || !user.staffRole) fail(404, "Not Found");
  const now = dbDate(new Date());
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE "User" SET "role" = 'USER', "staffRole" = NULL, "staffCountries" = '[]', "updatedAt" = ? WHERE "id" = ?`,
    ).bind(now, id),
    auditStatement(c.env, {
      actor,
      action: "STAFF_REMOVE",
      entity: "User",
      entityId: id,
      before: { staffRole: user.staffRole, countries: jsonList(user.staffCountries) },
    }),
  ]);
  // The account in its base follows the card (src/accounts.ts), and its open
  // back-office sessions end now, not when the token expires.
  await cardToAccount(c.env, id);
  await revokeAllSessions(c.env, id);
  return c.body(null, 204);
});

async function setRights(env: Env, actor: StaffActor, id: string, action: string, rights: Rights) {
  const countries = [...new Set((rights.countries ?? []).map((c) => c.toUpperCase()))];
  if (rights.staffRole === "COUNTRY_MANAGER" && !countries.length) {
    fail(400, "Indique le ou les pays du responsable");
  }
  const db = prismaFor(env);
  await assertCountriesAllowed(db, countries);
  const before = await db.user.findUnique({ where: { id }, select: { staffRole: true, staffCountries: true } });
  if (!before) fail(404, "No User found");
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE "User" SET "role" = 'STAFF', "staffRole" = ?, "staffCountries" = ?, "updatedAt" = ? WHERE "id" = ?`,
    ).bind(rights.staffRole, JSON.stringify(countries), dbDate(new Date()), id),
    auditStatement(env, {
      actor,
      action,
      entity: "User",
      entityId: id,
      before: { staffRole: before.staffRole, countries: jsonList(before.staffCountries) },
      after: { staffRole: rights.staffRole, countries },
    }),
  ]);
  await cardToAccount(env, id);
  const updated = await db.user.findUniqueOrThrow({ where: { id }, select: MEMBER_SELECT });
  await fillContacts(env, [updated]);
  return memberView(updated);
}
