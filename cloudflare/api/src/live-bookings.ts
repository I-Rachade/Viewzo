import { randomUUID } from "node:crypto";
import { dbDate, insertStatement, prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { Prisma } from "./generated/prisma/client";
import {
  BOOKING_ANSWER_MS,
  BOOKING_LEAD_MS,
  BOOKING_MAX_AHEAD_DAYS,
  bookingSplit,
  countryZone,
  fitsWindows,
  MIN_LIVE_FOLLOWERS,
  validWindows,
  type BookingWindow,
} from "./live-billing";
import { cancelBooking, eligibility, rates } from "./live-offers";
import { notify } from "./notifications";
import { jsonList } from "./users";
import { balance } from "./wallet";
import { fcfa } from "./french";

// Lives booked by the hour (backend/src/live/live-bookings.service.ts): the
// creators' agenda and price, the list shops choose from, and the booking
// with its money in escrow. Answering, the live itself and the money
// afterwards are in live-offers.ts.

const DAY_MS = 24 * 3600 * 1000;
const HOUR_MS = 3600 * 1000;
const BUSY_SQL = `'INVITED','ACCEPTED','RUNNING'`;

// Market products a booked live may show: published, active, not hidden.
const VISIBLE_PRODUCT = { active: true, published: true, hiddenAt: null };

const asWindows = (json: unknown) => (Array.isArray(json) ? (json as BookingWindow[]) : []);

// --- Creator -----------------------------------------------------------------

export async function availability(db: Db, userId: string) {
  const [row, user] = await Promise.all([
    db.liveAvailability.findUnique({ where: { userId } }),
    db.user.findUniqueOrThrow({ where: { id: userId }, select: { country: true } }),
  ]);
  const r = await rates(db, user.country);
  return {
    hourlyRate: row?.hourlyRate ?? null,
    windows: asWindows(row?.windows),
    active: row?.active ?? false,
    zone: countryZone(user.country),
    limits: { min: r.bookingMinRate, max: r.bookingMaxRate, commission: r.bookingCommission },
  };
}

export async function setAvailability(
  db: Db,
  userId: string,
  dto: { hourlyRate: number; windows: unknown[]; active?: boolean },
) {
  if (!validWindows(dto.windows)) fail(400, "Créneaux invalides");
  const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { country: true } });
  const r = await rates(db, user.country);
  if (dto.hourlyRate < r.bookingMinRate || dto.hourlyRate > r.bookingMaxRate) {
    fail(400, `Le prix de l’heure va de ${fcfa(r.bookingMinRate)} à ${fcfa(r.bookingMaxRate)}`);
  }
  const active = dto.active ?? true;
  if (active) {
    const ctx = await eligibility(db, userId);
    if (!ctx.eligible) fail(403, ctx.reason ?? "Live indisponible");
  }
  const windows = dto.windows as unknown as Prisma.InputJsonValue;
  await db.liveAvailability.upsert({
    where: { userId },
    create: { userId, hourlyRate: dto.hourlyRate, windows, active },
    update: { hourlyRate: dto.hourlyRate, windows, active },
  });
  return availability(db, userId);
}

// --- Shop --------------------------------------------------------------------

