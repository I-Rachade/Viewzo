import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { BRAND_CONTRACT_VERSION } from "../src/brand-contract";
import { places, quote, QuoteError } from "../src/brand-pricing";
import { BRAND_SETTING_DEFAULTS } from "../src/brand-settings";
import { deleteAccount } from "../src/account-deletion";
import { brandEscrowStatements } from "../src/brand-orders";
import { prismaFor } from "../src/db";
import { makeUser, tokenFor } from "./helpers";

// Comptes Marque, phase 5: order, contract, payment into escrow, invoice and
// the team's check (steps 41 to 50).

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

async function setModule(enabled: boolean) {
  await db().platformModule.upsert({
    where: { key: "COMPTES_MARQUE" },
    create: { key: "COMPTES_MARQUE", enabled },
    update: { enabled },
  });
}

async function brand(balance = 0) {
  const { user, email } = await makeUser({ balance });
  await db().userProfile.create({ data: { userId: user.id, type: "ADVERTISER" } });
  return { user, token: await tokenFor(email) };
}

async function staff(role: string) {
  const { user, email } = await makeUser({ staffRole: role });
  return { user, token: await tokenFor(email) };
}

const order = (over: Record<string, unknown> = {}) => ({
  brandName: "Kiosque",
  network: "TIKTOK",
  formula: "PARTNER",
  country: "TG",
  cities: ["Lomé", "Kara"],
  quantity: 2,
  niche: "Mode femme",
  keywords: ["pagne", "wax"],
  language: "Français",
  profiles: [
    { name: "kiosque.lome", bio: "La mode de Lomé. Partenaire de Kiosque.", loginEmail: "lome@kiosque.tg", loginPhone: "+22890000001" },
    { name: "kiosque.kara", bio: "La mode de Kara. Partenaire de Kiosque.", loginEmail: "kara@kiosque.tg", loginPhone: "+22890000002" },
  ],
  targeting: { cities: ["Lomé"], languages: [], themes: ["Mode"], genders: ["FEMALE"], ageRanges: ["18-24"] },
  plan: "TRIAL",
  payMode: "PER_POST",
  months: 1,
  monthlyBudget: 50_000,
  sector: "FASHION",
  loginChoice: "BRAND",
  ...over,
});

const balanceOf = async (token: string) => (await call("GET", "/me/wallet", token)).body.available as number;

/** An order created, its contract accepted: ready to be paid. */
async function toPay(token: string, over: Record<string, unknown> = {}) {
  const created = await call("POST", "/brand-orders", token, order(over));
  expect(created.status).toBe(201);
  const accepted = await call("POST", `/brand-orders/${created.body.id}/contract`, token, { version: BRAND_CONTRACT_VERSION });
  expect(accepted.status).toBe(200);
  return accepted.body;
}

