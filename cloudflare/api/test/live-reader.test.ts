import { env, runDurableObjectAlarm, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { IntentClassifier, type IntentResult } from "../src/live-intent";
import { startSelf, stopOverrun } from "../src/live-offers";
import { readerFor, type LiveRunner } from "../src/live-runner";
import { makeUser, tokenFor } from "./helpers";

// Lot 7b: the live reader (one Durable Object per session), starting and
// stopping a live, and paying it from the escrow.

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

async function seller(balance = 0) {
  const { user, email } = await makeUser({ balance });
  await db().userProfile.create({ data: { userId: user.id, type: "ADVERTISER", level: 1 } });
  return { user, token: await tokenFor(email) };
}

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

/** A paid, approved creators' offer and a creator who took its place. */
async function takenOffer() {
  const shop = await seller(100_000);
  const created = await call("POST", "/me/live/sales", shop.token, {
    title: "Pagnes wax",
    whatsapp: "+228 90 00 00 00",
    startsAt: new Date(Date.now() - minute).toISOString(),
    endsAt: new Date(Date.now() + 3 * day).toISOString(),
    slots: 1,
    budget: 20_000,
    countries: ["TG"],
  });
  await call("POST", `/me/live/sales/${created.body.id}/pay`, shop.token);
  await call("POST", `/staff/live/sales/${created.body.id}/review`, await staff(), { status: "ACTIVE" });
  const creator = await liveCreator();
  const taken = await call("POST", `/me/live-tasks/offers/${created.body.id}/accept`, creator.token, {
    scheduledAt: new Date(Date.now() + day).toISOString(),
  });
  expect(taken.status).toBe(201);
  return { shop, creator, liveId: created.body.id as string, sessionId: taken.body.id as string };
}

/** A live that ran for half an hour (TikTok is not reached in tests). */
const ranFor = (sessionId: string, data: Record<string, unknown>) =>
  db().liveSession.update({
    where: { id: sessionId },
    data: { status: "RUNNING", startedAt: new Date(Date.now() - 30 * minute), ...data },
  });

const sumFor = async (userId: string, type: string) =>
  (await db().transaction.aggregate({ where: { userId, type: type as never }, _sum: { amount: true } }))._sum.amount ?? 0;

/** Stands in for the live reader, counting the calls. */
function fakeRunner() {
  const calls = { start: 0, detach: 0 };
  const runner: LiveRunner = {
    start: async () => {
      calls.start++;
      return true;
    },
    detach: async () => {
      calls.detach++;
    },
    isRunning: async () => false,
  };
  return { runner, calls };
}

describe("live reader", () => {
  beforeEach(async () => {
    await db().allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
    await db().platformModule.upsert({
      where: { key: "LIVE_SALES" },
      create: { key: "LIVE_SALES", enabled: true },
      update: { enabled: true },
    });
  });

  it("reads a demo live: comments saved with phones masked, buyers found, then the live closes", async () => {
    const shop = await seller();
    const product = await call("POST", "/me/live/products", shop.token, { name: "Pagne wax", price: 3_000 });
    const created = await call("POST", "/me/live/sales", shop.token, {
      title: "Mon live démo",
      mode: "SELF",
      demo: true,
      whatsapp: "+22890000000",
      startsAt: new Date().toISOString(),
      tiktokUsername: "@ma_boutique",
      productIds: [product.body.id],
    });
    expect(created).toMatchObject({ status: 201, body: { serviceFee: 0 } });
    const liveId = created.body.id;

    const started = await call("POST", `/me/live/sales/${liveId}/start`, shop.token);
    expect(started).toMatchObject({ status: 200, body: { status: "RUNNING", running: true, sourceState: "connected", viewers: 87 } });
    const sessionId = started.body.id;
    // Pressing "Reprendre" again keeps the same reading.
    expect((await call("POST", `/me/live/sales/${liveId}/start`, shop.token)).body.running).toBe(true);

    const reader = readerFor(env, sessionId);
    for (let i = 0; i < 17; i++) await runDurableObjectAlarm(reader);
    const board = await call("GET", `/me/live/sales/${liveId}`, shop.token);
    expect(board.body.sessions[0]).toMatchObject({ running: true, sourceState: "ended", sourceMessage: "Démo terminée." });

    const stopped = await call("POST", `/me/live/sales/${liveId}/stop`, shop.token);
    expect(stopped).toMatchObject({ status: 200, body: { status: "ENDED", sourceState: "stopped" } });
    expect((await call("POST", `/me/live/sales/${liveId}/stop`, shop.token)).status).toBe(409);
    expect(await reader.isReading()).toBe(false);
    expect(await db().liveSale.findUniqueOrThrow({ where: { id: liveId } })).toMatchObject({ status: "COMPLETED" });

    const comments = await db().liveComment.findMany({ where: { sessionId }, orderBy: { at: "asc" } });
    expect(comments).toHaveLength(16);
    expect(comments.every((c) => c.by === "mots-clés")).toBe(true);
    expect(comments.find((c) => c.tiktokUser === "kafui")!.text).toBe("Je prends 1 pagne, mon WhatsApp [numéro masqué]");
    const buyer = await db().liveLead.findUniqueOrThrow({ where: { sessionId_tiktokUser: { sessionId, tiktokUser: "edem228" } } });
    expect(buyer).toMatchObject({ intent: "achat", total: 6_000, status: "NEW" });
    expect(buyer.items).toEqual([{ productId: product.body.id, name: "Pagne wax", variant: null, quantity: 2, unitPrice: 3_000 }]);
    const withPhone = await db().liveLead.findUniqueOrThrow({ where: { sessionId_tiktokUser: { sessionId, tiktokUser: "kafui" } } });
    expect(withPhone.phoneSeen).toBe(true);
    // Small talk makes no card.
    expect(await db().liveLead.count({ where: { sessionId, tiktokUser: "komla_99" } })).toBe(0);
  });

  it("takes the fee of the advertiser's own live once, only if the balance covers it", async () => {
    const poor = await seller(1_000);
    const self = (token: string) =>
      call("POST", "/me/live/sales", token, {
        title: "Mon live",
        mode: "SELF",
        whatsapp: "+22890000000",
        startsAt: new Date().toISOString(),
        tiktokUsername: "@ma_boutique",
      });
    const mine = await self(poor.token);
    const { runner, calls } = fakeRunner();
    await expect(startSelf(env, poor.user.id, mine.body.id, runner)).rejects.toMatchObject({ status: 400 });
    const refused = (await startSelf(env, poor.user.id, mine.body.id, runner).catch((e: { getResponse(): Response }) =>
      e.getResponse().json(),
    )) as { message: string };
    expect(refused.message).toMatch(/^Solde insuffisant : le service de lecture des commentaires coûte 2\s000\sFCFA\. Recharge 1\s000\sFCFA\.$/);
    expect(calls.start).toBe(0);

    const shop = await seller(5_000);
    const live = await self(shop.token);
    // Two presses at once: one takes the fee, the other resumes or is told it started.
    await Promise.allSettled([0, 1].map(() => startSelf(env, shop.user.id, live.body.id, runner)));
    expect(await sumFor(shop.user.id, "COMMISSION")).toBe(-2_000);
    // Resuming a running live is free.
    expect(await startSelf(env, shop.user.id, live.body.id, runner)).toMatchObject({ status: "RUNNING", running: true });
    expect(await sumFor(shop.user.id, "COMMISSION")).toBe(-2_000);
  });

  it("pays a creator's live from the escrow when it stops, once", async () => {
    const { creator, liveId, sessionId } = await takenOffer();
    await db().liveCreatorStanding.create({ data: { userId: creator.user.id, withdrawStreak: 2 } });
    await ranFor(sessionId, { peakViewers: 450 });
    const stops = await Promise.all([0, 1].map(() => call("POST", `/me/live-tasks/sessions/${sessionId}/stop`, creator.token)));
    expect(stops.map((s) => s.status).sort()).toEqual([200, 409]);
    // 4 started hundreds at 1 000 FCFA billed, 450 earned.
    expect(stops.find((s) => s.status === 200)!.body).toMatchObject({ status: "ENDED", cost: 4_000, earned: 1_800, payout: "PAID" });
    expect(await sumFor(creator.user.id, "EARNING")).toBe(1_800);
    expect(await db().liveSale.findUniqueOrThrow({ where: { id: liveId } })).toMatchObject({ spent: 4_000, status: "ACTIVE" });
    expect(await db().liveCreatorStanding.findUniqueOrThrow({ where: { userId: creator.user.id } })).toMatchObject({ withdrawStreak: 0 });
    const told = await db().notification.findFirstOrThrow({ where: { userId: creator.user.id, title: "Live terminé : Pagnes wax" } });
    expect(told.body).toMatch(/^1\s800\sFCFA gagnés pour 450 spectateurs au plus fort\.$/);
  });

  it("holds an unusual audience for the team, who pays the audience it accepts", async () => {
    const { creator, sessionId } = await takenOffer();
    await ranFor(sessionId, { peakViewers: 450, followers: 300 });
    const stopped = await call("POST", `/me/live-tasks/sessions/${sessionId}/stop`, creator.token);
    expect(stopped.body).toMatchObject({ payout: "TO_REVIEW", flag: "Plus de spectateurs que d’abonnés", earned: 0 });

    const moderator = await staff("MODERATOR");
    const queue = await call("GET", "/staff/live/sessions?payout=TO_REVIEW", moderator);
    expect(queue.body.some((s: { id: string }) => s.id === sessionId)).toBe(true);
    const noReason = await call("POST", `/staff/live/sessions/${sessionId}/payout`, moderator, { decision: "REFUSE" });
    expect(noReason).toMatchObject({ status: 400, body: { message: "Donne la raison du refus" } });
    const bad = await call("POST", `/staff/live/sessions/${sessionId}/payout`, moderator, { decision: "MAYBE" });
    expect(bad.status).toBe(400);

    const paid = await call("POST", `/staff/live/sessions/${sessionId}/payout`, moderator, { decision: "PAY", peakViewers: 300 });
    expect(paid).toMatchObject({ status: 200, body: { payout: "PAID", peakViewers: 300, cost: 3_000, earned: 1_350 } });
    expect((await call("POST", `/staff/live/sessions/${sessionId}/payout`, moderator, { decision: "PAY" })).status).toBe(409);
    expect(await sumFor(creator.user.id, "EARNING")).toBe(1_350);
    const log = await db().auditLog.findFirstOrThrow({ where: { entityId: sessionId, action: "live.payout" } });
    expect(log.after).toEqual({ payout: "PAID", peakViewers: 300, cost: 3_000, earned: 1_350 });
  });

  it("sends a booked live TikTok could not read to the team, then pays the minutes it accepts", async () => {
    const shop = await seller(100_000);
    await db().shop.create({
      data: { ownerId: shop.user.id, slug: `boutique-${crypto.randomUUID().slice(0, 6)}`, name: "Chez Ama", country: "TG", whatsapp: "+22890000000" },
    });
    const creator = await liveCreator(1);
    const windows = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ day: d, from: "00:00", to: "24:00" }));
    await call("PUT", "/me/live-tasks/availability", creator.token, { hourlyRate: 10_000, windows });
    const { book } = await import("../src/live-bookings");
    const startsAt = new Date(Date.now() + 2 * day);
    startsAt.setUTCHours(10, 0, 0, 0);
    const booked = await book(env, shop.user.id, { creatorId: creator.user.id, startsAt: startsAt.toISOString(), hours: 2, title: "Live wax" });
    const session = await db().liveSession.findFirstOrThrow({ where: { liveId: booked.id } });
    expect((await call("POST", `/me/live-tasks/sessions/${session.id}/respond`, creator.token, { accept: true })).status).toBe(200);
    await ranFor(session.id, {});

    const stopped = await call("POST", `/me/live-tasks/sessions/${session.id}/stop`, creator.token);
    expect(stopped.body).toMatchObject({ payout: "TO_REVIEW", flag: "Live non lu sur TikTok" });

    const paid = await call("POST", `/staff/live/sessions/${session.id}/payout`, await staff(), { decision: "PAY", minutes: 60 });
    // Half the booked time: half the price, 10 % to Viewzo.
    expect(paid.body).toMatchObject({ payout: "PAID", cost: 10_000, earned: 9_000, payoutReason: "60 minutes sur 120 : paiement au prorata" });
    expect(await db().liveSale.findUniqueOrThrow({ where: { id: booked.id } })).toMatchObject({
      status: "COMPLETED",
      spent: 10_000,
      refunded: 10_000,
    });
    expect(await sumFor(shop.user.id, "REFUND")).toBe(10_000);
  });

  it("stops the lives still running long after their period, and the team's stop ends the reading", async () => {
    const { liveId, sessionId } = await takenOffer();
    await ranFor(sessionId, { peakViewers: 120 });
    const { runner, calls } = fakeRunner();
    const endsAt = new Date(Date.now() - 2 * 3600_000);
    // Two hours after the end: still allowed to run.
    await stopOverrun(env, runner)(sessionId, endsAt);
    expect(calls.detach).toBe(0);
    await stopOverrun(env, runner, new Date(Date.now() + 2 * 3600_000))(sessionId, endsAt);
    expect(calls.detach).toBe(1);
    expect(await db().liveSession.findUniqueOrThrow({ where: { id: sessionId } })).toMatchObject({ status: "ENDED", payout: "PAID", cost: 1_000 });

    const other = await takenOffer();
    await ranFor(other.sessionId, {});
    const stopped = await call("POST", `/staff/live/sales/${other.liveId}/cancel`, await staff(), { reason: "Arnaque signalée" });
    expect(stopped.status).toBe(200);
    expect(await db().liveSession.findUniqueOrThrow({ where: { id: other.sessionId } })).toMatchObject({ status: "CANCELLED" });
    expect(await readerFor(env, other.sessionId).isReading()).toBe(false);
    expect(liveId).not.toBe(other.liveId);
  });

  it("has Claude read the comments in batches and falls back to keywords on a refusal", async () => {
    const requests: { content: string }[] = [];
    let answer: unknown = null;
    const client = {
      beta: {
        messages: {
          create: async (req: { messages: { content: { text: string }[] }[] }) => {
            requests.push({ content: req.messages[0].content.map((b) => b.text).join("\n\n") });
            return answer;
          },
        },
      },
    };
    const results: IntentResult[] = [];
    const classifier = new IntentClassifier({
      client: client as never,
      model: "claude-opus-5-5",
      batchMs: 10_000,
      getCatalog: async () => [{ id: "p1", nom: "Sac noir", prix: 5_000 }],
      getCustomers: async (users) => users.map((auteur) => ({ auteur, panier: [], commande_annulee: false, derniers_commentaires: [] })),
      onResult: async (_c, r) => {
        results.push(r);
      },
    });
    answer = {
      stop_reason: "end_turn",
      content: [
        {
          type: "text",
          text: JSON.stringify({
            results: [
              { id: "c1", intent: "achat", cart_changed: true, cart: [{ product_id: "p1", product: "Sac noir", quantity: 1, variant: null }], reply: "Noté !" },
              { id: "c2", intent: "inconnu", cart_changed: false, cart: [], reply: null },
            ],
          }),
        },
      ],
    };
    classifier.add({ id: "c1", user: "ama", nickname: "Ama", text: "moi aussi le sac", at: 1 });
    classifier.add({ id: "c2", user: "kossi", nickname: "Kossi", text: "bonsoir", at: 2 });
    await classifier.stop();
    // One request for the batch, with the products and the customers.
    expect(requests).toHaveLength(1);
    expect(requests[0].content).toContain('"nom":"Sac noir"');
    expect(results).toEqual([
      { id: "c1", intent: "achat", cart: [{ product_id: "p1", product: "Sac noir", quantity: 1, variant: null }], reply: "Noté !", by: "IA" },
      { id: "c2", intent: "autre", cart: undefined, reply: null, by: "IA" },
    ]);

    answer = { stop_reason: "refusal", content: [] };
    classifier.add({ id: "c3", user: "edem", nickname: "Edem", text: "Je prends 2 pagnes", at: 3 });
    await classifier.stop();
    expect(results[2]).toEqual({ id: "c3", intent: "achat", reply: null, by: "mots-clés" });
    // Mobile Money under its new names (Mixx by Yas, Moov Money) is a payment question.
    classifier.add({ id: "c4", user: "yao", nickname: "Yao", text: "Mixx c’est bon ?", at: 4 });
    classifier.add({ id: "c5", user: "afi", nickname: "Afi", text: "Moov Money ça marche ?", at: 5 });
    await classifier.stop();
    expect(results.slice(3).map((r) => r.intent)).toEqual(["question_livraison", "question_livraison"]);
  });

  it("counts what each batch used, and reads by keywords once the month's AI cap is reached", async () => {
    let calls = 0;
    const client = {
      beta: {
        messages: {
          create: async () => {
            calls++;
            return {
              stop_reason: "end_turn",
              usage: { input_tokens: 3_000, output_tokens: 400 },
              content: [{ type: "text", text: JSON.stringify({ results: [{ id: "c1", intent: "achat", cart_changed: false, cart: [], reply: null }] }) }],
            };
          },
        },
      },
    };
    let allowed = true;
    const usages: unknown[] = [];
    const results: IntentResult[] = [];
    const classifier = new IntentClassifier({
      client: client as never,
      model: "claude-haiku-5-5",
      getCatalog: async () => [],
      getCustomers: async () => [],
      onResult: async (_c, r) => {
        results.push(r);
      },
      allowAi: async () => allowed,
      onUsage: (u) => usages.push(u),
    });
    classifier.add({ id: "c1", user: "ama", nickname: "Ama", text: "je prends", at: 1 });
    await classifier.stop();
    expect(usages).toEqual([{ input_tokens: 3_000, output_tokens: 400 }]);
    allowed = false;
    classifier.add({ id: "c2", user: "kossi", nickname: "Kossi", text: "Je prends 2 pagnes", at: 2 });
    await classifier.stop();
    expect(calls).toBe(1);
    expect(results.map((r) => r.by)).toEqual(["IA", "mots-clés"]);
  });
});
