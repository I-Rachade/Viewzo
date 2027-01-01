import { randomUUID } from "node:crypto";
import { moveStatements } from "./brand-states";
import { dbDate, prismaFor } from "./db";
import type { Env } from "./env";
import { notify } from "./notifications";

// How a Comptes Marque order ends (contract, articles 10 and 15):
// - it stops on its own at its end date (endsAt);
// - either side may end it earlier with 7 days' notice: endsAt moves then;
// - 15 days after the end, what the escrow still holds goes back to the
//   brand's wallet. Those 15 days let the last posts be verified and paid.
//   A post still counting its 30 days of views is charged at their end: the
//   rest then waits for it, so Viewzo never pays views out of its pocket.
// Posts not yet released are cancelled at the end; released ones may still
// be published. The brand keeps its accounts, the creators' access ends.

const DAY = 24 * 60 * 60 * 1000;
export const END_NOTICE_DAYS = 7;
export const SETTLE_AFTER_DAYS = 15;
const SYSTEM = null;

/**
 * The brand (or the team) gives notice: the order ends in 7 days, or at its
 * own end date when that comes first. Returns the new end, or null when the
 * order was not running or had already been given notice.
 */
export async function giveNotice(env: Env, orderId: string, actor: { userId: string; ip?: string }, now = new Date()) {
  const db = prismaFor(env);
  const order = await db.brandAccountOrder.findUnique({ where: { id: orderId } });
  if (!order || order.status !== "ACTIVE" || order.endRequestedAt) return null;
  const notice = new Date(now.getTime() + END_NOTICE_DAYS * DAY);
  const ends = order.endsAt && order.endsAt < notice ? order.endsAt : notice;
  const at = dbDate(now);
  const [changed] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE "BrandAccountOrder" SET "endRequestedAt" = ?, "endsAt" = ?, "updatedAt" = ? WHERE "id" = ? AND "status" = 'ACTIVE' AND "endRequestedAt" IS NULL`,
    ).bind(at, dbDate(ends), at, orderId),
    env.DB.prepare(
      `INSERT INTO "AuditLog" ("id","actorId","actorRole","action","entity","entityId","before","after","reason","ip","createdAt")
       SELECT ?,?,NULL,'brandaccountorder.notice','BrandAccountOrder',?,?,?,?,?,? WHERE changes() = 1`,
    ).bind(
      randomUUID(),
      actor.userId,
      orderId,
      JSON.stringify({ endsAt: order.endsAt }),
      JSON.stringify({ endsAt: ends, endRequestedAt: now }),
      `Fin demandée, préavis de ${END_NOTICE_DAYS} jours`,
      actor.ip ?? null,
      at,
    ),
  ]);
  return changed.meta.changes === 1 ? ends : null;
}

/** Orders past their end date: completed, queued posts cancelled, accounts handed back. */
export async function completeEndedOrders(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const orders = await db.brandAccountOrder.findMany({
    where: { status: "ACTIVE", endsAt: { lte: now } },
    include: {
      accounts: {
        select: { id: true, status: true, creatorId: true, posts: { where: { status: { in: ["DRAFT", "TO_VALIDATE", "QUEUED"] } }, select: { id: true, status: true } } },
      },
    },
    take: 20,
  });
  let done = 0;
  for (const order of orders) {
    const at = dbDate(now);
    const reason = order.endRequestedAt ? "Fin après préavis" : "Fin de la commande à sa date";
    const statements: D1PreparedStatement[] = moveStatements(
      env,
      { machine: "BrandAccountOrder", id: order.id, from: "ACTIVE", to: "COMPLETED", actor: SYSTEM, reason, set: { completedAt: now } },
      now,
    );
    for (const a of order.accounts) {
      for (const p of a.posts) {
        statements.push(
          ...moveStatements(env, { machine: "BrandPost", id: p.id, from: p.status, to: "CANCELLED", actor: SYSTEM, reason, set: { dedupeKey: null } }, now),
        );
      }
      // Working accounts go back to the brand; the ones not ready yet close.
      const to = ["ACTIVE", "PAUSED", "FRAGILE"].includes(a.status) ? "RETURNED" : ["REPLACED", "CLOSED", "RETURNED"].includes(a.status) ? null : "CLOSED";
      if (!to) continue;
      statements.push(...moveStatements(env, { machine: "BrandAccount", id: a.id, from: a.status, to, actor: SYSTEM, reason, set: { closedAt: now } }, now));
      statements.push(
        env.DB.prepare(
          `UPDATE "BrandAccountOperator" SET "endedAt" = ?, "endReason" = 'CONTRACT_END', "endNote" = ? WHERE "accountId" = ? AND "endedAt" IS NULL`,
        ).bind(at, reason, a.id),
      );
    }
    const [moved] = await env.DB.batch(statements);
    if (moved.meta.changes !== 1) continue;
    done++;
    await notify(env, order.advertiserId, {
      type: "BRAND_UPDATE",
      title: `Commande ${order.code} terminée`,
      body: `Tes comptes te restent. Ce qui reste de ta garantie revient sur ton solde ${SETTLE_AFTER_DAYS} jours après la fin, ou quand les dernières publications ont fini de compter leurs vues.`,
      link: `/comptes-marque/commandes/${order.id}`,
    });
    for (const creatorId of new Set(order.accounts.map((a) => a.creatorId).filter((x): x is string => !!x))) {
      await notify(env, creatorId, {
        type: "BRAND_UPDATE",
        title: `Fin de la commande ${order.brandName}`,
        body: "La commande est terminée : tu n’as plus à publier sur ses comptes. Ta paie des publications faites reste due.",
        link: "/comptes-marque/gains",
      });
    }
  }
  return done;
}

/** 15 days after the end: what the escrow still holds goes back to the brand, once. */
// Posts still live are charged to the escrow when their 30 days of views end:
// the rest goes back only once every post of the order is fixed.
const LIVE_POSTS = `'RELEASED','LATE','PUBLISHED','VERIFIED'`;
const NOTHING_OWED = `NOT EXISTS (SELECT 1 FROM "BrandPost" p JOIN "BrandAccount" a ON a."id" = p."accountId"
             WHERE a."orderId" = o."id" AND p."status" IN (${LIVE_POSTS}))`;

export async function settleOrders(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const before = new Date(now.getTime() - SETTLE_AFTER_DAYS * DAY);
  const orders = await db.brandAccountOrder.findMany({
    where: { status: "COMPLETED", settledAt: null, fundedAt: { not: null }, completedAt: { lte: before } },
    take: 50,
  });
  let settled = 0;
  for (const order of orders) {
    const at = dbDate(now);
    const payKey = `brand:settle:${order.id}`;
    const [done] = await env.DB.batch([
      // Reads what is left at the moment it writes: a charge meanwhile is counted.
      env.DB.prepare(
        `INSERT INTO "Transaction" ("id","userId","type","amount","currency","status","availableAt","frozen","brandOrderId","payKey","note","createdAt","updatedAt")
         SELECT ?,?,'REFUND',o."budget" - o."spent" - o."refunded",'XOF','COMPLETED',?,0,o."id",?,?,?,?
         FROM "BrandAccountOrder" o WHERE o."id" = ? AND o."settledAt" IS NULL AND o."budget" - o."spent" - o."refunded" > 0
           AND ${NOTHING_OWED}
           AND NOT EXISTS (SELECT 1 FROM "Transaction" WHERE "payKey" = ?)`,
      ).bind(randomUUID(), order.advertiserId, at, payKey, `Garantie non utilisée, commande ${order.code}`, at, at, order.id, payKey),
      env.DB.prepare(
        `UPDATE "BrandAccountOrder" SET "refunded" = "refunded" + COALESCE((SELECT "amount" FROM "Transaction" WHERE "payKey" = ?), 0) * (changes() = 1),
           "settledAt" = ?, "updatedAt" = ? WHERE "id" = ? AND "settledAt" IS NULL AND ${NOTHING_OWED.replaceAll("o.", '"BrandAccountOrder".')}`,
      ).bind(payKey, at, at, order.id),
    ]);
    const [{ results }] = await Promise.all([env.DB.prepare(`SELECT "settledAt" FROM "BrandAccountOrder" WHERE "id" = ?`).bind(order.id).all<{ settledAt: string | null }>()]);
    if (!results[0]?.settledAt) continue; // posts still counting their views
    const back = done.meta.changes === 1 ? ((await env.DB.prepare(`SELECT "amount" FROM "Transaction" WHERE "payKey" = ?`).bind(payKey).first<number>("amount")) ?? 0) : 0;
    settled++;
    if (back > 0) {
      await notify(env, order.advertiserId, {
        type: "BRAND_UPDATE",
        title: `Garantie rendue, commande ${order.code}`,
        body: `${back.toLocaleString("fr-FR")} FCFA non utilisés sont revenus sur ton solde.`,
        link: `/comptes-marque/commandes/${order.id}`,
      });
    }
  }
  return settled;
}
