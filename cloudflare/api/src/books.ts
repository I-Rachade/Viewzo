import { Hono } from "hono";
import { requireAuth } from "./auth";
import { dbDate } from "./db";
import { MIN_PAID_VIEWS } from "./earnings";
import type { Env } from "./env";
import type { ContentType } from "./generated/prisma/client";
import { ADVERTISER_PRICE_PER_1000, CONTENT_TYPES } from "./pricing";
import { countryScope, FINANCE, requireStaff, type StaffActor, type StaffVars } from "./staff";
import { check, matches } from "./validate";

// Where the money is, and whether the books agree: the ledger ("Transaction")
// against what is written elsewhere (payments, campaigns, posts, lives).

type Bind = (string | number)[];

/** " AND country IN (…)" for members limited to some countries. */
function within(scope: string[] | null, column: string): { sql: string; params: Bind } {
  return scope ? { sql: ` AND ${column} IN (${scope.map(() => "?").join(",")})`, params: scope } : { sql: "", params: [] };
}

/** What one post cost the advertiser, as src/earnings.ts counts it. */
const COST_SQL = `CASE WHEN a."validViews" < ${MIN_PAID_VIEWS} THEN 0 ELSE ROUND(a."validViews" * ${ADVERTISER_PRICE_PER_1000} * CASE t."contentType" ${(
  Object.keys(CONTENT_TYPES) as ContentType[]
)
  .map((k) => `WHEN '${k}' THEN ${CONTENT_TYPES[k].coefficient}`)
  .join(" ")} END / 1000.0) END`;

export interface BookCheck {
  key: "payins" | "payouts" | "campaigns" | "posts" | "lives" | "balances";
  problems: number;
  // A few references to look up: payments, campaign codes, titles.
  examples: string[];
}

const CHECKS: [BookCheck["key"], string][] = [
  // Every payment received is on the account of who paid, once and in full.
  [
    "payins",
    `SELECT p."reference" AS ref FROM "Payment" p LEFT JOIN "Transaction" x ON x."paymentId" = p."id"
     WHERE p."kind" = 'PAYIN' AND CASE WHEN p."status" = 'SUCCEEDED'
       THEN x."id" IS NULL OR x."type" <> 'DEPOSIT' OR x."status" <> 'COMPLETED' OR x."amount" <> p."amount"
       ELSE x."id" IS NOT NULL AND x."status" = 'COMPLETED' END`,
  ],
  // Every withdrawal took its amount once, and gave it back when it failed.
  [
    "payouts",
    `SELECT p."reference" AS ref FROM "Payment" p LEFT JOIN "Transaction" x ON x."paymentId" = p."id"
     WHERE p."kind" = 'PAYOUT' AND (x."id" IS NULL OR x."type" <> 'WITHDRAWAL' OR x."amount" <> -p."amount"
       OR x."status" <> CASE p."status" WHEN 'SUCCEEDED' THEN 'COMPLETED' WHEN 'REQUESTED' THEN 'PENDING' WHEN 'PROCESSING' THEN 'PENDING' ELSE 'CANCELLED' END)`,
  ],
  // What went into escrow is the campaign's budget, and what it paid or gave
  // back never goes past it.
  [
    "campaigns",
    `SELECT c."code" AS ref FROM "Campaign" c
     LEFT JOIN (SELECT "campaignId", SUM(CASE WHEN "type" = 'ESCROW' THEN -"amount" ELSE 0 END) AS put,
       SUM(CASE WHEN "type" = 'REFUND' THEN "amount" ELSE 0 END) AS back,
       SUM(CASE WHEN "type" = 'EARNING' THEN "amount" ELSE 0 END) AS earned
       FROM "Transaction" WHERE "status" = 'COMPLETED' AND "campaignId" IS NOT NULL GROUP BY "campaignId") x ON x."campaignId" = c."id"
     WHERE c."fundedAt" IS NOT NULL AND (COALESCE(x.put, 0) <> c."budget"
       OR COALESCE(x.earned, 0) + COALESCE(x.back, 0) > c."budget"
       OR c."spent" > c."budget"
       OR (c."status" <> 'REJECTED' AND COALESCE(x.earned, 0) > c."spent"))`,
  ],
  // What a post shows as earned is what its creator received.
  [
    "posts",
    `SELECT c."code" AS ref FROM "TaskAssignment" a JOIN "CampaignTask" t ON t."id" = a."taskId" JOIN "Campaign" c ON c."id" = t."campaignId"
     LEFT JOIN (SELECT "assignmentId", SUM("amount") AS paid FROM "Transaction"
       WHERE "type" = 'EARNING' AND "status" = 'COMPLETED' AND "assignmentId" IS NOT NULL GROUP BY "assignmentId") x ON x."assignmentId" = a."id"
     WHERE a."earned" <> COALESCE(x.paid, 0)`,
  ],
  [
    "lives",
    `SELECT l."title" AS ref FROM "LiveSale" l
     LEFT JOIN (SELECT "liveId", SUM(CASE WHEN "type" = 'ESCROW' THEN -"amount" ELSE 0 END) AS put,
       SUM(CASE WHEN "type" = 'REFUND' THEN "amount" ELSE 0 END) AS back,
       SUM(CASE WHEN "type" = 'EARNING' THEN "amount" ELSE 0 END) AS earned
       FROM "Transaction" WHERE "status" = 'COMPLETED' AND "liveId" IS NOT NULL GROUP BY "liveId") x ON x."liveId" = l."id"
     WHERE l."fundedAt" IS NOT NULL AND (COALESCE(x.put, 0) <> l."budget" OR COALESCE(x.back, 0) <> l."refunded"
       OR COALESCE(x.earned, 0) > l."spent" OR l."spent" + l."refunded" > l."budget")`,
  ],
  // Nobody has taken out more than they had.
  [
    "balances",
    `SELECT 'solde négatif' AS ref FROM "Transaction"
     WHERE "status" = 'COMPLETED' OR ("status" = 'PENDING' AND "amount" < 0) GROUP BY "userId" HAVING SUM("amount") < 0`,
  ],
];