describe("Comptes Marque · prix (étapes 44, 45, 47)", () => {
  const s = BRAND_SETTING_DEFAULTS;

  it("prices a trial: the monthly budget, VAT on top, no creation fee by default", () => {
    const q = quote({ plan: "TRIAL", payMode: "PER_POST", quantity: 3, months: 2, monthlyBudget: 60_000 }, s);
    expect(q.lines.map((l) => l.amount)).toEqual([120_000]);
    expect(q).toMatchObject({ total: 120_000, vatPct: 18, vat: 21_600, toPay: 141_600 });
    expect(quote({ plan: "TRIAL", payMode: "PER_VIEWS", quantity: 1, months: 1 }, s).total).toBe(50_000);
    // A fee the team sets for a country comes back as its own line.
    const fee = quote({ plan: "TRIAL", payMode: "PER_POST", quantity: 3, months: 2, monthlyBudget: 60_000 }, { ...s, trialCreationFee: 3000 });
    expect(fee.lines.map((l) => l.amount)).toEqual([9_000, 120_000]);
  });

  it("refuses what the plan does not allow", () => {
    const bad = [
      { plan: "TRIAL", payMode: "PER_POST", quantity: 1, months: 1, monthlyBudget: 49_999 },
      { plan: "TRIAL", payMode: "MONTHLY", quantity: 1, months: 1 },
      { plan: "TRIAL", payMode: "PER_POST", quantity: 6, months: 1 },
      { plan: "GROWTH", payMode: "PER_POST", quantity: 1, months: 1 },
      { plan: "GROWTH", payMode: "MONTHLY", quantity: 0, months: 1 },
      { plan: "GROWTH", payMode: "MONTHLY", quantity: 1, months: 13 },
      { plan: "GROWTH", payMode: "MONTHLY", quantity: 1, months: 1.5 },
      { plan: "SME_PACK", payMode: "MONTHLY", quantity: 2, months: 1 },
      { plan: "SME_PACK", payMode: "MONTHLY", quantity: 3, months: 1, salesGoal: 20 },
      { plan: "MULTI_COUNTRY", payMode: "MONTHLY", quantity: 1, months: 1 },
    ];
    for (const input of bad) expect(() => quote(input as never, s)).toThrow(QuoteError);
  });

  it("prices growth and the SME pack per month, from the country's settings", () => {
    expect(quote({ plan: "GROWTH", payMode: "MONTHLY", quantity: 10, months: 3 }, s).total).toBe(1_200_000);
    expect(quote({ plan: "SME_PACK", payMode: "MONTHLY", quantity: 2, months: 2, salesGoal: 30 }, s).total).toBe(150_000);
    expect(quote({ plan: "GROWTH", payMode: "MONTHLY", quantity: 1, months: 1 }, { ...s, growthMonthly: 500_000 }).total).toBe(
      500_000,
    );
  });

  it("counts places given and left", () => {
    expect(places(5, 2)).toEqual({ ordered: 5, assigned: 2, remaining: 3 });
    expect(places(5, 9)).toEqual({ ordered: 5, assigned: 5, remaining: 0 });
  });
});

