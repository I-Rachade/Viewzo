import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { closeDue } from "../src/live-offers";
import { makeUser, tokenFor } from "./helpers";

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

async function seller(balance = 0) {
  const { user, email } = await makeUser({ balance });
  await db().userProfile.create({ data: { userId: user.id, type: "ADVERTISER", level: 1 } });
  return { user, token: await tokenFor(email) };
}

/** A creator who may take lives: skill, TikTok account with followers. */
async function liveCreator(level = 2) {
  const { user, email } = await makeUser({ level });
  await db().creatorSkills.create({
    data: { userId: user.id, taskTypes: JSON.stringify(["LIVE_SELLING"]), showsFace: true, tasksPerWeek: 3 },
  });
  await db().socialAccount.create({
    data: {
      userId: user.id,
      network: "TIKTOK",
      handle: "@ama",
      handleKey: `ama${crypto.randomUUID().slice(0, 8)}`,
      verificationCode: crypto.randomUUID(),
      status: "ELIGIBLE",
      followers: 5_000,
    },
  });
  return { user, token: await tokenFor(email) };
}

async function staff(role = "SUPER_ADMIN") {
  const { email } = await makeUser({ staffRole: role });
  return tokenFor(email);
}

const offerForm = (extra: Record<string, unknown> = {}) => ({
  title: "Pagnes wax",
  whatsapp: "+228 90 00 00 00",
  startsAt: new Date(Date.now() - 60_000).toISOString(),
  endsAt: new Date(Date.now() + 3 * day).toISOString(),
  slots: 1,
  budget: 20_000,
  countries: ["TG"],
  ...extra,
});

/** A paid offer approved by the team. */
async function openOffer(extra: Record<string, unknown> = {}) {
  const shop = await seller(100_000);
  const created = await call("POST", "/me/live/sales", shop.token, offerForm(extra));
  expect(created.status).toBe(201);
  expect((await call("POST", `/me/live/sales/${created.body.id}/pay`, shop.token)).status).toBe(200);
  const approved = await call("POST", `/staff/live/sales/${created.body.id}/review`, await staff(), { status: "ACTIVE" });
  expect(approved.status).toBe(200);
  return { shop, liveId: created.body.id as string };
}

const sumFor = async (userId: string, type: string) =>
  (await db().transaction.aggregate({ where: { userId, type: type as never }, _sum: { amount: true } }))._sum.amount ?? 0;