export async function checkBooks(env: Pick<Env, "DB">): Promise<BookCheck[]> {
  // One batch reads one state of the database: nothing moves in between.
  const results = await env.DB.batch<{ ref: string; n: number }>(
    CHECKS.map(([, sql]) => env.DB.prepare(`SELECT ref, COUNT(*) OVER () AS n FROM (${sql}) LIMIT 5`)),
  );
  return CHECKS.map(([key], i) => ({
    key,
    problems: results[i].results[0]?.n ?? 0,
    examples: [...new Set(results[i].results.map((r) => r.ref))],
  }));
}

const CHECK_NAMES: Record<BookCheck["key"], string> = {
  payins: "paiements reçus",
  payouts: "retraits",
  campaigns: "séquestre des campagnes",
  posts: "gains des publications",
  lives: "séquestre des lives",
  balances: "soldes",
};

/** Once a night (the first run after 2:00 UTC): the team hears about a gap (src/alerts.ts). */
export async function nightlyBooks(env: Env, now = new Date()) {
  if (now.getUTCHours() !== 2 || now.getUTCMinutes() >= 10) return "not now";
  const wrong = (await checkBooks(env)).filter((k) => k.problems);
  if (wrong.length) {
    throw new Error(
      `Écart dans les comptes : ${wrong.map((k) => `${CHECK_NAMES[k.key]} (${k.problems} : ${k.examples.join(", ")})`).join(" ; ")}. Voir Finances dans le back-office.`,
    );
  }
  return "ok";
}

