import { randomUUID } from "node:crypto";
import { auditStatement } from "./audit";
import { dbDate, insertStatement, prismaFor, type Db } from "./db";
import { availableAt, LEVEL1_EARNINGS_CAP } from "./earnings";
import type { Env } from "./env";
import { fail } from "./errors";
import type { LivePayoutStatus, LiveSale, LiveSaleStatus, LiveSessionStatus } from "./generated/prisma/client";
import {
  audienceFlag,
  BAN_AFTER_WITHDRAWALS,
  bookingCancelCost,
  bookingPayout,
  bookingSplit,
  DEFAULT_LIVE_RATES,
  EARLY_START_MS,
  livePayout,
  MIN_LIVE_FOLLOWERS,
  MIN_PAID_MINUTES,
  readMinutes,
  slotCap,
  WITHDRAW_BLOCK_DAYS,
  type LiveRates,
} from "./live-billing";
import type { LiveRunner } from "./live-runner";
import { assertSeller, catalog, checkProducts, liveBoard, markEnded, ownLive, SESSION_SELECT } from "./live-sales";
import { imageIds, imageUrl } from "./market-rules";
import { feedDb, type FeedDb } from "./shards";
import { notify, notifyMany } from "./notifications";
import { assertCountry, assertNotSelf, countryScope, type StaffActor } from "./staff";
import { isUniqueViolation, jsonList } from "./users";
import { balance } from "./wallet";
import { count, fcfa } from "./french";

// Live offers sold by creators (backend/src/live/live-offers.service.ts):
// escrow, review by the team, places, the creators' hours and withdrawals,
// bookings by the hour, and closing. The backend serialises each offer with
// an advisory lock; here each change is one D1 batch whose first statement
// re-checks everything the decision was read from (status, places, money).
// The statements after it run only if it changed its row: each one carries
// "changes() = 1" on the one before, so the money moves only once.

type Stmt = D1PreparedStatement;
const CURRENCY = "XOF";
const DAY_MS = 24 * 3600 * 1000;
// Longest period an advertiser may give creators to choose their hour.
const MAX_PERIOD_DAYS = 60;
// Times a decision is read again when the offer changed under it.
const ATTEMPTS = 3;
// A live still running this long after its period is stopped by the jobs.
const OVERRUN_MS = 3 * 3600 * 1000;

// Sessions that hold one of the offer's places.
const TAKEN: LiveSessionStatus[] = ["INVITED", "ACCEPTED", "RUNNING", "ENDED"];
const TAKEN_SQL = TAKEN.map((s) => `'${s}'`).join(",");
const CLOSED: LiveSaleStatus[] = ["COMPLETED", "REJECTED", "CANCELLED"];

const DATE = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeZone: "UTC" });
const isUnique = (e: unknown) => isUniqueViolation(e) || /UNIQUE constraint failed/.test(String(e));
const isInsufficient = (e: unknown) => String(e).includes("INSUFFICIENT_BALANCE");

/** Sum of the creator's completed earnings (level 1 cap). */
const EARNINGS_SQL = `(SELECT COALESCE(SUM("amount"), 0) FROM "Transaction"
  WHERE "userId" = ? AND "type" = 'EARNING' AND "status" = 'COMPLETED')`;

/** Available balance, as the trigger Transaction_no_overdraft counts it. */
const BALANCE_SQL = `(SELECT COALESCE(SUM("amount"), 0) FROM "Transaction" WHERE "userId" = ? AND (
  ("status" = 'COMPLETED' AND "frozen" = 0 AND "availableAt" <= ?) OR ("status" = 'PENDING' AND "amount" < 0)))`;

/** An approved, paid offer still in its period. */
const OPEN_OFFER_SQL = `EXISTS (SELECT 1 FROM "LiveSale" WHERE "id" = ? AND "mode" = 'CREATORS' AND "status" = 'ACTIVE'
  AND "fundedAt" IS NOT NULL AND "endsAt" IS NOT NULL AND "endsAt" > ?)`;
const PLACE_LEFT_SQL = `(SELECT COUNT(*) FROM "LiveSession" WHERE "liveId" = ? AND "status" IN (${TAKEN_SQL}))
  < (SELECT "slots" FROM "LiveSale" WHERE "id" = ?)`;

export interface CreatorEligibility {
  eligible: boolean;
  // Why the creator cannot accept lives, shown on their screen.
  reason: string | null;
  country: string;
  level: number;
  tiktok: { username: string; followers: number } | null;
}

// --- Statements --------------------------------------------------------------

function transactionStatement(
  env: Env,
  t: {
    userId: string;
    type: "ESCROW" | "REFUND" | "EARNING" | "COMMISSION";
    amount: number;
    liveId: string;
    liveSessionId?: string | null;
    note: string;
    availableAt?: string;
  },
  now: string,
  where?: string,
  params: unknown[] = [],
) {
  return insertStatement(
    env,
    "Transaction",
    {
      id: randomUUID(),
      userId: t.userId,
      type: t.type,
      amount: t.amount,
      currency: CURRENCY,
      status: "COMPLETED",
      availableAt: t.availableAt ?? now,
      frozen: false,
      liveId: t.liveId,
      liveSessionId: t.liveSessionId ?? null,
      note: t.note,
      createdAt: now,
      updatedAt: now,
    },
    where,
    params,
  );
}

/**
 * The unspent escrow back to the advertiser, after `spentNow` taken in the
 * same batch. Chained: runs only if the statement before changed its row, and
 * the caller's first statement pinned spent and refunded to what was read.
 */
function refundStatements(
  env: Env,
  live: Pick<LiveSale, "id" | "sellerId" | "title" | "budget" | "spent" | "refunded" | "fundedAt">,
  spentNow: number,
  now: string,
) {
  if (!live.fundedAt) return { statements: [] as Stmt[], refunded: 0 };
  const remaining = live.budget - live.spent - spentNow - live.refunded;
  if (remaining <= 0) return { statements: [] as Stmt[], refunded: 0 };
  return {
    refunded: remaining,
    statements: [
      transactionStatement(
        env,
        {
          userId: live.sellerId,
          type: "REFUND",
          amount: remaining,
          liveId: live.id,
          note: `Budget non dépensé · live « ${live.title} »`,
        },
        now,
        "changes() = 1",
      ),
      env.DB.prepare(
        `UPDATE "LiveSale" SET "refunded" = "refunded" + ?, "updatedAt" = ? WHERE "id" = ? AND changes() = 1`,
      ).bind(remaining, now, live.id),
    ],
  };
}

/**
 * A withdrawal counts against the creator: 10 days without lives, banned
 * after three in a row. The first statement is chained to the one before; the
 * ban only follows the streak, so it may run again harmlessly.
 */
function penalizeStatements(env: Env, userId: string, now: Date): Stmt[] {
  const stamp = dbDate(now);
  const blockedUntil = dbDate(new Date(now.getTime() + WITHDRAW_BLOCK_DAYS * DAY_MS));
  return [
    env.DB.prepare(
      `INSERT INTO "LiveCreatorStanding" ("userId","withdrawStreak","blockedUntil","updatedAt")
       SELECT ?, 1, ?, ? WHERE changes() = 1
       ON CONFLICT("userId") DO UPDATE SET "withdrawStreak" = "withdrawStreak" + 1,
         "blockedUntil" = excluded."blockedUntil", "updatedAt" = excluded."updatedAt"`,
    ).bind(userId, blockedUntil, stamp),
    env.DB.prepare(
      `UPDATE "LiveCreatorStanding" SET "bannedAt" = ?, "updatedAt" = ?
       WHERE "userId" = ? AND "withdrawStreak" >= ? AND "bannedAt" IS NULL`,
    ).bind(stamp, stamp, userId, BAN_AFTER_WITHDRAWALS),
  ];
}

const standingOf = (db: Db, userId: string) => db.liveCreatorStanding.findUniqueOrThrow({ where: { userId } });

/** The offer moved under every attempt: the caller sees a conflict. */
function busyOffer(): never {
  fail(409, "L’offre vient de changer : recharge la page et réessaie");
}

// --- Prices ------------------------------------------------------------------

export async function rates(db: Db, country: string): Promise<LiveRates> {
  const row = await db.liveRate.findUnique({ where: { country } });
  return row
    ? {
        advertiserPer100: row.advertiserPer100,
        creatorPer100: row.creatorPer100,
        selfFee: row.selfFee,
        bookingMinRate: row.bookingMinRate,
        bookingMaxRate: row.bookingMaxRate,
        bookingCommission: row.bookingCommission,
      }
    : DEFAULT_LIVE_RATES;
}

export async function listRates(db: Db) {
  const [rows, countries] = await Promise.all([
    db.liveRate.findMany({ orderBy: { country: "asc" } }),
    db.allowedCountry.findMany({ where: { enabled: true }, select: { code: true }, orderBy: { code: "asc" } }),
  ]);
  const codes = [...new Set([...countries.map((c) => c.code), ...rows.map((r) => r.country)])].sort();
  return {
    defaults: DEFAULT_LIVE_RATES,
    rates: codes.map((country) => {
      const row = rows.find((r) => r.country === country);
      return {
        country,
        custom: Boolean(row),
        advertiserPer100: row?.advertiserPer100 ?? DEFAULT_LIVE_RATES.advertiserPer100,
        creatorPer100: row?.creatorPer100 ?? DEFAULT_LIVE_RATES.creatorPer100,
        selfFee: row?.selfFee ?? DEFAULT_LIVE_RATES.selfFee,
        bookingMinRate: row?.bookingMinRate ?? DEFAULT_LIVE_RATES.bookingMinRate,
        bookingMaxRate: row?.bookingMaxRate ?? DEFAULT_LIVE_RATES.bookingMaxRate,
        bookingCommission: row?.bookingCommission ?? DEFAULT_LIVE_RATES.bookingCommission,
      };
    }),
  };
}

export interface LiveRateInput {
  advertiserPer100: number;
  creatorPer100: number;
  selfFee: number;
  bookingMinRate?: number;
  bookingMaxRate?: number;
  bookingCommission?: number;
}

