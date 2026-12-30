import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { makeUser, tokenFor } from "./helpers";
import { fcfa } from "../src/french";

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const withdraw = (token: string, amount: number, extra: Record<string, unknown> = {}) =>
  call("POST", "/me/wallet/withdrawals", token, { amount, beneficiaryName: "Ama Mensah", ...extra });

async function balanceOf(token: string) {
  return (await call("GET", "/me/wallet", token)).body.available as number;
}

async function staff(role: string) {
  const { email, user } = await makeUser({ staffRole: role });
  return { token: await tokenFor(email), user };
}

async function campaignFor(advertiserId: string, budget: number, status = "PENDING_PAYMENT") {
  return prismaFor(env).campaign.create({
    data: {
      code: `C${crypto.randomUUID().slice(0, 8)}`,
      advertiserId,
      title: "Lancement",
      objective: "AWARENESS",
      package: "BASIC",
      contentCase: "READY",
      budget,
      language: "fr",
      status: status as never,
      startsAt: new Date(),
      endsAt: new Date(Date.now() + 7 * 86_400_000),
      countries: JSON.stringify(["TG"]),
    },
  });
}

describe("withdrawals without interactive transactions", () => {
  it("holds the amount and lowers the balance", async () => {
    const { email } = await makeUser({ level: 2, balance: 5000 });
    const token = await tokenFor(email);
    const res = await withdraw(token, 2000);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ kind: "PAYOUT", provider: "local", status: "REQUESTED", amount: 2000 });
    expect(res.body.reference).toMatch(/^VZR[0-9A-F]{16}$/);
    expect(await balanceOf(token)).toBe(3000);
    const summary = (await call("GET", "/me/wallet", token)).body;
    expect(summary).toMatchObject({ pendingWithdrawals: 2000, withdrawalsOpen: true, provider: "local", minWithdrawal: 1000 });
    expect((await call("GET", "/me/wallet/withdrawals", token)).body).toHaveLength(1);
  });

  it("refuses more than the balance and writes nothing", async () => {
    const { email, user } = await makeUser({ level: 2, balance: 1500 });
    const res = await withdraw(await tokenFor(email), 2000);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Solde disponible insuffisant");
    // The batch is all or nothing: no payment row without its transaction.
    expect(await prismaFor(env).payment.count({ where: { userId: user.id } })).toBe(0);
  });

  it("checks the request like the backend", async () => {
    const { email } = await makeUser({ level: 2, balance: 5000 });
    const token = await tokenFor(email);
    const bad = await call("POST", "/me/wallet/withdrawals", token, { amount: 10.5, beneficiaryName: "Al" });
    expect(bad.body.message).toEqual([
      "amount must be an integer number",
      "beneficiaryName must be longer than or equal to 3 characters",
    ]);
    expect((await withdraw(token, 500)).body.message).toBe("Retrait minimum : 1000 FCFA");
  });

  it("20 withdrawals at the same moment never spend money twice", async () => {
    const { email, user } = await makeUser({ level: 2, balance: 5000 });
    const token = await tokenFor(email);
    const results = await Promise.all(Array.from({ length: 20 }, () => withdraw(token, 1000)));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(5);
    expect(statuses.filter((s) => s === 400)).toHaveLength(15);
    expect(await balanceOf(token)).toBe(0);
    const db = prismaFor(env);
    expect(await db.payment.count({ where: { userId: user.id } })).toBe(5);
    expect(await db.transaction.count({ where: { userId: user.id, type: "WITHDRAWAL" } })).toBe(5);
  });

  it("money not yet available or frozen cannot be withdrawn", async () => {
    const { email, user } = await makeUser({ level: 2 });
    await prismaFor(env).transaction.createMany({
      data: [
        { userId: user.id, type: "EARNING", amount: 3000, availableAt: new Date(Date.now() + 86_400_000) },
        { userId: user.id, type: "EARNING", amount: 3000, frozen: true },
      ],
    });
    const token = await tokenFor(email);
    expect((await withdraw(token, 1000)).status).toBe(400);
    expect((await call("GET", "/me/wallet", token)).body).toMatchObject({ available: 0, held: 3000, frozen: 3000 });
  });

  it("is closed below level 2", async () => {
    const { email } = await makeUser({ level: 1, balance: 5000 });
    expect((await withdraw(await tokenFor(email), 1000)).status).toBe(403);
  });

  it("a finished payment is never reopened, even by raw SQL", async () => {
    const { email } = await makeUser({ level: 2, balance: 5000 });
    const payment = (await withdraw(await tokenFor(email), 1000)).body;
    await env.DB.prepare(`UPDATE "Payment" SET "status" = 'SUCCEEDED' WHERE "id" = ?`).bind(payment.id).run();
    await expect(
      env.DB.prepare(`UPDATE "Payment" SET "status" = 'REQUESTED' WHERE "id" = ?`).bind(payment.id).run(),
    ).rejects.toThrow(/PAYMENT_FINAL/);
  });
});