/** Money held today: escrow, people's wallets, withdrawals waiting. */
export async function moneyHeld(env: Pick<Env, "DB">, actor: StaffActor, now = new Date()) {
  const scope = countryScope(actor);
  const user = within(scope, `u."country"`);
  const at = dbDate(now);
  const [campaigns, lives, wallets, requested] = await env.DB.batch<Record<string, number | null>>([
    env.DB.prepare(
      `SELECT SUM(c."budget" - c."spent" - c."refunded") AS n FROM "Campaign" c JOIN "User" u ON u."id" = c."advertiserId"
       WHERE c."fundedAt" IS NOT NULL AND c."status" IN ('PENDING_REVIEW','ACTIVE','PAUSED')${user.sql}`,
    ).bind(...user.params),
    env.DB.prepare(
      `SELECT SUM(l."budget" - l."spent" - l."refunded") AS n FROM "LiveSale" l JOIN "User" u ON u."id" = l."sellerId"
       WHERE l."fundedAt" IS NOT NULL AND l."status" IN ('PENDING_REVIEW','ACTIVE')${user.sql}`,
    ).bind(...user.params),
    env.DB.prepare(
      `SELECT SUM(CASE WHEN x."status" = 'PENDING' OR (x."availableAt" <= ? AND x."frozen" = 0) THEN x."amount" ELSE 0 END) AS available,
         SUM(CASE WHEN x."status" = 'COMPLETED' AND (x."availableAt" > ? OR x."frozen" = 1) THEN x."amount" ELSE 0 END) AS held
       FROM "Transaction" x JOIN "User" u ON u."id" = x."userId"
       WHERE (x."status" = 'COMPLETED' OR (x."status" = 'PENDING' AND x."amount" < 0))${user.sql}`,
    ).bind(at, at, ...user.params),
    env.DB.prepare(
      `SELECT SUM(p."amount") AS n, COUNT(*) AS c FROM "Payment" p JOIN "User" u ON u."id" = p."userId"
       WHERE p."kind" = 'PAYOUT' AND p."status" = 'REQUESTED'${user.sql}`,
    ).bind(...user.params),
  ]);
  const one = (r: D1Result<Record<string, number | null>>, k = "n") => r.results[0]?.[k] ?? 0;
  return {
    escrow: { campaigns: one(campaigns), lives: one(lives) },
    wallets: { available: one(wallets, "available"), held: one(wallets, "held") },
    requested: { amount: one(requested), count: one(requested, "c") },
  };
}

/** One line per month and kind: money in, money out, Viewzo's share. */
async function monthly(env: Pick<Env, "DB">, scope: string[] | null, from: string) {
  const user = within(scope, `u."country"`);
  const [paid, posts, lives, fees] = await env.DB.batch<{ month: string; kind?: string; n: number; c: number }>([
    env.DB.prepare(
      `SELECT substr(COALESCE(p."completedAt", p."updatedAt"), 1, 7) AS month, p."kind" AS kind, SUM(p."amount") AS n, COUNT(*) AS c
       FROM "Payment" p JOIN "User" u ON u."id" = p."userId"
       WHERE p."status" = 'SUCCEEDED' AND COALESCE(p."completedAt", p."updatedAt") >= ?${user.sql} GROUP BY 1, 2`,
    ).bind(from, ...user.params),
    // A post counts in the month of its last validation.
    env.DB.prepare(
      `SELECT substr(a."reviewedAt", 1, 7) AS month, SUM(${COST_SQL} - a."earned") AS n, COUNT(*) AS c
       FROM "TaskAssignment" a JOIN "CampaignTask" t ON t."id" = a."taskId" JOIN "User" u ON u."id" = a."creatorId"
       WHERE a."validViews" > 0 AND a."reviewedAt" >= ?${user.sql} GROUP BY 1`,
    ).bind(from, ...user.params),
    env.DB.prepare(
      `SELECT substr(COALESCE(s."endedAt", s."updatedAt"), 1, 7) AS month, SUM(s."cost" - s."earned") AS n, COUNT(*) AS c
       FROM "LiveSession" s JOIN "LiveSale" l ON l."id" = s."liveId" JOIN "User" u ON u."id" = l."sellerId"
       WHERE s."cost" > 0 AND COALESCE(s."endedAt", s."updatedAt") >= ?${user.sql} GROUP BY 1`,
    ).bind(from, ...user.params),
    env.DB.prepare(
      `SELECT substr(x."createdAt", 1, 7) AS month, -SUM(x."amount") AS n, COUNT(*) AS c
       FROM "Transaction" x JOIN "User" u ON u."id" = x."userId"
       WHERE x."type" = 'COMMISSION' AND x."status" = 'COMPLETED' AND COALESCE(x."payKey", '') NOT LIKE 'brand:vat:%' AND x."createdAt" >= ?${user.sql} GROUP BY 1`,
    ).bind(from, ...user.params),
  ]);
  return { paid: paid.results, share: [...posts.results, ...lives.results, ...fees.results] };
}

/** The last `n` months, oldest first, as "2026-12". */
export function lastMonths(n: number, now = new Date()) {
  return Array.from({ length: n }, (_, i) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (n - 1 - i), 1)).toISOString().slice(0, 7),
  );
}