export async function setRate(env: Env, actor: StaffActor, country: string, dto: LiveRateInput) {
  if (dto.creatorPer100 > dto.advertiserPer100) {
    fail(400, "Le créateur ne peut pas gagner plus que ce que paie l’annonceur");
  }
  const code = country.toUpperCase();
  const db = prismaFor(env);
  const before = await db.liveRate.findUnique({ where: { country: code } });
  const min = dto.bookingMinRate ?? before?.bookingMinRate ?? DEFAULT_LIVE_RATES.bookingMinRate;
  const max = dto.bookingMaxRate ?? before?.bookingMaxRate ?? DEFAULT_LIVE_RATES.bookingMaxRate;
  if (min > max) fail(400, "Le prix minimum de l’heure dépasse le maximum");
  const now = new Date();
  const after = {
    country: code,
    advertiserPer100: dto.advertiserPer100,
    creatorPer100: dto.creatorPer100,
    selfFee: dto.selfFee,
    bookingMinRate: min,
    bookingMaxRate: max,
    bookingCommission: dto.bookingCommission ?? before?.bookingCommission ?? DEFAULT_LIVE_RATES.bookingCommission,
    updatedAt: now,
  };
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "LiveRate" ("country","advertiserPer100","creatorPer100","selfFee","bookingMinRate","bookingMaxRate","bookingCommission","updatedAt")
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT("country") DO UPDATE SET "advertiserPer100" = excluded."advertiserPer100", "creatorPer100" = excluded."creatorPer100",
         "selfFee" = excluded."selfFee", "bookingMinRate" = excluded."bookingMinRate", "bookingMaxRate" = excluded."bookingMaxRate",
         "bookingCommission" = excluded."bookingCommission", "updatedAt" = excluded."updatedAt"`,
    ).bind(
      code,
      after.advertiserPer100,
      after.creatorPer100,
      after.selfFee,
      after.bookingMinRate,
      after.bookingMaxRate,
      after.bookingCommission,
      dbDate(now),
    ),
    auditStatement(env, { actor, action: "live.rate", entity: "LiveRate", entityId: code, before, after }, {}, now),
  ]);
  return after;
}

// --- Advertiser --------------------------------------------------------------

export interface CreateLiveInput {
  title: string;
  mode?: "CREATORS" | "SELF" | "BOOKING";
  whatsapp: string;
  startsAt: string;
  endsAt?: string;
  slots?: number;
  budget?: number;
  countries?: string[];
  tiktokUsername?: string;
  demo?: boolean;
  productIds?: string[];
}

export async function createOffer(env: Env, sellerId: string, dto: CreateLiveInput) {
  const db = prismaFor(env);
  await assertSeller(db, sellerId);
  const productIds = await checkProducts(db, sellerId, dto.productIds);
  const whatsapp = `+${dto.whatsapp.replace(/\D/g, "")}`;
  const startsAt = new Date(dto.startsAt);
  const demo = dto.demo ?? false;

  if (dto.mode === "SELF") {
    const seller = await db.user.findUniqueOrThrow({ where: { id: sellerId }, select: { country: true } });
    const fee = demo ? 0 : (await rates(db, seller.country)).selfFee;
    // The advertiser's own live: no review, no creators, a service fee.
    const id = randomUUID();
    const now = new Date();
    const stamp = dbDate(now);
    await env.DB.batch([
      insertStatement(env, "LiveSale", {
        id,
        sellerId,
        title: dto.title.trim(),
        mode: "SELF",
        whatsapp,
        startsAt,
        slots: 1,
        countries: [],
        demo,
        productIds,
        budget: 0,
        spent: 0,
        refunded: 0,
        serviceFee: fee,
        status: "ACTIVE",
        public: true,
        createdAt: stamp,
        updatedAt: stamp,
      }),
      insertStatement(env, "LiveSession", {
        id: randomUUID(),
        liveId: id,
        creatorId: null,
        tiktokUsername: dto.tiktokUsername!.replace(/^@/, "").trim(),
        status: "ACCEPTED",
        scheduledAt: startsAt,
        acceptedAt: now,
        peakViewers: 0,
        payout: "NONE",
        earned: 0,
        cost: 0,
        createdAt: stamp,
        updatedAt: stamp,
      }),
    ]);
    return { id, status: "ACTIVE" as const, mode: "SELF" as const, serviceFee: fee };
  }

  const endsAt = new Date(dto.endsAt!);
  if (endsAt <= startsAt) fail(400, "La fin doit venir après le début");
  if (endsAt <= new Date()) fail(400, "La période est déjà passée");
  if (endsAt.getTime() - startsAt.getTime() > MAX_PERIOD_DAYS * DAY_MS) {
    fail(400, `La période dure au plus ${MAX_PERIOD_DAYS} jours`);
  }
  const slots = dto.slots!;
  const budget = dto.budget!;
  if (budget < slots * 1_000) fail(400, "Compte au moins 1 000 FCFA par créateur");
  return db.liveSale.create({
    data: {
      sellerId,
      title: dto.title.trim(),
      mode: "CREATORS",
      whatsapp,
      startsAt,
      endsAt,
      slots,
      budget,
      countries: JSON.stringify([...new Set(dto.countries)]),
      demo,
      productIds: JSON.stringify(productIds),
    },
    select: { id: true, status: true, mode: true, budget: true },
  });
}

/** Puts the budget in escrow from the wallet; the team then reviews it. */
export async function pay(env: Env, sellerId: string, liveId: string) {
  const db = prismaFor(env);
  await ownLive(db, sellerId, liveId);
  const live = await db.liveSale.findUniqueOrThrow({ where: { id: liveId } });
  if (live.mode !== "CREATORS" || live.fundedAt || live.status !== "PENDING_PAYMENT") {
    fail(409, "Cette offre est déjà payée");
  }
  if (live.endsAt && live.endsAt <= new Date()) fail(409, "La période de cette offre est passée");
  const short = async () => {
    const available = await balance(db, sellerId);
    if (available < live.budget) fail(400, `Solde insuffisant : recharge ${fcfa(live.budget - available)}`);
  };
  await short();
  const now = dbDate(new Date());
  let escrowed: D1Result;
  try {
    // The trigger Transaction_no_overdraft refuses the escrow if the balance
    // fell meanwhile; the offer is marked paid only after it.
    [escrowed] = await env.DB.batch([
      transactionStatement(
        env,
        { userId: sellerId, type: "ESCROW", amount: -live.budget, liveId, note: `Séquestre live « ${live.title} »` },
        now,
        `EXISTS (SELECT 1 FROM "LiveSale" WHERE "id" = ? AND "mode" = 'CREATORS' AND "fundedAt" IS NULL
           AND "status" = 'PENDING_PAYMENT' AND ("endsAt" IS NULL OR "endsAt" > ?))`,
        [liveId, now],
      ),
      env.DB.prepare(
        `UPDATE "LiveSale" SET "fundedAt" = ?, "status" = 'PENDING_REVIEW', "updatedAt" = ? WHERE "id" = ? AND changes() = 1`,
      ).bind(now, now, liveId),
    ]);
  } catch (e) {
    if (isInsufficient(e)) {
      await short();
      fail(400, "Solde insuffisant");
    }
    throw e;
  }
  if (escrowed.meta.changes !== 1) fail(409, "Cette offre est déjà payée");
  return { funded: true as const };
}

/** The advertiser withdraws an offer nobody is selling right now. */
export async function cancelOwn(env: Env, sellerId: string, liveId: string) {
  const db = prismaFor(env);
  const own = await ownLive(db, sellerId, liveId);
  if (own.mode === "BOOKING") return cancelBooking(env, sellerId, liveId);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const live = await db.liveSale.findUniqueOrThrow({ where: { id: liveId }, include: { sessions: true } });
    if (CLOSED.includes(live.status)) fail(409, "Cette offre est déjà finie");
    if (live.sessions.some((s) => s.status === "RUNNING" || s.payout === "TO_REVIEW")) {
      fail(409, "Un live de cette offre est en cours ou en vérification");
    }
    const self = live.mode === "SELF";
    if (self && live.sessions.some((s) => s.status === "ENDED")) fail(409, "Ce live est déjà fait");
    const now = dbDate(new Date());
    const refund = refundStatements(env, live, 0, now);
    const results = await env.DB.batch([
      env.DB.prepare(
        `UPDATE "LiveSale" SET "status" = 'CANCELLED', "completedAt" = ?, "updatedAt" = ?
         WHERE "id" = ? AND "status" = ? AND "spent" = ? AND "refunded" = ?
           AND NOT EXISTS (SELECT 1 FROM "LiveSession" WHERE "liveId" = ?
             AND ("status" = 'RUNNING' OR "payout" = 'TO_REVIEW'${self ? ` OR "status" = 'ENDED'` : ""}))`,
      ).bind(now, now, liveId, live.status, live.spent, live.refunded, liveId),
      ...refund.statements,
      // Waiting creators lose their place with the offer.
      env.DB.prepare(
        `UPDATE "LiveSession" SET "status" = 'CANCELLED', "updatedAt" = ?
         WHERE "liveId" = ? AND "status" IN ('INVITED','ACCEPTED')
           AND EXISTS (SELECT 1 FROM "LiveSale" WHERE "id" = ? AND "status" = 'CANCELLED' AND "completedAt" = ?)
         RETURNING "creatorId"`,
      ).bind(now, liveId, liveId, now),
    ]);
    if (results[0].meta.changes !== 1) continue;
    const creators = (results[results.length - 1].results as { creatorId: string | null }[])
      .map((r) => r.creatorId)
      .filter((id): id is string => Boolean(id));
    await notifyMany(env, creators, {
      type: "LIVE_UPDATED",
      title: `Live annulé : ${live.title}`,
      body: "L’annonceur a annulé cette offre. Cela ne compte pas contre toi.",
      link: "/lives",
    });
    return { cancelled: true as const, refunded: refund.refunded };
  }
  busyOffer();
}

/** Creators who could take an offer: same filter for the list and the alert. */
function availableCreators(countries: string[], now: Date) {
  return {
    country: { in: countries },
    profiles: { some: { type: "CREATOR" as const } },
    skills: { taskTypes: { contains: JSON.stringify("LIVE_SELLING") } },
    accounts: {
      some: { network: "TIKTOK" as const, status: "ELIGIBLE" as const, followers: { gte: MIN_LIVE_FOLLOWERS } },
    },
    OR: [
      { liveStanding: { is: null } },
      { liveStanding: { bannedAt: null, OR: [{ blockedUntil: null }, { blockedUntil: { lte: now } }] } },
    ],
  };
}

/** Creators the advertiser can invite to an approved offer. */
export async function candidates(db: Db, sellerId: string, liveId: string) {
  const live = await ownLive(db, sellerId, liveId);
  if (live.mode !== "CREATORS") return [];
  const users = await db.user.findMany({
    where: {
      id: { not: sellerId },
      ...availableCreators(jsonList(live.countries), new Date()),
      liveSessions: { none: { liveId } },
    },
    select: {
      id: true,
      firstName: true,
      country: true,
      skills: { select: { exampleLinks: true } },
      accounts: {
        where: { network: "TIKTOK", status: "ELIGIBLE" },
        select: { handleKey: true, followers: true },
        orderBy: { followers: "desc" },
        take: 1,
      },
    },
    take: 200,
  });
  return users
    .map((u) => ({
      id: u.id,
      firstName: u.firstName,
      country: u.country,
      tiktokUsername: u.accounts[0]?.handleKey ?? "",
      followers: u.accounts[0]?.followers ?? 0,
      exampleLinks: jsonList(u.skills?.exampleLinks ?? "[]"),
    }))
    .sort((a, b) => b.followers - a.followers)
    .slice(0, 50);
}

function isOpen(live: LiveSale | null, now = new Date()): live is LiveSale {
  return Boolean(
    live &&
      live.mode === "CREATORS" &&
      live.status === "ACTIVE" &&
      live.fundedAt &&
      live.endsAt &&
      live.endsAt > now,
  );
}

async function openOffer(db: Db, liveId: string) {
  const live = await db.liveSale.findUnique({ where: { id: liveId } });
  if (!isOpen(live)) fail(404, "Cette offre n’est plus disponible");
  return live;
}

async function assertPlaceLeft(db: Db, live: { id: string; slots: number }) {
  const taken = await db.liveSession.count({ where: { liveId: live.id, status: { in: TAKEN } } });
  if (taken >= live.slots) fail(409, "Toutes les places sont prises");
}

function assertInPeriod(live: { startsAt: Date; endsAt: Date | null }, at: Date) {
  const earliest = Math.max(live.startsAt.getTime(), Date.now());
  if (at.getTime() < earliest - EARLY_START_MS || (live.endsAt && at >= live.endsAt)) {
    fail(400, "Choisis une heure à venir, dans la période de l’offre");
  }
}

/**
 * A creator takes one of the offer's places. The insert itself checks that
 * the offer is still open and a place is left, so two creators never take the
 * last place together.
 */
async function takePlace(
  env: Env,
  liveId: string,
  session: { creatorId: string; tiktokUsername: string; followers: number; status: "INVITED" | "ACCEPTED"; scheduledAt?: Date },
  alreadyThere: string,
) {
  const db = prismaFor(env);
  const id = randomUUID();
  const now = new Date();
  const stamp = dbDate(now);
  let changes = 0;
  try {
    const result = await insertStatement(
      env,
      "LiveSession",
      {
        id,
        liveId,
        creatorId: session.creatorId,
        tiktokUsername: session.tiktokUsername,
        followers: session.followers,
        status: session.status,
        scheduledAt: session.scheduledAt ?? null,
        invitedAt: session.status === "INVITED" ? now : null,
        acceptedAt: session.status === "ACCEPTED" ? now : null,
        peakViewers: 0,
        payout: "NONE",
        earned: 0,
        cost: 0,
        createdAt: stamp,
        updatedAt: stamp,
      },
      `${OPEN_OFFER_SQL} AND ${PLACE_LEFT_SQL}`,
      [liveId, stamp, liveId, liveId],
    ).run();
    changes = result.meta.changes;
  } catch (e) {
    if (isUnique(e)) fail(409, alreadyThere);
    throw e;
  }
  if (changes !== 1) {
    await openOffer(db, liveId);
    fail(409, "Toutes les places sont prises");
  }
  return db.liveSession.findUniqueOrThrow({ where: { id }, select: SESSION_SELECT });
}

export async function invite(env: Env, sellerId: string, liveId: string, creatorId: string) {
  const db = prismaFor(env);
  await ownLive(db, sellerId, liveId);
  const ctx = await eligibility(db, creatorId);
  const live = await openOffer(db, liveId);
  if (creatorId === sellerId || !ctx.eligible || !ctx.tiktok) {
    fail(403, "Ce créateur ne peut pas recevoir d’invitation");
  }
  if (!jsonList(live.countries).includes(ctx.country)) fail(403, "Ce créateur n’est pas dans tes pays");
  await assertPlaceLeft(db, live);
  const session = await takePlace(
    env,
    liveId,
    { creatorId, tiktokUsername: ctx.tiktok.username, followers: ctx.tiktok.followers, status: "INVITED" },
    "Ce créateur est déjà sur cette offre",
  );
  await notify(env, creatorId, {
    type: "LIVE_UPDATED",
    title: "Invitation à un live de vente",
    body: "Un annonceur t’invite à vendre ses produits en live TikTok. Choisis ton heure pour accepter.",
    link: "/lives",
  });
  return session;
}

// --- Creator -----------------------------------------------------------------

/** Whether the creator may accept lives, and why not. */
export async function eligibility(db: Db, userId: string): Promise<CreatorEligibility> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      country: true,
      profiles: { where: { type: "CREATOR" } },
      skills: { select: { taskTypes: true } },
      liveStanding: true,
      accounts: {
        where: { network: "TIKTOK", status: "ELIGIBLE" },
        select: { handleKey: true, followers: true },
        orderBy: { followers: "desc" },
        take: 1,
      },
    },
  });
  if (!user) fail(404, "Utilisateur introuvable");
  const account = user.accounts[0];
  const tiktok = account ? { username: account.handleKey, followers: account.followers ?? 0 } : null;
  const base = { country: user.country, level: user.profiles[0]?.level ?? 1, tiktok };
  const no = (reason: string) => ({ ...base, eligible: false, reason });
  const standing = user.liveStanding;
  if (!user.profiles.length) return no("Active d’abord le profil Créateur.");
  if (standing?.bannedAt) {
    return no(`Tu ne peux plus accepter de lives après ${BAN_AFTER_WITHDRAWALS} retraits de suite.`);
  }
  if (standing?.blockedUntil && standing.blockedUntil > new Date()) {
    return no(`Après ton retrait, tu pourras à nouveau accepter des lives le ${DATE.format(standing.blockedUntil)}.`);
  }
  if (!jsonList(user.skills?.taskTypes ?? "[]").includes("LIVE_SELLING")) {
    return no("Ajoute la compétence « Faire des lives de vente » à ton profil.");
  }
  if (!tiktok) return no("Ajoute un compte TikTok vérifié.");
  if (tiktok.followers < MIN_LIVE_FOLLOWERS) {
    return no(`Il faut au moins ${count(MIN_LIVE_FOLLOWERS)} abonnés TikTok.`);
  }
  return { ...base, eligible: true, reason: null };
}

/** Open offers, invitations and the creator's own lives. */
export async function creatorHome(env: Env, userId: string) {
  const db = prismaFor(env);
  const ctx = await eligibility(db, userId);
  const now = new Date();
  const seller = { select: { firstName: true, shop: { select: { name: true } } } } as const;
  const [offers, sessions] = await Promise.all([
    ctx.eligible
      ? db.liveSale.findMany({
          where: {
            mode: "CREATORS",
            status: "ACTIVE",
            fundedAt: { not: null },
            endsAt: { gt: now },
            countries: { contains: JSON.stringify(ctx.country) },
            sellerId: { not: userId },
            sessions: { none: { creatorId: userId } },
          },
          include: { seller, _count: { select: { sessions: { where: { status: { in: TAKEN } } } } } },
          orderBy: { startsAt: "asc" },
          take: 100,
        })
      : Promise.resolve([]),
    db.liveSession.findMany({
      where: { creatorId: userId },
      include: { live: { include: { seller } } },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
  ]);
  const r = await rates(db, ctx.country);
  const offerView = async (live: LiveSale & { seller: { firstName: string | null; shop: { name: string } | null } }) => ({
    id: live.id,
    title: live.title,
    shop: live.seller.shop?.name ?? live.seller.firstName,
    startsAt: live.startsAt,
    endsAt: live.endsAt,
    slots: live.slots,
    demo: live.demo,
    ratePer100: live.demo ? 0 : r.creatorPer100,
    // Most a creator can earn on this offer.
    maxEarning: live.demo ? 0 : Math.floor((slotCap(live.budget, live.slots) * r.creatorPer100) / r.advertiserPer100),
    products: (await catalog(db, feedDb(env), live.id)).map((p) => ({
      name: p.name,
      price: p.price,
      imageUrl: imageUrl(env, imageIds(p.images)[0]),
    })),
  });
  return {
    eligibility: ctx,
    rules: {
      minFollowers: MIN_LIVE_FOLLOWERS,
      minMinutes: MIN_PAID_MINUTES,
      blockDays: WITHDRAW_BLOCK_DAYS,
      banAfter: BAN_AFTER_WITHDRAWALS,
    },
    offers: await Promise.all(
      offers
        .filter((o) => o._count.sessions < o.slots)
        .map(async (o) => ({ ...(await offerView(o)), placesLeft: o.slots - o._count.sessions })),
    ),
    sessions: await Promise.all(
      sessions.map(async (s) => ({
        id: s.id,
        status: s.status,
        scheduledAt: s.scheduledAt,
        startedAt: s.startedAt,
        endedAt: s.endedAt,
        peakViewers: s.peakViewers,
        payout: s.payout,
        earned: s.earned,
        payoutReason: s.payoutReason,
        offer: await offerView(s.live),
        booking:
          s.live.mode === "BOOKING"
            ? {
                hourlyRate: s.live.hourlyRate ?? 0,
                startsAt: s.live.startsAt,
                endsAt: s.live.endsAt,
                respondBy: s.live.respondBy,
                // What the creator earns for the whole live.
                earning: bookingSplit(s.live.budget, s.live.commissionPct ?? 0).earned,
                status: s.live.status,
              }
            : null,
      })),
    ),
  };
}

/** The creator's live screen: their buyers only, and the shop's contact. */
export async function creatorBoard(env: Env, userId: string, sessionId: string, running: (id: string) => Promise<boolean>) {
  const db = prismaFor(env);
  const session = await ownSession(db, userId, sessionId);
  const live = await db.liveSale.findUniqueOrThrow({
    where: { id: session.liveId },
    select: {
      id: true,
      title: true,
      startsAt: true,
      endsAt: true,
      demo: true,
      status: true,
      whatsapp: true,
      seller: { select: { firstName: true, shop: { select: { name: true } } } },
    },
  });
  const board = await liveBoard(env, live.id, live.whatsapp, sessionId);
  return {
    live: { ...live, whatsapp: undefined, shop: live.seller.shop?.name ?? live.seller.firstName },
    session: board.sessions[0],
    running: await running(sessionId),
    // Kept for the apps already installed, which expect it; always false now
    // that customers are not told about the AI.
    ai: false,
    stats: board.stats,
    leads: board.leads,
    comments: board.comments,
    products: board.products,
  };
}

export async function accept(env: Env, userId: string, liveId: string, scheduledAt: string) {
  const db = prismaFor(env);
  const ctx = await eligibility(db, userId);
  if (!ctx.eligible || !ctx.tiktok) fail(403, ctx.reason ?? "Live indisponible");
  const at = new Date(scheduledAt);
  const live = await openOffer(db, liveId);
  if (live.sellerId === userId) fail(403, "Tu ne peux pas accepter tes propres offres");
  if (!jsonList(live.countries).includes(ctx.country)) fail(403, "Cette offre n’est pas pour ton pays");
  assertInPeriod(live, at);
  await assertPlaceLeft(db, live);
  const session = await takePlace(
    env,
    liveId,
    {
      creatorId: userId,
      tiktokUsername: ctx.tiktok.username,
      followers: ctx.tiktok.followers,
      status: "ACCEPTED",
      scheduledAt: at,
    },
    "Tu es déjà sur cette offre",
  );
  await tellSeller(env, liveId, `@${session.tiktokUsername} a accepté`, at);
  return session;
}

export async function respond(env: Env, userId: string, sessionId: string, acceptIt: boolean, scheduledAt?: string) {
  const db = prismaFor(env);
  const session = await ownSession(db, userId, sessionId);
  if (session.status !== "INVITED") fail(409, "Invitation déjà traitée");
  if (session.live.mode === "BOOKING") return respondBooking(env, userId, session, acceptIt);
  if (!acceptIt) {
    await db.liveSession.updateMany({ where: { id: sessionId, status: "INVITED" }, data: { status: "DECLINED" } });
    await tellSeller(env, session.liveId, `@${session.tiktokUsername} a refusé l’invitation`);
    return { status: "DECLINED" as const };
  }
  if (!scheduledAt) fail(400, "Choisis ton heure");
  const ctx = await eligibility(db, userId);
  if (!ctx.eligible || !ctx.tiktok) fail(403, ctx.reason ?? "Live indisponible");
  const at = new Date(scheduledAt);
  const live = await openOffer(db, session.liveId);
  assertInPeriod(live, at);
  const now = new Date();
  const stamp = dbDate(now);
  const claimed = await env.DB.prepare(
    `UPDATE "LiveSession" SET "status" = 'ACCEPTED', "scheduledAt" = ?, "acceptedAt" = ?, "tiktokUsername" = ?, "followers" = ?, "updatedAt" = ?
     WHERE "id" = ? AND "status" = 'INVITED' AND ${OPEN_OFFER_SQL}`,
  )
    .bind(dbDate(at), stamp, ctx.tiktok.username, ctx.tiktok.followers, stamp, sessionId, session.liveId, stamp)
    .run();
  if (claimed.meta.changes !== 1) {
    await openOffer(db, session.liveId);
    fail(409, "Invitation déjà traitée");
  }
  const updated = await db.liveSession.findUniqueOrThrow({ where: { id: sessionId }, select: SESSION_SELECT });
  await tellSeller(env, session.liveId, `@${updated.tiktokUsername} a accepté ton invitation`, at);
  return updated;
}

export async function reschedule(env: Env, userId: string, sessionId: string, scheduledAt: string) {
  const db = prismaFor(env);
  const session = await ownSession(db, userId, sessionId);
  if (session.status !== "ACCEPTED") fail(409, "Seul un live pas encore commencé change");
  if (session.live.mode === "BOOKING") fail(409, "L’heure d’un live réservé est fixée avec la boutique");
  const live = await db.liveSale.findUniqueOrThrow({ where: { id: session.liveId } });
  const at = new Date(scheduledAt);
  assertInPeriod(live, at);
  const moved = await db.liveSession.updateMany({
    where: { id: sessionId, status: "ACCEPTED" },
    data: { scheduledAt: at },
  });
  if (moved.count !== 1) fail(409, "Seul un live pas encore commencé change");
  const updated = await db.liveSession.findUniqueOrThrow({ where: { id: sessionId }, select: SESSION_SELECT });
  await tellSeller(env, session.liveId, `@${updated.tiktokUsername} a changé son heure`, at);
  return updated;
}

/** Leaving an accepted live: 10 days without lives, banned after three. */
export async function withdraw(env: Env, userId: string, sessionId: string) {
  const db = prismaFor(env);
  const session = await ownSession(db, userId, sessionId);
  if (session.status !== "ACCEPTED") fail(409, "Seul un live pas encore commencé se quitte");
  if (session.live.mode === "BOOKING") return withdrawBooking(env, userId, session);
  const now = new Date();
  const stamp = dbDate(now);
  const [claimed] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE "LiveSession" SET "status" = 'WITHDRAWN', "updatedAt" = ? WHERE "id" = ? AND "status" = 'ACCEPTED'`,
    ).bind(stamp, sessionId),
    ...penalizeStatements(env, userId, now),
  ]);
  if (claimed.meta.changes !== 1) fail(409, "Live déjà commencé");
  await tellSeller(env, session.liveId, `@${session.tiktokUsername} s’est retiré : une place est libre`);
  return { status: "WITHDRAWN" as const, ...(await standingOf(db, userId)) };
}

