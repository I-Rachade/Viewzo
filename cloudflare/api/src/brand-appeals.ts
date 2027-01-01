import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { requireAuth, type AuthVars } from "./auth";
import { requireBrandPermission } from "./brand-accounts";
import { afterWarmupChange } from "./brand-missions";
import { moveStatements } from "./brand-states";
import { dbDate, prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import { requireModule } from "./modules";
import { notify } from "./notifications";
import { clientIp } from "./ratelimit";
import { assertCountry, assertNotSelf, type StaffVars } from "./staff";
import { body, isBoolean, isEnum, isString, maxLength, minLength, uuidParam } from "./validate";

// Contract, article 11: each decision of the team is explained, and the
// creator may contest it within 7 days; a second member of the team settles
// it. Contested here: a refused post and a refused warm-up day. Reversed, the
// post goes back to verification (the second member verifies it and the
// normal pay follows) and the warm-up day counts as validated.

export const APPEAL_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;
const ENTITIES = ["BrandPost", "WarmupSession"] as const;
type Entity = (typeof ENTITIES)[number];

interface Decision {
  creatorId: string;
  country: string;
  advertiserId: string;
  /** Who refused, null when the system did (a timer left open, a session too short). */
  decidedBy: string | null;
  decidedAt: Date;
  reason: string | null;
  label: string;
}

/** The refusal a creator may contest, or null when there is none. */
async function decisionOf(db: Db, entity: Entity, id: string): Promise<Decision | null> {
  const journal = await db.auditLog.findFirst({
    where: { entity, entityId: id, action: { in: entity === "BrandPost" ? ["brandpost.rejected"] : ["warmupsession.rejected", "warmupsession.too_short", "warmupsession.left_open"] } },
    orderBy: { createdAt: "desc" },
    select: { actorId: true, createdAt: true, reason: true },
  });
  if (entity === "BrandPost") {
    const p = await db.brandPost.findUnique({
      where: { id },
      select: { status: true, creatorId: true, statusReason: true, account: { select: { handle: true, country: true, order: { select: { advertiserId: true } } } } },
    });
    if (!p || p.status !== "REJECTED" || !p.creatorId) return null;
    return {
      creatorId: p.creatorId,
      country: p.account.country,
      advertiserId: p.account.order.advertiserId,
      decidedBy: journal?.actorId ?? null,
      decidedAt: journal?.createdAt ?? new Date(0),
      reason: journal?.reason ?? p.statusReason,
      label: `Publication refusée sur @${p.account.handle ?? ""}`,
    };
  }
  const w = await db.warmupSession.findUnique({
    where: { id },
    select: { status: true, creatorId: true, reason: true, decidedAt: true, reviewerId: true, day: true, account: { select: { handle: true, country: true, order: { select: { advertiserId: true } } } } },
  });
  if (!w || w.status !== "REJECTED") return null;
  return {
    creatorId: w.creatorId,
    country: w.account.country,
    advertiserId: w.account.order.advertiserId,
    decidedBy: w.reviewerId ?? journal?.actorId ?? null,
    decidedAt: w.decidedAt ?? journal?.createdAt ?? new Date(0),
    reason: w.reason,
    label: `Jour ${w.day} d’échauffement refusé sur @${w.account.handle ?? ""}`,
  };
}

/** The country of the account a contested post or day belongs to. */
async function countryOf(db: Db, entity: Entity, id: string) {
  const row =
    entity === "BrandPost"
      ? await db.brandPost.findUnique({ where: { id }, select: { account: { select: { country: true } } } })
      : await db.warmupSession.findUnique({ where: { id }, select: { account: { select: { country: true } } } });
  return row?.account.country ?? null;
}

const view = (a: { id: string; entity: string; entityId: string; reason: string; status: string; decisionReason: string | null; decidedAt: Date; createdAt: Date; closedAt: Date | null }, label?: string) => ({
  id: a.id,
  entity: a.entity,
  entityId: a.entityId,
  label: label ?? null,
  reason: a.reason,
  status: a.status,
  decisionReason: a.decisionReason,
  contestedDecisionAt: a.decidedAt,
  createdAt: a.createdAt,
  closedAt: a.closedAt,
});

// ---- Creator --------------------------------------------------------------------

export const creatorAppeals = new Hono<{ Bindings: Env; Variables: AuthVars }>();
creatorAppeals.use("*", requireAuth, requireModule("COMPTES_MARQUE"));

/** Refusals the creator may still contest, and the appeals already sent. */
creatorAppeals.get("/", async (c) => {
  const db = prismaFor(c.env);
  const since = new Date(Date.now() - APPEAL_DAYS * DAY);
  const [posts, days, appeals] = await Promise.all([
    db.brandPost.findMany({
      where: { creatorId: c.var.userId, status: "REJECTED", updatedAt: { gte: since } },
      select: { id: true, statusReason: true, updatedAt: true, account: { select: { handle: true } } },
      take: 50,
    }),
    db.warmupSession.findMany({
      where: { creatorId: c.var.userId, status: "REJECTED", decidedAt: { gte: since } },
      select: { id: true, day: true, reason: true, decidedAt: true, account: { select: { handle: true } } },
      take: 50,
    }),
    db.brandAppeal.findMany({ where: { creatorId: c.var.userId }, orderBy: { createdAt: "desc" }, take: 100 }),
  ]);
  const sent = new Set(appeals.map((a) => `${a.entity}:${a.entityId}`));
  const until = (d: Date) => new Date(d.getTime() + APPEAL_DAYS * DAY);
  return c.json({
    days: APPEAL_DAYS,
    contestable: [
      ...posts.filter((p) => !sent.has(`BrandPost:${p.id}`)).map((p) => ({ entity: "BrandPost", entityId: p.id, label: `Publication refusée sur @${p.account.handle ?? ""}`, reason: p.statusReason, until: until(p.updatedAt) })),
      ...days.filter((d) => !sent.has(`WarmupSession:${d.id}`)).map((d) => ({ entity: "WarmupSession", entityId: d.id, label: `Jour ${d.day} d’échauffement refusé sur @${d.account.handle ?? ""}`, reason: d.reason, until: until(d.decidedAt ?? new Date(0)) })),
    ],
    appeals: appeals.map((a) => view(a)),
  });
});

creatorAppeals.post("/", async (c) => {
  const dto = await body<{ entity: Entity; entityId: string; reason: string }>(c, {
    entity: { rules: [isEnum(ENTITIES)] },
    entityId: { rules: [isString, maxLength(40)] },
    reason: { rules: [isString, minLength(10), maxLength(1000)] },
  });
  const entityId = uuidParam(dto.entityId);
  const db = prismaFor(c.env);
  const d = await decisionOf(db, dto.entity, entityId);
  if (!d || d.creatorId !== c.var.userId) fail(404, "Aucune décision à contester ici");
  const now = new Date();
  if (now.getTime() - d.decidedAt.getTime() > APPEAL_DAYS * DAY) {
    fail(409, `Le délai de ${APPEAL_DAYS} jours pour contester est passé`, { code: "APPEAL_LATE" });
  }
  const at = dbDate(now);
  const id = randomUUID();
  const [added] = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO "BrandAppeal" ("id","creatorId","entity","entityId","decidedBy","decidedAt","reason","status","createdAt")
       SELECT ?,?,?,?,?,?,?,'OPEN',? WHERE NOT EXISTS (SELECT 1 FROM "BrandAppeal" WHERE "entity" = ? AND "entityId" = ?)`,
    ).bind(id, c.var.userId, dto.entity, entityId, d.decidedBy, dbDate(d.decidedAt), dto.reason.trim(), at, dto.entity, entityId),
    c.env.DB.prepare(
      `INSERT INTO "AuditLog" ("id","actorId","actorRole","action","entity","entityId","before","after","reason","ip","createdAt")
       SELECT ?,?,NULL,'brandappeal.open','BrandAppeal',?,NULL,?,?,?,? WHERE changes() = 1`,
    ).bind(randomUUID(), c.var.userId, id, JSON.stringify({ entity: dto.entity, entityId }), dto.reason.trim(), clientIp(c.req.raw) ?? null, at),
  ]);
  if (added.meta.changes !== 1) fail(409, "Cette décision est déjà contestée");
  return c.json(view({ id, entity: dto.entity, entityId, reason: dto.reason.trim(), status: "OPEN", decisionReason: null, decidedAt: d.decidedAt, createdAt: now, closedAt: null }, d.label), 201);
});

// ---- Team -----------------------------------------------------------------------

export const staffAppeals = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffAppeals.use("*", requireAuth, requireModule("COMPTES_MARQUE"));

staffAppeals.get("/", requireBrandPermission("read"), async (c) => {
  const db = prismaFor(c.env);
  const status = (c.req.query("status") ?? "OPEN") as "OPEN" | "UPHELD" | "OVERTURNED";
  if (!["OPEN", "UPHELD", "OVERTURNED"].includes(status)) fail(400, "État inconnu");
  const rows = await db.brandAppeal.findMany({ where: { status }, orderBy: { createdAt: "asc" }, take: 100 });
  const out = [];
  for (const a of rows) {
    const d = status === "OPEN" ? await decisionOf(db, a.entity as Entity, a.entityId) : null;
    const country = d?.country ?? (await countryOf(db, a.entity as Entity, a.entityId));
    if (c.var.staff.countries.length && (!country || !c.var.staff.countries.includes(country))) continue;
    out.push({
      ...view(a, d?.label),
      contestedReason: d?.reason ?? null,
      // Who refused cannot settle it: the page says so before the click.
      mine: a.decidedBy === c.var.staff.userId,
    });
  }
  return c.json(out);
});

/**
 * A second member settles: upheld, the refusal stands; overturned, the post
 * goes back to verification or the warm-up day counts.
 */
staffAppeals.post("/:id/decide", requireBrandPermission("verifyPost"), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ overturn: boolean; reason: string }>(c, {
    overturn: { rules: [isBoolean] },
    reason: { rules: [isString, minLength(3), maxLength(500)] },
  });
  const db = prismaFor(c.env);
  const appeal = await db.brandAppeal.findUnique({ where: { id } });
  if (!appeal || appeal.status !== "OPEN") fail(404, "Aucune contestation ouverte ici");
  const entity = appeal.entity as Entity;
  const d = await decisionOf(db, entity, appeal.entityId);
  if (!d) fail(409, "La décision contestée a déjà changé");
  assertCountry(c.var.staff, d.country);
  assertNotSelf(c.var.staff, d.creatorId);
  assertNotSelf(c.var.staff, d.advertiserId);
  if (appeal.decidedBy && appeal.decidedBy === c.var.staff.userId) {
    fail(403, "Tu as pris la décision contestée : un autre membre de l’équipe tranche", { code: "SECOND_PERSON" });
  }
  const actor = { ...c.var.staff, ip: clientIp(c.req.raw) };
  const reason = dto.reason.trim();
  const now = new Date();
  const to = dto.overturn ? "OVERTURNED" : "UPHELD";
  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `UPDATE "BrandAppeal" SET "status" = ?, "deciderId" = ?, "decisionReason" = ?, "closedAt" = ? WHERE "id" = ? AND "status" = 'OPEN'`,
    ).bind(to, c.var.staff.userId, reason, dbDate(now), id),
    c.env.DB.prepare(
      `INSERT INTO "AuditLog" ("id","actorId","actorRole","action","entity","entityId","before","after","reason","ip","createdAt")
       SELECT ?,?,?,?,'BrandAppeal',?,?,?,?,?,? WHERE changes() = 1`,
    ).bind(randomUUID(), c.var.staff.userId, c.var.staff.role, `brandappeal.${to.toLowerCase()}`, id, JSON.stringify({ status: "OPEN" }), JSON.stringify({ status: to }), reason, actor.ip ?? null, dbDate(now)),
  ];
  // The post or the day moves only if this decision is the one that closed the appeal.
  const settled = { sql: `EXISTS (SELECT 1 FROM "BrandAppeal" WHERE "id" = ? AND "status" = 'OVERTURNED' AND "deciderId" = ?)`, params: [id, c.var.staff.userId] };
  if (dto.overturn) {
    if (entity === "BrandPost") {
      statements.push(
        ...moveStatements(c.env, { machine: "BrandPost", id: appeal.entityId, from: "REJECTED", to: "PUBLISHED", actor, reason: `Contestation acceptée : ${reason}`, set: { statusReason: null }, guard: settled }, now),
      );
    } else {
      const w = await db.warmupSession.findUniqueOrThrow({ where: { id: appeal.entityId }, select: { accountId: true, day: true } });
      const redone = await db.warmupSession.count({ where: { accountId: w.accountId, day: w.day, status: "VALIDATED" } });
      // The creator already did the day again and it counted: nothing more to give.
      if (!redone) {
        statements.push(
          ...moveStatements(c.env, { machine: "WarmupSession", id: appeal.entityId, from: "REJECTED", to: "VALIDATED", actor, reason: `Contestation acceptée : ${reason}`, set: { reviewerId: c.var.staff.userId, reason, decidedAt: now }, guard: settled }, now),
        );
      }
    }
  }
  const [done] = await c.env.DB.batch(statements);
  if (done.meta.changes !== 1) fail(409, "Quelqu’un a tranché avant toi");
  if (dto.overturn && entity === "WarmupSession") {
    const w = await db.warmupSession.findUniqueOrThrow({ where: { id: appeal.entityId }, select: { accountId: true } });
    await afterWarmupChange(c.env, w.accountId, now);
  }
  await notify(c.env, d.creatorId, {
    type: "BRAND_UPDATE",
    title: dto.overturn ? "Contestation acceptée" : "Contestation refusée",
    body: `${d.label} : ${reason}${dto.overturn && entity === "BrandPost" ? ". La publication repasse en vérification." : ""}`,
    link: "/comptes-marque/gains",
  });
  return c.json({ id, status: to });
});
