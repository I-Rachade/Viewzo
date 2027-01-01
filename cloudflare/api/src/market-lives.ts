import { Hono } from "hono";
import { publicCache } from "./public-cache";
import { auditStatement } from "./audit";
import { requireAuth, type AuthVars } from "./auth";
import { dbDate, prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { Prisma } from "./generated/prisma/client";
import { bookableCreators, book, cancelBooked, type BookLiveInput } from "./live-bookings";
import { createOffer } from "./live-offers";
import { LATE_START_MS, PRODUCT_FIELDS, PUBLIC_LIVE, publicProduct, SHOP_CARD, shopCard, tiktokLiveUrl, VISIBLE } from "./market";
import { BOOKING_MAX_HOURS, BOOKING_MIN_HOURS } from "./live-billing";
import { isModuleEnabled, requireModule } from "./modules";
import { notifier } from "./notify-queue";
import { accountD1, accountDb, accountDbOf, allAccountD1s } from "./shards";
import { assertCountry, countryScope, MODERATION, requireStaff, type StaffActor, type StaffVars } from "./staff";
import { jsonList } from "./users";
import {
  arrayMaxSize,
  body,
  check,
  each,
  isArray,
  isBoolean,
  isDateString,
  isInt,
  isString,
  isUuid,
  matches,
  max,
  maxLength,
  min,
  minLength,
  uuidParam,
  type Spec,
} from "./validate";

// The lives of the Marché (backend/src/market/market-lives.service.ts): the
// public programme, "Me rappeler", "Programmer mon live" from the shop,
// booking a creator by the hour, and the team's view of the programme.
// Needs the Marché and the live module both switched on.

const DAY_MS = 24 * 3600 * 1000;
// The public programme covers the lives on now and the next 7 days.
const PROGRAMME_DAYS = 7;
// Products shown on a live's card.
const LIVE_PRODUCTS = 12;
// "Me rappeler" sends its notification this long before the live.
export const REMIND_BEFORE_MS = 15 * 60 * 1000;
// "Programmer mon live": at most this far ahead.
const MAX_AHEAD_DAYS = 60;

const SESSION_FIELDS = {
  id: true,
  status: true,
  scheduledAt: true,
  startedAt: true,
  endedAt: true,
  viewers: true,
  tiktokUsername: true,
  creatorId: true,
  live: {
    select: {
      id: true,
      title: true,
      mode: true,
      productIds: true,
      sellerId: true,
      seller: { select: { shop: { select: SHOP_CARD } } },
    },
  },
} as const;

type SessionRow = Prisma.LiveSessionGetPayload<{ select: typeof SESSION_FIELDS }>;

/** The live module answers like a switched-off module when it is off. */
async function assertLivesOn(db: Db) {
  if (!(await isModuleEnabled(db, "LIVE_SALES"))) fail(404, "Fonctionnalité indisponible", { code: "MODULE_OFF" });
}

// --- The public programme ---------------------------------------------------------

function programmeWhere(now: number): Prisma.LiveSessionWhereInput {
  return {
    live: PUBLIC_LIVE,
    OR: [
      { status: "RUNNING" },
      {
        status: "ACCEPTED",
        scheduledAt: { gte: new Date(now - LATE_START_MS), lte: new Date(now + PROGRAMME_DAYS * DAY_MS) },
      },
    ],
  };
}

/** Lives on now, then the next ones in time order. */
export async function programme(env: Env, query: { country?: string }) {
  const db = prismaFor(env);
  await assertLivesOn(db);
  const where = programmeWhere(Date.now());
  if (query.country) {
    where.live = {
      ...PUBLIC_LIVE,
      seller: { shop: { is: { suspendedAt: null, country: query.country.toUpperCase() } } },
    };
  }
  const rows = await db.liveSession.findMany({
    where,
    orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
    take: 200,
    select: SESSION_FIELDS,
  });
  const list = await cards(env, db, rows);
  return { live: list.filter((c) => c.status === "LIVE"), upcoming: list.filter((c) => c.status === "SCHEDULED") };
}

export async function one(env: Env, sessionId: string) {
  const db = prismaFor(env);
  await assertLivesOn(db);
  const row = await db.liveSession.findFirst({ where: { id: sessionId, live: PUBLIC_LIVE }, select: SESSION_FIELDS });
  if (!row) fail(404, "Live introuvable");
  const [card] = await cards(env, db, [row]);
  return card;
}

/** Each live with its shop and the products it puts forward. */
async function cards(env: Env, db: Db, rows: SessionRow[]) {
  const sellerIds = [...new Set(rows.map((r) => r.live.sellerId))];
  const products = await db.liveProduct.findMany({
    where: { ...VISIBLE, sellerId: { in: sellerIds } },
    orderBy: [{ orders: "desc" }, { createdAt: "desc" }],
    select: { ...PRODUCT_FIELDS, sellerId: true },
  });
  const creatorIds = rows.map((r) => r.creatorId).filter((id): id is string => Boolean(id));
  const creators = creatorIds.length
    ? await db.user.findMany({ where: { id: { in: creatorIds } }, select: { id: true, firstName: true } })
    : [];
  return rows.map((r) => {
    const shop = r.live.seller.shop!;
    const chosen = jsonList(r.live.productIds);
    const own = products.filter((p) => p.sellerId === r.live.sellerId && (!chosen.length || chosen.includes(p.id)));
    const running = r.status === "RUNNING";
    const creator = creators.find((c) => c.id === r.creatorId);
    return {
      id: r.id,
      title: r.live.title,
      status: running ? ("LIVE" as const) : ("SCHEDULED" as const),
      at: (running ? r.startedAt : r.scheduledAt) ?? r.scheduledAt,
      viewers: running ? (r.viewers ?? null) : null,
      host: {
        kind: r.creatorId ? ("CREATOR" as const) : ("SHOP" as const),
        name: creator?.firstName ?? null,
        tiktokUsername: r.tiktokUsername,
        tiktokUrl: tiktokLiveUrl(r.tiktokUsername),
      },
      shop: shopCard(env, shop),
      productCount: own.length,
      products: own.slice(0, LIVE_PRODUCTS).map((p) => publicProduct(env, p, shop)),
    };
  });
}

// --- "Me rappeler" ------------------------------------------------------------------

export async function remind(env: Env, userId: string, sessionId: string) {
  const db = prismaFor(env);
  await assertLivesOn(db);
  const session = await db.liveSession.findFirst({
    where: { id: sessionId, ...programmeWhere(Date.now()) },
    select: { id: true, status: true },
  });
  if (!session) fail(404, "Live introuvable");
  if (session.status === "RUNNING") fail(409, "Ce live a déjà commencé");
  // INSERT OR IGNORE: two presses keep one reminder.
  await accountD1(env, userId)
    .prepare(
      `INSERT INTO "LiveReminder" ("id", "sessionId", "userId", "createdAt") VALUES (?, ?, ?, ?) ON CONFLICT ("sessionId", "userId") DO NOTHING`,
    )
    .bind(crypto.randomUUID(), sessionId, userId, dbDate(new Date()))
    .run();
  return { reminded: true };
}

export async function forget(env: Env, userId: string, sessionId: string) {
  await accountDb(env, userId).liveReminder.deleteMany({ where: { sessionId, userId } });
  return { reminded: false };
}

/** Lives the user asked to be reminded of, still to come. */
export async function myReminders(env: Env, userId: string) {
  const rows = await accountDb(env, userId).liveReminder.findMany({ where: { userId, sentAt: null }, select: { sessionId: true } });
  return rows.map((r) => r.sessionId);
}

/** Sends the notifications due: 15 minutes before, or once it starts. Every minute. */
export async function sendLiveReminders(env: Env, now = Date.now()) {
  // The lives that are due, in the common base; the reminders, in the base of
  // each account (src/shards.ts).
  const sessions = await prismaFor(env).liveSession.findMany({
    where: {
      live: PUBLIC_LIVE,
      OR: [
        { status: "RUNNING" },
        { status: "ACCEPTED", scheduledAt: { gte: new Date(now - LATE_START_MS), lte: new Date(now + REMIND_BEFORE_MS) } },
      ],
    },
    take: 200,
    select: {
      id: true,
      status: true,
      live: { select: { title: true, seller: { select: { shop: { select: { name: true } } } } } },
    },
  });
  if (!sessions.length) return 0;
  const byId = new Map(sessions.map((s) => [s.id, s]));
  let sent = 0;
  const out = notifier(env);
  try {
    for (const d1 of allAccountD1s(env)) {
      const db = accountDbOf(d1);
      const due = await db.liveReminder.findMany({
        where: { sentAt: null, sessionId: { in: [...byId.keys()] } },
        take: 500,
        select: { id: true, userId: true, sessionId: true },
      });
      for (const r of due) {
        // Mark first, so two runs never send the same reminder twice.
        const marked = await db.liveReminder.updateMany({ where: { id: r.id, sentAt: null }, data: { sentAt: new Date(now) } });
        if (!marked.count) continue;
        const session = byId.get(r.sessionId)!;
        const shop = session.live.seller.shop?.name ?? "";
        const running = session.status === "RUNNING";
        await out.add(r.userId, {
          type: "LIVE_REMINDER",
          title: running ? `${shop} est en direct` : `${shop} passe en live dans 15 minutes`,
          body: session.live.title,
          link: `/marche/lives/${session.id}`,
        });
        sent++;
      }
    }
  } finally {
    await out.flush();
  }
  return sent;
}

// --- The seller ---------------------------------------------------------------------

/** The seller's lives with what each one brought in on the Marché. */
export async function mine(env: Env, sellerId: string) {
  const db = prismaFor(env);
  await assertLivesOn(db);
  const lives = await db.liveSale.findMany({
    where: { sellerId },
    orderBy: { startsAt: "desc" },
    take: 50,
    select: {
      id: true,
      title: true,
      mode: true,
      status: true,
      startsAt: true,
      endsAt: true,
      public: true,
      hiddenAt: true,
      hiddenReason: true,
      productIds: true,
      statusReason: true,
      budget: true,
      hourlyRate: true,
      respondBy: true,
      sessions: {
        orderBy: { scheduledAt: "asc" },
        select: {
          id: true,
          status: true,
          scheduledAt: true,
          startedAt: true,
          endedAt: true,
          peakViewers: true,
          tiktokUsername: true,
          cost: true,
          payout: true,
          payoutReason: true,
          creator: { select: { firstName: true } },
          _count: { select: { leads: true, reminders: true } },
        },
      },
    },
  });
  const sessionIds = lives.flatMap((l) => l.sessions.map((s) => s.id));
  const totals = sessionIds.length
    ? await db.marketInquiry.findMany({
        where: { sessionId: { in: sessionIds } },
        select: { sessionId: true, unitPrice: true, quantity: true },
      })
    : [];
  return lives.map(({ budget, hourlyRate, respondBy, productIds, ...l }) => ({
    ...l,
    productIds: jsonList(productIds),
    // A creator's live booked by the hour: price, answer, what it cost.
    booking:
      l.mode === "BOOKING"
        ? {
            price: budget,
            hourlyRate: hourlyRate ?? 0,
            respondBy,
            creator: l.sessions[0]?.creator?.firstName ?? null,
            cost: l.sessions[0]?.cost ?? 0,
            payout: l.sessions[0]?.payout ?? null,
            payoutReason: l.sessions[0]?.payoutReason ?? null,
          }
        : null,
    sessions: l.sessions.map(({ _count, ...s }) => {
      const own = totals.filter((t) => t.sessionId === s.id);
      return {
        ...s,
        leads: _count.leads,
        reminders: _count.reminders,
        orders: own.length,
        ordersTotal: own.reduce((sum, t) => sum + t.unitPrice * t.quantity, 0),
        tiktokUrl: tiktokLiveUrl(s.tiktokUsername),
      };
    }),
  }));
}

// --- Booking a creator by the hour -------------------------------------------------

export async function creatorsToBook(env: Env, sellerId: string) {
  const db = prismaFor(env);
  await assertLivesOn(db);
  return bookableCreators(db, sellerId);
}

export async function bookCreator(env: Env, sellerId: string, dto: BookLiveInput) {
  await assertLivesOn(prismaFor(env));
  return book(env, sellerId, dto);
}

export async function cancelBooking(env: Env, sellerId: string, liveId: string) {
  await assertLivesOn(prismaFor(env));
  return cancelBooked(env, sellerId, liveId);
}

export interface ScheduleInput {
  title: string;
  startsAt: string;
  tiktokUsername?: string;
  productIds?: string[];
  public?: boolean;
}

/** "Programmer mon live": the seller's own live, from their shop. */
export async function schedule(env: Env, sellerId: string, dto: ScheduleInput) {
  const db = prismaFor(env);
  await assertLivesOn(db);
  const shop = await db.shop.findUnique({
    where: { ownerId: sellerId },
    select: { whatsapp: true, tiktok: true, suspendedAt: true },
  });
  if (!shop) fail(400, "Crée d’abord ta boutique");
  if (shop.suspendedAt) fail(409, "Ta boutique est suspendue");
  const tiktok = (dto.tiktokUsername ?? shop.tiktok ?? "").replace(/^@/, "").trim();
  if (!tiktok) fail(400, "Indique ton compte TikTok");
  const startsAt = new Date(dto.startsAt);
  const now = Date.now();
  if (startsAt.getTime() < now - 5 * 60 * 1000) fail(400, "Choisis une heure à venir");
  if (startsAt.getTime() > now + MAX_AHEAD_DAYS * DAY_MS) {
    fail(400, `Programme ton live au plus ${MAX_AHEAD_DAYS} jours à l’avance`);
  }
  if (dto.productIds?.length) {
    const visible = await db.liveProduct.count({ where: { id: { in: dto.productIds }, sellerId, ...VISIBLE } });
    if (visible !== new Set(dto.productIds).size) fail(400, "Choisis des produits publiés sur le Marché");
  }
  const created = await createOffer(env, sellerId, {
    title: dto.title,
    mode: "SELF",
    whatsapp: shop.whatsapp,
    startsAt: startsAt.toISOString(),
    tiktokUsername: tiktok,
    productIds: dto.productIds ?? [],
  });
  if (dto.public === false) {
    await db.liveSale.update({ where: { id: created.id }, data: { public: false }, select: { id: true } });
  }
  const serviceFee = "serviceFee" in created ? created.serviceFee : null;
  return { id: created.id, serviceFee: serviceFee ?? 0 };
}

export async function setPublic(env: Env, sellerId: string, liveId: string, value: boolean) {
  const db = prismaFor(env);
  await assertLivesOn(db);
  const found = await db.liveSale.updateMany({ where: { id: liveId, sellerId }, data: { public: value } });
  if (!found.count) fail(404, "Live introuvable");
  return { id: liveId, public: value };
}

// --- Back-office --------------------------------------------------------------------

/** Every live of the programme, the ones taken out of it included. */
export async function staffProgramme(db: Db, actor: StaffActor) {
  const now = Date.now();
  const scope = countryScope(actor);
  const rows = await db.liveSession.findMany({
    where: {
      live: {
        status: "ACTIVE",
        public: true,
        demo: false,
        seller: { shop: { is: scope ? { country: { in: scope } } : {} } },
      },
      OR: [
        { status: "RUNNING" },
        {
          status: "ACCEPTED",
          scheduledAt: { gte: new Date(now - LATE_START_MS), lte: new Date(now + PROGRAMME_DAYS * DAY_MS) },
        },
      ],
    },
    orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
    take: 300,
    select: {
      id: true,
      status: true,
      scheduledAt: true,
      startedAt: true,
      tiktokUsername: true,
      creatorId: true,
      live: {
        select: {
          id: true,
          title: true,
          hiddenAt: true,
          hiddenReason: true,
          seller: { select: { shop: { select: { slug: true, name: true, country: true } } } },
        },
      },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    liveId: r.live.id,
    title: r.live.title,
    status: r.status,
    at: r.startedAt ?? r.scheduledAt,
    tiktokUsername: r.tiktokUsername,
    tiktokUrl: tiktokLiveUrl(r.tiktokUsername),
    byCreator: Boolean(r.creatorId),
    shop: r.live.seller.shop,
    hiddenAt: r.live.hiddenAt,
    hiddenReason: r.live.hiddenReason,
  }));
}

/** Takes a live out of the public programme, or puts it back; with its journal entry. */
export async function setHidden(env: Env, actor: StaffActor, liveId: string, hide: boolean, reason: string) {
  const live = await prismaFor(env).liveSale.findUnique({
    where: { id: liveId },
    select: { id: true, hiddenAt: true, seller: { select: { shop: { select: { country: true } } } } },
  });
  const country = live?.seller.shop?.country;
  if (!live || !country) fail(404, "Live introuvable");
  assertCountry(actor, country);
  const now = new Date();
  const after = { hiddenAt: hide ? now : null, hiddenReason: hide ? reason : null };
  await env.DB.batch([
    env.DB.prepare(`UPDATE "LiveSale" SET "hiddenAt" = ?, "hiddenReason" = ?, "updatedAt" = ? WHERE "id" = ?`).bind(
      after.hiddenAt && dbDate(after.hiddenAt),
      after.hiddenReason,
      dbDate(now),
      liveId,
    ),
    auditStatement(
      env,
      {
        actor,
        action: hide ? "market.live.hide" : "market.live.show",
        entity: "LiveSale",
        entityId: liveId,
        before: { hiddenAt: live.hiddenAt },
        after,
        reason,
      },
      {},
      now,
    ),
  ]);
  return { id: liveId, ...after };
}

// --- Routes -------------------------------------------------------------------------

/** GET /market/lives and /market/lives/:id: the public programme. */
export const marketLives = new Hono<{ Bindings: Env }>();
marketLives.use("*", requireModule("MARKETPLACE"));

// Lives start and end: the programme is kept 30 s only (src/public-cache.ts).
marketLives.get("/", publicCache(30), async (c) => {
  const query = check<{ country?: string }>(c.req.query(), { country: { optional: true, rules: [matches(/^[A-Za-z]{2}$/)] } });
  return c.json(await programme(c.env, query));
});
marketLives.get("/:id", publicCache(30), async (c) => c.json(await one(c.env, uuidParam(c.req.param("id")))));

/** Under /me/market: reminders (any signed-in user), the seller's lives and bookings. */
export const sellerLives = new Hono<{ Bindings: Env; Variables: AuthVars }>();
sellerLives.use("/reminders/*", requireAuth, requireModule("MARKETPLACE"));
sellerLives.use("/reminders", requireAuth, requireModule("MARKETPLACE"));
sellerLives.use("/lives/*", requireAuth, requireModule("MARKETPLACE"));
sellerLives.use("/lives", requireAuth, requireModule("MARKETPLACE"));
sellerLives.use("/creators", requireAuth, requireModule("MARKETPLACE"));
sellerLives.use("/bookings/*", requireAuth, requireModule("MARKETPLACE"));
sellerLives.use("/bookings", requireAuth, requireModule("MARKETPLACE"));

sellerLives.get("/reminders", async (c) => c.json(await myReminders(c.env, c.var.userId)));
sellerLives.post("/reminders/:sessionId", async (c) =>
  c.json(await remind(c.env, c.var.userId, uuidParam(c.req.param("sessionId")))),
);
sellerLives.delete("/reminders/:sessionId", async (c) =>
  c.json(await forget(c.env, c.var.userId, uuidParam(c.req.param("sessionId")))),
);

const productIdsRule = { optional: true, rules: [isArray, arrayMaxSize(50), each(isUuid)] };

const scheduleSpec: Spec = {
  title: { rules: [isString, minLength(3), maxLength(80)] },
  startsAt: { rules: [isDateString] },
  tiktokUsername: { optional: true, rules: [isString, matches(/^@?[A-Za-z0-9._]{2,24}$/, "Nom d’utilisateur TikTok invalide")] },
  productIds: productIdsRule,
  public: { optional: true, rules: [isBoolean] },
};

sellerLives.get("/lives", async (c) => c.json(await mine(c.env, c.var.userId)));
sellerLives.post("/lives", async (c) =>
  c.json(await schedule(c.env, c.var.userId, await body<ScheduleInput>(c, scheduleSpec)), 201),
);
sellerLives.patch("/lives/:id", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ public: boolean }>(c, { public: { rules: [isBoolean] } });
  return c.json(await setPublic(c.env, c.var.userId, id, dto.public));
});

