import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { accountThenCommon, fillContacts, searchAccounts } from "./accounts";
import { auditStatement } from "./audit";
import { requireAuth } from "./auth";
import { accountReviewStatement } from "./creators";
import { dbDate, insertStatement, prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { IdentityCheckStatus, Prisma } from "./generated/prisma/client";
import { checkStatuses, verifiedNames } from "./identity";
import { peopleNames } from "./journal";
import { notify } from "./notifications";
import { accountDb, shardsOn } from "./shards";
import { assertCountry, assertNotSelf, countryScope, MODERATION, requireStaff, type StaffActor, type StaffVars } from "./staff";
import { body, check, isEnum, isString, length, matches, maxLength, uuidParam } from "./validate";

// People in the back-office: one search for everybody, and what the team can
// do from somebody's file (a note, a message, a suspension).

const PAGE = 50;
const KINDS = ["ALL", "CREATOR", "ADVERTISER", "SUSPENDED"] as const;

/** "+22890000010" → "+228 90 •• •• 10": enough to recognise, not to call. */
export function halfPhone(phone: string | null) {
  if (!phone) return null;
  const digits = phone.replace(/^\+/, "");
  const [code, rest] = digits.length > 10 ? [digits.slice(0, digits.length - 8), digits.slice(-8)] : [digits.slice(0, 2), digits.slice(2)];
  return `+${code} ${rest.slice(0, 2)} •• •• ${rest.slice(-2)}`;
}

export const people = new Hono<{ Bindings: Env; Variables: StaffVars }>();
people.use("*", requireAuth);

people.get("/", requireStaff(), async (c) => {
  const f = check<{ q?: string; kind?: (typeof KINDS)[number]; page?: string }>(c.req.query(), {
    q: { optional: true, rules: [isString, maxLength(100)] },
    kind: { optional: true, rules: [isEnum([...KINDS])] },
    page: { optional: true, rules: [matches(/^\d{1,4}$/)] },
  });
  const db = prismaFor(c.env);
  const scope = countryScope(c.var.staff);
  const q = f.q?.trim() ?? "";
  const kind = f.kind ?? "ALL";
  const suspended: Prisma.UserWhereInput = {
    OR: [{ accounts: { some: { status: "SUSPENDED" } } }, { shop: { suspendedAt: { not: null } } }],
  };
  const where: Prisma.UserWhereInput = {
    deletedAt: null,
    ...(scope ? { country: { in: scope } } : {}),
    AND: [
      q ? matching(q, shardsOn(c.env) ? await searchAccounts(c.env, q, q.replace(/\D/g, "").replace(/^00/, "")) : null) : {},
      kind === "SUSPENDED" ? suspended : kind === "ALL" ? {} : { profiles: { some: { type: kind } } },
    ],
  };
  const page = Number(f.page ?? 0);
  const [total, rows, found] = await Promise.all([
    db.user.count({ where }),
    db.user.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: page * PAGE,
      take: PAGE,
      select: {
        id: true,
        firstName: true,
        phone: true,
        email: true,
        country: true,
        createdAt: true,
        role: true,
        profiles: { select: { type: true, level: true } },
        shop: { select: { name: true, suspendedAt: true } },
      },
    }),
    page ? [] : byCode(db, q, scope),
  ]);
  await fillContacts(c.env, rows);
  const ids = rows.map((r) => r.id);
  const facts = await factsFor(c.env, ids);
  return c.json({
    total,
    more: total > (page + 1) * PAGE,
    // A code (VZ123456) leads to its record, whoever owns it.
    found,
    items: rows.map(({ phone, email, shop, ...u }) => ({
      ...u,
      name: facts.names.get(u.id) ?? u.firstName ?? shop?.name ?? halfPhone(phone) ?? email ?? "Sans nom",
      phone: halfPhone(phone),
      email: phone ? null : email,
      shopSuspended: !!shop?.suspendedAt,
      identity: facts.identity.get(u.id) ?? null,
      balance: facts.balance.get(u.id) ?? 0,
      ...facts.counts(u.id),
    })),
  });
});