describe("Comptes Marque · commande et paiement (étapes 41 à 50)", () => {
  beforeEach(() => setModule(true));

  it("answers 404 MODULE_OFF while the module is off", async () => {
    await setModule(false);
    const { token } = await brand();
    for (const [m, p] of [
      ["GET", "/brand-orders/contract"],
      ["POST", "/brand-orders"],
      ["GET", "/me/brand-orders"],
    ]) {
      const res = await call(m, p, token, m === "POST" ? order() : undefined);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("MODULE_OFF");
    }
    const admin = await staff("SUPER_ADMIN");
    expect((await call("GET", "/staff/brand-orders", admin.token)).body.code).toBe("MODULE_OFF");
  });

  it("creates an order with one account per place, profiles and targeting kept", async () => {
    const { user, token } = await brand();
    const created = await call("POST", "/brand-orders", token, order());
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      status: "DRAFT",
      total: 50_000,
      vat: 9_000,
      toPay: 59_000,
      sector: "FASHION",
      loginChoice: "BRAND",
      loginEmail: "lome@kiosque.tg",
      quantity: 2,
      cities: ["Lomé", "Kara"],
      profiles: [{ name: "kiosque.lome" }, { name: "kiosque.kara" }],
      places: { ordered: 2, assigned: 0, remaining: 2 },
      targeting: { genders: ["FEMALE"], ageRanges: ["18-24"] },
    });
    expect(created.body.code).toMatch(/^CM\d{6}$/);
    const accounts = await db().brandAccount.findMany({ where: { orderId: created.body.id }, orderBy: { createdAt: "asc" } });
    expect(accounts.map((a) => [a.city, a.displayName, a.status, a.creatorId])).toEqual([
      ["Lomé", "kiosque.lome", "REQUESTED", null],
      ["Kara", "kiosque.kara", "REQUESTED", null],
    ]);
    expect(accounts.every((a) => a.loginEmail.endsWith("@comptes.viewzo.app") && /^VZ-M\d{6}$/.test(a.verificationCode))).toBe(true);

    // Fewer places: the extra account goes; the price follows.
    const one = order({ quantity: 1, profiles: [order().profiles[0]] });
    const updated = await call("PUT", `/brand-orders/${created.body.id}`, token, one);
    expect(updated.body).toMatchObject({ quantity: 1, total: 50_000, toPay: 59_000 });
    expect(await db().brandAccount.count({ where: { orderId: created.body.id } })).toBe(1);

    // Someone else's order is not found.
    const other = await brand();
    expect((await call("GET", `/me/brand-orders/${created.body.id}`, other.token)).status).toBe(404);
    expect(user.id).toBeTruthy();
  });

  it("refuses an order the rules forbid", async () => {
    const { token } = await brand();
    const tries = [
      order({ quantity: 3 }),
      order({ plan: "GROWTH", payMode: "PER_POST" }),
      order({ network: "WHATSAPP_STATUS" }),
      order({ formula: "WHATSAPP_RELAY" }),
      order({ targeting: { genders: ["OTHER"] } }),
      order({ plan: "MULTI_COUNTRY", payMode: "MONTHLY" }),
      order({ price: 1 }),
    ];
    for (const t of tries) expect((await call("POST", "/brand-orders", token, t)).status).toBe(400);
  });

  it("needs the contract before paying, and keeps its version, date and address", async () => {
    const { token } = await brand(100_000);
    const created = await call("POST", "/brand-orders", token, order());
    const early = await call("POST", `/brand-orders/${created.body.id}/pay`, token, { method: "WALLET" });
    expect(early.status).toBe(400);
    expect(early.body.code).toBe("CONTRACT_REQUIRED");
    const old = await call("POST", `/brand-orders/${created.body.id}/contract`, token, { version: "ancienne" });
    expect(old.body.code).toBe("CONTRACT_CHANGED");

    const accepted = await call("POST", `/brand-orders/${created.body.id}/contract`, token, { version: BRAND_CONTRACT_VERSION });
    expect(accepted.body).toMatchObject({ status: "PENDING_PAYMENT", contractVersion: BRAND_CONTRACT_VERSION });
    expect(accepted.body.contractAcceptedAt).not.toBeNull();

    // A change after the contract sends it back to draft: the brand accepts again.
    const changed = await call("PUT", `/brand-orders/${created.body.id}`, token, order({ months: 2 }));
    expect(changed.body).toMatchObject({ status: "DRAFT", contractVersion: null, total: 100_000, toPay: 118_000 });
    const journal = await db().auditLog.findMany({ where: { entityId: created.body.id }, orderBy: { createdAt: "asc" } });
    expect(journal.map((j) => j.action)).toEqual(["brandaccountorder.pending_payment", "brandaccountorder.draft"]);
  });

  it("pays from the wallet once: escrow, invoice, team queue", async () => {
    const { user, token } = await brand(60_000);
    const ready = await toPay(token);
    const pay = () => call("POST", `/brand-orders/${ready.id}/pay`, token, { method: "WALLET" });
    const results = await Promise.all([pay(), pay(), pay()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);

    // The budget goes into escrow; the VAT is collected apart.
    expect(await balanceOf(token)).toBe(1_000);
    const wallet = (await call("GET", "/me/wallet", token)).body;
    expect(wallet.escrow).toBe(50_000);
    expect(wallet.brandEscrows).toEqual([expect.objectContaining({ id: ready.id, left: 50_000 })]);
    const escrows = await db().transaction.findMany({ where: { brandOrderId: ready.id }, orderBy: { type: "asc" } });
    expect(escrows.map((t) => [t.type, t.amount, t.payKey]).sort()).toEqual(
      [
        ["ESCROW", -50_000, `brand:escrow:${ready.id}`],
        ["COMMISSION", -9_000, `brand:vat:${ready.id}`],
      ].sort(),
    );

    const view = (await call("GET", `/me/brand-orders/${ready.id}`, token)).body;
    expect(view).toMatchObject({ status: "PENDING_REVIEW", total: 50_000, vat: 9_000, toPay: 59_000 });
    expect(view.invoices).toHaveLength(1);
    const invoice = (await call("GET", `/me/invoices/${view.invoices[0].number}`, token)).body;
    expect(invoice).toMatchObject({
      amount: 59_000,
      method: "WALLET",
      orderId: ready.id,
      beforeTax: false,
      subtotal: 50_000,
      vat: 9_000,
      lines: [{ amount: 50_000 }, { amount: 9_000, tax: true }],
    });
    expect(invoice.number).toMatch(new RegExp(`^VZF-${new Date().getUTCFullYear()}-\\d{6}$`));
    const other = await brand();
    expect((await call("GET", `/me/invoices/${invoice.number}`, other.token)).status).toBe(404);
    expect(user.id).toBeTruthy();
  });

  it("refuses to pay with a short balance, and changes nothing", async () => {
    const { token } = await brand(10_000);
    const ready = await toPay(token);
    const res = await call("POST", `/brand-orders/${ready.id}/pay`, token, { method: "WALLET" });
    expect(res.body.message).toBe("Solde insuffisant");
    expect((await call("GET", `/me/brand-orders/${ready.id}`, token)).body).toMatchObject({ status: "PENDING_PAYMENT", invoices: [] });
    expect(await db().invoice.count({ where: { brandOrderId: ready.id } })).toBe(0);
  });

  it("pays by Mobile Money: once the provider confirms, the money goes into escrow", async () => {
    const { token } = await brand();
    const ready = await toPay(token, { plan: "SME_PACK", payMode: "MONTHLY", salesGoal: 20, quantity: 2, monthlyBudget: undefined });
    expect(ready).toMatchObject({ total: 75_000, vat: 13_500, toPay: 88_500 });
    const started = await call("POST", `/brand-orders/${ready.id}/pay`, token, { method: "MOBILE_MONEY" });
    expect(started.body).toMatchObject({ kind: "PAYIN", amount: 88_500 });
    const hook = () => call("POST", "/payments/webhooks/local", undefined, { reference: started.body.reference });
    await Promise.all([hook(), hook()]);
    const view = (await call("GET", `/me/brand-orders/${ready.id}`, token)).body;
    expect(view.status).toBe("PENDING_REVIEW");
    expect(await balanceOf(token)).toBe(0);
    expect(await db().transaction.count({ where: { brandOrderId: ready.id, type: "ESCROW" } })).toBe(1);
    const invoice = await db().invoice.findFirstOrThrow({ where: { brandOrderId: ready.id } });
    expect(invoice).toMatchObject({ method: "MOBILE_MONEY", amount: 88_500 });
    expect(invoice.paymentId).toBe(started.body.id);
  });

  it("the team validates: the order runs and the brand is told", async () => {
    const { user, token } = await brand(60_000);
    const ready = await toPay(token);
    await call("POST", `/brand-orders/${ready.id}/pay`, token, { method: "WALLET" });
    // A creator of Lomé who runs brand accounts: told of the new mission.
    await db().brandAccountSettings.upsert({
      where: { country: "TG" },
      create: { country: "TG", values: JSON.stringify({ minJudgedPosts: 0, minValidationPct: 0 }) },
      update: { values: JSON.stringify({ minJudgedPosts: 0, minValidationPct: 0 }) },
    });
    const near = await makeUser({ level: 2 });
    await db().creatorSkills.create({
      data: {
        userId: near.user.id,
        taskTypes: JSON.stringify(["BRAND_ACCOUNT"]),
        showsFace: true,
        cities: JSON.stringify(["Lomé"]),
        countries: JSON.stringify(["TG"]),
        tasksPerWeek: 3,
      },
    });

    const support = await staff("SUPPORT");
    expect((await call("POST", `/staff/brand-orders/${ready.id}/approve`, support.token, {})).status).toBe(403);
    const mod = await staff("MODERATOR");
    const queue = (await call("GET", "/staff/brand-orders", mod.token)).body;
    expect(queue.map((o: { id: string }) => o.id)).toContain(ready.id);
    const ok = await call("POST", `/staff/brand-orders/${ready.id}/approve`, mod.token, {});
    expect(ok.body).toEqual({ id: ready.id, status: "ACTIVE" });
    expect((await call("POST", `/staff/brand-orders/${ready.id}/approve`, mod.token, {})).status).toBe(409);
    const after = await db().brandAccountOrder.findUniqueOrThrow({ where: { id: ready.id } });
    expect(after.startsAt).not.toBeNull();
    expect(after.endsAt).not.toBeNull();
    const log = await db().auditLog.findFirstOrThrow({ where: { entityId: ready.id, action: "brandaccountorder.active" } });
    expect(log.reason).toBeTruthy();
    expect(await db().notification.count({ where: { userId: user.id } })).toBe(1);
    expect(await db().notification.count({ where: { userId: near.user.id, type: "NEW_TASK" } })).toBe(1);
  });

  it("the team refuses with a reason: escrow back to the wallet, places closed", async () => {
    const { token } = await brand(60_000);
    const ready = await toPay(token);
    await call("POST", `/brand-orders/${ready.id}/pay`, token, { method: "WALLET" });
    const mod = await staff("MODERATOR");
    expect((await call("POST", `/staff/brand-orders/${ready.id}/reject`, mod.token, {})).status).toBe(400);
    const refused = await call("POST", `/staff/brand-orders/${ready.id}/reject`, mod.token, { reason: "Secteur refusé : paris" });
    expect(refused.body).toEqual({ id: ready.id, status: "REJECTED", refunded: 50_000 });
    expect(await balanceOf(token)).toBe(60_000);
    expect((await call("GET", "/me/wallet", token)).body.escrow).toBe(0);
    const view = (await call("GET", `/me/brand-orders/${ready.id}`, token)).body;
    expect(view).toMatchObject({ status: "REJECTED", statusReason: "Secteur refusé : paris", refunded: 50_000 });
    expect(await db().brandAccount.count({ where: { orderId: ready.id, status: "CLOSED" } })).toBe(2);
  });

  it("the brand cancels before the team decides and gets its money back, once", async () => {
    const { token } = await brand(60_000);
    const ready = await toPay(token);
    await call("POST", `/brand-orders/${ready.id}/pay`, token, { method: "WALLET" });
    const cancel = () => call("POST", `/brand-orders/${ready.id}/cancel`, token, {});
    const results = await Promise.all([cancel(), cancel()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await balanceOf(token)).toBe(60_000);
    // The budget and the VAT come back once each.
    const refunds = await db().transaction.findMany({ where: { brandOrderId: ready.id, type: "REFUND" } });
    expect(refunds.map((t) => [t.payKey, t.amount]).sort()).toEqual(
      [
        [`brand:refund:${ready.id}`, 50_000],
        [`brand:vat-refund:${ready.id}`, 9_000],
      ].sort(),
    );
  });

  it("a team member cannot decide on their own order", async () => {
    const mod = await staff("MODERATOR");
    await db().transaction.create({
      data: { userId: mod.user.id, type: "DEPOSIT", amount: 60_000, status: "COMPLETED", availableAt: new Date(Date.now() - 60_000) },
    });
    const ready = await toPay(mod.token);
    await call("POST", `/brand-orders/${ready.id}/pay`, mod.token, { method: "WALLET" });
    expect((await call("POST", `/staff/brand-orders/${ready.id}/approve`, mod.token, {})).status).toBe(403);
  });

  it("counts the creators who fit the targeting", async () => {
    const { token } = await brand();
    const make = async (skills: Record<string, unknown>) => {
      const { user } = await makeUser({ level: 2 });
      await db().creatorSkills.create({
        data: { userId: user.id, showsFace: true, tasksPerWeek: 3, cities: '["Lomé"]', languages: '["Français"]', themes: '["Mode"]', ...skills },
      });
    };
    const before = (await call("POST", "/brand-orders/match", token, { network: "TIKTOK", country: "TG", targeting: { themes: ["Cuisine"] } })).body
      .creators;
    await make({ gender: "FEMALE", ageRange: "18-24", themes: '["Cuisine"]' });
    await make({ gender: "MALE", ageRange: "18-24", themes: '["Cuisine"]' });
    const all = await call("POST", "/brand-orders/match", token, { network: "TIKTOK", country: "TG", targeting: { themes: ["cuisine"] } });
    expect(all.body.creators).toBe(before + 2);
    const women = await call("POST", "/brand-orders/match", token, {
      network: "TIKTOK",
      country: "TG",
      targeting: { themes: ["Cuisine"], genders: ["FEMALE"] },
    });
    expect(women.body.creators).toBeGreaterThanOrEqual(1);
    expect(women.body.creators).toBeLessThan(all.body.creators);
  });

  it("offers profile ideas without the AI key, with the partner mention", async () => {
    const { token } = await brand();
    const res = await call("POST", "/brand-orders/profile-ideas", token, {
      brandName: "Kiosque",
      network: "TIKTOK",
      niche: "Mode femme",
      keywords: ["wax"],
      language: "Français",
      cities: ["Lomé"],
    });
    expect(res.body).toHaveLength(3);
    for (const p of res.body) expect(p.bio).toContain("Partenaire de Kiosque");
  });
});

