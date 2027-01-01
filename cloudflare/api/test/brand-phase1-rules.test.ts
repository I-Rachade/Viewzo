import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { brandVerificationCode, loginEmailFor } from "../src/brand-accounts";
import { completeEndedOrders, giveNotice, settleOrders } from "../src/brand-ends";
import { decideGuarantee, verifyPost } from "../src/brand-measure";
import { quote } from "../src/brand-pricing";
import { BRAND_SETTING_DEFAULTS, countryDefaults } from "../src/brand-settings";
import { prismaFor } from "../src/db";
import { makeUser, tokenFor } from "./helpers";

// The ten points of the phase 1 plan, validated on 2027-01-01: prices per
// country, VAT on top, 5 accounts per city, the brand's login, contesting a
// decision, the end of an order, a blocked account and the refused sectors.

const db = () => prismaFor(env);
const DAY = 86_400_000;
const HOUR = 3_600_000;

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function setModule(enabled: boolean) {
  await db().platformModule.upsert({ where: { key: "COMPTES_MARQUE" }, create: { key: "COMPTES_MARQUE", enabled }, update: { enabled } });
}

async function brand(balance = 0) {
  const { user, email } = await makeUser({ balance });
  await db().userProfile.create({ data: { userId: user.id, type: "ADVERTISER" } });
  return { user, token: await tokenFor(email) };
}

async function staff(role = "SUPER_ADMIN") {
  const { user, email } = await makeUser({ staffRole: role });
  return { user, token: await tokenFor(email), actor: { userId: user.id, role: role as never, countries: [] as string[] } };
}

const order = (over: Record<string, unknown> = {}) => withProfiles({
  brandName: "Kiosque",
  network: "TIKTOK",
  formula: "PARTNER",
  country: "TG",
  cities: ["Lomé"],
  quantity: 1,
  niche: "Mode femme",
  keywords: ["wax"],
  language: "Français",
  profiles: [],
  targeting: { cities: ["Lomé"], languages: [], themes: [], genders: [], ageRanges: [] },
  plan: "TRIAL",
  payMode: "PER_POST",
  months: 1,
  monthlyBudget: 50_000,
  sector: "FASHION",
  loginChoice: "VIEWZO",
  ...over,
});

/** One profile per account ordered. */
function withProfiles(o: Record<string, unknown>) {
  const n = o.quantity as number;
  return { ...o, profiles: Array.from({ length: n }, (_, i) => ({ name: `kiosque.${i + 1}`, bio: "La mode de Lomé. Partenaire de Kiosque." })) };
}

/** A running order with one active account held by a creator. */
async function running(budget = 100_000, extra: Record<string, unknown> = {}) {
  const b = await brand();
  const creator = await makeUser({ level: 2 });
  const o = await db().brandAccountOrder.create({
    data: {
      advertiserId: b.user.id,
      code: `CM-${crypto.randomUUID().slice(0, 8)}`,
      brandName: "Kiosque",
      network: "TIKTOK",
      country: "TG",
      quantity: 1,
      plan: "TRIAL",
      budget,
      fundedAt: new Date(),
      startsAt: new Date(Date.now() - 20 * DAY),
      endsAt: new Date(Date.now() + 10 * DAY),
      status: "ACTIVE",
      ...extra,
    },
  });
  const account = await db().brandAccount.create({
    data: {
      orderId: o.id,
      network: "TIKTOK",
      country: "TG",
      city: "Lomé",
      handle: "kiosque.lome",
      creatorId: creator.user.id,
      loginEmail: loginEmailFor(env, "Kiosque", "Lomé"),
      verificationCode: await brandVerificationCode(db()),
      status: "ACTIVE",
    },
  });
  return { brand: b, creator, order: o, account };
}

const post = (accountId: string, creatorId: string, status: string, at = new Date()) =>
  db().brandPost.create({
    data: {
      accountId,
      creatorId,
      status: status as never,
      windowStart: new Date(at.getTime() - HOUR),
      windowEnd: new Date(at.getTime() + 2 * HOUR),
      ...(status === "PUBLISHED" ? { publishedAt: at, url: "https://www.tiktok.com/@kiosque.lome/video/1", brandedFlag: true } : {}),
    },
  });

