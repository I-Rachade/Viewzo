// Comptes marque, phase 8: the routes of measure, pay, health and guarantee.
// Every route answers 404 (MODULE_OFF) while COMPTES_MARQUE is off.

import { Hono } from "hono";
import { requireAuth, type AuthVars } from "./auth";
import { brandVerificationCode, loginEmailFor, requireBrandPermission } from "./brand-accounts";
import { checkBrandPost, decideGuarantee, markBlocked, resumeAccount, verifyPost } from "./brand-measure";
import { brandReport, mondaySummary, nextMondayEight, reportCsv, type ReportPost } from "./brand-report";
import { timeZoneOf } from "./brand-settings";
import { label } from "./brand-states";
import { prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import { requireModule } from "./modules";
import { notify } from "./notifications";
import { assertCountry, assertNotSelf, type StaffActor, type StaffVars } from "./staff";
import { body, isBoolean, isInt, isString, max, maxLength, min, minLength, uuidParam } from "./validate";
import { earningsBySource, type EarningSource } from "./wallet-sources";

const DAY = 24 * 3600 * 1000;

/** Public criteria, as the brand reads them. */
export const GUARANTEE_REASONS: Record<string, string> = {
  LOW_VIEWS: "3 publications de suite sous 100 vues, sans faute du créateur",
  BLOCKED: "Compte bloqué par le réseau",
  OPERATOR_LEFT: "Le créateur a quitté le compte",
};
const reasonRule = { rules: [isString, minLength(3), maxLength(500)] };

// ---- Back-office -------------------------------------------------------------

export const staffBrandMeasure = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffBrandMeasure.use("*", requireAuth, requireModule("COMPTES_MARQUE"));

/** What needs the team: posts to verify (red and orange first), paused accounts, open guarantees. */
staffBrandMeasure.get("/watch", requireBrandPermission("read"), async (c) => {
  const db = prismaFor(c.env);
  const countries = c.var.staff.countries;
  const inCountries = countries.length ? { country: { in: countries } } : {};
  const [posts, paused, guarantees] = await Promise.all([
    db.brandPost.findMany({
      where: { status: "PUBLISHED", account: inCountries },
      include: { account: { select: { handle: true, network: true, city: true, country: true } } },
      orderBy: { publishedAt: "asc" },
      take: 200,
    }),
    db.brandAccount.findMany({ where: { status: { in: ["PAUSED", "FRAGILE"] }, ...inCountries }, orderBy: { pausedAt: "asc" }, take: 200 }),
    db.guarantee.findMany({ where: { status: "REQUESTED", account: inCountries }, include: { account: { select: { handle: true, network: true, city: true, orderId: true } } }, orderBy: { createdAt: "asc" } }),
  ]);
  const rank = { RED: 0, ORANGE: 1, GREEN: 2 } as Record<string, number>;
  return c.json({
    posts: posts
      .map((p) => ({
        id: p.id,
        account: p.account,
        url: p.url,
        publishedAt: p.publishedAt,
        lateMinutes: p.lateMinutes,
        checkResult: p.checkResult,
        check: safeJson(p.checkReasons),
        views: p.views,
      }))
      .sort((a, b) => (rank[a.checkResult ?? "ORANGE"] ?? 1) - (rank[b.checkResult ?? "ORANGE"] ?? 1)),
    paused: paused.map((a) => ({ id: a.id, handle: a.handle, network: a.network, city: a.city, status: a.status, statusLabel: label("BrandAccount", a.status), pausedAt: a.pausedAt, pauseReason: a.pauseReason, health: a.health })),
    guarantees: guarantees.map((g) => ({ id: g.id, account: g.account, reason: g.reason, reasonLabel: GUARANTEE_REASONS[g.reason], postIds: safeJson(g.postIds) ?? [], createdAt: g.createdAt })),
  });
});

/**
 * Keeps a member to their countries, and out of decisions on their own post
 * or their own order. Returns the row's id.
 */
async function guardRow(c: { env: Env; var: { staff: StaffActor } }, kind: "post" | "account" | "guarantee", rawId: string) {
  const id = uuidParam(rawId);
  const db = prismaFor(c.env);
  const account = { select: { country: true, order: { select: { advertiserId: true } } } } as const;
  const row =
    kind === "post"
      ? await db.brandPost.findUnique({ where: { id }, select: { creatorId: true, account } }).then((r) => r && { country: r.account.country, owners: [r.creatorId, r.account.order.advertiserId] })
      : kind === "account"
        ? await db.brandAccount.findUnique({ where: { id }, select: { country: true, creatorId: true, order: { select: { advertiserId: true } } } }).then((r) => r && { country: r.country, owners: [r.creatorId, r.order.advertiserId] })
        : await db.guarantee.findUnique({ where: { id }, select: { account: { select: { country: true, creatorId: true, order: { select: { advertiserId: true } } } } } }).then((r) => r && { country: r.account.country, owners: [r.account.creatorId, r.account.order.advertiserId] });
  if (!row) fail(404, "Not Found");
  assertCountry(c.var.staff, row.country);
  for (const owner of row.owners) if (owner) assertNotSelf(c.var.staff, owner);
  return id;
}

staffBrandMeasure.post("/posts/:id/check", requireBrandPermission("verifyPost"), async (c) => {
  const result = await checkBrandPost(c.env, await guardRow(c, "post", c.req.param("id")));
  if (!result) fail(404, "Publication introuvable ou pas encore envoyée");
  return c.json(result);
});

staffBrandMeasure.post("/posts/:id/verify", requireBrandPermission("verifyPost"), async (c) => {
  const dto = await body<{ approve: boolean; views?: number; reason: string }>(c, {
    approve: { rules: [isBoolean] },
    views: { optional: true, rules: [isInt, min(0), max(1_000_000_000)] },
    reason: reasonRule,
  });
  const postId = await guardRow(c, "post", c.req.param("id"));
  // The team confirms the views itself: the AI's reading of the capture never pays on its own.
  if (dto.approve && dto.views === undefined) fail(400, "Indique les vues que tu as comptées");
  const r = await verifyPost(c.env, { postId, actor: c.var.staff, approve: dto.approve, views: dto.views, reason: dto.reason });
  if (!r.ok) fail(409, r.error);
  return c.json(r);
});

staffBrandMeasure.post("/accounts/:id/resume", requireBrandPermission("pause"), async (c) => {
  const dto = await body<{ reason: string }>(c, { reason: reasonRule });
  if (!(await resumeAccount(c.env, await guardRow(c, "account", c.req.param("id")), c.var.staff, dto.reason))) {
    fail(409, "Ce compte n’est pas en pause, ou une garantie attend une décision");
  }
  return c.json({ resumed: true });
});

staffBrandMeasure.post("/accounts/:id/network-block", requireBrandPermission("pause"), async (c) => {
  const dto = await body<{ blocked: boolean }>(c, { blocked: { rules: [isBoolean] } });
  const id = await guardRow(c, "account", c.req.param("id"));
  await markBlocked(c.env, id, dto.blocked);
  return c.json({ blocked: dto.blocked });
});

staffBrandMeasure.post("/guarantees/:id/decide", requireBrandPermission("decideGuarantee"), async (c) => {
  const dto = await body<{ accept: boolean; reason: string }>(c, { accept: { rules: [isBoolean] }, reason: reasonRule });
  const db = prismaFor(c.env);
  const r = await decideGuarantee(
    c.env,
    { guaranteeId: await guardRow(c, "guarantee", c.req.param("id")), accept: dto.accept, reason: dto.reason, actor: c.var.staff },
    {
      newAccount: async (a) => {
        const order = await db.brandAccountOrder.findUniqueOrThrow({ where: { id: a.orderId }, select: { brandName: true } });
        return { loginEmail: loginEmailFor(c.env, order.brandName, a.city), verificationCode: await brandVerificationCode(db) };
      },
    },
  );
  if (!r.ok) fail(409, r.error);
  return c.json(r);
});

// ---- Brand: report, health, guarantees (step 79) ------------------------------

export const brandReports = new Hono<{ Bindings: Env; Variables: AuthVars }>();
brandReports.use("*", requireAuth, requireModule("COMPTES_MARQUE"));

async function ownOrder(db: Db, id: string, userId: string) {
  const order = await db.brandAccountOrder.findUnique({ where: { id } });
  if (!order || order.advertiserId !== userId) fail(404, "Not Found");
  return order;
}

function period(c: { req: { query: (k: string) => string | undefined } }, now = new Date()) {
  const parse = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : null);
  const to = parse(c.req.query("to")) ? new Date(parse(c.req.query("to"))!.getTime() + DAY) : now;
  const from = parse(c.req.query("from")) ?? new Date(to.getTime() - 30 * DAY);
  if (from >= to || to.getTime() - from.getTime() > 400 * DAY) fail(400, "Période invalide");
  return { from, to };
}