describe("Comptes Marque · relecture indépendante", () => {
  beforeEach(() => setModule(true));

  it("never charges a price read before an edit and a new acceptance", async () => {
    const { token } = await brand(500_000);
    const ready = await toPay(token);
    const stale = await db().brandAccountOrder.findUniqueOrThrow({ where: { id: ready.id } });
    expect((await call("PUT", `/brand-orders/${ready.id}`, token, order({ months: 3 }))).status).toBe(200);
    const again = await call("POST", `/brand-orders/${ready.id}/contract`, token, { version: BRAND_CONTRACT_VERSION });
    expect(again.body.total).toBeGreaterThan(stale.budget);
    const results = await env.DB.batch(brandEscrowStatements(env, stale, [], { method: "WALLET" }));
    expect(results[0].meta.changes).toBe(0);
    expect(await db().transaction.count({ where: { brandOrderId: ready.id, type: "ESCROW" } })).toBe(0);
    expect(await db().invoice.count({ where: { brandOrderId: ready.id } })).toBe(0);
    expect(await balanceOf(token)).toBe(500_000);
  });

  it("accepts the contract only on the total shown, and again after a new version", async () => {
    const { token } = await brand();
    const created = await call("POST", "/brand-orders", token, order());
    const wrong = await call("POST", `/brand-orders/${created.body.id}/contract`, token, { version: BRAND_CONTRACT_VERSION, total: 1 });
    expect(wrong).toMatchObject({ status: 409, body: { code: "PRICE_CHANGED" } });
    const ok = await call("POST", `/brand-orders/${created.body.id}/contract`, token, { version: BRAND_CONTRACT_VERSION, total: created.body.total });
    expect(ok.body.status).toBe("PENDING_PAYMENT");

    await db().brandAccountOrder.update({ where: { id: created.body.id }, data: { contractVersion: "ancienne" } });
    const refused = await call("POST", `/brand-orders/${created.body.id}/pay`, token, { method: "WALLET" });
    expect(refused.body.code).toBe("CONTRACT_REQUIRED");
    const renewed = await call("POST", `/brand-orders/${created.body.id}/contract`, token, { version: BRAND_CONTRACT_VERSION });
    expect(renewed.body).toMatchObject({ status: "PENDING_PAYMENT", contractVersion: BRAND_CONTRACT_VERSION });

    const journal = await db().auditLog.findMany({ where: { entityId: created.body.id } });
    expect(JSON.stringify(journal.map((j) => j.after))).not.toContain("contractIp");
  });

  it("keeps one Mobile Money payment at a time, and no edit while it waits", async () => {
    const { token } = await brand();
    const ready = await toPay(token);
    const started = await call("POST", `/brand-orders/${ready.id}/pay`, token, { method: "MOBILE_MONEY" });
    expect(started.body.amount).toBe(ready.toPay);
    const twice = await call("POST", `/brand-orders/${ready.id}/pay`, token, { method: "MOBILE_MONEY" });
    expect(twice).toMatchObject({ status: 409, body: { code: "PAYIN_OPEN" } });
    const edit = await call("PUT", `/brand-orders/${ready.id}`, token, order({ months: 3 }));
    expect(edit).toMatchObject({ status: 409, body: { code: "PAYIN_OPEN" } });
  });

  it("leaves a Mobile Money payment of another amount in the wallet", async () => {
    const { token } = await brand();
    const ready = await toPay(token);
    const started = await call("POST", `/brand-orders/${ready.id}/pay`, token, { method: "MOBILE_MONEY" });
    // The price changed behind the payment's back.
    await db().brandAccountOrder.update({ where: { id: ready.id }, data: { budget: ready.total + 10_000 } });
    await call("POST", "/payments/webhooks/local", undefined, { reference: started.body.reference });
    expect((await call("GET", `/me/brand-orders/${ready.id}`, token)).body.status).toBe("PENDING_PAYMENT");
    expect(await balanceOf(token)).toBe(ready.toPay);
    expect(await db().transaction.count({ where: { brandOrderId: ready.id, type: "ESCROW" } })).toBe(0);
  });
});

