import { Hono } from "hono";
import { auditStatement } from "./audit";
import { requireAuth } from "./auth";
import { prismaFor } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { Prisma, StaffRole } from "./generated/prisma/client";
import { countryScope, MODERATION, requireStaff, type StaffActor, type StaffVars } from "./staff";
import { assertCountriesAllowed, jsonList, parsePhone } from "./users";
import { arrayMaxSize, body, each, isArray, isEnum, isString, length, maxLength, uuidParam } from "./validate";
import { dbDate } from "./wallet";

// Back-office home and team management, as backend/src/staff.

// From this risk score on, a post counts as a fraud alert.
export const ALERT_SCORE = 50;
// A dispute open longer than this is shown in red (DISPUTE_OVERDUE_MS).
export const DISPUTE_OVERDUE_MS = 72 * 3600_000;

const STAFF_ROLES: StaffRole[] = ["SUPER_ADMIN", "COUNTRY_MANAGER", "MODERATOR", "FINANCE", "SUPPORT"];

const MEMBER_SELECT = {
  id: true,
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
    db.payment.count({ where: { kind: "PAYOUT", status: "REQUESTED", user } }),
    db.taskAssignment.count({ where: toReview }),
    // Posts to review that the fraud rules flag.
    db.taskAssignment.count({ where: { ...toReview, riskScore: { gte: ALERT_SCORE } } }),
    db.identityCheck.count({ where: { status: "IN_REVIEW", user } }),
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

// Campaign.countries is a JSON list in D1: "hasSome" becomes json_each.
async function countCampaignsToReview(env: Env, scope: string[] | null) {
  const inScope = scope
    ? ` AND EXISTS (SELECT 1 FROM json_each("Campaign"."countries") WHERE value IN (${scope.map(() => "?").join(",")}))`
    : "";
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM "Campaign" WHERE "status" = 'PENDING_REVIEW'${inScope}`,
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
      creator: { select: { phone: true, email: true, country: true } },
      task: { include: { campaign: { select: { id: true, code: true, title: true } } } },
    },
  });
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
  const user = await prismaFor(c.env).user.findUnique({ where: { phone: e164 }, select: { id: true } });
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
    // Their open back-office sessions end now, not when the token expires.
    c.env.DB.prepare(`UPDATE "Session" SET "revokedAt" = ? WHERE "userId" = ? AND "revokedAt" IS NULL`).bind(now, id),
    auditStatement(c.env, {
      actor,
      action: "STAFF_REMOVE",
      entity: "User",
      entityId: id,
      before: { staffRole: user.staffRole, countries: jsonList(user.staffCountries) },
    }),
  ]);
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
  const updated = await db.user.findUniqueOrThrow({ where: { id }, select: MEMBER_SELECT });
  return memberView(updated);
}