export const books = new Hono<{ Bindings: Env; Variables: StaffVars }>();
books.use("*", requireAuth, requireStaff(FINANCE));

const MONTHS = 6;

books.get("/", async (c) => {
  const now = new Date();
  const months = lastMonths(MONTHS, now);
  const [held, rows, checks] = await Promise.all([
    moneyHeld(c.env, c.var.staff, now),
    monthly(c.env, countryScope(c.var.staff), months[0]),
    checkBooks(c.env),
  ]);
  return c.json({
    ...held,
    months: months.map((month) => {
      const of = (kind: string) => rows.paid.find((r) => r.month === month && r.kind === kind);
      return {
        month,
        in: of("PAYIN")?.n ?? 0,
        inCount: of("PAYIN")?.c ?? 0,
        out: of("PAYOUT")?.n ?? 0,
        outCount: of("PAYOUT")?.c ?? 0,
        commission: rows.share.filter((r) => r.month === month).reduce((s, r) => s + r.n, 0),
      };
    }),
    checks,
    checkedAt: now,
  });
});

/** Every line of one month for the accountant: payments, withdrawals, Viewzo's share. */
books.get("/export", async (c) => {
  const { month } = check<{ month: string }>(c.req.query(), { month: { rules: [matches(/^20\d\d-(0[1-9]|1[0-2])$/)] } });
  const user = within(countryScope(c.var.staff), `u."country"`);
  const [paid, posts, lives, fees] = await c.env.DB.batch<Record<string, unknown>>([
    c.env.DB.prepare(
      `SELECT COALESCE(p."completedAt", p."updatedAt") AS at, p."kind" AS kind, p."reference" AS reference, p."provider" AS provider,
         COALESCE(p."beneficiaryName", u."firstName") AS name, k."title" AS label, p."amount" AS amount
       FROM "Payment" p JOIN "User" u ON u."id" = p."userId" LEFT JOIN "Campaign" k ON k."id" = p."campaignId"
       WHERE p."status" = 'SUCCEEDED' AND substr(COALESCE(p."completedAt", p."updatedAt"), 1, 7) = ?${user.sql}`,
    ).bind(month, ...user.params),
    c.env.DB.prepare(
      `SELECT MAX(a."reviewedAt") AS at, 'COMMISSION' AS kind, k."code" AS reference, k."title" AS label, SUM(${COST_SQL} - a."earned") AS amount
       FROM "TaskAssignment" a JOIN "CampaignTask" t ON t."id" = a."taskId" JOIN "Campaign" k ON k."id" = t."campaignId"
         JOIN "User" u ON u."id" = a."creatorId"
       WHERE a."validViews" > 0 AND substr(a."reviewedAt", 1, 7) = ?${user.sql} GROUP BY k."id" HAVING amount <> 0`,
    ).bind(month, ...user.params),
    c.env.DB.prepare(
      `SELECT COALESCE(s."endedAt", s."updatedAt") AS at, 'COMMISSION' AS kind, 'LIVE' AS reference, l."title" AS label, s."cost" - s."earned" AS amount
       FROM "LiveSession" s JOIN "LiveSale" l ON l."id" = s."liveId" JOIN "User" u ON u."id" = l."sellerId"
       WHERE s."cost" > s."earned" AND substr(COALESCE(s."endedAt", s."updatedAt"), 1, 7) = ?${user.sql}`,
    ).bind(month, ...user.params),
    c.env.DB.prepare(
      `SELECT x."createdAt" AS at, 'COMMISSION' AS kind, 'LIVE' AS reference, x."note" AS label, -x."amount" AS amount
       FROM "Transaction" x JOIN "User" u ON u."id" = x."userId"
       WHERE x."type" = 'COMMISSION' AND x."status" = 'COMPLETED' AND COALESCE(x."payKey", '') NOT LIKE 'brand:vat:%' AND substr(x."createdAt", 1, 7) = ?${user.sql}`,
    ).bind(month, ...user.params),
  ]);
  return c.json(
    [paid, posts, lives, fees]
      .flatMap((r) => r.results)
      .sort((a, b) => String(a.at).localeCompare(String(b.at))),
  );
});