/** Creators a shop can book: open agenda, eligible, in the shop's country. */
export async function bookableCreators(db: Db, sellerId: string) {
  const shop = await shopOf(db, sellerId);
  const now = new Date();
  const rows = await db.liveAvailability.findMany({
    where: {
      active: true,
      userId: { not: sellerId },
      user: {
        country: shop.country,
        profiles: { some: { type: "CREATOR" } },
        skills: { taskTypes: { contains: JSON.stringify("LIVE_SELLING") } },
        accounts: { some: { network: "TIKTOK", status: "ELIGIBLE", followers: { gte: MIN_LIVE_FOLLOWERS } } },
        OR: [
          { liveStanding: { is: null } },
          { liveStanding: { bannedAt: null, OR: [{ blockedUntil: null }, { blockedUntil: { lte: now } }] } },
        ],
      },
    },
    select: {
      hourlyRate: true,
      windows: true,
      user: {
        select: {
          id: true,
          firstName: true,
          country: true,
          skills: { select: { specialties: true, exampleLinks: true } },
          accounts: {
            where: { network: "TIKTOK", status: "ELIGIBLE" },
            select: { handleKey: true, followers: true },
            orderBy: { followers: "desc" },
            take: 1,
          },
          _count: { select: { liveSessions: { where: { status: "ENDED", earned: { gt: 0 } } } } },
        },
      },
    },
    take: 200,
  });
  return rows
    .map((r) => ({
      id: r.user.id,
      firstName: r.user.firstName,
      country: r.user.country,
      zone: countryZone(r.user.country),
      tiktokUsername: r.user.accounts[0]?.handleKey ?? "",
      followers: r.user.accounts[0]?.followers ?? 0,
      specialties: jsonList(r.user.skills?.specialties ?? "[]"),
      exampleLinks: jsonList(r.user.skills?.exampleLinks ?? "[]"),
      livesDone: r.user._count.liveSessions,
      hourlyRate: r.hourlyRate,
      windows: asWindows(r.windows),
    }))
    .filter((c) => c.windows.length > 0)
    .sort((a, b) => b.followers - a.followers);
}

export interface BookLiveInput {
  creatorId: string;
  startsAt: string;
  hours: number;
  title: string;
  productIds?: string[];
}

/**
 * Books a creator's live: the price goes in escrow, the creator answers. The
 * insert of the booking checks that the creator is still free at that hour;
 * the escrow after it is refused by the trigger Transaction_no_overdraft if
 * the shop's balance fell meanwhile, and then nothing is saved.
 */