// --- Lives booked by the hour ------------------------------------------------

// --- Running a live ----------------------------------------------------------

export async function startAsCreator(env: Env, userId: string, sessionId: string, runner: LiveRunner) {
  const session = await ownSession(prismaFor(env), userId, sessionId);
  return start(env, session.id, runner);
}

export async function stopAsCreator(env: Env, userId: string, sessionId: string, runner: LiveRunner) {
  const session = await ownSession(prismaFor(env), userId, sessionId);
  return stop(env, session.id, runner);
}

/** The advertiser's own live, started from the offer screen. */
export async function startSelf(env: Env, sellerId: string, liveId: string, runner: LiveRunner) {
  return start(env, await selfSession(prismaFor(env), sellerId, liveId), runner);
}

export async function stopSelf(env: Env, sellerId: string, liveId: string, runner: LiveRunner) {
  return stop(env, await selfSession(prismaFor(env), sellerId, liveId), runner);
}

async function selfSession(db: Db, sellerId: string, liveId: string) {
  const live = await ownLive(db, sellerId, liveId);
  if (live.mode !== "SELF") fail(403, "Ce sont les créateurs qui font ce live");
  const session = await db.liveSession.findFirst({ where: { liveId, creatorId: null }, select: { id: true } });
  if (!session) fail(404, "Live introuvable");
  return session.id;
}