function matching(q: string, inAccounts: string[] | null): Prisma.UserWhereInput {
  const digits = q.replace(/\D/g, "").replace(/^00/, "");
  // With SHARDS on, e-mail, phone and verified name are in the base of each
  // account: searched there first (src/accounts.ts), found by id here.
  if (inAccounts) {
    return {
      OR: [
        { firstName: { contains: q } },
        { id: { in: inAccounts } },
        { shop: { name: { contains: q } } },
        { accounts: { some: { OR: [{ handle: { contains: q } }, { verificationCode: q.toUpperCase() }] } } },
        { campaigns: { some: { code: q.replace(/^#/, "").toUpperCase() } } },
      ],
    };
  }
  return {
    OR: [
      { firstName: { contains: q } },
      { email: { contains: q } },
      { shop: { name: { contains: q } } },
      { accounts: { some: { OR: [{ handle: { contains: q } }, { verificationCode: q.toUpperCase() }] } } },
      { identityChecks: { some: { status: "APPROVED", fullName: { contains: q } } } },
      { campaigns: { some: { code: q.replace(/^#/, "").toUpperCase() } } },
      ...(digits.length >= 4 ? [{ phone: { contains: digits } }] : []),
    ],
  };
}

/** The records a code or a reference names. */
async function byCode(db: Db, q: string, scope: string[] | null) {
  const code = q.replace(/^#/, "").toUpperCase();
  if (!/^[A-Z]{1,4}-?[A-Z0-9-]{3,}$/.test(code)) return [];
  const inScope = scope ? { country: { in: scope } } : {};
  const [campaign, account] = await Promise.all([
    db.campaign.findFirst({
      where: { code, advertiser: inScope },
      select: { title: true, code: true, status: true, advertiserId: true },
    }),
    db.socialAccount.findFirst({
      where: { verificationCode: code, user: inScope },
      select: { handle: true, network: true, verificationCode: true, status: true },
    }),
  ]);
  return [
    ...(campaign
      ? [{ kind: "CAMPAIGN" as const, title: campaign.title, code: campaign.code, status: campaign.status, userId: campaign.advertiserId }]
      : []),
    ...(account
      ? [{ kind: "ACCOUNT" as const, title: account.handle, code: account.verificationCode, status: account.status, network: account.network }]
      : []),
  ];
}

/** What the list says about each person, in one round of queries. */
async function factsFor(env: Env, ids: string[]) {
  const db = prismaFor(env);
  const mine = { userId: { in: ids } };
  const [names, checks, money, accounts, posts, withdrawals, campaigns, disputes] = await Promise.all([
    verifiedNames(env, ids),
    // In the base of each account (src/shards.ts).
    checkStatuses(env, ids, ["APPROVED", "IN_REVIEW", "DECLINED"]),
    db.transaction.groupBy({
      by: ["userId"],
      where: { ...mine, OR: [{ status: "COMPLETED" }, { status: "PENDING", amount: { lt: 0 } }] },
      _sum: { amount: true },
    }),
    db.socialAccount.groupBy({ by: ["userId", "status"], where: { ...mine, status: { in: ["PENDING", "SUSPENDED"] } }, _count: true }),
    db.taskAssignment.groupBy({
      by: ["creatorId", "reviewStatus"],
      where: { creatorId: { in: ids }, status: "SUBMITTED", reviewStatus: { in: ["TO_REVIEW", "NEEDS_FIX"] } },
      _count: true,
    }),
    db.payment.groupBy({ by: ["userId"], where: { ...mine, kind: "PAYOUT", status: "REQUESTED" }, _count: true }),
    db.campaign.groupBy({
      by: ["advertiserId", "status"],
      where: { advertiserId: { in: ids }, status: { in: ["PENDING_PAYMENT", "PENDING_REVIEW", "ACTIVE"] } },
      _count: true,
    }),
    db.dispute.findMany({
      where: { status: "OPEN", assignment: { creatorId: { in: ids } } },
      select: { assignment: { select: { creatorId: true } } },
    }),
  ]);
  const identity = new Map<string, IdentityCheckStatus>();
  // The last one counts, but an approval is never lost.
  for (const ch of checks) if (identity.get(ch.userId) !== "APPROVED") identity.set(ch.userId, ch.status);
  const n = <T extends { _count: number }>(list: T[], test: (r: T) => boolean) => list.find(test)?._count ?? 0;
  return {
    names,
    identity,
    balance: new Map(money.map((m) => [m.userId, m._sum.amount ?? 0])),
    counts: (id: string) => ({
      accountsToReview: n(accounts, (r) => r.userId === id && r.status === "PENDING"),
      accountsSuspended: n(accounts, (r) => r.userId === id && r.status === "SUSPENDED"),
      postsToReview: n(posts, (r) => r.creatorId === id && r.reviewStatus === "TO_REVIEW"),
      postsToFix: n(posts, (r) => r.creatorId === id && r.reviewStatus === "NEEDS_FIX"),
      withdrawals: n(withdrawals, (r) => r.userId === id),
      campaignsToPay: n(campaigns, (r) => r.advertiserId === id && r.status === "PENDING_PAYMENT"),
      campaignsToReview: n(campaigns, (r) => r.advertiserId === id && r.status === "PENDING_REVIEW"),
      campaignsActive: n(campaigns, (r) => r.advertiserId === id && r.status === "ACTIVE"),
      disputes: disputes.filter((d) => d.assignment.creatorId === id).length,
    }),
  };
}

async function person(db: Db, actor: StaffActor, id: string) {
  const user = await db.user.findUnique({ where: { id }, select: { id: true, country: true, deletedAt: true } });
  if (!user || user.deletedAt) fail(404, "Not Found");
  assertCountry(actor, user.country);
  return user;
}

/** The notes of a file, newest first, with who wrote them. */
export async function notesOf(env: Env, userId: string) {
  const notes = await accountDb(env, userId).staffNote.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 50 });
  const names = await peopleNames(env, notes.map((n) => n.authorId));
  return notes.map((n) => ({ id: n.id, body: n.body, at: n.createdAt, by: n.authorId ? (names.get(n.authorId) ?? null) : null }));
}

const TEXT = { rules: [isString, length(3, 1000), matches(/\S{2,}/)] };

/** A note for colleagues. The person does not see it in the app, only in a copy of their data. */
people.post("/:id/notes", requireStaff(), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ text: string }>(c, { text: TEXT });
  const db = prismaFor(c.env);
  await person(db, c.var.staff, id);
  const now = new Date();
  // The note is in the base of the account, the journal row in the common one.
  await accountThenCommon(
    c.env,
    id,
    (d1) => [insertStatement(d1, "StaffNote", { id: randomUUID(), userId: id, authorId: c.var.staff.userId, body: dto.text.trim(), createdAt: now })],
    // The text stays in the note, which goes with the account.
    [auditStatement(c.env, { actor: c.var.staff, action: "user.note", entity: "User", entityId: id }, {}, now)],
  );
  return c.json(await notesOf(c.env, id), 201);
});

/** A message in the person's notifications, signed by the team. */
people.post("/:id/message", requireStaff(), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ text: string }>(c, { text: TEXT });
  await person(prismaFor(c.env), c.var.staff, id);
  await notify(c.env, id, { type: "TEAM_MESSAGE", title: "Message de l’équipe Viewzo", body: dto.text.trim(), link: "/aide" });
  await auditStatement(c.env, { actor: c.var.staff, action: "user.message", entity: "User", entityId: id }).run();
  return c.json({ sent: true });
});

/**
 * Suspends a creator: every network account at once, so no new task reaches
 * them. What they earned stays theirs. Lifting it sends the accounts back to
 * verification.
 */
people.post("/:id/suspend", requireStaff(MODERATION), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ reason: string }>(c, { reason: { rules: [isString, length(3, 500), matches(/\S{2,}/)] } });
  return c.json(await switchAccounts(c.env, c.var.staff, id, true, dto.reason.trim()));
});

people.post("/:id/restore", requireStaff(MODERATION), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ reason: string }>(c, { reason: { rules: [isString, length(3, 500), matches(/\S{2,}/)] } });
  return c.json(await switchAccounts(c.env, c.var.staff, id, false, dto.reason.trim()));
});