describe("live sales", () => {
  beforeEach(async () => {
    await db().allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
    await db().platformModule.upsert({
      where: { key: "LIVE_SALES" },
      create: { key: "LIVE_SALES", enabled: true },
      update: { enabled: true },
    });
  });

  it("hides everything while the module is off and checks the forms", async () => {
    const shop = await seller();
    await db().platformModule.update({ where: { key: "LIVE_SALES" }, data: { enabled: false } });
    const off = await call("GET", "/me/live/products", shop.token);
    expect(off).toMatchObject({ status: 404, body: { code: "MODULE_OFF" } });
    await db().platformModule.update({ where: { key: "LIVE_SALES" }, data: { enabled: true } });

    const bad = await call("POST", "/me/live/sales", shop.token, offerForm({ slots: 0, countries: ["tg"] }));
    expect(bad.status).toBe(400);
    expect(bad.body.message).toEqual(["slots must not be less than 1", "each value in countries must match /^[A-Z]{2}$/ regular expression"]);
    // The advertiser's own live does not need the creators' fields.
    const self = await call("POST", "/me/live/sales", shop.token, {
      title: "Mon live",
      mode: "SELF",
      whatsapp: "+22890000000",
      startsAt: new Date().toISOString(),
      tiktokUsername: "@ma_boutique",
    });
    expect(self).toMatchObject({ status: 201, body: { status: "ACTIVE", mode: "SELF", serviceFee: 2_000 } });
    const session = await db().liveSession.findFirstOrThrow({ where: { liveId: self.body.id } });
    expect(session).toMatchObject({ creatorId: null, tiktokUsername: "ma_boutique", status: "ACCEPTED" });

    // Products need the advertiser profile.
    const creator = await liveCreator();
    expect((await call("POST", "/me/live/products", creator.token, { name: "Sac", price: 5_000 })).status).toBe(403);
    const product = await call("POST", "/me/live/products", shop.token, { name: "Sac noir", price: 5_000, stock: 3 });
    expect(product).toMatchObject({ status: 201, body: { name: "Sac noir", price: 5_000, stock: 3, active: true } });
    const changed = await call("PATCH", `/me/live/products/${product.body.id}`, shop.token, { stock: null });
    expect(changed.body.stock).toBeNull();
    expect((await call("DELETE", `/me/live/products/${product.body.id}`, shop.token)).status).toBe(204);
  });

  it("puts the budget in escrow once, then lets one creator take the last place", async () => {
    const shop = await seller(30_000);
    const created = await call("POST", "/me/live/sales", shop.token, offerForm());
    const id = created.body.id;
    const pays = await Promise.all([0, 1, 2].map(() => call("POST", `/me/live/sales/${id}/pay`, shop.token)));
    expect(pays.map((p) => p.status).sort()).toEqual([200, 409, 409]);
    expect(await sumFor(shop.user.id, "ESCROW")).toBe(-20_000);
    // Not enough left for a second offer.
    const second = await call("POST", "/me/live/sales", shop.token, offerForm());
    const short = await call("POST", `/me/live/sales/${second.body.id}/pay`, shop.token);
    expect(short.status).toBe(400);
    expect(short.body.message).toMatch(/^Solde insuffisant : recharge 10\s000\sFCFA$/);

    const moderator = await staff("MODERATOR");
    expect((await call("POST", `/staff/live/sales/${id}/review`, moderator, { status: "ACTIVE" })).status).toBe(200);
    expect((await call("POST", `/staff/live/sales/${id}/review`, moderator, { status: "ACTIVE" })).status).toBe(409);

    const [a, b] = [await liveCreator(), await liveCreator()];
    const home = await call("GET", "/me/live-tasks", a.token);
    expect(home.body.eligibility).toMatchObject({ eligible: true, tiktok: { followers: 5_000 } });
    expect(home.body.offers.find((o: { id: string }) => o.id === id)).toMatchObject({ placesLeft: 1, maxEarning: 9_000 });

    const at = new Date(Date.now() + day).toISOString();
    const takes = await Promise.all([a, b].map((c) => call("POST", `/me/live-tasks/offers/${id}/accept`, c.token, { scheduledAt: at })));
    expect(takes.map((t) => t.status).sort()).toEqual([201, 409]);
    expect(await db().liveSession.count({ where: { liveId: id } })).toBe(1);
    const lost = takes.find((t) => t.status === 409)!;
    expect(lost.body.message).toBe("Toutes les places sont prises");
  });

  it("counts withdrawals against the creator and bans after three", async () => {
    const creator = await liveCreator();
    await db().liveCreatorStanding.create({ data: { userId: creator.user.id, withdrawStreak: 2 } });
    const { liveId } = await openOffer();
    const at = new Date(Date.now() + day).toISOString();
    const taken = await call("POST", `/me/live-tasks/offers/${liveId}/accept`, creator.token, { scheduledAt: at });
    expect(taken.status).toBe(201);
    const twice = await Promise.all([0, 1].map(() => call("POST", `/me/live-tasks/sessions/${taken.body.id}/withdraw`, creator.token)));
    expect(twice.map((t) => t.status).sort()).toEqual([200, 409]);
    const standing = await db().liveCreatorStanding.findUniqueOrThrow({ where: { userId: creator.user.id } });
    expect(standing.withdrawStreak).toBe(3);
    expect(standing.bannedAt).not.toBeNull();
    expect(standing.blockedUntil!.getTime()).toBeGreaterThan(Date.now() + 9 * day);
    const home = await call("GET", "/me/live-tasks", creator.token);
    expect(home.body.eligibility).toMatchObject({ eligible: false, reason: "Tu ne peux plus accepter de lives après 3 retraits de suite." });
  });

  it("refunds an offer once when the advertiser cancels it, and frees the invited creators", async () => {
    const { shop, liveId } = await openOffer({ slots: 2 });
    const creator = await liveCreator();
    const invited = await call("POST", `/me/live/sales/${liveId}/invite`, shop.token, { creatorId: creator.user.id });
    expect(invited).toMatchObject({ status: 201, body: { status: "INVITED" } });
    const again = await call("POST", `/me/live/sales/${liveId}/invite`, shop.token, { creatorId: creator.user.id });
    expect(again).toMatchObject({ status: 409, body: { message: "Ce créateur est déjà sur cette offre" } });

    const cancels = await Promise.all([0, 1].map(() => call("POST", `/me/live/sales/${liveId}/cancel`, shop.token)));
    expect(cancels.map((c) => c.status).sort()).toEqual([200, 409]);
    expect(cancels.find((c) => c.status === 200)!.body).toEqual({ cancelled: true, refunded: 20_000 });
    expect(await sumFor(shop.user.id, "REFUND")).toBe(20_000);
    const live = await db().liveSale.findUniqueOrThrow({ where: { id: liveId } });
    expect(live).toMatchObject({ status: "CANCELLED", refunded: 20_000 });
    expect(await db().liveSession.findUniqueOrThrow({ where: { id: invited.body.id } })).toMatchObject({ status: "CANCELLED" });
    expect(await db().notification.count({ where: { userId: creator.user.id, title: "Live annulé : Pagnes wax" } })).toBe(1);
  });

  it("refunds a refused offer and keeps the decision in the journal", async () => {
    const shop = await seller(50_000);
    const created = await call("POST", "/me/live/sales", shop.token, offerForm());
    await call("POST", `/me/live/sales/${created.body.id}/pay`, shop.token);
    const admin = await staff();
    expect((await call("POST", `/staff/live/sales/${created.body.id}/review`, admin, { status: "REJECTED" })).status).toBe(400);
    const refused = await call("POST", `/staff/live/sales/${created.body.id}/review`, admin, { status: "REJECTED", reason: "Produits interdits." });
    expect(refused).toMatchObject({ status: 200, body: { status: "REJECTED", statusReason: "Produits interdits." } });
    expect(await sumFor(shop.user.id, "REFUND")).toBe(20_000);
    const log = await db().auditLog.findFirstOrThrow({ where: { entityId: created.body.id, action: "live.reject" } });
    expect(log.after).toEqual({ status: "REJECTED", refunded: 20_000 });
  });

  it("closes an offer after its period: missed lives count as withdrawals, the rest is refunded", async () => {
    const { shop, liveId } = await openOffer({ slots: 3 });
    const [late, invited] = [await liveCreator(), await liveCreator()];
    const at = new Date(Date.now() + day).toISOString();
    const accepted = await call("POST", `/me/live-tasks/offers/${liveId}/accept`, late.token, { scheduledAt: at });
    await call("POST", `/me/live/sales/${liveId}/invite`, shop.token, { creatorId: invited.user.id });
    // One live ended and paid, still in the escrow's accounts.
    await db().liveSale.update({ where: { id: liveId }, data: { spent: 4_000, endsAt: new Date(Date.now() - 60_000) } });

    expect(await closeDue(env)).toBe(1);
    const live = await db().liveSale.findUniqueOrThrow({ where: { id: liveId } });
    expect(live).toMatchObject({ status: "COMPLETED", spent: 4_000, refunded: 16_000 });
    expect(await sumFor(shop.user.id, "REFUND")).toBe(16_000);
    expect(await db().liveSession.findUniqueOrThrow({ where: { id: accepted.body.id } })).toMatchObject({ status: "MISSED" });
    expect(await db().liveSession.findFirstOrThrow({ where: { liveId, creatorId: invited.user.id } })).toMatchObject({ status: "DECLINED" });
    expect(await db().liveCreatorStanding.findUniqueOrThrow({ where: { userId: late.user.id } })).toMatchObject({ withdrawStreak: 1 });
    expect(await db().auditLog.count({ where: { entityId: liveId, action: "live.complete" } })).toBe(1);
    // Nothing left to do on the next run.
    expect(await closeDue(env)).toBe(0);
    expect(await sumFor(shop.user.id, "REFUND")).toBe(16_000);
  });

  it("books a creator's hour, refunds a refusal and pays half of a late cancellation", async () => {
    const shop = await seller(200_000);
    await db().shop.create({
      data: { ownerId: shop.user.id, slug: `boutique-${crypto.randomUUID().slice(0, 6)}`, name: "Chez Ama", country: "TG", whatsapp: "+22890000000" },
    });
    const creator = await liveCreator(1);
    const windows = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ day: d, from: "00:00", to: "24:00" }));
    const agenda = await call("PUT", "/me/live-tasks/availability", creator.token, { hourlyRate: 10_000, windows });
    expect(agenda).toMatchObject({ status: 200, body: { hourlyRate: 10_000, active: true, zone: "Africa/Lome" } });

    const { book } = await import("../src/live-bookings");
    // 10:00 in Lomé (UTC), two days ahead: inside the windows, never past midnight.
    const startsAt = new Date(Date.now() + 2 * day);
    startsAt.setUTCHours(10, 0, 0, 0);
    const first = await book(env, shop.user.id, { creatorId: creator.user.id, startsAt: startsAt.toISOString(), hours: 2, title: "Live wax" });
    expect(first.price).toBe(20_000);
    await expect(
      book(env, shop.user.id, { creatorId: creator.user.id, startsAt: new Date(startsAt.getTime() + 3600_000).toISOString(), hours: 1, title: "Encore" }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await sumFor(shop.user.id, "ESCROW")).toBe(-20_000);

    // The creator says no: the shop gets its money back.
    const session = await db().liveSession.findFirstOrThrow({ where: { liveId: first.id } });
    const declined = await call("POST", `/me/live-tasks/sessions/${session.id}/respond`, creator.token, { accept: false });
    expect(declined).toMatchObject({ status: 200, body: { status: "DECLINED" } });
    expect(await db().liveSale.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ status: "CANCELLED", refunded: 20_000 });

    // Accepted, then cancelled by the shop less than a day before.
    const soon = await book(env, shop.user.id, { creatorId: creator.user.id, startsAt: startsAt.toISOString(), hours: 1, title: "Live soir" });
    const s2 = await db().liveSession.findFirstOrThrow({ where: { liveId: soon.id } });
    expect((await call("POST", `/me/live-tasks/sessions/${s2.id}/respond`, creator.token, { accept: true })).status).toBe(200);
    await db().liveSale.update({ where: { id: soon.id }, data: { startsAt: new Date(Date.now() + 3600_000) } });
    const cancelled = await call("POST", `/me/live/sales/${soon.id}/cancel`, shop.token);
    expect(cancelled).toMatchObject({ status: 200, body: { cancelled: true, kept: 5_000, refunded: 5_000 } });
    // 10 % to Viewzo: 4 500 for the creator.
    expect(await db().transaction.findFirstOrThrow({ where: { userId: creator.user.id, liveId: soon.id, type: "EARNING" } })).toMatchObject({
      amount: 4_500,
    });
    expect(await db().liveSession.findUniqueOrThrow({ where: { id: s2.id } })).toMatchObject({ status: "CANCELLED", cost: 5_000, earned: 4_500, payout: "PAID" });
  });

  it("lets the team stop an offer and sets the prices per country", async () => {
    const { shop, liveId } = await openOffer({ slots: 2 });
    const creator = await liveCreator();
    const at = new Date(Date.now() + day).toISOString();
    await call("POST", `/me/live-tasks/offers/${liveId}/accept`, creator.token, { scheduledAt: at });
    const admin = await staff();
    const stopped = await call("POST", `/staff/live/sales/${liveId}/cancel`, admin, { reason: "Arnaque signalée" });
    expect(stopped).toMatchObject({ status: 200, body: { status: "CANCELLED", statusReason: "Arnaque signalée" } });
    expect(await sumFor(shop.user.id, "REFUND")).toBe(20_000);
    expect(await db().liveSession.findFirstOrThrow({ where: { liveId } })).toMatchObject({ status: "CANCELLED", endedAt: null });

    const list = await call("GET", "/staff/live/sales?status=CANCELLED", admin);
    expect(list.body.find((l: { id: string }) => l.id === liveId)).toMatchObject({ countries: ["TG"], productIds: [] });
    expect((await call("GET", "/staff/live/sales?status=NOPE", admin)).status).toBe(400);

    const bad = await call("PUT", "/staff/live/rates/TG", admin, { advertiserPer100: 500, creatorPer100: 600, selfFee: 0 });
    expect(bad.status).toBe(400);
    const set = await call("PUT", "/staff/live/rates/tg", admin, { advertiserPer100: 1_200, creatorPer100: 500, selfFee: 1_000 });
    expect(set).toMatchObject({ status: 200, body: { country: "TG", bookingMinRate: 2_000, bookingCommission: 10 } });
    const rates = await call("GET", "/staff/live/rates", admin);
    expect(rates.body.rates.find((r: { country: string }) => r.country === "TG")).toMatchObject({ custom: true, advertiserPer100: 1_200 });
    const moderator = await staff("MODERATOR");
    expect((await call("PUT", "/staff/live/rates/TG", moderator, { advertiserPer100: 1, creatorPer100: 1, selfFee: 1 })).status).toBe(403);
  });
});