/**
 * Starts (or resumes) reading a live. The first start moves the session to
 * RUNNING; for the advertiser's own live it also takes the reading fee, in
 * the same batch and only if the balance covers it.
 */
async function start(env: Env, sessionId: string, runner: LiveRunner) {
  const db = prismaFor(env);
  const session = await db.liveSession.findUniqueOrThrow({ where: { id: sessionId }, include: { live: true } });
  const { live } = session;
  if (session.status !== "ACCEPTED" && session.status !== "RUNNING") fail(409, "Ce live est fini");
  if (live.status !== "ACTIVE") fail(409, "Cette offre n’est pas ouverte");
  const now = new Date();
  if (live.mode !== "SELF") {
    if (now.getTime() < live.startsAt.getTime() - EARLY_START_MS) {
      fail(409, "La période de cette offre n’a pas encore commencé");
    }
    if (live.endsAt && now >= live.endsAt) fail(409, "La période de cette offre est finie");
  }
  if (session.status === "ACCEPTED") {
    const stamp = dbDate(now);
    const fee = live.mode === "SELF" ? (live.serviceFee ?? 0) : 0;
    const [claimed] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE "LiveSession" SET "status" = 'RUNNING', "startedAt" = ?, "sourceState" = 'connecting',
           "sourceMessage" = 'Connexion au live…', "updatedAt" = ?
         WHERE "id" = ? AND "status" = 'ACCEPTED'
           AND EXISTS (SELECT 1 FROM "LiveSale" WHERE "id" = ? AND "status" = 'ACTIVE')
           ${fee > 0 ? `AND ${BALANCE_SQL} >= ?` : ""}`,
      ).bind(stamp, stamp, sessionId, live.id, ...(fee > 0 ? [live.sellerId, stamp, fee] : [])),
      ...(fee > 0
        ? [
            transactionStatement(
              env,
              {
                userId: live.sellerId,
                type: "COMMISSION",
                amount: -fee,
                liveId: live.id,
                liveSessionId: sessionId,
                note: `Lecture des commentaires · live « ${live.title} »`,
              },
              stamp,
              "changes() = 1",
            ),
          ]
        : []),
    ]);
    if (claimed.meta.changes !== 1) {
      const fresh = await db.liveSession.findUniqueOrThrow({ where: { id: sessionId }, include: { live: true } });
      if (fresh.status !== "ACCEPTED") fail(409, "Live déjà commencé");
      if (fresh.live.status !== "ACTIVE") fail(409, "Cette offre n’est pas ouverte");
      const left = await balance(db, live.sellerId);
      fail(
        400,
        `Solde insuffisant : le service de lecture des commentaires coûte ${fcfa(fee)}. Recharge ${fcfa(Math.max(0, fee - left))}.`,
      );
    }
  }
  const running = await runner.start({
    id: session.id,
    liveId: live.id,
    tiktokUsername: session.tiktokUsername,
    demo: live.demo,
    peakViewers: session.peakViewers,
  });
  const fresh = await db.liveSession.findUniqueOrThrow({ where: { id: sessionId }, select: SESSION_SELECT });
  return { ...fresh, running };
}

async function stop(env: Env, sessionId: string, runner: LiveRunner) {
  const db = prismaFor(env);
  const session = await db.liveSession.findUniqueOrThrow({ where: { id: sessionId }, select: { status: true } });
  if (session.status !== "RUNNING") fail(409, "Ce live n’est pas en cours");
  await runner.detach(sessionId);
  // Only one stop settles: the other one sees the live already ended.
  if (!(await markEnded(db, sessionId))) fail(409, "Ce live n’est pas en cours");
  await settle(env, sessionId);
  return db.liveSession.findUniqueOrThrow({ where: { id: sessionId }, select: SESSION_SELECT });
}

/** For the jobs: stops the lives still running long after their period. */
export function stopOverrun(env: Env, runner: LiveRunner, now = new Date()) {
  return async (sessionId: string, endsAt: Date) => {
    if (endsAt.getTime() + OVERRUN_MS <= now.getTime()) await stop(env, sessionId, runner);
  };
}

const minutesOf = (s: { startedAt: Date | null; endedAt: Date | null }) =>
  !s.startedAt || !s.endedAt ? 0 : (s.endedAt.getTime() - s.startedAt.getTime()) / 60_000;

function noPayReason(demo: boolean, minutes: number, peak: number) {
  if (demo) return "Live de démonstration : pas de paiement.";
  if (minutes < MIN_PAID_MINUTES) return `Live de moins de ${MIN_PAID_MINUTES} minutes : pas de paiement.`;
  if (peak < 100) return "Moins de 100 spectateurs : pas de paiement.";
  return null;
}

/** A live long enough ends the creator's run of withdrawals. */
const clearStreak = (db: Db, userId: string) =>
  db.liveCreatorStanding.updateMany({ where: { userId }, data: { withdrawStreak: 0 } });

/** Sends a finished live to the team; false when it was already settled. */
async function toReview(db: Db, sessionId: string, flag: string, why: string) {
  const held = await db.liveSession.updateMany({
    where: { id: sessionId, payout: "NONE" },
    data: { flag, payout: "TO_REVIEW", payoutReason: why },
  });
  return held.count === 1;
}

/**
 * Pays a finished creator's live from the escrow: per 100 viewers at the
 * peak, at the creator's country rate, at most the slot's share. Unusual
 * audiences wait for the team.
 */
async function settle(env: Env, sessionId: string) {
  const db = prismaFor(env);
  const session = await db.liveSession.findUniqueOrThrow({ where: { id: sessionId }, include: { live: true } });
  const { live } = session;
  if (live.mode === "SELF") {
    await db.liveSale.updateMany({
      where: { id: live.id, status: "ACTIVE" },
      data: { status: "COMPLETED", completedAt: new Date() },
    });
    return;
  }
  if (!session.creatorId) return;
  if (live.mode === "BOOKING") return settleBooking(env, sessionId);
  const minutes = minutesOf(session);
  if (minutes >= MIN_PAID_MINUTES) await clearStreak(db, session.creatorId);
  const flag = audienceFlag({ peakViewers: session.peakViewers, followers: session.followers, spike: Boolean(session.flag) });
  if (flag && !live.demo && minutes >= MIN_PAID_MINUTES) {
    if (await toReview(db, sessionId, flag, "Audience à vérifier par l’équipe avant paiement")) {
      await notify(env, session.creatorId, {
        type: "LIVE_UPDATED",
        title: `Live terminé : ${live.title}`,
        body: "L’équipe vérifie ton audience avant de te payer.",
        link: "/lives",
      });
    }
    return;
  }
  const earned = await payCreator(env, sessionId, session.peakViewers, null);
  await notify(env, session.creatorId, {
    type: "LIVE_UPDATED",
    title: `Live terminé : ${live.title}`,
    body:
      earned > 0
        ? `${fcfa(earned)} gagnés pour ${count(session.peakViewers)} spectateurs au plus fort.`
        : (noPayReason(live.demo, minutes, session.peakViewers) ?? "Pas de gain pour ce live."),
    link: "/lives",
  });
}

/**
 * The statements that pay a session from its offer's escrow. The first one
 * pins the offer's money and the session's payout to what was read (and, at
 * level 1, the creator's earnings so far); the others follow it.
 */
function payStatements(
  env: Env,
  read: {
    live: Pick<LiveSale, "id" | "spent" | "refunded">;
    sessionId: string;
    payout: LivePayoutStatus;
    creatorId: string;
    earnedSoFar: number | null;
  },
  pay: {
    cost: number;
    earned: number;
    payoutReason: string | null;
    peakViewers?: number;
    level: number;
    note: string;
  },
  audit: Parameters<typeof auditStatement>[1] | null,
  now: Date,
): Stmt[] {
  const stamp = dbDate(now);
  const capped = read.earnedSoFar !== null;
  return [
    env.DB.prepare(
      `UPDATE "LiveSale" SET "spent" = "spent" + ?, "updatedAt" = ?
       WHERE "id" = ? AND "spent" = ? AND "refunded" = ?
         AND EXISTS (SELECT 1 FROM "LiveSession" WHERE "id" = ? AND "payout" = ?)
         ${capped ? `AND ${EARNINGS_SQL} = ?` : ""}`,
    ).bind(
      pay.cost,
      stamp,
      read.live.id,
      read.live.spent,
      read.live.refunded,
      read.sessionId,
      read.payout,
      ...(capped ? [read.creatorId, read.earnedSoFar] : []),
    ),
    env.DB.prepare(
      `UPDATE "LiveSession" SET "peakViewers" = COALESCE(?, "peakViewers"),
         "cost" = ?, "earned" = ?, "payout" = ?, "payoutReason" = ?, "updatedAt" = ?
       WHERE "id" = ? AND changes() = 1`,
    ).bind(pay.peakViewers ?? null, pay.cost, pay.earned, pay.cost > 0 ? "PAID" : "NONE", pay.payoutReason, stamp, read.sessionId),
    ...(pay.earned > 0
      ? [
          transactionStatement(
            env,
            {
              userId: read.creatorId,
              type: "EARNING",
              amount: pay.earned,
              liveId: read.live.id,
              liveSessionId: read.sessionId,
              note: pay.note,
              availableAt: dbDate(availableAt(pay.level, now)),
            },
            stamp,
            "changes() = 1",
          ),
        ]
      : []),
    ...(audit ? [auditStatement(env, audit, { onlyIfChanged: true }, now)] : []),
  ];
}

/** Credits the creator and takes the cost from the escrow. */
async function payCreator(
  env: Env,
  sessionId: string,
  peakViewers: number,
  actor: StaffActor | null,
  reason?: string | null,
) {
  const db = prismaFor(env);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const session = await db.liveSession.findUniqueOrThrow({
      where: { id: sessionId },
      include: { live: true, creator: { select: { country: true, profiles: { where: { type: "CREATOR" } } } } },
    });
    const { live, creator } = session;
    if (session.payout === "PAID" || session.payout === "REFUSED") fail(409, "Ce live est déjà réglé");
    const minutes = minutesOf(session);
    const remaining = live.budget - live.spent - live.refunded;
    const { cost, earned: due } = live.demo
      ? { cost: 0, earned: 0 }
      : livePayout({
          peakViewers,
          minutes,
          rates: await rates(db, creator!.country),
          cap: Math.min(slotCap(live.budget, live.slots), remaining),
        });
    const level = creator!.profiles[0]?.level ?? 1;
    let earned = due;
    let earnedSoFar: number | null = null;
    if (level < 2 && earned > 0) {
      earnedSoFar = await earningsSoFar(env, session.creatorId!);
      earned = Math.min(earned, Math.max(0, LEVEL1_EARNINGS_CAP - earnedSoFar));
    }
    const payoutReason =
      reason ?? noPayReason(live.demo, minutes, peakViewers) ?? (earned < due ? "Plafond des gains du niveau 1 atteint" : null);
    const now = new Date();
    const [claimed] = await env.DB.batch(
      payStatements(
        env,
        { live, sessionId, payout: session.payout, creatorId: session.creatorId!, earnedSoFar },
        { cost, earned, payoutReason, peakViewers, level, note: `Live « ${live.title} » · ${peakViewers} spectateurs` },
        actor && {
          actor,
          action: "live.payout",
          entity: "LiveSession",
          entityId: sessionId,
          before: { payout: session.payout, peakViewers: session.peakViewers },
          after: { payout: "PAID", peakViewers, cost, earned },
          reason: reason ?? null,
        },
        now,
      ),
    );
    if (claimed.meta.changes === 1) return earned;
  }
  busyOffer();
}

// --- Lives booked by the hour: reading and pay ---------------------------------

/** Last sign of a live on TikTok: viewers, connection or a comment. */
async function lastSign(feed: FeedDb, sessionId: string, lastSeenAt: Date | null) {
  const comment = await feed.liveComment.findFirst({ where: { sessionId }, orderBy: { at: "desc" }, select: { at: true } });
  const times = [lastSeenAt, comment?.at]
    .filter((d): d is Date => Boolean(d))
    .map((d) => Math.min(d.getTime(), Date.now()));
  return times.length ? new Date(Math.max(...times)) : null;
}

/** Minutes of a booked live seen on TikTok, for the session as it is now. */
export async function bookingReadMinutes(env: Env, sessionId: string) {
  const db = prismaFor(env);
  const s = await db.liveSession.findUniqueOrThrow({
    where: { id: sessionId },
    select: { startedAt: true, endedAt: true, lastSeenAt: true },
  });
  return readMinutes({ startedAt: s.startedAt, endedAt: s.endedAt, lastSeenAt: await lastSign(feedDb(env), sessionId, s.lastSeenAt) });
}

/**
 * A booked live is over: the full price from 80 % of the booked time read
 * on TikTok, the share read below. When TikTok could not be read or the
 * audience looks unusual, the team decides first.
 */
async function settleBooking(env: Env, sessionId: string) {
  const db = prismaFor(env);
  const session = await db.liveSession.findUniqueOrThrow({ where: { id: sessionId }, include: { live: true } });
  const { live } = session;
  const creatorId = session.creatorId!;
  const read = await bookingReadMinutes(env, sessionId);
  const sign = await lastSign(feedDb(env), sessionId, session.lastSeenAt);
  if (read >= MIN_PAID_MINUTES) await clearStreak(db, creatorId);
  const flag = audienceFlag({ peakViewers: session.peakViewers, followers: session.followers, spike: Boolean(session.flag) });
  const unread = !sign && minutesOf(session) >= MIN_PAID_MINUTES;
  if (!live.demo && (unread || (flag && read >= MIN_PAID_MINUTES))) {
    const why = unread
      ? "Lecture TikTok impossible : l’équipe vérifie la durée du live"
      : "Audience à vérifier par l’équipe avant paiement";
    if (await toReview(db, sessionId, flag ?? "Live non lu sur TikTok", why)) {
      await notify(env, creatorId, {
        type: "LIVE_UPDATED",
        title: `Live terminé : ${live.title}`,
        body: `${why}. Tu es payé dès sa décision.`,
        link: "/lives",
      });
    }
    return;
  }
  const { earned } = await payBooking(env, sessionId, read, null);
  await complete(env, live.id, new Date());
  await notify(env, creatorId, {
    type: "LIVE_UPDATED",
    title: `Live terminé : ${live.title}`,
    body:
      earned > 0
        ? `${fcfa(earned)} gagnés pour ${Math.round(read)} minutes de live.`
        : live.demo
          ? "Live de démonstration : pas de paiement."
          : `Live de moins de ${MIN_PAID_MINUTES} minutes lu sur TikTok : pas de paiement.`,
    link: "/lives",
  });
}

/** Pays a booked live from its escrow, after Viewzo's share. */
async function payBooking(env: Env, sessionId: string, minutes: number, actor: StaffActor | null, reason?: string | null) {
  const db = prismaFor(env);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const session = await db.liveSession.findUniqueOrThrow({
      where: { id: sessionId },
      include: { live: true, creator: { select: { profiles: { where: { type: "CREATOR" } } } } },
    });
    const { live } = session;
    if (session.payout === "PAID" || session.payout === "REFUSED") fail(409, "Ce live est déjà réglé");
    const booked = (live.endsAt!.getTime() - live.startsAt.getTime()) / 60_000;
    const remaining = live.budget - live.spent - live.refunded;
    const split = live.demo
      ? { cost: 0, earned: 0, fee: 0 }
      : bookingPayout({
          price: Math.min(live.budget, remaining),
          bookedMinutes: booked,
          readMinutes: minutes,
          commissionPct: live.commissionPct ?? 0,
        });
    const level = session.creator!.profiles[0]?.level ?? 1;
    let earned = split.earned;
    let earnedSoFar: number | null = null;
    if (level < 2 && earned > 0) {
      earnedSoFar = await earningsSoFar(env, session.creatorId!);
      earned = Math.min(earned, Math.max(0, LEVEL1_EARNINGS_CAP - earnedSoFar));
    }
    const payoutReason =
      reason ??
      (split.cost === 0
        ? live.demo
          ? "Live de démonstration : pas de paiement."
          : `Moins de ${MIN_PAID_MINUTES} minutes lues sur TikTok`
        : split.cost < live.budget
          ? `${Math.round(minutes)} minutes sur ${Math.round(booked)} : paiement au prorata`
          : earned < split.earned
            ? "Plafond des gains du niveau 1 atteint"
            : null);
    const now = new Date();
    const [claimed] = await env.DB.batch(
      payStatements(
        env,
        { live, sessionId, payout: session.payout, creatorId: session.creatorId!, earnedSoFar },
        {
          cost: split.cost,
          earned,
          payoutReason,
          level,
          note: `Live réservé « ${live.title} » · ${Math.round(minutes)} min`,
        },
        actor && {
          actor,
          action: "live.payout",
          entity: "LiveSession",
          entityId: sessionId,
          before: { payout: session.payout },
          after: { payout: "PAID", minutes, cost: split.cost, earned },
          reason: reason ?? null,
        },
        now,
      ),
    );
    if (claimed.meta.changes === 1) return { cost: split.cost, earned };
  }
  busyOffer();
}

/**
 * The shop cancels a booking: free while the creator has not accepted or a
 * day ahead, half the price to the creator after that.
 */
export async function cancelBooking(env: Env, sellerId: string, liveId: string) {
  const db = prismaFor(env);
  await ownLive(db, sellerId, liveId);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const live = await db.liveSale.findUniqueOrThrow({
      where: { id: liveId },
      include: { sessions: { include: { creator: { select: { profiles: { where: { type: "CREATOR" } } } } } } },
    });
    const session = live.sessions[0];
    if (
      live.mode !== "BOOKING" ||
      live.status !== "ACTIVE" ||
      !session ||
      (session.status !== "INVITED" && session.status !== "ACCEPTED")
    ) {
      fail(409, "Cette réservation ne peut plus être annulée");
    }
    const due = bookingCancelCost({
      price: live.budget,
      startsAt: live.startsAt,
      accepted: session.status === "ACCEPTED",
    });
    const paid = due > 0 && !live.demo;
    let earned = 0;
    let earnedSoFar: number | null = null;
    const level = session.creator?.profiles[0]?.level ?? 1;
    if (paid) {
      earned = bookingSplit(due, live.commissionPct ?? 0).earned;
      if (level < 2) {
        earnedSoFar = await earningsSoFar(env, session.creatorId!);
        earned = Math.min(earned, Math.max(0, LEVEL1_EARNINGS_CAP - earnedSoFar));
      }
    }
    const now = new Date();
    const stamp = dbDate(now);
    const spentNow = paid ? due : 0;
    const refund = refundStatements(env, live, spentNow, stamp);
    const results = await env.DB.batch([
      env.DB.prepare(
        `UPDATE "LiveSale" SET "spent" = "spent" + ?, "status" = 'CANCELLED', "statusReason" = 'Annulée par la boutique',
           "completedAt" = ?, "updatedAt" = ?
         WHERE "id" = ? AND "mode" = 'BOOKING' AND "status" = 'ACTIVE' AND "spent" = ? AND "refunded" = ?
           AND EXISTS (SELECT 1 FROM "LiveSession" WHERE "id" = ? AND "status" = ?)
           ${earnedSoFar === null ? "" : `AND ${EARNINGS_SQL} = ?`}`,
      ).bind(
        spentNow,
        stamp,
        stamp,
        liveId,
        live.spent,
        live.refunded,
        session.id,
        session.status,
        ...(earnedSoFar === null ? [] : [session.creatorId, earnedSoFar]),
      ),
      env.DB.prepare(
        `UPDATE "LiveSession" SET "status" = 'CANCELLED', "cost" = ?, "earned" = ?, "payout" = ?, "payoutReason" = ?, "updatedAt" = ?
         WHERE "id" = ? AND changes() = 1`,
      ).bind(
        due,
        earned,
        due > 0 ? "PAID" : "NONE",
        due > 0 ? "Annulée moins de 24 heures avant le live" : null,
        stamp,
        session.id,
      ),
      ...(earned > 0
        ? [
            transactionStatement(
              env,
              {
                userId: session.creatorId!,
                type: "EARNING",
                amount: earned,
                liveId,
                liveSessionId: session.id,
                note: `Annulation tardive · live « ${live.title} »`,
                availableAt: dbDate(availableAt(level, now)),
              },
              stamp,
              "changes() = 1",
            ),
          ]
        : []),
      ...refund.statements,
    ]);
    if (results[0].meta.changes !== 1) continue;
    await notify(env, session.creatorId!, {
      type: "LIVE_UPDATED",
      title: `Réservation annulée : ${live.title}`,
      body:
        earned > 0
          ? `La boutique a annulé moins de 24 heures avant : ${fcfa(earned)} pour toi.`
          : "La boutique a annulé ce live. Cela ne compte pas contre toi.",
      link: "/lives",
    });
    return { cancelled: true as const, refunded: refund.refunded, kept: due };
  }
  busyOffer();
}

async function earningsSoFar(env: Env, userId: string) {
  const row = await env.DB.prepare(`SELECT ${EARNINGS_SQL} AS total`).bind(userId).first<{ total: number }>();
  return row?.total ?? 0;
}

type OwnSession = Awaited<ReturnType<typeof ownSession>>;

/** The creator answers a booking; refusing gives the shop its money back. */
async function respondBooking(env: Env, userId: string, session: OwnSession, acceptIt: boolean) {
  const db = prismaFor(env);
  if (acceptIt) {
    const ctx = await eligibility(db, userId);
    if (!ctx.eligible) fail(403, ctx.reason ?? "Live indisponible");
  }
  let done = false;
  for (let attempt = 0; attempt < ATTEMPTS && !done; attempt++) {
    const live = await db.liveSale.findUniqueOrThrow({ where: { id: session.liveId } });
    const now = new Date();
    if (live.status !== "ACTIVE" || (live.respondBy && live.respondBy <= now)) {
      fail(409, "Cette réservation n’attend plus ta réponse");
    }
    const stamp = dbDate(now);
    // The booking first: still waiting, and its money as read.
    const open = `"id" = ? AND "status" = 'ACTIVE' AND ("respondBy" IS NULL OR "respondBy" > ?)
      AND EXISTS (SELECT 1 FROM "LiveSession" WHERE "id" = ? AND "status" = 'INVITED')`;
    if (acceptIt) {
      const claimed = await env.DB.prepare(
        `UPDATE "LiveSession" SET "status" = 'ACCEPTED', "acceptedAt" = ?, "updatedAt" = ?
         WHERE "id" = ? AND "status" = 'INVITED'
           AND EXISTS (SELECT 1 FROM "LiveSale" WHERE "id" = ? AND "status" = 'ACTIVE' AND ("respondBy" IS NULL OR "respondBy" > ?))`,
      )
        .bind(stamp, stamp, session.id, session.liveId, stamp)
        .run();
      if (claimed.meta.changes !== 1) fail(409, "Réservation déjà traitée");
      done = true;
      break;
    }
    const refund = refundStatements(env, live, 0, stamp);
    const [claimed] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE "LiveSale" SET "status" = 'CANCELLED', "statusReason" = 'Refusée par le créateur', "completedAt" = ?, "updatedAt" = ?
         WHERE ${open} AND "spent" = ? AND "refunded" = ?`,
      ).bind(stamp, stamp, session.liveId, stamp, session.id, live.spent, live.refunded),
      env.DB.prepare(
        `UPDATE "LiveSession" SET "status" = 'DECLINED', "updatedAt" = ? WHERE "id" = ? AND changes() = 1`,
      ).bind(stamp, session.id),
      ...refund.statements,
    ]);
    if (claimed.meta.changes === 1) done = true;
    else {
      const fresh = await db.liveSession.findUniqueOrThrow({ where: { id: session.id }, select: { status: true } });
      if (fresh.status !== "INVITED") fail(409, "Réservation déjà traitée");
    }
  }
  if (!done) busyOffer();
  const live = await db.liveSale.findUniqueOrThrow({
    where: { id: session.liveId },
    select: { startsAt: true, budget: true },
  });
  await tellSeller(
    env,
    session.liveId,
    acceptIt
      ? `@${session.tiktokUsername} a accepté ta réservation`
      : `@${session.tiktokUsername} a refusé ta réservation : ${fcfa(live.budget)} reviennent sur ton solde`,
    acceptIt ? live.startsAt : undefined,
  );
  return db.liveSession.findUniqueOrThrow({ where: { id: session.id }, select: SESSION_SELECT });
}