async function reportPosts(db: Db, orderId: string): Promise<ReportPost[]> {
  const posts = await db.brandPost.findMany({
    where: { account: { orderId }, publishedAt: { not: null }, status: { in: ["PUBLISHED", "VERIFIED", "FROZEN", "PAID"] } },
    include: { account: { select: { handle: true, network: true, city: true } } },
  });
  return posts.map((p) => ({
    accountHandle: p.account.handle ?? "",
    network: p.account.network,
    city: p.account.city ?? "",
    publishedAt: p.publishedAt!,
    // Only views the team has verified count for the brand.
    views: p.status === "PUBLISHED" ? 0 : p.views,
    messages: 0,
    cost: p.cost,
  }));
}

brandReports.get("/:orderId", async (c) => {
  const db = prismaFor(c.env);
  const order = await ownOrder(db, uuidParam(c.req.param("orderId")), c.var.userId);
  const { from, to } = period(c);
  const [posts, accounts, guarantees] = await Promise.all([
    reportPosts(db, order.id),
    db.brandAccount.findMany({
      where: { orderId: order.id },
      include: { healthReadings: { orderBy: { computedAt: "desc" }, take: 14 } },
      orderBy: { createdAt: "asc" },
    }),
    db.guarantee.findMany({ where: { account: { orderId: order.id } }, include: { account: { select: { handle: true } } }, orderBy: { createdAt: "desc" } }),
  ]);
  return c.json({
    order: { id: order.id, brandName: order.brandName, plan: order.plan, budget: order.budget, spent: order.spent, refunded: order.refunded },
    report: brandReport(posts, from, to),
    accounts: accounts.map((a) => ({
      id: a.id,
      handle: a.handle,
      network: a.network,
      city: a.city,
      status: a.status,
      statusLabel: label("BrandAccount", a.status),
      pauseReason: a.pauseReason,
      health: a.health,
      healthHistory: a.healthReadings.map((h) => ({ score: h.score, medianViews: h.medianViews, latePosts: h.latePosts, alerts: h.alerts, blocked: h.blocked, at: h.computedAt })).reverse(),
    })),
    // Public criteria, and every decision with its reason.
    guarantees: guarantees.map((g) => ({ id: g.id, handle: g.account.handle, reason: g.reason, reasonLabel: GUARANTEE_REASONS[g.reason], status: g.status, statusLabel: label("Guarantee", g.status), decisionReason: g.decisionReason, decidedAt: g.decidedAt, refunded: g.refunded, createdAt: g.createdAt })),
  });
});

