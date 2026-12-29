import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { checkBooks, nightlyBooks } from "../src/books";
import { prismaFor } from "../src/db";
import { exportData } from "../src/data-export";
import { advertiserCost } from "../src/earnings";
import { halfPhone } from "../src/people";
import { login, makeUser } from "./helpers";

const db = () => prismaFor(env);
const DAY = 86_400_000;

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function person(opts: Parameters<typeof makeUser>[0] = {}) {
  const { email, user } = await makeUser(opts);
  return { token: (await login(email)).body.accessToken as string, user };
}

type Person = Awaited<ReturnType<typeof person>>;
let admin: Person;
let moderator: Person;
let finance: Person;
let finance2: Person;

beforeAll(async () => {
  await db().allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
  admin = await person({ staffRole: "SUPER_ADMIN" });
  await db().user.update({ where: { id: admin.user.id }, data: { firstName: "Afi" } });
  moderator = await person({ staffRole: "MODERATOR" });
  finance = await person({ staffRole: "FINANCE" });
  finance2 = await person({ staffRole: "FINANCE" });
});

/** An advertiser who paid a campaign by Mobile Money, and one submitted post. */
async function paidCampaign(budget = 40_000) {
  const owner = await person();
  const code = `VZ${Math.floor(Math.random() * 1e9)}`;
  const campaign = await db().campaign.create({
    data: {
      code,
      advertiserId: owner.user.id,
      title: `Lancement ${code}`,
      objective: "AWARENESS",
      package: "BASIC",
      contentCase: "READY",
      budget,
      language: "fr",
      status: "ACTIVE",
      fundedAt: new Date(),
      startsAt: new Date(Date.now() - 3 * DAY),
      endsAt: new Date(Date.now() + 7 * DAY),
      countries: JSON.stringify(["TG"]),
      tasks: { create: { network: "TIKTOK", contentType: "FACECAM", budget, position: 0, creatorRatePer1000: 585 } },
    },
    include: { tasks: true },
  });
  const payment = await db().payment.create({
    data: {
      userId: owner.user.id,
      kind: "PAYIN",
      provider: "local",
      reference: `VZ-${code}`,
      amount: budget,
      phone: owner.user.phone!,
      status: "SUCCEEDED",
      completedAt: new Date(),
      campaignId: campaign.id,
    },
  });
  const line = { userId: owner.user.id, campaignId: campaign.id, status: "COMPLETED" } as const;
  await db().transaction.create({ data: { ...line, type: "DEPOSIT", amount: budget, paymentId: payment.id } });
  await db().transaction.create({ data: { ...line, type: "ESCROW", amount: -budget } });
  const creator = await person({ level: 2 });
  await db().user.update({ where: { id: creator.user.id }, data: { firstName: "Edem" } });
  await db().socialAccount.create({
    data: {
      userId: creator.user.id,
      network: "TIKTOK",
      handle: `edem.${code}`,
      handleKey: `edem.${code}`,
      verificationCode: `VZ-${code.slice(2, 8)}`,
      status: "ELIGIBLE",
      followers: 12_000,
    },
  });
  const post = await db().taskAssignment.create({
    data: {
      taskId: campaign.tasks[0].id,
      creatorId: creator.user.id,
      status: "SUBMITTED",
      submittedAt: new Date(Date.now() - 2 * 3600_000),
      postUrl: "https://www.tiktok.com/@edem/video/1",
      snapshots: { create: { views: 5000, source: "CREATOR" } },
    },
  });
  return { owner, campaign, creator, post, payment };
}

/** A creator with an approved identity and a withdrawal request. */
async function withdrawal(amount = 2000, name = "Ama Mensah") {
  const p = await person({ level: 2, balance: 500_000 });
  await db().identityCheck.create({
    data: { userId: p.user.id, provider: "local", status: "APPROVED", fullName: "Ama Mensah", reviewedAt: new Date() },
  });
  const res = await call("POST", "/me/wallet/withdrawals", p.token, { amount, beneficiaryName: name });
  expect(res.status).toBe(201);
  return { ...p, id: res.body.id as string };
}

