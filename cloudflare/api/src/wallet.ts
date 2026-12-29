import { Hono } from "hono";
import { randomBytes, randomUUID } from "node:crypto";
import { auditStatement } from "./audit";
import { requireAuth, requirePhone, type AuthVars } from "./auth";
import { MONTHLY_CAP_MESSAGE, monthlyBudgetLeft, underMonthlyCap } from "./campaigns";
import { dbDate, prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { Campaign, Payment, PaymentStatus } from "./generated/prisma/client";
import { FLUTTERWAVE_OPERATORS } from "./gateways/flutterwave.gateway";
import { GatewayNotConfigured, type GatewayStatus, type PayinResult } from "./gateways/gateway";
import { verifiedNames } from "./identity";
import { namesMatch } from "./names";
import { notify } from "./notifications";
import { paymentRouter } from "./payment-router";
import { assertCountry, assertNotSelf, countryScope, FINANCE, requireStaff, type StaffActor, type StaffVars } from "./staff";
import { parsePhone } from "./users";
import {
  body,
  isEnum,
  isInt,
  isString,
  max,
  maxLength,
  min,
  minLength,
  uuidParam,
} from "./validate";
import { fcfa } from "./french";

export { dbDate };

// Money of backend/src/wallet. PostgreSQL locks (pg_advisory_xact_lock) and
// interactive transactions become D1 batches: a compare-and-set first, then
// statements that only run if it changed its row (changes() = 1), and the
// balance check in the database (trigger Transaction_no_overdraft).
// Campaign view payouts, take-backs and closing come with the campaigns lot.

const CURRENCY = "XOF";
const DEFAULT_MIN_WITHDRAWAL = 1_000;
// From this amount a second finance member must approve a withdrawal.
const DEFAULT_SECOND_APPROVAL_FROM = 100_000;
const FUNDABLE = ["PENDING_PAYMENT", "PENDING_REVIEW", "ACTIVE"];
const FUNDABLE_SQL = FUNDABLE.map((s) => `'${s}'`).join(",");
const PAYMENT_STATUSES: PaymentStatus[] = ["REQUESTED", "PROCESSING", "SUCCEEDED", "FAILED", "REJECTED"];

async function sumWhere(db: Db, userId: string, where: object) {
  const r = await db.transaction.aggregate({ where: { ...where, userId }, _sum: { amount: true } });
  return r._sum.amount ?? 0;
}

/** Available balance, same formula as the trigger Transaction_no_overdraft. */
export async function balance(db: Db, userId: string, now = new Date()) {
  const [available, pending] = await Promise.all([
    sumWhere(db, userId, { status: "COMPLETED", availableAt: { lte: now }, frozen: false }),
    sumWhere(db, userId, { status: "PENDING", amount: { lt: 0 } }),
  ]);
  return available + pending;
}

export const minWithdrawal = (env: Env) => Number(env.MIN_WITHDRAWAL || DEFAULT_MIN_WITHDRAWAL);
const secondApprovalFrom = (env: Env) => Number(env.PAYOUT_SECOND_APPROVAL_FROM || DEFAULT_SECOND_APPROVAL_FROM);
const webOrigin = (env: Env) => (env.WEB_ORIGIN ?? "http://localhost:3000").split(",")[0].trim();
const notifyUrl = (env: Env, provider: string) =>
  `${env.API_PUBLIC_URL ?? "http://localhost:3001"}/payments/webhooks/${provider}`;
const reference = (kind: "P" | "R") => `VZ${kind}${randomBytes(8).toString("hex").toUpperCase()}`;
const maxLevel = (user: { profiles: { level: number }[] }) => Math.max(1, ...user.profiles.map((p) => p.level));

function toPaymentView(p: Payment) {
  return {
    id: p.id,
    kind: p.kind,
    reference: p.reference,
    provider: p.provider,
    amount: p.amount,
    currency: p.currency,
    status: p.status,
    failureReason: p.failureReason,
    campaignId: p.campaignId,
    checkoutUrl: p.status === "PROCESSING" ? p.checkoutUrl : null,
    // Where a withdrawal goes, for its receipt.
    ...(p.kind === "PAYOUT" ? { phone: p.phone, beneficiaryName: p.beneficiaryName, operator: p.operator } : {}),
    createdAt: p.createdAt,
    completedAt: p.completedAt,
  };
}

async function loadUser(db: Db, userId: string) {
  const user = await db.user.findUnique({ where: { id: userId }, include: { profiles: true } });
  if (!user) fail(404, "Not Found");
  return user;
}

function payPhone(user: { phone: string | null; country: string }, input?: string) {
  if (input) return parsePhone(input, user.country);
  // Accounts created with an email have no number until they add one.
  if (!user.phone) fail(400, "Indique ton numéro Mobile Money");
  return { e164: user.phone, country: user.country };
}

// ---- Statements -----------------------------------------------------------

function insertTransaction(
  env: Env,
  t: {
    userId: string;
    type: string;
    amount: number;
    status?: string;
    paymentId?: string | null;
    campaignId?: string | null;
    note?: string | null;
  },
  now: string,
  where = "",
  whereParams: unknown[] = [],
) {
  return env.DB.prepare(
    `INSERT INTO "Transaction" ("id","userId","type","amount","currency","status","availableAt","frozen","paymentId","campaignId","note","createdAt","updatedAt")
     SELECT ?,?,?,?,?,?,?,0,?,?,?,?,?${where ? ` WHERE ${where}` : ""}`,
  ).bind(
    randomUUID(),
    t.userId,
    t.type,
    t.amount,
    CURRENCY,
    t.status ?? "COMPLETED",
    now,
    t.paymentId ?? null,
    t.campaignId ?? null,
    t.note ?? null,
    now,
    now,
    ...whereParams,
  );
}

/**
 * The campaign budget into escrow, then the campaign marked paid (a sent
 * campaign goes to the team). Both only if the campaign can still be paid,
 * and, inside a chain, only if the statement before changed its row.
 */
function escrowStatements(env: Env, campaign: Campaign, now: string, afterChange: boolean) {
  const chained = afterChange ? "changes() = 1 AND " : "";
  return [
    insertTransaction(
      env,
      {
        userId: campaign.advertiserId,
        type: "ESCROW",
        amount: -campaign.budget,
        campaignId: campaign.id,
        note: `Séquestre #${campaign.code}`,
      },
      now,
      `${chained}EXISTS (SELECT 1 FROM "Campaign" WHERE "id" = '${campaign.id}' AND "fundedAt" IS NULL
         AND "status" IN (${FUNDABLE_SQL}) AND "endsAt" > '${now}')`,
    ),
    env.DB.prepare(
      `UPDATE "Campaign" SET "fundedAt" = ?, "updatedAt" = ?,
         "status" = CASE WHEN "status" = 'PENDING_PAYMENT' THEN 'PENDING_REVIEW' ELSE "status" END
       WHERE "id" = ? AND "fundedAt" IS NULL AND changes() = 1`,
    ).bind(now, now, campaign.id),
  ];
}

/** Rows by id. */
async function byIds<T extends { id: string }>(ids: string[], find: (ids: string[]) => Promise<T[]>) {
  return new Map((ids.length ? await find(ids) : []).map((r) => [r.id, r]));
}

const isInsufficient = (err: unknown) => String(err).includes("INSUFFICIENT_BALANCE");

// ---- Pay-ins ----------------------------------------------------------------

async function startPayin(env: Env, userId: string, amount: number, phoneInput: string | undefined, campaign?: Campaign) {
  const db = prismaFor(env);
  const user = await loadUser(db, userId);
  const phone = payPhone(user, phoneInput);
  const router = paymentRouter(env);
  const provider = router.providerFor(phone.country);
  const gateway = router.byName(provider);
  const payment = await db.payment.create({
    data: {
      userId,
      kind: "PAYIN",
      provider,
      reference: reference("P"),
      amount,
      currency: CURRENCY,
      phone: phone.e164,
      campaignId: campaign?.id,
      status: "PROCESSING",
    },
  });
  try {
    const started = await gateway.createPayin({
      reference: payment.reference,
      amount,
      currency: CURRENCY,
      phone: phone.e164,
      country: phone.country,
      description: campaign ? `Campagne ${campaign.code}` : "Recharge Viewzo",
      returnUrl: `${webOrigin(env)}/payments/return?reference=${payment.reference}`,
      notifyUrl: notifyUrl(env, provider),
    });
    const updated = await db.payment.update({
      where: { id: payment.id },
      data: { checkoutUrl: started.checkoutUrl, providerRef: started.providerRef ?? null },
    });
    return { ...toPaymentView(updated), checkoutUrl: started.checkoutUrl };
  } catch (e) {
    await db.payment.update({
      where: { id: payment.id },
      data: { status: "FAILED", failureReason: e instanceof Error ? e.message : "Erreur du fournisseur" },
    });
    throw e;
  }
}

async function refresh(env: Env, payment: Payment): Promise<Payment> {
  if (payment.status !== "PROCESSING") return payment;
  const gateway = paymentRouter(env).byName(payment.provider);
  if (payment.kind === "PAYIN") return applyPayin(env, payment, await gateway.checkPayin(payment));
  const result = await gateway.checkPayout(payment);
  return applyPayout(env, payment, result.status, result.reason);
}

async function applyPayin(env: Env, payment: Payment, result: PayinResult): Promise<Payment> {
  const db = prismaFor(env);
  if (result.status === "PROCESSING") return payment;
  let status: GatewayStatus = result.status;
  let reason = result.reason ?? null;
  // A real provider must say how much was paid; the local gateway cannot.
  const amountUnknown = payment.provider !== "local" && !Number.isFinite(result.amount);
  if (
    status === "SUCCEEDED" &&
    (amountUnknown ||
      (Number.isFinite(result.amount) && result.amount! < payment.amount) ||
      (result.currency && result.currency !== payment.currency))
  ) {
    console.error(
      `Payment ${payment.reference}: paid ${result.amount} ${result.currency}, expected ${payment.amount} ${payment.currency}`,
    );
    status = "FAILED";
    reason = "Montant reçu différent du montant demandé";
  }

  const now = dbDate(new Date());
  // Only the first notification changes anything: the status is a compare-and-set.
  const statements = [
    env.DB.prepare(
      `UPDATE "Payment" SET "status" = ?, "failureReason" = ?, "completedAt" = ?, "updatedAt" = ?
       WHERE "id" = ? AND "status" = 'PROCESSING'`,
    ).bind(status === "SUCCEEDED" ? "SUCCEEDED" : "FAILED", status === "FAILED" ? reason : null, now, now, payment.id),
    auditStatement(
      env,
      {
        actor: null,
        action: "PAYIN_PROVIDER_RESULT",
        entity: "Payment",
        entityId: payment.id,
        before: { status: "PROCESSING" },
        after: { status, amount: payment.amount, provider: payment.provider },
        reason,
      },
      { onlyIfChanged: true },
    ),
  ];
  if (status === "SUCCEEDED") {
    statements.push(
      insertTransaction(
        env,
        {
          userId: payment.userId,
          type: "DEPOSIT",
          amount: payment.amount,
          paymentId: payment.id,
          campaignId: payment.campaignId,
        },
        now,
        "changes() = 1",
      ),
    );
  }
  const campaign =
    status === "SUCCEEDED" && payment.campaignId
      ? await db.campaign.findUnique({ where: { id: payment.campaignId } })
      : null;
  try {
    // A campaign refused meanwhile leaves the money in the wallet.
    await env.DB.batch(campaign ? [...statements, ...escrowStatements(env, campaign, now, true)] : statements);
  } catch (err) {
    if (!campaign || !isInsufficient(err)) throw err;
    // Money frozen meanwhile: the deposit stays in the wallet, unescrowed.
    await env.DB.batch(statements);
  }
  return db.payment.findUniqueOrThrow({ where: { id: payment.id } });
}

// ---- Payouts ----------------------------------------------------------------

async function applyPayout(
  env: Env,
  payment: Payment,
  status: GatewayStatus,
  reason?: string,
  // Set when finance resolves the payout by hand.
  actor?: StaffActor,
): Promise<Payment> {
  const db = prismaFor(env);
  if (status === "PROCESSING") return db.payment.findUniqueOrThrow({ where: { id: payment.id } });
  const now = dbDate(new Date());
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE "Payment" SET "status" = ?, "failureReason" = ?, "completedAt" = ?, "updatedAt" = ?
       WHERE "id" = ? AND "status" = 'PROCESSING'`,
    ).bind(status, status === "FAILED" ? (reason ?? null) : null, now, now, payment.id),
    // A failed payout gives the amount back to the balance.
    env.DB.prepare(
      `UPDATE "Transaction" SET "status" = ?, "updatedAt" = ? WHERE "paymentId" = ? AND changes() = 1`,
    ).bind(status === "SUCCEEDED" ? "COMPLETED" : "CANCELLED", now, payment.id),
    auditStatement(
      env,
      {
        actor: actor ?? null,
        action: actor ? "WITHDRAWAL_RESOLVE" : "WITHDRAWAL_PROVIDER_RESULT",
        entity: "Payment",
        entityId: payment.id,
        before: { status: "PROCESSING" },
        after: { status, provider: payment.provider },
        reason: reason ?? null,
      },
      { onlyIfChanged: true },
    ),
  ]);
  const updated = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
  if (updated.status !== payment.status) await notifyWithdrawal(env, updated);
  return updated;
}

function notifyWithdrawal(env: Env, p: Payment) {
  const amount = `${fcfa(p.amount)}`;
  const text: Partial<Record<PaymentStatus, [string, string]>> = {
    SUCCEEDED: ["Retrait envoyé", `${amount} envoyés sur ton Mobile Money.`],
    FAILED: ["Retrait échoué", `${amount} sont revenus sur ton solde. ${p.failureReason ?? ""}`.trim()],
    REJECTED: ["Retrait refusé", `${amount} sont revenus sur ton solde. ${p.failureReason ?? ""}`.trim()],
  };
  const t = text[p.status];
  if (!t || p.kind !== "PAYOUT") return;
  return notify(env, p.userId, { type: "WITHDRAWAL_UPDATED", title: t[0], body: t[1], link: "/wallet" });
}

/** A payout the back-office acts on: in scope and not the member's own. */
async function staffPayment(env: Env, actor: StaffActor, id: string) {
  const payment = await prismaFor(env).payment.findUnique({
    where: { id },
    include: { user: { select: { country: true } } },
  });
  if (!payment || payment.kind !== "PAYOUT") fail(404, "Not Found");
  assertCountry(actor, payment.user.country);
  assertNotSelf(actor, payment.userId);
  return payment;
}

async function reviewWithdrawal(env: Env, actor: StaffActor, id: string, decision: "APPROVE" | "REJECT", reason?: string) {
  const db = prismaFor(env);
  const payment = await staffPayment(env, actor, id);
  const note = reason?.trim() || null;
  const now = dbDate(new Date());

  if (decision === "REJECT") {
    // Claim the request so two members can't decide on it twice.
    const [claimed] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE "Payment" SET "status" = 'REJECTED', "reviewedById" = ?, "failureReason" = ?, "updatedAt" = ?
         WHERE "id" = ? AND "status" = 'REQUESTED'`,
      ).bind(actor.userId, note, now, id),
      env.DB.prepare(
        `UPDATE "Transaction" SET "status" = 'CANCELLED', "note" = COALESCE(?, "note"), "updatedAt" = ?
         WHERE "paymentId" = ? AND changes() = 1`,
      ).bind(note, now, id),
      auditStatement(
        env,
        {
          actor,
          action: "WITHDRAWAL_REJECT",
          entity: "Payment",
          entityId: id,
          before: { status: payment.status },
          after: { status: "REJECTED" },
          reason: note,
        },
        { onlyIfChanged: true },
      ),
    ]);
    if (claimed.meta.changes !== 1) fail(409, "Retrait déjà traité");
    const rejected = await db.payment.findUniqueOrThrow({ where: { id } });
    await notifyWithdrawal(env, rejected);
    return toPaymentView(rejected);
  }

  // Four eyes: a large withdrawal needs two different finance members.
  if (payment.amount >= secondApprovalFrom(env)) {
    if (!payment.firstApprovedById) {
      const [claimed] = await env.DB.batch([
        env.DB.prepare(
          `UPDATE "Payment" SET "firstApprovedById" = ?, "firstApprovedAt" = ?, "updatedAt" = ?
           WHERE "id" = ? AND "status" = 'REQUESTED' AND "firstApprovedById" IS NULL`,
        ).bind(actor.userId, now, now, id),
        auditStatement(
          env,
          { actor, action: "WITHDRAWAL_FIRST_APPROVAL", entity: "Payment", entityId: id, reason: note },
          { onlyIfChanged: true },
        ),
      ]);
      if (claimed.meta.changes !== 1) fail(409, "Retrait déjà traité");
      const first = await db.payment.findUniqueOrThrow({ where: { id } });
      return { ...toPaymentView(first), awaitingSecondApproval: true };
    }
    if (payment.firstApprovedById === actor.userId) {
      fail(409, "Un deuxième membre de la finance doit valider ce retrait");
    }
  }

  // Claim the request so two members can't send it twice.
  const [claimed] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE "Payment" SET "status" = 'PROCESSING', "reviewedById" = ?, "updatedAt" = ?
       WHERE "id" = ? AND "status" = 'REQUESTED'`,
    ).bind(actor.userId, now, id),
    auditStatement(
      env,
      {
        actor,
        action: "WITHDRAWAL_APPROVE",
        entity: "Payment",
        entityId: id,
        before: { status: "REQUESTED" },
        after: { status: "PROCESSING" },
        reason: note,
      },
      { onlyIfChanged: true },
    ),
  ]);
  if (claimed.meta.changes !== 1) fail(409, "Retrait déjà traité");

  const { country } = parsePhone(payment.phone, "TG");
  let result: { status: GatewayStatus; providerRef?: string; reason?: string };
  try {
    result = await paymentRouter(env)
      .byName(payment.provider)
      .createPayout({
        reference: payment.reference,
        amount: payment.amount,
        currency: payment.currency,
        phone: payment.phone,
        country,
        beneficiaryName: payment.beneficiaryName ?? "",
        operator: payment.operator ?? undefined,
        notifyUrl: notifyUrl(env, payment.provider),
      });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Erreur du fournisseur";
    if (e instanceof GatewayNotConfigured) {
      // Nothing was sent: back in the queue with the reason.
      await db.payment.update({ where: { id }, data: { status: "REQUESTED", failureReason: message } });
      throw e;
    }
    // The provider may have paid before failing or timing out. Never send
    // again automatically: finance checks and resolves it by hand.
    await db.payment.update({
      where: { id },
      data: { failureReason: `À vérifier chez le fournisseur avant toute action : ${message}` },
    });
    throw e;
  }
  const updated = await db.payment.update({ where: { id }, data: { providerRef: result.providerRef ?? null } });
  return toPaymentView(await applyPayout(env, updated, result.status, result.reason));
}

// ---- Routes -----------------------------------------------------------------

type App = { Bindings: Env; Variables: AuthVars };

/** /me/wallet */
export const wallet = new Hono<App>();
wallet.use("*", requireAuth);

wallet.get("/", async (c) => {
  const db = prismaFor(c.env);
  const userId = c.var.userId;
  const user = await loadUser(db, userId);
  const now = new Date();
  const [available, held, frozen, pendingWithdrawals, campaigns, next, names] = await Promise.all([
    balance(db, userId, now),
    sumWhere(db, userId, { type: "EARNING", status: "COMPLETED", availableAt: { gt: now }, frozen: false }),
    sumWhere(db, userId, { type: "EARNING", status: "COMPLETED", frozen: true }),
    sumWhere(db, userId, { type: "WITHDRAWAL", status: "PENDING" }),
    db.campaign.findMany({
      where: {
        advertiserId: userId,
        fundedAt: { not: null },
        status: { in: ["PENDING_REVIEW", "ACTIVE", "PAUSED"] },
      },
      select: { id: true, title: true, code: true, budget: true, spent: true, endsAt: true, status: true },
      orderBy: { endsAt: "asc" },
    }),
    // All of a month's earnings open on the same day.
    db.transaction.groupBy({
      by: ["availableAt"],
      where: { userId, type: "EARNING", status: "COMPLETED", frozen: false, availableAt: { gt: now } },
      _sum: { amount: true },
      orderBy: { availableAt: "asc" },
      take: 1,
    }),
    verifiedNames(db, [userId]),
  ]);
  const provider = paymentRouter(c.env).providerFor(user.country);
  return c.json({
    currency: CURRENCY,
    available,
    // Earnings in their security hold, withdrawable from `availableAt`.
    held,
    // The next date money opens, and how much.
    nextRelease: next[0] ? { at: next[0].availableAt, amount: next[0]._sum.amount ?? 0 } : null,
    // Earnings of posts under dispute, until the team decides.
    frozen,
    pendingWithdrawals: -pendingWithdrawals,
    // Budgets of the user's campaigns still held in escrow.
    escrow: campaigns.reduce((s, x) => s + x.budget - x.spent, 0),
    escrows: campaigns.map(({ spent, ...x }) => ({ ...x, left: x.budget - spent })),
    minWithdrawal: minWithdrawal(c.env),
    withdrawalsOpen: maxLevel(user) >= 2,
    // The name on the checked ID, which the Mobile Money account must carry.
    verifiedName: names.get(userId) ?? null,
    provider,
    operators: provider === "flutterwave" ? (FLUTTERWAVE_OPERATORS[user.country] ?? []) : [],
  });
});

wallet.get("/transactions", async (c) => {
  const db = prismaFor(c.env);
  const rows = await db.transaction.findMany({
    where: { userId: c.var.userId },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      type: true,
      amount: true,
      currency: true,
      status: true,
      availableAt: true,
      frozen: true,
      campaignId: true,
      assignmentId: true,
      note: true,
      createdAt: true,
      payment: { select: { reference: true, status: true, provider: true } },
    },
  });
  // What each line was for: the campaign, and the views it paid.
  const ids = (key: "campaignId" | "assignmentId") => [...new Set(rows.flatMap((r) => r[key] ?? []))];
  const [campaigns, posts] = await Promise.all([
    byIds(ids("campaignId"), (part) =>
      db.campaign.findMany({ where: { id: { in: part } }, select: { id: true, title: true, code: true } }),
    ),
    byIds(ids("assignmentId"), (part) =>
      db.taskAssignment.findMany({
        where: { id: { in: part }, creatorId: c.var.userId },
        select: { id: true, validViews: true },
      }),
    ),
  ]);
  return c.json(
    rows.map(({ assignmentId, ...r }) => {
      const campaign = campaigns.get(r.campaignId ?? "");
      return {
        ...r,
        campaign: campaign ? { title: campaign.title, code: campaign.code } : null,
        views: posts.get(assignmentId ?? "")?.validViews ?? null,
      };
    }),
  );
});

wallet.post("/deposits", async (c) => {
  const dto = await body<{ amount: number; phone?: string }>(c, {
    amount: { rules: [isInt, min(500), max(10_000_000)] },
    phone: { optional: true, rules: [isString, maxLength(20)] },
  });
  return c.json(await startPayin(c.env, c.var.userId, dto.amount, dto.phone), 201);
});

wallet.get("/withdrawals", async (c) => {
  const payments = await prismaFor(c.env).payment.findMany({
    where: { userId: c.var.userId, kind: "PAYOUT" },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return c.json(payments.map(toPaymentView));
});

wallet.post("/withdrawals", requirePhone, async (c) => {
  const dto = await body<{ amount: number; phone?: string; beneficiaryName: string; operator?: string }>(c, {
    amount: { rules: [isInt, min(1), max(10_000_000)] },
    phone: { optional: true, rules: [isString, maxLength(20)] },
    beneficiaryName: { rules: [isString, minLength(3), maxLength(100)] },
    operator: { optional: true, rules: [isString, maxLength(20)] },
  });
  const env = c.env;
  const db = prismaFor(env);
  const userId = c.var.userId;
  const user = await loadUser(db, userId);
  if (maxLevel(user) < 2) fail(403, "Les retraits s’ouvrent au niveau 2, après vérification de ton identité");
  if (dto.amount < minWithdrawal(env)) fail(400, `Retrait minimum : ${minWithdrawal(env)} FCFA`);
  const phone = payPhone(user, dto.phone);
  const provider = paymentRouter(env).providerFor(phone.country);
  if (provider === "flutterwave") {
    const operators = FLUTTERWAVE_OPERATORS[phone.country] ?? [];
    if (!dto.operator || !operators.includes(dto.operator)) {
      fail(
        400,
        operators.length
          ? `Choisis ton opérateur : ${operators.join(", ")}`
          : "Retrait Mobile Money indisponible dans ce pays",
      );
    }
  }

  // The payment and the held amount in one batch: both or neither. The
  // balance is checked by the trigger inside it, so parallel requests cannot
  // spend the same money twice.
  const paymentId = randomUUID();
  const now = dbDate(new Date());
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "Payment" ("id","userId","kind","provider","reference","amount","currency","phone","beneficiaryName","operator","status","createdAt","updatedAt")
         VALUES (?,?,'PAYOUT',?,?,?,?,?,?,?,'REQUESTED',?,?)`,
      ).bind(
        paymentId,
        userId,
        provider,
        reference("R"),
        dto.amount,
        CURRENCY,
        phone.e164,
        dto.beneficiaryName.trim(),
        dto.operator ?? null,
        now,
        now,
      ),
      // Holds the amount until the finance team decides.
      insertTransaction(
        env,
        { userId, type: "WITHDRAWAL", amount: -dto.amount, status: "PENDING", paymentId },
        now,
      ),
    ]);
  } catch (err) {
    if (isInsufficient(err)) fail(400, "Solde disponible insuffisant");
    throw err;
  }
  return c.json(toPaymentView(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })), 201);
});