/** The creator leaves an accepted booking: refunded, counted as a withdrawal. */
async function withdrawBooking(env: Env, userId: string, session: OwnSession) {
  const db = prismaFor(env);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const live = await db.liveSale.findUniqueOrThrow({ where: { id: session.liveId } });
    const now = new Date();
    const stamp = dbDate(now);
    const refund = refundStatements(env, live, 0, stamp);
    const [claimed] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE "LiveSale" SET "status" = 'CANCELLED', "statusReason" = 'Le créateur s’est retiré', "completedAt" = ?, "updatedAt" = ?
         WHERE "id" = ? AND "status" = 'ACTIVE' AND "spent" = ? AND "refunded" = ?
           AND EXISTS (SELECT 1 FROM "LiveSession" WHERE "id" = ? AND "status" = 'ACCEPTED')`,
      ).bind(stamp, stamp, live.id, live.spent, live.refunded, session.id),
      env.DB.prepare(
        `UPDATE "LiveSession" SET "status" = 'WITHDRAWN', "updatedAt" = ? WHERE "id" = ? AND changes() = 1`,
      ).bind(stamp, session.id),
      ...refund.statements,
      ...penalizeStatements(env, userId, now),
    ]);
    if (claimed.meta.changes === 1) {
      await tellSeller(env, session.liveId, `@${session.tiktokUsername} s’est retiré : ta réservation est remboursée`);
      return { status: "WITHDRAWN" as const, ...(await standingOf(db, userId)) };
    }
    const fresh = await db.liveSession.findUniqueOrThrow({ where: { id: session.id }, select: { status: true } });
    if (fresh.status !== "ACCEPTED") fail(409, "Live déjà commencé");
  }
  busyOffer();
}

/** Bookings the creator did not answer in time: the shop is refunded. */
export async function lapseBookings(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const due = await db.liveSale.findMany({
    where: { mode: "BOOKING", status: "ACTIVE", respondBy: { lte: now }, sessions: { some: { status: "INVITED" } } },
    select: { id: true },
  });
  for (const { id } of due) {
    const live = await db.liveSale.findUniqueOrThrow({ where: { id } });
    const stamp = dbDate(now);
    const refund = refundStatements(env, live, 0, stamp);
    const [claimed] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE "LiveSale" SET "status" = 'CANCELLED', "statusReason" = 'Pas de réponse du créateur sous 12 heures',
           "completedAt" = ?, "updatedAt" = ?
         WHERE "id" = ? AND "status" = 'ACTIVE' AND "spent" = ? AND "refunded" = ?
           AND EXISTS (SELECT 1 FROM "LiveSession" WHERE "liveId" = ? AND "status" = 'INVITED')`,
      ).bind(stamp, stamp, id, live.spent, live.refunded, id),
      // A booking has one session.
      env.DB.prepare(
        `UPDATE "LiveSession" SET "status" = 'DECLINED', "updatedAt" = ?
         WHERE "id" = (SELECT "id" FROM "LiveSession" WHERE "liveId" = ? AND "status" = 'INVITED' LIMIT 1) AND changes() = 1`,
      ).bind(stamp, id),
      ...refund.statements,
    ]);
    // Answered or changed meanwhile: the next run looks again.
    if (claimed.meta.changes !== 1) continue;
    await tellSeller(env, id, "Le créateur n’a pas répondu sous 12 heures : ta réservation est remboursée");
  }
  return due.length;
}