describe("finance review", () => {
  it("three clicks at the same moment send the payout once, and it is paid", async () => {
    const { email, user } = await makeUser({ level: 2, balance: 5000 });
    const token = await tokenFor(email);
    const payment = (await withdraw(token, 1000)).body;
    const finance = await staff("FINANCE");
    const approve = () =>
      call("POST", `/staff/withdrawals/${payment.id}/review`, finance.token, { decision: "APPROVE" });
    const results = await Promise.all([approve(), approve(), approve()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    // The local provider pays at once.
    expect(results.find((r) => r.status === 200)!.body.status).toBe("SUCCEEDED");
    const db = prismaFor(env);
    expect((await db.transaction.findFirst({ where: { paymentId: payment.id } }))!.status).toBe("COMPLETED");
    expect(await balanceOf(token)).toBe(4000);
    const journal = await db.auditLog.findMany({ where: { entityId: payment.id }, orderBy: { createdAt: "asc" } });
    expect(journal.map((j) => j.action)).toEqual(["WITHDRAWAL_APPROVE", "WITHDRAWAL_PROVIDER_RESULT"]);
    const notes = await db.notification.findMany({ where: { userId: user.id } });
    expect(notes.map((n) => n.title)).toEqual(["Retrait envoyé"]);
  });

  it("a rejection gives the money back and is journaled once", async () => {
    const { email, user } = await makeUser({ level: 2, balance: 5000 });
    const token = await tokenFor(email);
    const payment = (await withdraw(token, 3000)).body;
    expect(await balanceOf(token)).toBe(2000);
    const finance = await staff("FINANCE");
    const reject = () =>
      call("POST", `/staff/withdrawals/${payment.id}/review`, finance.token, { decision: "REJECT", reason: "Nom différent" });
    const [a, b] = await Promise.all([reject(), reject()]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await balanceOf(token)).toBe(5000);
    const db = prismaFor(env);
    expect(await db.auditLog.count({ where: { entityId: payment.id, action: "WITHDRAWAL_REJECT" } })).toBe(1);
    const [note] = await db.notification.findMany({ where: { userId: user.id } });
    expect(note).toMatchObject({ title: "Retrait refusé", body: `${fcfa(3000)} sont revenus sur ton solde. Nom différent` });
  });

  it("a large withdrawal needs two different finance members", async () => {
    const { email } = await makeUser({ level: 2, balance: 200_000 });
    const payment = (await withdraw(await tokenFor(email), 150_000)).body;
    const first = await staff("FINANCE");
    const second = await staff("SUPER_ADMIN");
    const queue = await call("GET", "/staff/withdrawals", first.token);
    expect(queue.body.find((p: { id: string }) => p.id === payment.id)).toMatchObject({
      needsSecondApproval: true,
      beneficiaryName: "Ama Mensah",
      verifiedName: null,
      nameMatches: null,
    });
    const once = await call("POST", `/staff/withdrawals/${payment.id}/review`, first.token, { decision: "APPROVE" });
    expect(once.body).toMatchObject({ status: "REQUESTED", awaitingSecondApproval: true });
    const again = await call("POST", `/staff/withdrawals/${payment.id}/review`, first.token, { decision: "APPROVE" });
    expect(again).toMatchObject({ status: 409, body: { message: "Un deuxième membre de la finance doit valider ce retrait" } });
    const done = await call("POST", `/staff/withdrawals/${payment.id}/review`, second.token, { decision: "APPROVE" });
    expect(done.body.status).toBe("SUCCEEDED");
  });

  it("keeps members to their role, countries and other people's money", async () => {
    const { email, user } = await makeUser({ level: 2, balance: 5000 });
    const payment = (await withdraw(await tokenFor(email), 1000)).body;
    const moderator = await staff("MODERATOR");
    expect((await call("GET", "/staff/withdrawals", moderator.token)).status).toBe(403);
    const bjFinance = await staff("FINANCE");
    await prismaFor(env).user.update({ where: { id: bjFinance.user.id }, data: { staffCountries: '["BJ"]' } });
    const outOfScope = await call("POST", `/staff/withdrawals/${payment.id}/review`, bjFinance.token, { decision: "APPROVE" });
    expect(outOfScope.body.message).toBe("Hors de tes pays");
    // The user becomes finance: still not on their own withdrawal.
    await prismaFor(env).user.update({ where: { id: user.id }, data: { role: "STAFF", staffRole: "FINANCE" } });
    const own = await call("POST", `/staff/withdrawals/${payment.id}/review`, await tokenFor(email), { decision: "APPROVE" });
    expect(own.status).toBe(403);
    expect((await call("GET", "/staff/withdrawals?status=LOST", bjFinance.token)).body.message).toBe(
      "Validation failed (enum string is expected)",
    );
  });

  it("finance resolves a payout whose provider answer was lost", async () => {
    const { email } = await makeUser({ level: 2, balance: 5000 });
    const token = await tokenFor(email);
    const payment = (await withdraw(token, 2000)).body;
    await prismaFor(env).payment.update({ where: { id: payment.id }, data: { status: "PROCESSING" } });
    const finance = await staff("FINANCE");
    const resolved = await call("POST", `/staff/withdrawals/${payment.id}/resolve`, finance.token, {
      outcome: "FAILED",
      reason: "Rien reçu chez FedaPay",
    });
    expect(resolved.body).toMatchObject({ status: "FAILED", failureReason: "Rien reçu chez FedaPay" });
    expect(await balanceOf(token)).toBe(5000);
    const twice = await call("POST", `/staff/withdrawals/${payment.id}/resolve`, finance.token, {
      outcome: "SUCCEEDED",
      reason: "x",
    });
    expect(twice).toMatchObject({ status: 409, body: { message: "Ce retrait n’est pas en cours" } });
  });
});

describe("pay-ins", () => {
  it("a deposit is credited once, however many notifications arrive", async () => {
    const { email, user } = await makeUser();
    const token = await tokenFor(email);
    const started = await call("POST", "/me/wallet/deposits", token, { amount: 2500 });
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({ kind: "PAYIN", status: "PROCESSING", amount: 2500 });
    expect(started.body.checkoutUrl).toContain(`/payments/return?reference=${started.body.reference}`);

    const hook = () => call("POST", "/payments/webhooks/local", undefined, { reference: started.body.reference });
    const hooks = await Promise.all([hook(), hook(), hook()]);
    expect(hooks.map((h) => h.body)).toEqual([{ received: true }, { received: true }, { received: true }]);
    expect((await call("GET", `/payments/${started.body.reference}`, token)).body.status).toBe("SUCCEEDED");
    expect(await balanceOf(token)).toBe(2500);
    const db = prismaFor(env);
    expect(await db.transaction.count({ where: { userId: user.id, type: "DEPOSIT" } })).toBe(1);
    expect(await db.auditLog.count({ where: { entityId: started.body.id } })).toBe(1);
    // Someone else's payment is not found.
    const other = await makeUser();
    expect((await call("GET", `/payments/${started.body.reference}`, await tokenFor(other.email))).status).toBe(404);
    expect((await call("POST", "/payments/webhooks/nope", undefined, {})).status).toBe(503);
  });

  it("a campaign paid by Mobile Money goes to the team with its budget in escrow", async () => {
    const { email, user } = await makeUser();
    const token = await tokenFor(email);
    const campaign = await campaignFor(user.id, 20_000);
    const paid = await call("POST", `/campaigns/${campaign.id}/pay`, token, { method: "MOBILE_MONEY" });
    expect(paid.status).toBe(200);
    await call("GET", `/payments/${paid.body.reference}`, token);
    const db = prismaFor(env);
    const after = await db.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
    expect(after.status).toBe("PENDING_REVIEW");
    expect(after.fundedAt).not.toBeNull();
    expect(await balanceOf(token)).toBe(0);
    expect((await call("GET", "/me/wallet", token)).body.escrow).toBe(20_000);
  });

  it("a campaign paid from the wallet is paid once, even with parallel clicks", async () => {
    const { email, user } = await makeUser({ balance: 50_000 });
    const token = await tokenFor(email);
    const campaign = await campaignFor(user.id, 30_000);
    const pay = () => call("POST", `/campaigns/${campaign.id}/pay`, token, { method: "WALLET" });
    const results = await Promise.all([pay(), pay(), pay()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await balanceOf(token)).toBe(20_000);
    expect(await prismaFor(env).transaction.count({ where: { campaignId: campaign.id, type: "ESCROW" } })).toBe(1);

    const tooBig = await campaignFor(user.id, 30_000);
    expect((await call("POST", `/campaigns/${tooBig.id}/pay`, token, { method: "WALLET" })).body.message).toBe(
      "Solde insuffisant",
    );
    const someoneElse = await makeUser();
    expect((await call("POST", `/campaigns/${tooBig.id}/pay`, await tokenFor(someoneElse.email), { method: "WALLET" })).status).toBe(404);
  });
});

describe("notifications", () => {
  it("lists, counts and marks as read", async () => {
    const { email, user } = await makeUser();
    const token = await tokenFor(email);
    const db = prismaFor(env);
    await db.notification.createMany({
      data: [1, 2].map((i) => ({ userId: user.id, type: "WITHDRAWAL_UPDATED" as const, title: `n${i}`, body: "" })),
    });
    const list = await call("GET", "/me/notifications", token);
    expect(list.body.unread).toBe(2);
    const read = await call("POST", "/me/notifications/read", token, { ids: [list.body.items[0].id] });
    expect(read).toEqual({ status: 200, body: { unread: 1 } });
    expect((await call("POST", "/me/notifications/read", token, {})).body).toEqual({ unread: 0 });
    expect((await call("GET", "/me/notifications/unread", token)).body).toEqual({ unread: 0 });
    expect((await call("POST", "/me/notifications/read", token, { ids: ["x"] })).body.message).toEqual([
      "each value in ids must be a UUID",
    ]);
  });
});

describe("public receipt check and minimum", () => {
  it("gives the minimum that applies now, without sign-in", async () => {
    const res = await call("GET", "/payments/minimum");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ minWithdrawal: 1000 });
  });

  it("confirms a paid withdrawal and its amount, never giving the amount itself", async () => {
    const { email, user } = await makeUser({ level: 2, balance: 5000 });
    await prismaFor(env).user.update({ where: { id: user.id }, data: { firstName: "Ama" } });
    const sent = await withdraw(await tokenFor(email), 2000);
    const ref = sent.body.reference as string;

    // Not paid yet: nothing to confirm.
    expect((await call("GET", `/payments/receipts/${ref}`)).body).toEqual({ valid: false });

    await prismaFor(env).payment.update({
      where: { reference: ref },
      data: { status: "SUCCEEDED", completedAt: new Date("2026-12-28T10:00:00Z") },
    });
    const plain = await call("GET", `/payments/receipts/${ref.toLowerCase()}`);
    expect(plain.status).toBe(200);
    expect(plain.body).toEqual({ valid: true, paidAt: "2026-12-28T10:00:00.000Z", firstName: "Ama", amountMatches: null });
    expect(JSON.stringify(plain.body)).not.toContain("2000");
    expect((await call("GET", `/payments/receipts/${ref}?amount=2000`)).body.amountMatches).toBe(true);
    expect((await call("GET", `/payments/receipts/${ref}?amount=20000`)).body.amountMatches).toBe(false);
    expect((await call("GET", "/payments/receipts/VZR0000000000000000")).body).toEqual({ valid: false });
  });
});