/** /campaigns/:id/pay: the campaign budget in escrow, from the wallet or by Mobile Money. */
export const campaignPay = new Hono<App>();
campaignPay.post("/:id/pay", requireAuth, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ method: "WALLET" | "MOBILE_MONEY"; phone?: string }>(c, {
    method: { rules: [isEnum(["WALLET", "MOBILE_MONEY"])] },
    phone: { optional: true, rules: [isString, maxLength(20)] },
  });
  const db = prismaFor(c.env);
  const campaign = await db.campaign.findUnique({ where: { id } });
  if (!campaign || campaign.advertiserId !== c.var.userId) fail(404, "Not Found");
  assertFundable(campaign);
  if (dto.method === "MOBILE_MONEY") {
    return c.json(await startPayin(c.env, c.var.userId, campaign.budget, dto.phone, campaign));
  }
  const now = dbDate(new Date());
  let results: D1Result[];
  try {
    results = await c.env.DB.batch(escrowStatements(c.env, campaign, now, false));
  } catch (err) {
    if (isInsufficient(err)) fail(400, "Solde insuffisant");
    throw err;
  }
  if (results[1].meta.changes !== 1) {
    // Paid or closed meanwhile: same answers as the backend's second check.
    assertFundable(await db.campaign.findUniqueOrThrow({ where: { id } }));
    fail(409, "Campagne déjà payée");
  }
  return c.json({ funded: true as const });
});