// --- Closing -----------------------------------------------------------------

/**
 * Offers whose period is over: unanswered invitations lapse, accepted lives
 * never started count as withdrawals, and once no live waits for the team the
 * unspent escrow goes back to the advertiser. `stopOverrun` stops the lives
 * still running long after the period (the live reader).
 */
export async function closeDue(
  env: Env,
  now = new Date(),
  stopOverrun?: (sessionId: string, endsAt: Date) => Promise<void>,
) {
  const db = prismaFor(env);
  await lapseBookings(env, now);
  const due = await db.liveSale.findMany({
    where: { mode: { in: ["CREATORS", "BOOKING"] }, status: "ACTIVE", endsAt: { lte: now } },
    select: { id: true, endsAt: true },
  });
  let closed = 0;
  for (const live of due) {
    const sessions = await db.liveSession.findMany({
      where: { liveId: live.id },
      select: { id: true, status: true, creatorId: true },
    });
    if (stopOverrun) {
      for (const s of sessions) {
        if (s.status === "RUNNING") {
          await stopOverrun(s.id, live.endsAt!).catch((err: Error) => console.warn(`Live ${s.id}: ${err.message}`));
        }
      }
    }
    const stamp = dbDate(now);
    const missed = sessions.filter((s) => s.status === "ACCEPTED");
    const statements: Stmt[] = [
      env.DB.prepare(
        `UPDATE "LiveSession" SET "status" = 'DECLINED', "updatedAt" = ? WHERE "liveId" = ? AND "status" = 'INVITED'`,
      ).bind(stamp, live.id),
    ];
    for (const m of missed) {
      statements.push(
        env.DB.prepare(
          `UPDATE "LiveSession" SET "status" = 'MISSED', "updatedAt" = ? WHERE "id" = ? AND "status" = 'ACCEPTED'`,
        ).bind(stamp, m.id),
      );
      if (m.creatorId) statements.push(...penalizeStatements(env, m.creatorId, now));
    }
    const results = await env.DB.batch(statements);
    // Only the creators this run marked: a live started meanwhile is not missed.
    const lapsed: string[] = [];
    let i = 1;
    for (const m of missed) {
      if (results[i].meta.changes === 1 && m.creatorId) lapsed.push(m.creatorId);
      i += m.creatorId ? 3 : 1;
    }
    await notifyMany(env, lapsed, {
      type: "LIVE_UPDATED",
      title: "Live non fait",
      body: `Tu n’as pas fait le live accepté : cela compte comme un retrait (${WITHDRAW_BLOCK_DAYS} jours sans live).`,
      link: "/lives",
    });
    if (await complete(env, live.id, now)) closed += 1;
  }
  return closed;
}