describe("plan phase 1 · prix par pays et TVA (points 1 à 4)", () => {
  it("Côte d'Ivoire et Sénégal : prix et paie +20 %, le Togo reste", () => {
    const tg = countryDefaults("TG");
    const ci = countryDefaults("CI");
    expect(tg).toEqual(BRAND_SETTING_DEFAULTS);
    expect(ci.growthMonthly).toBe(Math.round(tg.growthMonthly * 1.2));
    expect(ci.postPayTrial).toBe(Math.round(tg.postPayTrial * 1.2));
    expect(countryDefaults("SN").growthMonthly).toBe(ci.growthMonthly);
  });

  it("essai payé 400 par publication, sans frais de création ni bonus de régularité", () => {
    const s = BRAND_SETTING_DEFAULTS;
    expect(s).toMatchObject({ postPayTrial: 400, trialCreationFee: 0, regularityBonusPct: 0, vatPct: 18, brandAccountsPerCity: 5 });
    const q = quote({ plan: "GROWTH", payMode: "MONTHLY", quantity: 2, months: 1 }, s);
    expect(q.toPay).toBe(q.total + Math.round(q.total * 0.18));
  });

  it("la page des prix donne la TVA, le plafond par ville et les secteurs", async () => {
    await setModule(true);
    const { token } = await brand();
    const res = await call("GET", "/brand-orders/pricing?country=CI", token);
    expect(res.body).toMatchObject({ vatPct: 18, accountsPerCity: 5 });
    expect(res.body.sectors.some((s: { key: string; decision: string }) => s.key === "BEER" && s.decision === "ON_HOLD")).toBe(true);
  });
});