const bookSpec: Spec = {
  creatorId: { rules: [isUuid] },
  startsAt: { rules: [isDateString] },
  hours: { rules: [isInt, min(BOOKING_MIN_HOURS), max(BOOKING_MAX_HOURS)] },
  title: { rules: [isString, minLength(3), maxLength(80)] },
  productIds: productIdsRule,
};

sellerLives.get("/creators", async (c) => c.json(await creatorsToBook(c.env, c.var.userId)));
sellerLives.post("/bookings", async (c) =>
  c.json(await bookCreator(c.env, c.var.userId, await body<BookLiveInput>(c, bookSpec)), 201),
);
sellerLives.post("/bookings/:id/cancel", async (c) =>
  c.json(await cancelBooking(c.env, c.var.userId, uuidParam(c.req.param("id")))),
);

/** /staff/market/lives: the programme for the team; moderation hides a live. */
export const staffLives = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffLives.use("*", requireAuth);

const reasonSpec: Spec = { reason: { rules: [isString, minLength(5), maxLength(500)] } };

staffLives.get("/", requireStaff(), requireModule("MARKETPLACE"), async (c) =>
  c.json(await staffProgramme(prismaFor(c.env), c.var.staff)),
);
staffLives.post("/:id/hide", requireStaff(MODERATION), requireModule("MARKETPLACE"), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ reason: string }>(c, reasonSpec);
  return c.json(await setHidden(c.env, c.var.staff, id, true, dto.reason));
});
staffLives.post("/:id/show", requireStaff(MODERATION), requireModule("MARKETPLACE"), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ reason: string }>(c, reasonSpec);
  return c.json(await setHidden(c.env, c.var.staff, id, false, dto.reason));
});