describe("Comptes Marque · données de la marque", () => {
  beforeEach(() => setModule(true));

  it("exports the orders and invoices, blocks deletion while paid, then keeps only the figures", async () => {
    const { user, token } = await brand(59_000);
    const draft = await call("POST", "/brand-orders", token, order({ whatsapp: "+22890000000" }));
    const paid = await toPay(token, { whatsapp: "+22890000001" });
    expect((await call("POST", `/brand-orders/${paid.id}/pay`, token, { method: "WALLET" })).status).toBe(200);

    const exported = await call("GET", "/me/export", token);
    expect(exported.body.brandOrders).toHaveLength(2);
    expect(exported.body.brandOrders[1]).toMatchObject({ code: paid.code, cities: ["Lomé", "Kara"], targeting: { genders: ["FEMALE"] } });
    expect(exported.body.invoices[0].lines).toHaveLength(2);

    const state = await call("GET", "/me/deletion", token);
    expect(state.body.blockers.map((b: { link: string }) => b.link)).toContain("/comptes-marque/commandes");

    await db().brandAccountOrder.update({ where: { id: paid.id }, data: { status: "COMPLETED" } });
    await deleteAccount(env, user.id);
    expect(await db().brandAccountOrder.findUnique({ where: { id: draft.body.id } })).toBeNull();
    const kept = await db().brandAccountOrder.findUniqueOrThrow({ where: { id: paid.id } });
    expect(kept).toMatchObject({ budget: 50_000, vat: 9_000, whatsapp: null, contractIp: null });
    expect(await db().invoice.findFirstOrThrow({ where: { brandOrderId: paid.id } })).toMatchObject({ buyerEmail: user.email, buyerCountry: "TG" });
  });
});