describe("plan phase 1 · commande (points 5, 6 et 10)", () => {
  beforeEach(() => setModule(true));

  it("refuse un secteur interdit, la bière en attente et la finance sans agrément", async () => {
    const { token } = await brand();
    const sectors = (await call("GET", "/brand-charter", token)).body.sectors as { key: string; decision: string }[];
    const refused = sectors.filter((s) => s.decision === "REFUSED");
    expect(refused).toHaveLength(16);
    for (const key of [refused[0].key, "BEER", "FINANCE"]) {
      const res = await call("POST", "/brand-orders", token, order({ sector: key }));
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("SECTOR");
    }
    expect((await call("POST", "/brand-orders", token, order({ sector: "NOPE" }))).status).toBe(400);
    const bank = await call("POST", "/brand-orders", token, order({ sector: "FINANCE", licenseNumber: "BCEAO-2026-0042" }));
    expect(bank.status).toBe(201);
    expect(bank.body).toMatchObject({ sector: "FINANCE", licenseNumber: "BCEAO-2026-0042" });
  });

  it("la charte est publique", async () => {
    const res = await call("GET", "/brand-charter");
    expect(res.status).toBe(200);
    expect(res.body.charter.length).toBeGreaterThanOrEqual(10);
  });

  it("e-mail de la marque : adresse et numéro valides obligatoires ; sinon Viewzo crée l'e-mail", async () => {
    const { token } = await brand();
    for (const bad of [{ loginChoice: "BRAND" }, { loginChoice: "BRAND", loginEmail: "pas-un-email", loginPhone: "+22890000000" }, { loginChoice: "BRAND", loginEmail: "a@b.tg", loginPhone: "90000000" }, { loginChoice: "AUTRE" }]) {
      expect((await call("POST", "/brand-orders", token, order(bad))).status).toBe(400);
    }
    const own = await call("POST", "/brand-orders", token, order({ loginChoice: "BRAND", loginEmail: "comptes@kiosque.tg", loginPhone: "+22890000000" }));
    expect(own.body).toMatchObject({ loginChoice: "BRAND", loginEmail: "comptes@kiosque.tg", loginPhone: "+22890000000" });
    // One e-mail and one phone per account: a network takes each for one account only.
    const two = (a: Record<string, string>, b: Record<string, string>) => ({
      ...order({ quantity: 2, cities: ["Sokodé"], loginChoice: "BRAND" }),
      profiles: [
        { name: "kiosque.un", bio: "Partenaire de Kiosque.", ...a },
        { name: "kiosque.deux", bio: "Partenaire de Kiosque.", ...b },
      ],
    });
    const same = await call("POST", "/brand-orders", token, two({ loginEmail: "a@kiosque.tg", loginPhone: "+22890000001" }, { loginEmail: "a@kiosque.tg", loginPhone: "+22890000002" }));
    expect(same.status).toBe(400);
    expect((await call("POST", "/brand-orders", token, two({ loginEmail: "a@kiosque.tg", loginPhone: "+22890000001" }, {}))).status).toBe(400);
    const pair = await call("POST", "/brand-orders", token, two({ loginEmail: "a@kiosque.tg", loginPhone: "+22890000001" }, { loginEmail: "b@kiosque.tg", loginPhone: "+22890000002" }));
    expect(pair.status).toBe(201);
    expect(pair.body.profiles.map((p: { loginEmail: string }) => p.loginEmail)).toEqual(["a@kiosque.tg", "b@kiosque.tg"]);
    const viewzo = await call("POST", "/brand-orders", token, order({ cities: ["Kara"] }));
    expect(viewzo.body.loginChoice).toBe("VIEWZO");
    expect(viewzo.body.viewzoEmails.every((e: string) => e.endsWith("@comptes.viewzo.app"))).toBe(true);
  });

  it("au plus 5 comptes par réseau et par ville, commandes en cours comprises", async () => {
    const { token } = await brand();
    const first = await call("POST", "/brand-orders", token, order({ quantity: 3 }));
    expect(first.status).toBe(201);
    const second = await call("POST", "/brand-orders", token, order({ quantity: 3 }));
    expect(second).toMatchObject({ status: 400, body: { code: "CITY_CAP" } });
    // Another city, another network, or 2 more in Lomé: fine.
    expect((await call("POST", "/brand-orders", token, order({ quantity: 3, cities: ["Kara"] }))).status).toBe(201);
    expect((await call("POST", "/brand-orders", token, order({ quantity: 3, network: "INSTAGRAM" }))).status).toBe(201);
    expect((await call("POST", "/brand-orders", token, order({ quantity: 2 }))).status).toBe(201);
    // Editing the first order counts it once, not twice.
    expect((await call("PUT", `/brand-orders/${first.body.id}`, token, order({ quantity: 3 }))).status).toBe(200);
    // A cancelled order frees its places.
    await call("POST", `/brand-orders/${first.body.id}/cancel`, token, {});
    expect((await call("POST", "/brand-orders", token, order({ quantity: 3 }))).status).toBe(201);
  });
});