/** The least an advertiser can add to a running campaign. */
export const MIN_TOP_UP = 5_000;

/** /campaigns/:id/budget: more budget for a paid campaign, from the wallet. */
campaignPay.post("/:id/budget", requireAuth, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const { amount } = await body<{ amount: number }>(c, {
    amount: { rules: [isInt, min(MIN_TOP_UP), max(10_000_000)] },
  });
  const env = c.env;
  const db = prismaFor(env);
  const userId = c.var.userId;
  const [campaign, profile] = await Promise.all([
    db.campaign.findUnique({ where: { id }, include: { tasks: { orderBy: { position: "asc" } } } }),
    db.userProfile.findUnique({ where: { userId_type: { userId, type: "ADVERTISER" } } }),
  ]);
  if (!campaign || campaign.advertiserId !== userId) fail(404, "Not Found");
  if (!campaign.fundedAt || !["ACTIVE", "PAUSED"].includes(campaign.status) || campaign.endsAt <= new Date()) {
    fail(409, "Tu peux ajouter du budget à une campagne en cours seulement");
  }
  const budget = campaign.budget + amount;
  const cap = (profile?.level ?? 1) < 2 ? underMonthlyCap(userId, budget, id) : null;
  const date = new Date();
  const now = dbDate(date);
  // Each network keeps its share; what rounding leaves goes to the first one.
  const extra = campaign.tasks.map((t) => Math.floor((amount * t.budget) / campaign.budget));
  extra[0] += amount - extra.reduce((s, x) => s + x, 0);
  let results: D1Result[];
  try {
    results = await env.DB.batch([
      insertTransaction(
        env,
        { userId, type: "ESCROW", amount: -amount, campaignId: id, note: `Budget ajouté #${campaign.code}` },
        now,
        `EXISTS (SELECT 1 FROM "Campaign" WHERE "id" = '${id}' AND "status" IN ('ACTIVE','PAUSED')
           AND "fundedAt" IS NOT NULL AND "endsAt" > '${now}' AND "budget" = ${campaign.budget})${cap ? ` AND ${cap.sql}` : ""}`,
        cap?.params,
      ),
      env.DB.prepare(
        `UPDATE "Campaign" SET "budget" = ?, "updatedAt" = ? WHERE "id" = ? AND changes() = 1`,
      ).bind(budget, now, id),
      auditStatement(
        env,
        {
          actor: { userId },
          action: "CAMPAIGN_TOP_UP",
          entity: "Campaign",
          entityId: id,
          before: { budget: campaign.budget },
          after: { budget },
        },
        { onlyIfChanged: true },
      ),
      ...campaign.tasks.map((t, i) =>
        env.DB.prepare(`UPDATE "CampaignTask" SET "budget" = "budget" + ? WHERE "id" = ? AND changes() = 1`).bind(
          extra[i],
          t.id,
        ),
      ),
    ]);
  } catch (err) {
    if (isInsufficient(err)) fail(400, "Solde insuffisant");
    throw err;
  }
  if (results[1].meta.changes !== 1) {
    if (cap && !(await monthlyBudgetLeft(db, userId, budget, id))) fail(403, MONTHLY_CAP_MESSAGE);
    fail(409, "La campagne vient de changer : réessaie");
  }
  return c.json({ budget });
});