export async function book(env: Env, sellerId: string, dto: BookLiveInput) {
  const db = prismaFor(env);
  const shop = await shopOf(db, sellerId);
  if (dto.creatorId === sellerId) fail(403, "Tu ne peux pas te réserver toi-même");
  const startsAt = new Date(dto.startsAt);
  const endsAt = new Date(startsAt.getTime() + dto.hours * HOUR_MS);
  const now = Date.now();
  if (startsAt.getTime() < now + BOOKING_LEAD_MS) fail(400, "Réserve au moins 24 heures avant le live");
  if (startsAt.getTime() > now + BOOKING_MAX_AHEAD_DAYS * DAY_MS) {
    fail(400, `Réserve au plus ${BOOKING_MAX_AHEAD_DAYS} jours à l’avance`);
  }
  const productIds = [...new Set(dto.productIds ?? [])];
  if (productIds.length) {
    const visible = await db.liveProduct.count({ where: { id: { in: productIds }, sellerId, ...VISIBLE_PRODUCT } });
    if (visible !== productIds.length) fail(400, "Choisis des produits publiés sur le Marché");
  }
  const ctx = await eligibility(db, dto.creatorId);
  const agenda = await db.liveAvailability.findUnique({ where: { userId: dto.creatorId } });
  if (!ctx.eligible || !ctx.tiktok || !agenda?.active) fail(409, "Ce créateur ne prend pas de réservation");
  if (ctx.country !== shop.country) fail(403, "Ce créateur n’est pas dans ton pays");
  if (!fitsWindows(asWindows(agenda.windows), startsAt, dto.hours, countryZone(ctx.country))) {
    fail(400, "Ce créateur n’est pas disponible à cette heure");
  }
  const r = await rates(db, ctx.country);
  const price = agenda.hourlyRate * dto.hours;
  const short = async () => {
    const available = await balance(db, sellerId);
    if (available < price) fail(400, `Solde insuffisant : recharge ${fcfa(price - available)}`);
  };
  await short();

  const liveId = randomUUID();
  const sessionId = randomUUID();
  const created = new Date();
  const stamp = dbDate(created);
  const respondBy = new Date(Math.min(now + BOOKING_ANSWER_MS, startsAt.getTime()));
  const title = dto.title.trim();
  // The creator's lives that would overlap: a booked one at the same time,
  // or an offer's live planned within the hour before.
  const clash = `EXISTS (SELECT 1 FROM "LiveSession" s JOIN "LiveSale" l ON l."id" = s."liveId"
    WHERE s."creatorId" = ? AND s."status" IN (${BUSY_SQL}) AND (
      (l."mode" = 'BOOKING' AND l."startsAt" < ? AND l."endsAt" > ?)
      OR (l."mode" = 'CREATORS' AND s."scheduledAt" > ? AND s."scheduledAt" < ?)))`;
  let results: D1Result[];
  try {
    results = await env.DB.batch([
      insertStatement(
        env,
        "LiveSale",
        {
          id: liveId,
          sellerId,
          title,
          mode: "BOOKING",
          whatsapp: shop.whatsapp,
          startsAt,
          endsAt,
          slots: 1,
          countries: [ctx.country],
          demo: false,
          productIds,
          budget: price,
          fundedAt: created,
          spent: 0,
          refunded: 0,
          hourlyRate: agenda.hourlyRate,
          commissionPct: r.bookingCommission,
          respondBy,
          status: "ACTIVE",
          public: true,
          createdAt: stamp,
          updatedAt: stamp,
        },
        `NOT ${clash}`,
        [dto.creatorId, dbDate(endsAt), dbDate(startsAt), dbDate(new Date(startsAt.getTime() - HOUR_MS)), dbDate(endsAt)],
      ),
      insertStatement(
        env,
        "LiveSession",
        {
          id: sessionId,
          liveId,
          creatorId: dto.creatorId,
          tiktokUsername: ctx.tiktok.username,
          followers: ctx.tiktok.followers,
          status: "INVITED",
          scheduledAt: startsAt,
          invitedAt: created,
          peakViewers: 0,
          payout: "NONE",
          earned: 0,
          cost: 0,
          createdAt: stamp,
          updatedAt: stamp,
        },
        "changes() = 1",
      ),
      insertStatement(
        env,
        "Transaction",
        {
          id: randomUUID(),
          userId: sellerId,
          type: "ESCROW",
          amount: -price,
          currency: "XOF",
          status: "COMPLETED",
          availableAt: stamp,
          frozen: false,
          liveId,
          note: `Séquestre live réservé « ${title} »`,
          createdAt: stamp,
          updatedAt: stamp,
        },
        "changes() = 1",
      ),
    ]);
  } catch (e) {
    if (String(e).includes("INSUFFICIENT_BALANCE")) {
      await short();
      fail(400, "Solde insuffisant");
    }
    throw e;
  }
  if (results[0].meta.changes !== 1) fail(409, "Ce créateur a déjà un live à cette heure");
  const earning = bookingSplit(price, r.bookingCommission).earned;
  await notify(env, dto.creatorId, {
    type: "LIVE_UPDATED",
    title: `${shop.name} veut réserver ton live`,
    body: `${dto.hours} h · ${fcfa(earning)} pour toi. Réponds sous 12 heures.`,
    link: "/lives",
  });
  return { id: liveId, price, respondBy, startsAt };
}

export async function cancelBooked(env: Env, sellerId: string, liveId: string) {
  const live = await prismaFor(env).liveSale.findFirst({
    where: { id: liveId, sellerId, mode: "BOOKING" },
    select: { id: true },
  });
  if (!live) fail(404, "Réservation introuvable");
  return cancelBooking(env, sellerId, liveId);
}

async function shopOf(db: Db, sellerId: string) {
  const shop = await db.shop.findUnique({
    where: { ownerId: sellerId },
    select: { name: true, country: true, whatsapp: true, suspendedAt: true },
  });
  if (!shop) fail(400, "Crée d’abord ta boutique");
  if (shop.suspendedAt) fail(409, "Ta boutique est suspendue");
  return shop;
}