describe("plan phase 1 · fin de commande (point 8)", () => {
  beforeEach(() => setModule(true));

  it("préavis de 7 jours, fin, publications en attente annulées, dépôt rendu 15 jours après", async () => {
    const { brand: b, creator, order: o, account } = await running(100_000, { spent: 30_000, endsAt: new Date(Date.now() + 40 * DAY) });
    const queued = await post(account.id, creator.user.id, "QUEUED", new Date(Date.now() + DAY));
    const published = await post(account.id, creator.user.id, "PUBLISHED", new Date(Date.now() - DAY));

    const ended = await call("POST", `/brand-orders/${o.id}/end`, b.token, {});
    expect(ended.status).toBe(200);
    expect(ended.body).toMatchObject({ noticeDays: 7, settleAfterDays: 15 });
    const endsAt = new Date(ended.body.endsAt).getTime();
    expect(Math.abs(endsAt - (Date.now() + 7 * DAY))).toBeLessThan(60_000);
    expect((await call("POST", `/brand-orders/${o.id}/end`, b.token, {})).status).toBe(409);
    // Someone else's order is not found.
    const other = await brand();
    expect((await call("POST", `/brand-orders/${o.id}/end`, other.token, {})).status).toBe(404);

    // Not yet: nothing moves.
    expect(await completeEndedOrders(env)).toBe(0);
    const at = new Date(endsAt + HOUR);
    expect(await completeEndedOrders(env, at)).toBe(1);
    expect(await completeEndedOrders(env, at)).toBe(0);
    const after = await db().brandAccountOrder.findUniqueOrThrow({ where: { id: o.id } });
    expect(after.status).toBe("COMPLETED");
    expect((await db().brandPost.findUniqueOrThrow({ where: { id: queued.id } })).status).toBe("CANCELLED");
    expect((await db().brandPost.findUniqueOrThrow({ where: { id: published.id } })).status).toBe("PUBLISHED");
    expect((await db().brandAccount.findUniqueOrThrow({ where: { id: account.id } })).status).toBe("RETURNED");

    // The last post's views are counted and charged.
    await db().brandPost.update({ where: { id: published.id }, data: { status: "PAID" } });
    // 14 days later: not yet; 15: the unused 70 000 come back, once.
    expect(await settleOrders(env, new Date(at.getTime() + 14 * DAY))).toBe(0);
    await settleOrders(env, new Date(at.getTime() + 15 * DAY + HOUR));
    await settleOrders(env, new Date(at.getTime() + 16 * DAY));
    const back = await db().transaction.findMany({ where: { brandOrderId: o.id, type: "REFUND" } });
    expect(back.map((t) => [t.payKey, t.amount])).toEqual([[`brand:settle:${o.id}`, 70_000]]);
    const settled = await db().brandAccountOrder.findUniqueOrThrow({ where: { id: o.id } });
    expect(settled).toMatchObject({ refunded: 70_000 });
    expect(settled.settledAt).not.toBeNull();
  });

  it("attend que les publications encore en cours aient fini de compter leurs vues", async () => {
    const { creator, order: o, account } = await running(100_000, { endsAt: new Date(Date.now() - HOUR) });
    const live = await post(account.id, creator.user.id, "PUBLISHED", new Date(Date.now() - 2 * DAY));
    expect(await completeEndedOrders(env)).toBe(1);
    const later = new Date(Date.now() + 16 * DAY);
    expect(await settleOrders(env, later)).toBe(0);
    expect(await db().transaction.count({ where: { brandOrderId: o.id, type: "REFUND" } })).toBe(0);
    expect((await db().brandAccountOrder.findUniqueOrThrow({ where: { id: o.id } })).settledAt).toBeNull();
    await db().brandPost.update({ where: { id: live.id }, data: { status: "PAID" } });
    expect(await settleOrders(env, later)).toBe(1);
    expect(await db().transaction.count({ where: { brandOrderId: o.id, type: "REFUND" } })).toBe(1);
  });

  it("s'arrête seule à sa date, même sans préavis", async () => {
    const { order: o } = await running(100_000, { endsAt: new Date(Date.now() - HOUR) });
    expect(await giveNotice(env, o.id, { userId: o.advertiserId })).toBeInstanceOf(Date);
    expect(await completeEndedOrders(env)).toBe(1);
    expect((await db().brandAccountOrder.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("COMPLETED");
  });
});

describe("plan phase 1 · compte bloqué sans faute (point 9)", () => {
  it("les publications restantes restent au crédit de la marque, le créateur garde sa paie", async () => {
    await setModule(true);
    const { creator, account } = await running();
    const admin = await staff();
    const done = await post(account.id, creator.user.id, "PUBLISHED", new Date(Date.now() - 2 * DAY));
    await verifyPost(env, { postId: done.id, actor: admin.actor, approve: true, reason: "ok" });
    const waiting = await post(account.id, creator.user.id, "QUEUED", new Date(Date.now() + DAY));
    await db().brandAccount.update({ where: { id: account.id }, data: { status: "FRAGILE" } });
    const g = await db().guarantee.create({ data: { accountId: account.id, reason: "BLOCKED", postIds: "[]", status: "REQUESTED" } });
    const r = await decideGuarantee(env, { guaranteeId: g.id, accept: true, reason: "Bloqué par le réseau sans faute", actor: admin.actor }, { newAccount: async () => ({ loginEmail: loginEmailFor(env, "Kiosque", "Lomé"), verificationCode: await brandVerificationCode(db()) }) });
    expect(r).toMatchObject({ ok: true, status: "ACCEPTED" });
    expect((await db().brandPost.findUniqueOrThrow({ where: { id: waiting.id } })).status).toBe("CANCELLED");
    const paid = await db().transaction.findMany({ where: { userId: creator.user.id, type: "EARNING" } });
    expect(paid.map((t) => t.amount)).toEqual([400]);
  });
});

describe("plan phase 1 · contestation (point 7)", () => {
  beforeEach(() => setModule(true));

  it("le créateur conteste sous 7 jours, un second membre tranche", async () => {
    const { creator, account } = await running();
    const first = await staff();
    const p = await post(account.id, creator.user.id, "PUBLISHED", new Date(Date.now() - DAY));
    await verifyPost(env, { postId: p.id, actor: first.actor, approve: false, reason: "Mention partenaire absente" });
    const token = await tokenFor(creator.email);

    const list = await call("GET", "/me/brand-appeals", token);
    expect(list.body.contestable.map((x: { entityId: string }) => x.entityId)).toContain(p.id);
    expect((await call("POST", "/me/brand-appeals", token, { entity: "BrandPost", entityId: p.id, reason: "court" })).status).toBe(400);
    const sent = await call("POST", "/me/brand-appeals", token, { entity: "BrandPost", entityId: p.id, reason: "La mention est dans la légende, voir 0:03" });
    expect(sent.status).toBe(201);
    expect((await call("POST", "/me/brand-appeals", token, { entity: "BrandPost", entityId: p.id, reason: "Encore une fois, merci" })).status).toBe(409);
    // Another creator cannot contest it.
    const stranger = await makeUser({ level: 2 });
    expect((await call("POST", "/me/brand-appeals", await tokenFor(stranger.email), { entity: "BrandPost", entityId: p.id, reason: "Ce n'est pas à moi" })).status).toBe(404);

    const queue = await call("GET", "/staff/brand-appeals", first.token);
    expect(queue.body.find((a: { id: string }) => a.id === sent.body.id)).toMatchObject({ mine: true });
    const self = await call("POST", `/staff/brand-appeals/${sent.body.id}/decide`, first.token, { overturn: true, reason: "Je me suis trompé" });
    expect(self).toMatchObject({ status: 403, body: { code: "SECOND_PERSON" } });

    const second = await staff();
    const ok = await call("POST", `/staff/brand-appeals/${sent.body.id}/decide`, second.token, { overturn: true, reason: "Mention visible dans la légende" });
    expect(ok.body).toMatchObject({ status: "OVERTURNED" });
    expect((await db().brandPost.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("PUBLISHED");
    expect((await call("POST", `/staff/brand-appeals/${sent.body.id}/decide`, second.token, { overturn: false, reason: "encore" })).status).toBe(404);
    // Verified again, paid as usual.
    await verifyPost(env, { postId: p.id, actor: second.actor, approve: true, reason: "ok" });
    const paid = await db().transaction.findMany({ where: { userId: creator.user.id, type: "EARNING" } });
    expect(paid.map((t) => t.amount)).toEqual([400]);
  });

  it("refuse après 7 jours", async () => {
    const { creator, account } = await running();
    const admin = await staff();
    const p = await post(account.id, creator.user.id, "PUBLISHED", new Date(Date.now() - 10 * DAY));
    await verifyPost(env, { postId: p.id, actor: admin.actor, approve: false, reason: "Lien cassé" });
    await db().auditLog.updateMany({ where: { entityId: p.id, action: "brandpost.rejected" }, data: { createdAt: new Date(Date.now() - 8 * DAY) } });
    const res = await call("POST", "/me/brand-appeals", await tokenFor(creator.email), { entity: "BrandPost", entityId: p.id, reason: "Le lien marchait hier soir" });
    expect(res).toMatchObject({ status: 409, body: { code: "APPEAL_LATE" } });
  });
});