async function switchAccounts(env: Env, actor: StaffActor, id: string, suspend: boolean, reason: string) {
  const db = prismaFor(env);
  await person(db, actor, id);
  assertNotSelf(actor, id);
  const accounts = await db.socialAccount.findMany({
    where: { userId: id, status: suspend ? { not: "SUSPENDED" } : "SUSPENDED" },
  });
  if (!accounts.length) fail(409, suspend ? "Aucun compte réseau à suspendre" : "Aucun compte réseau suspendu");
  const status = suspend ? "SUSPENDED" : "PENDING";
  const now = dbDate(new Date());
  await env.DB.batch([
    ...accounts.flatMap((a) => [
      env.DB.prepare(
        `UPDATE "SocialAccount" SET "status" = ?, "statusReason" = ?, "submittedAt" = CASE WHEN ? = 'PENDING' THEN ? ELSE "submittedAt" END, "updatedAt" = ? WHERE "id" = ?`,
      ).bind(status, suspend ? reason : null, status, now, now, a.id),
      accountReviewStatement(
        env,
        { accountId: a.id, userId: id, network: a.network, reviewerId: actor.userId, status, reason },
        now,
      ),
    ]),
    auditStatement(env, {
      actor,
      action: suspend ? "user.suspend" : "user.restore",
      entity: "User",
      entityId: id,
      before: { accounts: accounts.map((a) => ({ network: a.network, status: a.status })) },
      after: { status },
      reason,
    }),
  ]);
  await notify(env, id, {
    type: "ACCOUNT_REVIEWED",
    title: suspend ? "Tes comptes réseaux sont suspendus" : "Ta suspension est levée",
    body: suspend ? `${reason} Tes gains restent à toi.` : "Tes comptes réseaux repassent en vérification, en général sous 48 h.",
    link: "/comptes",
  });
  return { accounts: accounts.length, status };
}
