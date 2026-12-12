import { createExecutionContext, createScheduledController, env, SELF, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import worker from "../src/index";
import { sendLiveReminders } from "../src/market-lives";
import { makeUser, tokenFor } from "./helpers";

// Lot 8b: the lives of the Marché (programme, reminders, a shop's own live,
// booking a creator by the hour, the team's view).

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const db = () => prismaFor(env);
const day = 86_400_000;
const minute = 60_000;
const setModule = (key: string, enabled: boolean) =>
  db().platformModule.upsert({ where: { key }, create: { key, enabled }, update: { enabled } });

async function seller(balance = 0) {
  const { user, email } = await makeUser({ balance });
  await db().userProfile.create({ data: { userId: user.id, type: "ADVERTISER", level: 1 } });
  const token = await tokenFor(email);
  const shop = await db().shop.create({
    data: {
      ownerId: user.id,
      slug: `boutique-${crypto.randomUUID().slice(0, 8)}`,
      name: "Chez Ama",
      country: "TG",
      whatsapp: "+22890000000",
      tiktok: "chez.ama",
    },
  });
  const category = await db().marketCategory.create({ data: { id: `cat-${crypto.randomUUID().slice(0, 8)}`, name: "Mode" } });
  const product = await db().liveProduct.create({
    data: { sellerId: user.id, name: "Sac en cuir", price: 12_000, published: true, active: true, categoryId: category.id },
  });
  return { user, token, shop, product };
}

async function staff(role = "SUPER_ADMIN") {
  const { email } = await makeUser({ staffRole: role });
  return tokenFor(email);
}

beforeEach(async () => {
  await setModule("MARKETPLACE", true);
  await setModule("LIVE_SALES", true);
  await db().allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
});

describe("the Marché's lives", () => {
  it("lets a shop programme its own live with chosen products", async () => {
    const s = await seller();
    const other = await db().liveProduct.create({ data: { sellerId: s.user.id, name: "Brouillon", price: 1, published: false } });
    const at = new Date(Date.now() + 2 * 3600_000).toISOString();
    expect((await call("POST", "/me/market/lives", s.token, { title: "Soldes", startsAt: at, productIds: [other.id] })).status).toBe(400);
    expect((await call("POST", "/me/market/lives", s.token, { title: "Soldes", startsAt: new Date(Date.now() + 90 * day).toISOString() })).status).toBe(400);
    expect((await call("POST", "/me/market/lives", s.token, { title: "Soldes", startsAt: at, tiktokUsername: "pas bon!" })).status).toBe(400);

    const created = await call("POST", "/me/market/lives", s.token, { title: "Soldes", startsAt: at, productIds: [s.product.id] });
    expect(created.status).toBe(201);
    expect(created.body.serviceFee).toBeGreaterThanOrEqual(0);

    const programme = await call("GET", "/market/lives?country=tg");
    const card = programme.body.upcoming.find((c: any) => c.title === "Soldes" && c.shop.slug === s.shop.slug);
    expect(card).toMatchObject({
      status: "SCHEDULED",
      host: { kind: "SHOP", tiktokUsername: "chez.ama", tiktokUrl: "https://www.tiktok.com/@chez.ama/live" },
      productCount: 1,
      products: [{ id: s.product.id }],
    });
    expect((await call("GET", `/market/lives/${card.id}`)).body.id).toBe(card.id);

    const mine = await call("GET", "/me/market/lives", s.token);
    expect(mine.body[0]).toMatchObject({ id: created.body.id, mode: "SELF", productIds: [s.product.id], booking: null });
    expect(mine.body[0].sessions[0]).toMatchObject({ orders: 0, ordersTotal: 0, reminders: 0 });

    // Taken out of the programme by the seller.
    expect((await call("PATCH", `/me/market/lives/${created.body.id}`, s.token, { public: false })).body).toEqual({
      id: created.body.id,
      public: false,
    });
    expect((await call("GET", `/market/lives/${card.id}`)).status).toBe(404);
    const stranger = await seller();
    expect((await call("PATCH", `/me/market/lives/${created.body.id}`, stranger.token, { public: true })).status).toBe(404);
  });

  it("reminds signed-in visitors once, before the live", async () => {
    const s = await seller();
    const at = new Date(Date.now() + 10 * minute).toISOString();
    const created = await call("POST", "/me/market/lives", s.token, { title: "Live du soir", startsAt: at });
    const session = await db().liveSession.findFirstOrThrow({ where: { liveId: created.body.id } });
    const { email } = await makeUser();
    const visitor = await tokenFor(email);

    expect((await call("POST", `/me/market/reminders/${session.id}`, undefined)).status).toBe(401);
    expect((await call("POST", `/me/market/reminders/${session.id}`, visitor)).body).toEqual({ reminded: true });
    expect((await call("POST", `/me/market/reminders/${session.id}`, visitor)).status).toBe(200);
    expect((await call("GET", "/me/market/reminders", visitor)).body).toEqual([session.id]);

    // The every-minute cron sends it, once.
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "* * * * *", scheduledTime: Date.now() }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await sendLiveReminders(env)).toBe(0);
    const user = await db().user.findUniqueOrThrow({ where: { email } });
    const notes = await db().notification.findMany({ where: { userId: user.id, type: "LIVE_REMINDER" } });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ title: "Chez Ama passe en live dans 15 minutes", body: "Live du soir" });
    expect((await call("GET", "/me/market/reminders", visitor)).body).toEqual([]);

    expect((await call("DELETE", `/me/market/reminders/${session.id}`, visitor)).body).toEqual({ reminded: false });
    // A live already on cannot be reminded.
    await db().liveSession.update({ where: { id: session.id }, data: { status: "RUNNING", startedAt: new Date() } });
    expect((await call("POST", `/me/market/reminders/${session.id}`, visitor)).status).toBe(409);

    // "Acheter" during the live counts for that live.
    const ordered = await call("POST", `/market/products/${s.product.id}/order`, undefined, { quantity: 2, sessionId: session.id });
    expect(ordered.status).toBe(200);
    const mine = await call("GET", "/me/market/lives", s.token);
    expect(mine.body[0].sessions[0]).toMatchObject({ orders: 1, ordersTotal: 24_000 });
    expect((await call("GET", `/market/products/${s.product.id}`)).body.live).toMatchObject({ sessionId: session.id, status: "LIVE" });
  });

  it("lets the team take a live out of the programme, with a journal entry", async () => {
    const s = await seller();
    const created = await call("POST", "/me/market/lives", s.token, { title: "Wax", startsAt: new Date(Date.now() + day).toISOString() });
    const session = await db().liveSession.findFirstOrThrow({ where: { liveId: created.body.id } });
    const finance = await staff("FINANCE");
    expect((await call("POST", `/staff/market/lives/${created.body.id}/hide`, finance, { reason: "Contenu trompeur" })).status).toBe(403);
    const admin = await staff();
    const hidden = await call("POST", `/staff/market/lives/${created.body.id}/hide`, admin, { reason: "Contenu trompeur" });
    expect(hidden.body).toMatchObject({ id: created.body.id, hiddenReason: "Contenu trompeur" });
    expect((await call("GET", `/market/lives/${session.id}`)).status).toBe(404);
    const team = await call("GET", "/staff/market/lives", finance);
    expect(team.body.find((r: any) => r.liveId === created.body.id)).toMatchObject({ hiddenReason: "Contenu trompeur", byCreator: false });
    await call("POST", `/staff/market/lives/${created.body.id}/show`, admin, { reason: "Vérifié" });
    expect((await call("GET", `/market/lives/${session.id}`)).status).toBe(200);
    const journal = await db().auditLog.findMany({ where: { entityId: created.body.id }, orderBy: { createdAt: "asc" } });
    expect(journal.map((j) => j.action)).toEqual(["market.live.hide", "market.live.show"]);
  });

  it("books a creator by the hour from the shop", async () => {
    const s = await seller(100_000);
    const { user, email } = await makeUser({ level: 1 });
    await db().creatorSkills.create({
      data: { userId: user.id, taskTypes: JSON.stringify(["LIVE_SELLING"]), showsFace: true, tasksPerWeek: 3 },
    });
    await db().socialAccount.create({
      data: {
        userId: user.id,
        network: "TIKTOK",
        handle: "@kossi",
        handleKey: `kossi${crypto.randomUUID().slice(0, 8)}`,
        verificationCode: crypto.randomUUID(),
        status: "ELIGIBLE",
        followers: 5_000,
      },
    });
    const windows = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ day: d, from: "00:00", to: "24:00" }));
    await call("PUT", "/me/live-tasks/availability", await tokenFor(email), { hourlyRate: 10_000, windows });

    const creators = await call("GET", "/me/market/creators", s.token);
    expect(creators.body.find((c: any) => c.id === user.id)).toMatchObject({ hourlyRate: 10_000 });

    const startsAt = new Date(Date.now() + 2 * day);
    startsAt.setUTCHours(10, 0, 0, 0);
    expect((await call("POST", "/me/market/bookings", s.token, { creatorId: user.id, startsAt: startsAt.toISOString(), hours: 9, title: "Live" })).status).toBe(400);
    const booked = await call("POST", "/me/market/bookings", s.token, { creatorId: user.id, startsAt: startsAt.toISOString(), hours: 2, title: "Live wax" });
    expect(booked.status).toBe(201);
    expect(booked.body.price).toBe(20_000);
    const mine = await call("GET", "/me/market/lives", s.token);
    expect(mine.body.find((l: any) => l.id === booked.body.id).booking).toMatchObject({ price: 20_000, hourlyRate: 10_000 });

    const cancelled = await call("POST", `/me/market/bookings/${booked.body.id}/cancel`, s.token);
    expect(cancelled.status).toBe(200);
    expect(await db().liveSale.findUniqueOrThrow({ where: { id: booked.body.id } })).toMatchObject({ status: "CANCELLED" });
    expect((await call("POST", `/me/market/bookings/${crypto.randomUUID()}/cancel`, s.token)).status).toBe(404);
  });

  it("stays off while the live module is off", async () => {
    await setModule("LIVE_SALES", false);
    const res = await call("GET", "/market/lives");
    expect(res).toMatchObject({ status: 404, body: { code: "MODULE_OFF" } });
    const s = await seller();
    expect((await call("GET", "/me/market/lives", s.token)).status).toBe(404);
  });
});