brandReports.get("/:orderId/csv", async (c) => {
  const db = prismaFor(c.env);
  const order = await ownOrder(db, uuidParam(c.req.param("orderId")), c.var.userId);
  const { from, to } = period(c);
  const posts = (await reportPosts(db, order.id)).filter((p) => p.publishedAt >= from && p.publishedAt < to);
  return c.body(reportCsv(posts), 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="viewzo-comptes-marque-${from.toISOString().slice(0, 10)}.csv"`,
  });
});

/** Monday 8 h, the brand's week in one message (in-app and e-mail; WhatsApp once Viewzo has a sender). */
export async function sendMondayReports(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const orders = await db.brandAccountOrder.findMany({ where: { status: "ACTIVE" } });
  let sent = 0;
  for (const o of orders) {
    const due = nextMondayEight(timeZoneOf(o.country), new Date(now.getTime() - 7 * DAY));
    if (due > now || (o.reportSentAt && o.reportSentAt >= due)) continue;
    const claimed = await db.brandAccountOrder.updateMany({
      where: { id: o.id, OR: [{ reportSentAt: null }, { reportSentAt: { lt: due } }] },
      data: { reportSentAt: now },
    });
    if (!claimed.count) continue;
    const report = brandReport(await reportPosts(db, o.id), new Date(due.getTime() - 7 * DAY), due);
    const red = await db.brandAccount.findMany({ where: { orderId: o.id, health: { lt: 40 }, status: { in: ["ACTIVE", "PAUSED", "FRAGILE"] } }, select: { handle: true } });
    await notify(env, o.advertiserId, {
      type: "BRAND_UPDATE",
      title: `Rapport de la semaine · ${o.brandName}`,
      body: mondaySummary(o.brandName, report, red.map((a) => `@${a.handle ?? ""}`)),
      link: `/comptes-marque/${o.id}/rapport`,
    });
    sent++;
  }
  return sent;
}

// ---- Creator: live estimates (step 74) ------------------------------------------

export const brandEarnings = new Hono<{ Bindings: Env; Variables: AuthVars }>();
brandEarnings.use("*", requireAuth, requireModule("COMPTES_MARQUE"));

brandEarnings.get("/", async (c) => {
  const db = prismaFor(c.env);
  const posts = await db.brandPost.findMany({
    where: { creatorId: c.var.userId, publishedAt: { not: null }, status: { in: ["PUBLISHED", "VERIFIED", "FROZEN", "PAID", "REJECTED"] } },
    include: { account: { select: { handle: true, network: true, city: true } } },
    orderBy: { publishedAt: "desc" },
    take: 200,
  });
  const credited = await db.transaction.aggregate({
    where: { userId: c.var.userId, type: "EARNING", status: "COMPLETED", payKey: { startsWith: "brand:" } },
    _sum: { amount: true },
  });
  const running = posts.filter((p) => p.status === "PUBLISHED" || p.status === "VERIFIED");
  return c.json({
    credited: credited._sum.amount ?? 0,
    // Base already credited for verified posts, estimate of the rest.
    estimated: running.reduce((t, p) => t + Math.max(0, (p.estimatedEarning ?? 0) - p.earned), 0),
    refreshedAt: running.reduce<Date | null>((d, p) => (p.estimatedAt && (!d || p.estimatedAt > d) ? p.estimatedAt : d), null),
    posts: posts.map((p) => ({
      id: p.id,
      account: p.account,
      status: p.status,
      statusLabel: label("BrandPost", p.status),
      statusReason: p.statusReason,
      publishedAt: p.publishedAt,
      late: (p.lateMinutes ?? 0) > 0,
      views: p.views,
      estimated: p.estimatedEarning,
      estimatedAt: p.estimatedAt,
      earned: p.earned,
      countsUntil: p.countsUntil,
      checkResult: p.checkResult,
    })),
  });
});

// ---- Wallet (steps 73 and 80): live only once the module is on ----------------

export const walletSources = new Hono<{ Bindings: Env; Variables: AuthVars }>();
walletSources.use("*", requireAuth, requireModule("COMPTES_MARQUE"));
walletSources.get("/", async (c) => {
  const rows = await prismaFor(c.env).transaction.findMany({
    where: { userId: c.var.userId, type: "EARNING", status: "COMPLETED" },
    select: { type: true, status: true, amount: true, campaignId: true, liveId: true, liveSessionId: true, brandPostId: true },
  });
  const shown: EarningSource[] = ["CAMPAIGN", "LIVE", "BRAND_ACCOUNT"];
  return c.json(earningsBySource(rows, shown));
});

function safeJson(text: string | null) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}