/** Closes an offer once no live runs or waits for the team. */
export async function complete(env: Env, liveId: string, now: Date) {
  const db = prismaFor(env);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const live = await db.liveSale.findUniqueOrThrow({ where: { id: liveId } });
    if (live.status !== "ACTIVE") return false;
    const stamp = dbDate(now);
    const refund = refundStatements(env, live, 0, stamp);
    const results = await env.DB.batch([
      env.DB.prepare(
        `UPDATE "LiveSale" SET "status" = 'COMPLETED', "completedAt" = ?, "updatedAt" = ?
         WHERE "id" = ? AND "status" = 'ACTIVE' AND "spent" = ? AND "refunded" = ?
           AND NOT EXISTS (SELECT 1 FROM "LiveSession" WHERE "liveId" = ? AND ("status" = 'RUNNING' OR "payout" = 'TO_REVIEW'))`,
      ).bind(stamp, stamp, liveId, live.spent, live.refunded, liveId),
      ...refund.statements,
      auditStatement(
        env,
        {
          actor: null,
          action: "live.complete",
          entity: "LiveSale",
          entityId: liveId,
          before: { status: "ACTIVE" },
          after: { status: "COMPLETED", refunded: refund.refunded },
        },
        { onlyIfChanged: true },
        now,
      ),
    ]);
    if (results[0].meta.changes !== 1) {
      const busy = await db.liveSession.count({
        where: { liveId, OR: [{ status: "RUNNING" }, { payout: "TO_REVIEW" }] },
      });
      if (busy) return false;
      continue;
    }
    await notify(env, live.sellerId, {
      type: "LIVE_UPDATED",
      title: `Offre terminée : ${live.title}`,
      body:
        refund.refunded > 0
          ? `${fcfa(live.spent)} payés aux créateurs, ${fcfa(refund.refunded)} non dépensés reviennent sur ton solde.`
          : `${fcfa(live.spent)} payés aux créateurs.`,
      link: `/live/${liveId}`,
    });
    return true;
  }
  return false;
}

// --- Back-office -------------------------------------------------------------