const row = async (id: string, token = finance.token, status = "REQUESTED") =>
  (await call("GET", `/staff/withdrawals?status=${status}`, token)).body.find((w: any) => w.id === id);

describe("home of the back-office", () => {
  it("says how long each queue waits, and shows money to finance only", async () => {
    const { campaign, post } = await paidCampaign();
    const mod = await call("GET", "/staff/home", moderator.token);
    expect(mod.status).toBe(200);
    expect(mod.body).toMatchObject({ money: null, checks: null, withdrawals: { amount: null }, lives: null, reports: null });
    expect(new Date(mod.body.posts.oldest).getTime()).toBeLessThanOrEqual(post.submittedAt!.getTime());
    expect(mod.body.posts.views).toBeGreaterThanOrEqual(5000);
    const fin = await call("GET", "/staff/home", finance.token);
    expect(fin.body.money.escrow.campaigns).toBeGreaterThanOrEqual(campaign.budget);
    expect(fin.body.checks.every((k: any) => k.problems === 0)).toBe(true);
    expect((await call("GET", "/staff/home", (await person()).token)).status).toBe(403);
  });
});

describe("books", () => {
  it("count Viewzo's share as the validations did, and stay right through a validation", async () => {
    const { campaign, post } = await paidCampaign();
    const before = (await call("GET", "/staff/finances", finance.token)).body;
    const done = await call("POST", `/staff/posts/${post.id}/review`, moderator.token, { decision: "VALIDATE", views: 5333 });
    expect(done.status).toBe(200);
    const { spent } = await db().campaign.findUniqueOrThrow({ where: { id: campaign.id } });
    expect(spent).toBe(advertiserCost(5333, "FACECAM"));
    const after = (await call("GET", "/staff/finances", finance.token)).body;
    const month = after.months.at(-1);
    expect(month.commission - before.months.at(-1).commission).toBe(spent - done.body.earned);
    expect(month.in).toBeGreaterThanOrEqual(campaign.budget);
    expect(after.months).toHaveLength(6);
    expect(after.checks.map((k: any) => k.problems)).toEqual([0, 0, 0, 0, 0, 0]);
    expect((await call("GET", "/staff/finances", moderator.token)).status).toBe(403);

    const lines = (await call("GET", `/staff/finances/export?month=${month.month}`, finance.token)).body;
    expect(lines.find((l: any) => l.reference === campaign.code)).toMatchObject({ kind: "COMMISSION", amount: spent - done.body.earned });
    expect(lines.find((l: any) => l.reference === `VZ-${campaign.code}`)).toMatchObject({ kind: "PAYIN", amount: campaign.budget });
    expect((await call("GET", "/staff/finances/export?month=2026-13", finance.token)).status).toBe(400);
  });

  it("find a gap at night and tell the team, once a day", async () => {
    const { post, payment, campaign } = await paidCampaign();
    const night = new Date("2026-12-29T02:00:00Z");
    expect(await nightlyBooks(env, night)).toBe("ok");
    expect(await nightlyBooks(env, new Date("2026-12-29T02:10:00Z"))).toBe("not now");
    await db().taskAssignment.update({ where: { id: post.id }, data: { earned: 700 } });
    await db().transaction.update({ where: { paymentId: payment.id }, data: { amount: 1 } });
    const wrong = (await checkBooks(env)).filter((k) => k.problems);
    expect(wrong).toEqual(
      expect.arrayContaining([
        { key: "payins", problems: 1, examples: [payment.reference] },
        { key: "posts", problems: 1, examples: [campaign.code] },
      ]),
    );
    await expect(nightlyBooks(env, night)).rejects.toThrow(/Écart dans les comptes : paiements reçus \(1/);
    await db().taskAssignment.update({ where: { id: post.id }, data: { earned: 0 } });
    await db().transaction.update({ where: { paymentId: payment.id }, data: { amount: payment.amount } });
    expect((await checkBooks(env)).every((k) => !k.problems)).toBe(true);
  });
});

describe("people", () => {
  it("are found by name, number, handle or code, with half of the number hidden", async () => {
    expect(halfPhone("+22890000010")).toBe("+228 90 •• •• 10");
    const { creator, campaign, owner } = await paidCampaign();
    const find = async (q: string) => (await call("GET", `/staff/users?q=${encodeURIComponent(q)}`, moderator.token)).body;
    const byHandle = await find(`edem.${campaign.code}`);
    expect(byHandle.items).toHaveLength(1);
    expect(byHandle.items[0]).toMatchObject({ id: creator.user.id, name: "Edem", postsToReview: 1, balance: 0, identity: null });
    expect(JSON.stringify(byHandle)).not.toContain(creator.user.phone);
    expect((await find(creator.user.phone!.slice(4))).items[0].id).toBe(creator.user.id);
    const byCode = await find(`#${campaign.code}`);
    expect(byCode.items[0].id).toBe(owner.user.id);
    expect(byCode.found).toEqual([expect.objectContaining({ kind: "CAMPAIGN", title: campaign.title, userId: owner.user.id })]);
    expect((await call("GET", "/staff/users", creator.token)).status).toBe(403);
  });

  it("can be noted, written to, suspended and restored", async () => {
    const { creator } = await paidCampaign();
    const id = creator.user.id;
    const notes = await call("POST", `/staff/users/${id}/notes`, moderator.token, { text: "Appelée le 12, tout va bien" });
    expect(notes.body[0]).toMatchObject({ body: "Appelée le 12, tout va bien" });
    expect((await call("POST", `/staff/users/${id}/message`, moderator.token, { text: "Bonjour, ta vidéo est belle" })).status).toBe(200);

    expect((await call("POST", `/staff/users/${id}/suspend`, finance.token, { reason: "Fraude" })).status).toBe(403);
    expect((await call("POST", `/staff/users/${id}/suspend`, moderator.token, { reason: "Vues achetées" })).body).toEqual({
      accounts: 1,
      status: "SUSPENDED",
    });
    expect((await call("POST", `/staff/users/${id}/suspend`, moderator.token, { reason: "Vues achetées" })).status).toBe(409);
    const suspended = await call("GET", "/staff/users?kind=SUSPENDED", moderator.token);
    expect(suspended.body.items.map((u: any) => u.id)).toContain(id);
    expect((await call("POST", `/staff/users/${id}/restore`, moderator.token, { reason: "Erreur" })).body.status).toBe("PENDING");

    const file = (await call("GET", `/staff/creators/${id}`, moderator.token)).body;
    expect(file).toMatchObject({ firstName: "Edem", available: 0, notes: [{ body: "Appelée le 12, tout va bien" }], campaigns: [] });
    const bell = await db().notification.findMany({ where: { userId: id }, orderBy: { createdAt: "asc" } });
    expect(bell.map((n) => n.title)).toEqual([
      "Message de l’équipe Viewzo",
      "Tes comptes réseaux sont suspendus",
      "Ta suspension est levée",
    ]);
    // The person's copy of their data holds what was written about them.
    expect((await exportData(env, id)).teamNotes).toHaveLength(1);
  });
});

describe("withdrawals", () => {
  it("come with their checks, and wait when the team puts them on hold", async () => {
    const w = await withdrawal();
    expect(await row(w.id)).toMatchObject({ nameMatches: true, usualAmount: null, enoughBalance: true, openDisputes: [], heldAt: null });

    expect((await call("POST", `/staff/withdrawals/${w.id}/hold`, finance.token, { hold: true })).status).toBe(400);
    const hold = await call("POST", `/staff/withdrawals/${w.id}/hold`, finance.token, { hold: true, reason: "On vérifie ton numéro." });
    expect(hold.body).toMatchObject({ status: "REQUESTED", holdReason: "On vérifie ton numéro." });
    expect((await call("POST", `/staff/withdrawals/${w.id}/review`, finance.token, { decision: "APPROVE" })).status).toBe(409);
    await call("POST", `/staff/withdrawals/${w.id}/hold`, finance.token, { hold: false });
    expect((await call("POST", `/staff/withdrawals/${w.id}/review`, finance.token, { decision: "APPROVE" })).body.status).toBe("SUCCEEDED");
    const month = new Date().toISOString().slice(0, 7);
    expect((await call("GET", `/staff/withdrawals?status=DONE&month=${month}`, finance.token)).body.map((x: any) => x.id)).toContain(w.id);
  });

  it("go out in a group only after two people agreed, and never with an alert", async () => {
    const [a, b] = [await withdrawal(1500), await withdrawal(1600)];
    const other = await withdrawal(1700, "Kossi Adjo");
    const group = (token: string, step: string, ids: string[]) => call("POST", "/staff/withdrawals/group", token, { step, ids });

    const early = await group(finance.token, "SEND", [a.id]);
    expect(early.body).toEqual({ done: [], failed: [{ id: a.id, message: "Ce retrait n’est pas préparé" }] });
    const prepared = await group(finance.token, "PREPARE", [a.id, b.id, other.id]);
    expect(prepared.body.done).toEqual([a.id, b.id]);
    expect(prepared.body.failed[0].message).toMatch(/alerte/);
    expect((await group(finance.token, "SEND", [a.id, b.id])).body.done).toEqual([]);
    expect((await group(finance2.token, "SEND", [a.id, b.id])).body).toEqual({ done: [a.id, b.id], failed: [] });
    expect((await db().payment.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("SUCCEEDED");
    expect((await group(moderator.token, "PREPARE", [other.id])).status).toBe(403);
  });
});

describe("decisions", () => {
  it("asks for a new selfie without counting a refusal", async () => {
    const p = await person();
    const check = await db().identityCheck.create({ data: { userId: p.user.id, provider: "local", status: "IN_REVIEW" } });
    const path = `/staff/identity/${check.id}/review`;
    expect((await call("POST", path, moderator.token, { decision: "RETRY" })).status).toBe(400);
    const res = await call("POST", path, moderator.token, { decision: "RETRY", reason: "Visage peu visible." });
    expect(res.body).toMatchObject({ status: "ABANDONED", reason: "Visage peu visible." });
    expect(await db().notification.findFirst({ where: { userId: p.user.id } })).toMatchObject({ title: "Refais ton selfie" });
  });

  it("asks for a corrected campaign and gives the budget back", async () => {
    const { campaign, owner } = await paidCampaign();
    await db().campaign.update({ where: { id: campaign.id }, data: { status: "PENDING_REVIEW" } });
    const list = (await call("GET", "/staff/campaigns", moderator.token)).body;
    expect(list.find((c: any) => c.id === campaign.id).advertiser).toMatchObject({ level: 1, accepted: 0 });
    const res = await call("POST", `/staff/campaigns/${campaign.id}/review`, moderator.token, {
      status: "REJECTED",
      correction: true,
      reason: "Le prix est illisible.",
    });
    expect(res.body.status).toBe("REJECTED");
    expect((await call("GET", "/me/wallet", owner.token)).body.available).toBe(campaign.budget);
    expect(await db().notification.findFirst({ where: { userId: owner.user.id } })).toMatchObject({
      title: `Campagne à corriger · #${campaign.code}`,
    });
    expect((await checkBooks(env)).every((k) => !k.problems)).toBe(true);
  });

  it("shows a dispute with what the team saw", async () => {
    const { post, creator, campaign } = await paidCampaign();
    await call("POST", `/staff/posts/${post.id}/review`, moderator.token, { decision: "REJECT", reason: "Vidéo introuvable" });
    expect((await call("POST", `/me/posts/${post.id}/disputes`, creator.token, { reason: "Elle est de nouveau en ligne" })).status).toBeLessThan(300);
    const d = (await call("GET", "/staff/disputes", moderator.token)).body.items.find((x: any) => x.post.id === post.id);
    expect(d.post).toMatchObject({ reviewReason: "Vidéo introuvable", latestViews: 5000, canSetViews: true, campaign: { title: campaign.title } });
  });
});

describe("journal", () => {
  it("reads in words, filtered, with the names of people", async () => {
    const { creator } = await paidCampaign();
    await call("POST", `/staff/users/${creator.user.id}/suspend`, admin.token, { reason: "Compte prêté" });
    const people = (await call("GET", "/staff/audit/journal?group=PEOPLE", admin.token)).body;
    expect(people.items[0]).toMatchObject({
      by: "Afi",
      title: "Personne suspendue",
      subject: "Edem",
      reason: "Compte prêté",
      tone: "bad",
      link: `/staff/createurs/${creator.user.id}`,
    });
    expect(people.items.every((i: any) => i.group === "PEOPLE")).toBe(true);
    expect((await call("GET", "/staff/audit/journal", moderator.token)).status).toBe(403);
    // Every code written so far has its words.
    const all = (await call("GET", "/staff/audit/journal", admin.token)).body.items;
    expect(all.filter((i: any) => /[._]/.test(i.title))).toEqual([]);
    // A moderator's home shows their own last decisions.
    const mine = (await call("GET", "/staff/home", moderator.token)).body.decisions;
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.map((d: any) => d.title)).not.toContain("Retrait envoyé");
  });
});

describe("modules and market", () => {
  it("switching live sales off cancels the offers not live yet and refunds them", async () => {
    await call("PATCH", "/staff/modules/LIVE_SALES", admin.token, { enabled: true });
    const seller = await person({ balance: 30_000 });
    const live = await db().liveSale.create({
      data: {
        sellerId: seller.user.id,
        title: "Soldes",
        startsAt: new Date(Date.now() + DAY),
        endsAt: new Date(Date.now() + 2 * DAY),
        budget: 20_000,
        fundedAt: new Date(),
        status: "ACTIVE",
      },
    });
    await db().transaction.create({ data: { userId: seller.user.id, type: "ESCROW", amount: -20_000, status: "COMPLETED", liveId: live.id } });
    const activity = (await call("GET", "/staff/modules/activity", admin.token)).body;
    expect(activity.LIVE_SALES).toEqual({ lives: 1, running: 0, shops: 1, creators: 0, held: 20_000 });
    const off = await call("PATCH", "/staff/modules/LIVE_SALES", admin.token, { enabled: false });
    expect(off.body).toEqual({ key: "LIVE_SALES", enabled: false, cancelled: 1 });
    expect((await call("GET", "/me/wallet", seller.token)).body.available).toBe(30_000);
    expect((await checkBooks(env)).every((k) => !k.problems)).toBe(true);
  });

  it("asks the shop about a report and reads its answer", async () => {
    await call("PATCH", "/staff/modules/MARKETPLACE", admin.token, { enabled: true });
    const owner = await person();
    const shop = await db().shop.create({
      data: { ownerId: owner.user.id, slug: `wax-${Date.now()}`, name: "Wax & Co", country: "TG", whatsapp: "+22890000002" },
    });
    const report = await db().marketReport.create({ data: { shopId: shop.id, reason: "Pas comme sur la photo" } });
    const ask = (question: string) => call("POST", `/staff/market/reports/${report.id}/ask`, moderator.token, { question });
    expect((await ask("Peux-tu envoyer une vraie photo ?")).status).toBe(200);
    const [q] = (await call("GET", "/me/market/questions", owner.token)).body;
    expect(q).toMatchObject({ question: "Peux-tu envoyer une vraie photo ?", answer: null });
    expect(JSON.stringify(q)).not.toContain("Pas comme sur la photo");
    const other = await person();
    expect((await call("POST", `/me/market/questions/${report.id}/answer`, other.token, { answer: "Moi" })).status).toBe(409);
    expect((await call("POST", `/me/market/questions/${report.id}/answer`, owner.token, { answer: "C’est fait" })).status).toBe(200);
    const list = (await call("GET", "/staff/market/reports", moderator.token)).body;
    expect(list.find((r: any) => r.id === report.id)).toMatchObject({
      answer: "C’est fait",
      product: null,
      shop: { name: "Wax & Co", products: 0, ordersMonth: 0, reports: 1, verified: false },
    });
  });
});