function isFundable(campaign: Campaign) {
  return !campaign.fundedAt && FUNDABLE.includes(campaign.status) && campaign.endsAt > new Date();
}

function assertFundable(campaign: Campaign) {
  if (campaign.fundedAt) fail(409, "Campagne déjà payée");
  if (!isFundable(campaign)) fail(400, "Cette campagne ne peut plus être payée");
}

/** /payments: the return page polls its payment; providers notify here. */
export const payments = new Hono<App>();

// Provider notifications. Public: the status is always re-read from the
// provider's API, so a forged call changes nothing.
payments.post("/webhooks/:provider", async (c) => {
  const provider = c.req.param("provider");
  const text = await c.req.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // Form-encoded notifications (CinetPay).
    parsed = Object.fromEntries(new URLSearchParams(text));
  }
  const headers = Object.fromEntries(c.req.raw.headers.entries());
  const ref = paymentRouter(c.env).byName(provider).webhookRef(parsed ?? {}, headers);
  if (ref) {
    const db = prismaFor(c.env);
    const payment = ref.reference
      ? await db.payment.findUnique({ where: { reference: ref.reference } })
      : await db.payment.findUnique({ where: { provider_providerRef: { provider, providerRef: ref.providerRef! } } });
    if (payment && payment.provider === provider) await refresh(c.env, payment);
  }
  return c.json({ received: true });
});