export async function review(env: Env, actor: StaffActor, liveId: string, dto: { status: "ACTIVE" | "REJECTED"; reason?: string }) {
  const db = prismaFor(env);
  const found = await db.liveSale.findUnique({ where: { id: liveId } });
  if (!found) fail(404, "Offre introuvable");
  assertCountry(actor, jsonList(found.countries));
  assertNotSelf(actor, found.sellerId);
  const reason = dto.reason?.trim() || null;
  if (dto.status === "REJECTED" && !reason) fail(400, "Donne la raison du refus");
  const rejected = dto.status === "REJECTED";
  let decided = false;
  for (let attempt = 0; attempt < ATTEMPTS && !decided; attempt++) {
    const live = await db.liveSale.findUniqueOrThrow({ where: { id: liveId } });
    if (live.status !== "PENDING_REVIEW") fail(409, "Offre déjà traitée");
    const now = new Date();
    const stamp = dbDate(now);
    const refund = rejected ? refundStatements(env, live, 0, stamp) : { statements: [], refunded: 0 };
    const [claimed] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE "LiveSale" SET "status" = ?, "statusReason" = ?, "completedAt" = ${rejected ? "?" : `"completedAt"`}, "updatedAt" = ?
         WHERE "id" = ? AND "status" = 'PENDING_REVIEW' AND "spent" = ? AND "refunded" = ?`,
      ).bind(dto.status, reason, ...(rejected ? [stamp] : []), stamp, liveId, live.spent, live.refunded),
      ...refund.statements,
      auditStatement(
        env,
        {
          actor,
          action: rejected ? "live.reject" : "live.approve",
          entity: "LiveSale",
          entityId: liveId,
          before: { status: live.status },
          after: { status: dto.status, refunded: refund.refunded },
          reason,
        },
        { onlyIfChanged: true },
        now,
      ),
    ]);
    decided = claimed.meta.changes === 1;
  }
  if (!decided) busyOffer();
  await notify(env, found.sellerId, {
    type: "LIVE_UPDATED",
    title: rejected ? `Offre refusée : ${found.title}` : `Offre validée : ${found.title}`,
    body: rejected
      ? `${reason} Le budget en séquestre revient sur ton solde.`
      : "Les créateurs peuvent maintenant l’accepter. Tu peux aussi en inviter.",
    link: `/live/${liveId}`,
  });
  if (!rejected) await notifyCreators(env, liveId);
  return db.liveSale.findUniqueOrThrow({ where: { id: liveId }, select: { id: true, status: true, statusReason: true } });
}

/** Tells the creators who may accept an offer that just opened. */
async function notifyCreators(env: Env, liveId: string) {
  const db = prismaFor(env);
  const live = await db.liveSale.findUniqueOrThrow({ where: { id: liveId } });
  const users = await db.user.findMany({
    where: { id: { not: live.sellerId }, ...availableCreators(jsonList(live.countries), new Date()) },
    select: { id: true },
    take: 2000,
  });
  await notifyMany(
    env,
    users.map((u) => u.id),
    {
      type: "LIVE_UPDATED",
      title: `Nouveau live de vente : ${live.title}`,
      body: `${live.slots} place${live.slots > 1 ? "s" : ""}. Accepte et choisis ton heure avant les autres.`,
      link: "/lives",
    },
  );
}

/**
 * The team stops an offer (fraud, complaint); its lives end at once.
 * `detach` ends the reading of a running live (the live reader).
 */
export async function staffCancel(
  env: Env,
  actor: StaffActor,
  liveId: string,
  reason: string,
  detach?: (sessionId: string) => Promise<void>,
) {
  const db = prismaFor(env);
  const found = await db.liveSale.findUnique({
    where: { id: liveId },
    include: { seller: { select: { country: true } }, sessions: true },
  });
  if (!found) fail(404, "Live introuvable");
  assertCountry(actor, found.seller.country);
  assertNotSelf(actor, found.sellerId);
  if (CLOSED.includes(found.status)) fail(409, "Ce live est déjà fini");
  if (detach) {
    for (const s of found.sessions) if (s.status === "RUNNING") await detach(s.id);
  }
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const live = await db.liveSale.findUniqueOrThrow({ where: { id: liveId } });
    if (CLOSED.includes(live.status)) fail(409, "Ce live est déjà fini");
    const now = new Date();
    const stamp = dbDate(now);
    const refund = refundStatements(env, live, 0, stamp);
    const mine = `EXISTS (SELECT 1 FROM "LiveSale" WHERE "id" = ? AND "status" = 'CANCELLED' AND "completedAt" = ?)`;
    const results = await env.DB.batch([
      env.DB.prepare(
        `UPDATE "LiveSale" SET "status" = 'CANCELLED', "statusReason" = ?, "completedAt" = ?, "updatedAt" = ?
         WHERE "id" = ? AND "status" = ? AND "spent" = ? AND "refunded" = ?`,
      ).bind(reason, stamp, stamp, liveId, live.status, live.spent, live.refunded),
      ...refund.statements,
      auditStatement(
        env,
        {
          actor,
          action: "live.cancel",
          entity: "LiveSale",
          entityId: liveId,
          before: { status: live.status },
          after: { status: "CANCELLED", refunded: refund.refunded },
          reason,
        },
        { onlyIfChanged: true },
        now,
      ),
      // Lives waiting for the team are not paid.
      env.DB.prepare(
        `UPDATE "LiveSession" SET "payout" = 'REFUSED', "payoutReason" = ?, "updatedAt" = ?
         WHERE "liveId" = ? AND "payout" = 'TO_REVIEW' AND ${mine}`,
      ).bind(reason, stamp, liveId, liveId, stamp),
      env.DB.prepare(
        `UPDATE "LiveSession" SET "status" = 'CANCELLED', "endedAt" = CASE WHEN "startedAt" IS NULL THEN NULL ELSE ? END,
           "sourceState" = 'stopped', "sourceMessage" = 'Live arrêté par l’équipe Viewzo.', "updatedAt" = ?
         WHERE "liveId" = ? AND "status" IN ('INVITED','ACCEPTED','RUNNING') AND ${mine}
         RETURNING "creatorId"`,
      ).bind(stamp, stamp, liveId, liveId, stamp),
    ]);
    if (results[0].meta.changes !== 1) continue;
    const creators = (results[results.length - 1].results as { creatorId: string | null }[])
      .map((r) => r.creatorId)
      .filter((id): id is string => Boolean(id));
    await notify(env, found.sellerId, {
      type: "LIVE_UPDATED",
      title: `Offre arrêtée : ${found.title}`,
      body: reason,
      link: `/live/${liveId}`,
    });
    await notifyMany(env, creators, {
      type: "LIVE_UPDATED",
      title: `Live arrêté : ${found.title}`,
      body: "L’équipe Viewzo a arrêté cette offre. Cela ne compte pas contre toi.",
      link: "/lives",
    });
    return db.liveSale.findUniqueOrThrow({ where: { id: liveId }, select: { id: true, status: true, statusReason: true } });
  }
  busyOffer();
}

export function staffSessions(db: Db, actor: StaffActor, payout?: LivePayoutStatus) {
  const scope = countryScope(actor);
  return db.liveSession.findMany({
    where: {
      creatorId: { not: null },
      ...(payout ? { payout } : {}),
      ...(scope ? { creator: { country: { in: scope } } } : {}),
    },
    select: {
      ...SESSION_SELECT,
      creator: { select: { id: true, firstName: true, country: true } },
      live: {
        select: {
          id: true,
          title: true,
          demo: true,
          mode: true,
          startsAt: true,
          endsAt: true,
          budget: true,
          seller: { select: { firstName: true, shop: { select: { name: true } } } },
        },
      },
      lastSeenAt: true,
    },
    // As PostgreSQL's DESC: lives not ended yet first.
    orderBy: { endedAt: { sort: "desc", nulls: "first" } },
    take: 200,
  });
}

export interface PayoutDecision {
  decision: "PAY" | "REFUSE";
  peakViewers?: number;
  minutes?: number;
  reason?: string;
}

/** The team decides on a live whose audience looked unusual. */
export async function decidePayout(env: Env, actor: StaffActor, sessionId: string, dto: PayoutDecision) {
  const db = prismaFor(env);
  const session = await db.liveSession.findUnique({
    where: { id: sessionId },
    include: { creator: { select: { country: true } }, live: { select: { title: true, sellerId: true, mode: true } } },
  });
  if (!session || !session.creatorId) fail(404, "Live introuvable");
  assertCountry(actor, session.creator!.country);
  assertNotSelf(actor, session.creatorId);
  assertNotSelf(actor, session.live.sellerId);
  if (session.payout !== "TO_REVIEW") fail(409, "Ce live est déjà réglé");
  const reason = dto.reason?.trim() || null;
  const booking = session.live.mode === "BOOKING";
  let earned = 0;
  if (dto.decision === "PAY" && booking) {
    ({ earned } = await payBooking(env, sessionId, dto.minutes ?? (await bookingReadMinutes(env, sessionId)), actor, reason));
  } else if (dto.decision === "PAY") {
    earned = await payCreator(env, sessionId, dto.peakViewers ?? session.peakViewers, actor, reason);
  } else {
    if (!reason) fail(400, "Donne la raison du refus");
    const now = new Date();
    const [claimed] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE "LiveSession" SET "payout" = 'REFUSED', "payoutReason" = ?, "updatedAt" = ? WHERE "id" = ? AND "payout" = 'TO_REVIEW'`,
      ).bind(reason, dbDate(now), sessionId),
      auditStatement(
        env,
        {
          actor,
          action: "live.payout.refuse",
          entity: "LiveSession",
          entityId: sessionId,
          before: { payout: session.payout },
          after: { payout: "REFUSED" },
          reason,
        },
        { onlyIfChanged: true },
        now,
      ),
    ]);
    if (claimed.meta.changes !== 1) fail(409, "Ce live est déjà réglé");
  }
  await notify(env, session.creatorId, {
    type: "LIVE_UPDATED",
    title: `Live vérifié : ${session.live.title}`,
    body:
      dto.decision === "PAY"
        ? earned > 0
          ? `${fcfa(earned)} gagnés.`
          : (reason ?? "Pas de gain pour ce live.")
        : `Pas de paiement : ${reason}`,
    link: "/lives",
  });
  // The offer may have waited for this decision to close.
  const live = await db.liveSale.findUniqueOrThrow({ where: { id: session.liveId }, select: { status: true, endsAt: true } });
  if (live.status === "ACTIVE" && (booking || (live.endsAt && live.endsAt <= new Date()))) {
    await complete(env, session.liveId, new Date());
  }
  return db.liveSession.findUniqueOrThrow({ where: { id: sessionId }, select: SESSION_SELECT });
}

// --- Helpers -----------------------------------------------------------------

export async function ownSession(db: Db, userId: string, sessionId: string) {
  const session = await db.liveSession.findFirst({
    where: { id: sessionId, creatorId: userId },
    select: { id: true, liveId: true, status: true, tiktokUsername: true, live: { select: { mode: true } } },
  });
  if (!session) fail(404, "Live introuvable");
  return session;
}

export async function tellSeller(env: Env, liveId: string, what: string, at?: Date) {
  const live = await prismaFor(env).liveSale.findUniqueOrThrow({
    where: { id: liveId },
    select: { sellerId: true, title: true },
  });
  const when = at
    ? ` · ${new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(at)} (UTC)`
    : "";
  await notify(env, live.sellerId, {
    type: "LIVE_UPDATED",
    title: live.title,
    body: `${what}${when}.`,
    link: `/live/${liveId}`,
  });
}