payments.get("/:reference", requireAuth, async (c) => {
  const payment = await prismaFor(c.env).payment.findUnique({ where: { reference: c.req.param("reference") } });
  if (!payment || payment.userId !== c.var.userId) fail(404, "Not Found");
  return c.json(toPaymentView(await refresh(c.env, payment)));
});

/** Finance validates withdrawals (mounted on /staff). */
export const staffWallet = new Hono<{ Bindings: Env; Variables: StaffVars }>();

staffWallet.get("/withdrawals", requireAuth, requireStaff(FINANCE), async (c) => {
  const raw = c.req.query("status");
  if (raw !== undefined && !PAYMENT_STATUSES.includes(raw as PaymentStatus)) {
    fail(400, "Validation failed (enum string is expected)");
  }
  const status = (raw as PaymentStatus | undefined) ?? "REQUESTED";
  const env = c.env;
  const db = prismaFor(env);
  const scope = countryScope(c.var.staff);
  const rows = await db.payment.findMany({
    where: { kind: "PAYOUT", status, ...(scope ? { user: { country: { in: scope } } } : {}) },
    orderBy: { createdAt: "asc" },
    take: 100,
    include: { user: { select: { phone: true, country: true, profiles: { select: { type: true, level: true } } } } },
  });
  const verified = await verifiedNames(db, [...new Set(rows.map((p) => p.userId))]);
  return c.json(
    rows.map((p) => ({
      ...toPaymentView(p),
      beneficiaryName: p.beneficiaryName,
      // Name on the verified ID, and whether the Mobile Money holder matches.
      verifiedName: verified.get(p.userId) ?? null,
      nameMatches:
        verified.has(p.userId) && p.beneficiaryName ? namesMatch(verified.get(p.userId)!, p.beneficiaryName) : null,
      phone: p.phone,
      operator: p.operator,
      userId: p.userId,
      user: p.user,
      needsSecondApproval: p.amount >= secondApprovalFrom(env),
      firstApprovedById: p.firstApprovedById,
    })),
  );
});

staffWallet.post("/withdrawals/:id/review", requireAuth, requireStaff(FINANCE), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ decision: "APPROVE" | "REJECT"; reason?: string }>(c, {
    decision: { rules: [isEnum(["APPROVE", "REJECT"])] },
    reason: { optional: true, rules: [isString, maxLength(300)] },
  });
  return c.json(await reviewWithdrawal(c.env, c.var.staff, id, dto.decision, dto.reason));
});

/**
 * Finance closes a withdrawal whose provider answer was lost, after checking
 * the provider's dashboard: sent, or failed and back on the balance.
 */
staffWallet.post("/withdrawals/:id/resolve", requireAuth, requireStaff(FINANCE), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ outcome: "SUCCEEDED" | "FAILED"; reason: string }>(c, {
    outcome: { rules: [isEnum(["SUCCEEDED", "FAILED"])] },
    reason: { rules: [isString, maxLength(300)] },
  });
  const payment = await staffPayment(c.env, c.var.staff, id);
  if (payment.status !== "PROCESSING") fail(409, "Ce retrait n’est pas en cours");
  return c.json(toPaymentView(await applyPayout(c.env, payment, dto.outcome, dto.reason, c.var.staff)));
});

/** Re-reads a payment's status from its provider (stuck payments). */
staffWallet.post("/payments/:id/refresh", requireAuth, requireStaff(FINANCE), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const payment = await prismaFor(c.env).payment.findUnique({
    where: { id },
    include: { user: { select: { country: true } } },
  });
  if (!payment) fail(404, "Not Found");
  assertCountry(c.var.staff, payment.user.country);
  return c.json(toPaymentView(await refresh(c.env, payment)));
});
