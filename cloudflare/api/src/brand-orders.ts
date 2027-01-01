import Anthropic from "@anthropic-ai/sdk";
import { Hono, type Context } from "hono";
import { randomUUID } from "node:crypto";
import { aiAllowed, recordAiUsage } from "./ai-budget";
import { fillContacts } from "./accounts";
import { requireAuth, type AuthVars } from "./auth";
import { brandVerificationCode, loginEmailFor, requireBrandPermission } from "./brand-accounts";
import { BRAND_CONTRACT_TEXT, BRAND_CONTRACT_TITLE, BRAND_CONTRACT_VERSION } from "./brand-contract";
import {
  maxAccounts,
  maxMonths,
  ONLINE_PLANS,
  PLAN_MODES,
  places,
  quote,
  QuoteError,
  smeMonthly,
  type OrderPayMode,
  type OrderPlan,
  type Quote,
} from "./brand-pricing";
import { announceMissions } from "./brand-missions";
import { END_NOTICE_DAYS, giveNotice, SETTLE_AFTER_DAYS } from "./brand-ends";
import { BRAND_CHARTER, publicSectors, sectorOf, sectorProblem } from "./brand-sectors";
import { brandSettingsFor } from "./brand-settings";
import { moveStatements, type Move } from "./brand-states";
import { dbDate, prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { BrandAccountOrder, BrandOrderStatus, SocialNetwork } from "./generated/prisma/client";
import { requireModule } from "./modules";
import { notify } from "./notifications";
import { clientIp } from "./ratelimit";
import { assertCountry, countryScope, type StaffActor, type StaffVars } from "./staff";
import {
  arrayMaxSize,
  body,
  each,
  isArray,
  isEnum,
  isInt,
  isString,
  max,
  maxLength,
  min,
  minLength,
  uuidParam,
} from "./validate";
import { startBrandPayin } from "./wallet";

// How long a Mobile Money pay-in may wait for the phone, as account-deletion.ts.
const PAYIN_OPEN_MS = 24 * 60 * 60 * 1000;

// Comptes Marque, phase 5: the brand orders accounts, accepts the contract,
// pays into escrow, and the team checks the order before creators see the
// missions. Every route answers 404 MODULE_OFF while the module is off.
// States change only through moveStatements() (brand-states.ts).

type App = { Bindings: Env; Variables: AuthVars };

const CURRENCY = "XOF";
const NETWORKS: SocialNetwork[] = ["TIKTOK", "INSTAGRAM", "FACEBOOK", "YOUTUBE", "WHATSAPP_STATUS"];
const FORMULAS = ["PARTNER", "BRAND_OWNED", "WHATSAPP_RELAY"] as const;
const GENDERS = ["FEMALE", "MALE"];
const AGE_RANGES = ["18-24", "25-34", "35-44", "45+"];
// Only these orders are still the brand's to change.
const EDITABLE: BrandOrderStatus[] = ["DRAFT", "PENDING_PAYMENT"];
const AI_MODEL = "claude-haiku-5-5";
const LOGIN_CHOICES = ["BRAND", "VIEWZO"] as const;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE = /^\+[1-9][0-9]{7,14}$/;

export interface Targeting {
  cities: string[];
  languages: string[];
  themes: string[];
  genders: string[];
  ageRanges: string[];
}

export interface OrderInput {
  brandName: string;
  network: SocialNetwork;
  formula: (typeof FORMULAS)[number];
  country: string;
  cities: string[];
  quantity: number;
  niche: string;
  keywords: string[];
  language: string;
  whatsapp?: string;
  profiles: { name: string; bio: string; loginEmail?: string; loginPhone?: string }[];
  targeting: Targeting;
  plan: OrderPlan;
  payMode: OrderPayMode;
  months: number;
  monthlyBudget?: number;
  salesGoal?: number;
  sector: string;
  licenseNumber?: string;
  loginChoice: (typeof LOGIN_CHOICES)[number];
  loginEmail?: string;
  loginPhone?: string;
}

const textList = (n: number, len: number) => ({ rules: [isArray, arrayMaxSize(n), each(isString), each(maxLength(len))] });

const QUOTE_SPEC = {
  country: { rules: [isString, minLength(2), maxLength(2)] },
  plan: { rules: [isEnum(["TRIAL", "GROWTH", "SME_PACK", "MULTI_COUNTRY", "FULL_SERVICE"])] },
  payMode: { rules: [isEnum(["PER_POST", "PER_VIEWS", "MONTHLY", "SHARED_POOL"])] },
  quantity: { rules: [isInt, min(1), max(1000)] },
  months: { rules: [isInt, min(1), max(36)] },
  monthlyBudget: { optional: true, rules: [isInt, min(0), max(100_000_000)] },
  salesGoal: { optional: true, rules: [isInt, min(1), max(1_000_000)] },
};

const TARGETING_KEYS = ["cities", "languages", "themes", "genders", "ageRanges"];

/** Targeting lists, checked by hand since they sit in one object. */
function targetingOf(value: unknown): Targeting {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(400, "targeting doit être un objet");
  const v = value as Record<string, unknown>;
  const unknownKey = Object.keys(v).find((k) => !TARGETING_KEYS.includes(k));
  if (unknownKey) fail(400, `targeting.${unknownKey} n’existe pas`);
  const list = (key: string, allowed?: string[]) => {
    const x = v[key] ?? [];
    if (!Array.isArray(x) || x.length > 20 || x.some((s) => typeof s !== "string" || s.length > 60)) {
      fail(400, `targeting.${key} : une liste de 20 textes au plus`);
    }
    if (allowed && x.some((s) => !allowed.includes(s))) fail(400, `targeting.${key} : ${allowed.join(", ")}`);
    return [...new Set((x as string[]).map((s) => s.trim()).filter(Boolean))];
  };
  return {
    cities: list("cities"),
    languages: list("languages"),
    themes: list("themes"),
    genders: list("genders", GENDERS),
    ageRanges: list("ageRanges", AGE_RANGES),
  };
}

const ORDER_SPEC = {
  ...QUOTE_SPEC,
  plan: { rules: [isEnum(ONLINE_PLANS)] },
  brandName: { rules: [isString, minLength(2), maxLength(40)] },
  network: { rules: [isEnum(NETWORKS)] },
  formula: { rules: [isEnum(FORMULAS)] },
  cities: { rules: [isArray, arrayMaxSize(10), each(isString), each(minLength(1)), each(maxLength(60))] },
  niche: { rules: [isString, minLength(2), maxLength(80)] },
  keywords: textList(5, 40),
  language: { rules: [isString, minLength(2), maxLength(40)] },
  whatsapp: { optional: true, rules: [isString, maxLength(20)] },
  profiles: { rules: [isArray, arrayMaxSize(1000)] },
  targeting: { rules: [] },
  sector: { rules: [isString, maxLength(40)] },
  licenseNumber: { optional: true, rules: [isString, maxLength(80)] },
  loginChoice: { rules: [isEnum(LOGIN_CHOICES)] },
  loginEmail: { optional: true, rules: [isString, maxLength(120)] },
  loginPhone: { optional: true, rules: [isString, maxLength(20)] },
};

/** The order as sent, checked, with the rules no spec can say. */
async function orderInput(c: Context): Promise<OrderInput> {
  const dto = await body<OrderInput>(c, ORDER_SPEC);
  const targeting = targetingOf(dto.targeting);
  if (!Array.isArray(dto.profiles) || dto.profiles.length !== dto.quantity) {
    fail(400, "Un profil par compte commandé");
  }
  const profiles = dto.profiles.map((p, i) => {
    const name = typeof p?.name === "string" ? p.name.trim() : "";
    const bio = typeof p?.bio === "string" ? p.bio.trim() : "";
    if (Object.keys(p ?? {}).some((k) => !["name", "bio", "loginEmail", "loginPhone"].includes(k))) {
      fail(400, `Compte ${i + 1} : nom, bio, e-mail et téléphone seulement`);
    }
    if (name.length < 2 || name.length > 30) fail(400, `Compte ${i + 1} : un nom de 2 à 30 caractères`);
    if (bio.length < 2 || bio.length > 150) fail(400, `Compte ${i + 1} : une bio de 2 à 150 caractères`);
    const text = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : "");
    const loginEmail = text(p?.loginEmail, 120).trim().toLowerCase();
    const loginPhone = text(p?.loginPhone, 20).replace(/[\s.-]/g, "");
    return { name, bio, ...(loginEmail ? { loginEmail } : {}), ...(loginPhone ? { loginPhone } : {}) };
  });
  // A WhatsApp status is relayed on a channel of the brand; other networks never are.
  if ((dto.network === "WHATSAPP_STATUS") !== (dto.formula === "WHATSAPP_RELAY")) {
    fail(400, "Le relais WhatsApp va avec le Statut WhatsApp, et seulement avec lui");
  }
  // Refused sectors stop here, before any payment (phase 1, step 6).
  const sectorIssue = sectorProblem(dto.sector, dto.licenseNumber);
  if (sectorIssue) fail(400, sectorIssue, { code: "SECTOR" });
  // Contract, article 2: the brand controls the e-mail and the phone of its
  // accounts. Its own, or an address Viewzo creates and hands over to it.
  // A network takes an e-mail or a phone for one account only: one pair per
  // account, all different. The order-level pair stands for the first account.
  if (dto.loginChoice === "BRAND") {
    const first = profiles[0];
    if (first && !first.loginEmail && dto.loginEmail) first.loginEmail = dto.loginEmail.trim().toLowerCase();
    if (first && !first.loginPhone && dto.loginPhone) first.loginPhone = dto.loginPhone.replace(/[\s.-]/g, "");
    profiles.forEach((p, i) => {
      if (!p.loginEmail || !EMAIL.test(p.loginEmail)) fail(400, `Compte ${i + 1} : donne un e-mail de connexion que ta marque contrôle`);
      if (!p.loginPhone || !PHONE.test(p.loginPhone)) fail(400, `Compte ${i + 1} : donne un téléphone de connexion au format +228…`);
    });
    if (new Set(profiles.map((p) => p.loginEmail)).size < profiles.length) fail(400, "Un e-mail différent pour chaque compte : un réseau n’en accepte qu’un par compte");
    if (new Set(profiles.map((p) => p.loginPhone)).size < profiles.length) fail(400, "Un téléphone différent pour chaque compte : un réseau n’en accepte qu’un par compte");
  } else {
    for (const p of profiles) {
      delete p.loginEmail;
      delete p.loginPhone;
    }
  }
  const loginEmail = profiles[0]?.loginEmail;
  const loginPhone = profiles[0]?.loginPhone;
  return {
    ...dto,
    country: dto.country.toUpperCase(),
    brandName: dto.brandName.trim(),
    cities: [...new Set(dto.cities.map((s) => s.trim()).filter(Boolean))],
    keywords: [...new Set(dto.keywords.map((s) => s.trim()).filter(Boolean))],
    niche: dto.niche.trim(),
    language: dto.language.trim(),
    profiles,
    targeting,
    licenseNumber: sectorOf(dto.sector)?.decision === "LICENSED" ? dto.licenseNumber?.trim() : undefined,
    loginEmail: dto.loginChoice === "BRAND" ? loginEmail : undefined,
    loginPhone: dto.loginChoice === "BRAND" ? loginPhone : undefined,
  };
}

/**
 * Contract, article 1: a brand has at most so many accounts per network and
 * per city, this order's places included. Orders still running count;
 * closed, refused or cancelled ones do not.
 */
async function checkCityCap(db: Db, userId: string, input: OrderInput, exceptOrderId?: string) {
  const s = await brandSettingsFor(db, input.country);
  const held = await db.brandAccount.findMany({
    where: {
      network: input.network,
      country: input.country,
      status: { notIn: ["REPLACED", "CLOSED", "RETURNED"] },
      order: {
        advertiserId: userId,
        status: { in: ["DRAFT", "PENDING_PAYMENT", "PENDING_REVIEW", "ACTIVE"] },
        ...(exceptOrderId ? { id: { not: exceptOrderId } } : {}),
      },
    },
    select: { city: true },
  });
  const count = new Map<string, number>();
  const key = (c: string | null) => (c ?? "").trim().toLowerCase();
  for (const a of held) count.set(key(a.city), (count.get(key(a.city)) ?? 0) + 1);
  for (let i = 0; i < input.quantity; i++) {
    const city = input.cities[i % input.cities.length] ?? null;
    count.set(key(city), (count.get(key(city)) ?? 0) + 1);
  }
  for (const [city, n] of count) {
    if (n > s.brandAccountsPerCity) {
      const name = input.cities.find((c) => key(c) === city) ?? city;
      fail(400, `Au plus ${s.brandAccountsPerCity} comptes par réseau et par ville : ${name} en aurait ${n}. Ajoute une ville ou commande moins de comptes.`, { code: "CITY_CAP" });
    }
  }
}

/** The price from the country's settings; a QuoteError becomes a 400. */
async function priceOf(db: Db, input: Pick<OrderInput, "country" | "plan" | "payMode" | "quantity" | "months" | "monthlyBudget" | "salesGoal">): Promise<Quote> {
  const settings = await brandSettingsFor(db, input.country);
  try {
    return quote(input, settings);
  } catch (e) {
    if (e instanceof QuoteError) fail(400, e.message);
    throw e;
  }
}

const parseList = (text: string | null | undefined): string[] => {
  try {
    const v = JSON.parse(text ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
};

function parseTargeting(text: string | null | undefined): Targeting {
  const empty = { cities: [], languages: [], themes: [], genders: [], ageRanges: [] };
  try {
    const v = JSON.parse(text ?? "null");
    if (!v || typeof v !== "object") return empty;
    return Object.fromEntries(TARGETING_KEYS.map((k) => [k, Array.isArray(v[k]) ? v[k] : []])) as unknown as Targeting;
  } catch {
    return empty;
  }
}

type OrderRow = BrandAccountOrder & {
  accounts: { displayName: string | null; bio: string | null; creatorId: string | null; status: string; loginEmail?: string; brandEmail?: string | null; brandPhone?: string | null }[];
  invoices: { number: string; amount: number; createdAt: Date }[];
};

const LIVE_ACCOUNT = (s: string) => !["REPLACED", "CLOSED", "RETURNED"].includes(s);

/** What the brand (and the team) reads of an order. */
export function orderView(o: OrderRow) {
  const accounts = o.accounts.filter((a) => LIVE_ACCOUNT(a.status) || o.status === "REJECTED" || o.status === "CANCELLED");
  return {
    id: o.id,
    code: o.code,
    brandName: o.brandName,
    network: o.network,
    formula: o.formula,
    country: o.country,
    cities: parseList(o.cities),
    quantity: o.quantity,
    niche: o.niche ?? "",
    keywords: parseList(o.keywords),
    language: o.language,
    whatsapp: o.whatsapp,
    profiles: accounts.map((a) => ({
      name: a.displayName ?? "",
      bio: a.bio ?? "",
      ...(a.brandEmail ? { loginEmail: a.brandEmail } : {}),
      ...(a.brandPhone ? { loginPhone: a.brandPhone } : {}),
    })),
    targeting: parseTargeting(o.targeting),
    plan: o.plan,
    payMode: o.payMode,
    months: o.months,
    monthlyBudget: o.monthlyBudget,
    salesGoal: o.salesGoal,
    status: o.status,
    statusReason: o.statusReason,
    total: o.budget,
    vat: o.vat,
    toPay: o.budget + o.vat,
    sector: o.sector,
    sectorLabel: sectorOf(o.sector)?.label ?? null,
    licenseNumber: o.licenseNumber,
    loginChoice: o.loginChoice,
    loginEmail: o.loginEmail,
    loginPhone: o.loginPhone,
    // VIEWZO: the addresses Viewzo created, whose access goes to the brand.
    viewzoEmails: o.loginChoice === "VIEWZO" ? accounts.map((a) => a.loginEmail).filter(Boolean) : [],
    endRequestedAt: o.endRequestedAt,
    settledAt: o.settledAt,
    spent: o.spent,
    refunded: o.refunded,
    fundedAt: o.fundedAt,
    contractVersion: o.contractVersion,
    contractAcceptedAt: o.contractAcceptedAt,
    places: places(o.quantity, o.accounts.filter((a) => a.creatorId && LIVE_ACCOUNT(a.status)).length),
    invoices: o.invoices.map((i) => ({ number: i.number, amount: i.amount, issuedAt: i.createdAt })),
    startsAt: o.startsAt,
    endsAt: o.endsAt,
    createdAt: o.createdAt,
  };
}

const WITH_ROWS = {
  accounts: { select: { displayName: true, bio: true, creatorId: true, status: true, loginEmail: true, brandEmail: true, brandPhone: true }, orderBy: { createdAt: "asc" as const } },
  invoices: { select: { number: true, amount: true, createdAt: true }, orderBy: { createdAt: "asc" as const } },
};

async function ownOrder(db: Db, userId: string, id: string) {
  const order = await db.brandAccountOrder.findUnique({ where: { id }, include: WITH_ROWS });
  if (!order || order.advertiserId !== userId) fail(404, "Commande introuvable");
  return order;
}

/** A readable code, unique among orders: CM-4821. */
async function orderCode(db: Db) {
  for (let i = 0; i < 8; i++) {
    const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
    const code = `CM${String(n).padStart(6, "0")}`;
    if (!(await db.brandAccountOrder.findUnique({ where: { code }, select: { id: true } }))) return code;
  }
  throw new Error("No free order code");
}

/** Columns of the order taken from the input, price included. */
function orderColumns(input: OrderInput, price: Quote) {
  return {
    brandName: input.brandName,
    network: input.network,
    formula: input.formula,
    country: input.country,
    cities: JSON.stringify(input.cities),
    quantity: input.quantity,
    niche: input.niche,
    keywords: JSON.stringify(input.keywords),
    language: input.language,
    whatsapp: input.whatsapp ?? null,
    targeting: JSON.stringify(input.targeting),
    plan: input.plan,
    payMode: input.payMode,
    months: input.months,
    monthlyBudget: input.plan === "TRIAL" ? (input.monthlyBudget ?? null) : null,
    salesGoal: input.plan === "SME_PACK" ? (input.salesGoal ?? null) : null,
    budget: price.total,
    vat: price.vat,
    sector: input.sector,
    licenseNumber: input.licenseNumber ?? null,
    loginChoice: input.loginChoice,
    loginEmail: input.loginEmail ?? null,
    loginPhone: input.loginPhone ?? null,
  };
}

/**
 * One account per place, in the order's cities in turn, with the profile the
 * brand designed. Free places only: nobody holds them yet.
 */
async function syncAccounts(env: Env, db: Db, orderId: string, input: OrderInput) {
  const existing = await db.brandAccount.findMany({ where: { orderId }, orderBy: { createdAt: "asc" } });
  if (existing.some((a) => a.creatorId || a.status !== "REQUESTED")) fail(409, "Des comptes sont déjà attribués");
  const mode = input.formula === "BRAND_OWNED" ? "INVITE" : "CREATE";
  const data = (i: number) => ({
    network: input.network,
    formula: input.formula,
    mode: mode as "INVITE" | "CREATE",
    country: input.country,
    city: input.cities[i % input.cities.length] ?? null,
    displayName: input.profiles[i].name,
    bio: input.profiles[i].bio,
    brandEmail: input.loginChoice === "BRAND" ? (input.profiles[i].loginEmail ?? null) : null,
    brandPhone: input.loginChoice === "BRAND" ? (input.profiles[i].loginPhone ?? null) : null,
  });
  for (let i = 0; i < input.quantity; i++) {
    if (existing[i]) {
      await db.brandAccount.update({ where: { id: existing[i].id }, data: data(i) });
    } else {
      await db.brandAccount.create({
        data: {
          orderId,
          ...data(i),
          loginEmail: loginEmailFor(env, input.brandName, data(i).city),
          verificationCode: await brandVerificationCode(db),
        },
      });
    }
  }
  const extra = existing.slice(input.quantity).map((a) => a.id);
  if (extra.length) await db.brandAccount.deleteMany({ where: { id: { in: extra }, creatorId: null, status: "REQUESTED" } });
}

// --- Money -------------------------------------------------------------------

/**
 * Pays an order waiting for its payment: moves it to the team's check, puts
 * the amount in escrow and writes the invoice, in one D1 batch. The trigger
 * Transaction_no_overdraft refuses the whole batch if the balance is short.
 * The first statement is the compare-and-set: nothing else runs unless it
 * changed the order.
 */
export function brandEscrowStatements(
  env: Pick<Env, "DB">,
  order: Pick<BrandAccountOrder, "id" | "code" | "advertiserId" | "budget" | "vat" | "contractAcceptedAt">,
  lines: { label: string; amount: number }[],
  payment: { id: string; method: "MOBILE_MONEY" } | { method: "WALLET" },
  now = new Date(),
  // After a deposit in the same batch: only if that deposit was written.
  afterChange = false,
) {
  const at = dbDate(now);
  const transactionId = randomUUID();
  const year = now.getUTCFullYear();
  return [
    ...moveStatements(
      env,
      {
        machine: "BrandAccountOrder",
        id: order.id,
        from: "PENDING_PAYMENT",
        to: "PENDING_REVIEW",
        actor: { userId: order.advertiserId },
        reason: payment.method === "WALLET" ? "Payée depuis le solde" : "Payée par Mobile Money",
        set: { fundedAt: now },
        // The price and the contract read before: an edit meanwhile stops the payment.
        unchanged: { budget: order.budget, vat: order.vat, contractAcceptedAt: order.contractAcceptedAt },
        afterChange,
      },
      now,
    ),
    env.DB.prepare(
      `INSERT INTO "Transaction" ("id","userId","type","amount","currency","status","availableAt","frozen","paymentId","brandOrderId","payKey","note","createdAt","updatedAt")
       SELECT ?,?,'ESCROW',?,?,'COMPLETED',?,0,NULL,?,?,?,?,? WHERE changes() = 1`,
    ).bind(
      transactionId,
      order.advertiserId,
      -order.budget,
      CURRENCY,
      at,
      order.id,
      `brand:escrow:${order.id}`,
      `Garantie commande ${order.code}`,
      at,
      at,
    ),
    // The VAT is paid with the order but never goes into escrow: Viewzo owes it to the State.
    ...(order.vat > 0
      ? [
          env.DB.prepare(
            `INSERT INTO "Transaction" ("id","userId","type","amount","currency","status","availableAt","frozen","paymentId","brandOrderId","payKey","note","createdAt","updatedAt")
             SELECT ?,?,'COMMISSION',?,?,'COMPLETED',?,0,NULL,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM "Transaction" WHERE "id" = ?)`,
          ).bind(randomUUID(), order.advertiserId, -order.vat, CURRENCY, at, order.id, `brand:vat:${order.id}`, `TVA commande ${order.code}`, at, at, transactionId),
        ]
      : []),
    env.DB.prepare(
      // The buyer is copied as they are now: the invoice never changes afterwards.
      `INSERT INTO "Invoice" ("id","number","year","seq","advertiserId","brandOrderId","paymentId","transactionId","amount","currency","lines","method","createdAt","buyerName","buyerEmail","buyerCountry")
       SELECT ?, printf('VZF-%d-%06d', ?, n), ?, n, ?, ?, ?, ?, ?, ?, ?, ?, ?, u."firstName", u."email", u."country"
       FROM (SELECT COALESCE(MAX("seq"), 0) + 1 AS n FROM "Invoice" WHERE "year" = ?) JOIN "User" u ON u."id" = ?
       WHERE EXISTS (SELECT 1 FROM "Transaction" WHERE "id" = ?)`,
    ).bind(
      randomUUID(),
      year,
      year,
      order.advertiserId,
      order.id,
      "id" in payment ? payment.id : null,
      transactionId,
      order.budget + order.vat,
      CURRENCY,
      JSON.stringify(lines),
      payment.method,
      at,
      year,
      order.advertiserId,
      transactionId,
    ),
  ];
}

/** Lines of the invoice, from the price the brand accepted. */
async function invoiceLines(db: Db, order: BrandAccountOrder) {
  const price = await priceOf(db, {
    country: order.country,
    plan: order.plan as OrderPlan,
    payMode: order.payMode as OrderPayMode,
    quantity: order.quantity,
    months: order.months,
    monthlyBudget: order.monthlyBudget ?? undefined,
    salesGoal: order.salesGoal ?? undefined,
  });
  // The country's prices changed since the contract: the accepted amount stands.
  const lines: { label: string; amount: number; tax?: true }[] =
    price.total === order.budget ? price.lines : [{ label: `Commande ${order.code}`, amount: order.budget }];
  if (order.vat > 0) {
    const pct = price.total === order.budget ? price.vatPct : Math.round((order.vat * 100) / order.budget);
    lines.push({ label: `TVA ${pct} %`, amount: order.vat, tax: true });
  }
  return lines;
}

/** Called by the wallet once a Mobile Money pay-in for an order succeeded. */
export async function brandPayinStatements(env: Env, payment: { id: string; amount: number }, orderId: string, now = new Date()) {
  const db = prismaFor(env);
  const order = await db.brandAccountOrder.findUnique({ where: { id: orderId } });
  // Another price than the one paid: the money stays in the wallet.
  if (!order || order.status !== "PENDING_PAYMENT" || order.budget + order.vat !== payment.amount) return [];
  return brandEscrowStatements(env, order, await invoiceLines(db, order), { id: payment.id, method: "MOBILE_MONEY" }, now, true);
}

/** A Mobile Money pay-in for this order still waiting for the phone. */
function payinOpen(db: Db, orderId: string) {
  return db.payment.count({
    where: { brandOrderId: orderId, kind: "PAYIN", status: "PROCESSING", createdAt: { gt: new Date(Date.now() - PAYIN_OPEN_MS) } },
  });
}

/**
 * Gives back what an order still holds and closes its free places, with the
 * order's own move: refused by the team, or cancelled by the brand before
 * creators took it.
 */
function closeStatements(
  env: Pick<Env, "DB">,
  order: BrandAccountOrder,
  accounts: { id: string; status: string }[],
  to: "REJECTED" | "CANCELLED",
  actor: Move<"BrandAccountOrder">["actor"],
  reason: string | null,
  now = new Date(),
) {
  const at = dbDate(now);
  const back = order.fundedAt ? order.budget - order.spent - order.refunded : 0;
  // Refused or cancelled before it ran: nothing was sold, the VAT comes back too.
  const vatBack = order.fundedAt && order.vat > 0 && order.status === "PENDING_REVIEW" ? order.vat : 0;
  const statements = moveStatements(
    env,
    {
      machine: "BrandAccountOrder",
      id: order.id,
      from: order.status,
      to,
      actor,
      reason,
      set: { statusReason: reason, refunded: order.refunded + back, completedAt: now },
    },
    now,
  );
  if (back > 0) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO "Transaction" ("id","userId","type","amount","currency","status","availableAt","frozen","brandOrderId","payKey","note","createdAt","updatedAt")
         SELECT ?,?,'REFUND',?,?,'COMPLETED',?,0,?,?,?,?,? WHERE changes() = 1`,
      ).bind(
        randomUUID(),
        order.advertiserId,
        back,
        CURRENCY,
        at,
        order.id,
        `brand:refund:${order.id}`,
        `Garantie rendue, commande ${order.code}`,
        at,
        at,
      ),
    );
  }
  if (vatBack > 0) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO "Transaction" ("id","userId","type","amount","currency","status","availableAt","frozen","brandOrderId","payKey","note","createdAt","updatedAt")
         SELECT ?,?,'REFUND',?,?,'COMPLETED',?,0,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM "BrandAccountOrder" WHERE "id" = ? AND "status" = ?)
           AND NOT EXISTS (SELECT 1 FROM "Transaction" WHERE "payKey" = ?)`,
      ).bind(randomUUID(), order.advertiserId, vatBack, CURRENCY, at, order.id, `brand:vat-refund:${order.id}`, `TVA rendue, commande ${order.code}`, at, at, order.id, to, `brand:vat-refund:${order.id}`),
    );
  }
  for (const a of accounts.filter((x) => x.status === "REQUESTED")) {
    statements.push(
      ...moveStatements(
        env,
        { machine: "BrandAccount", id: a.id, from: "REQUESTED", to: "CLOSED", actor, reason: reason ?? "Commande annulée" },
        now,
      ),
    );
  }
  return statements;
}

// --- Creators who fit ------------------------------------------------------

const lower = (xs: string[]) => xs.map((x) => x.toLowerCase());
const meets = (wanted: string[], has: string[]) => !wanted.length || lower(has).some((h) => lower(wanted).includes(h));

/** Verified creators of the country that fit the targeting. */
export async function matchingCreators(db: Db, country: string, targeting: Targeting) {
  const settings = await brandSettingsFor(db, country);
  const rows = await db.creatorSkills.findMany({
    where: {
      user: {
        country: country.toUpperCase(),
        deletedAt: null,
        profiles: { some: { type: "CREATOR", level: { gte: settings.minLevel } } },
      },
    },
    select: { cities: true, languages: true, themes: true, gender: true, ageRange: true },
    take: 10_000,
  });
  return rows.filter(
    (r) =>
      meets(targeting.cities, parseList(r.cities)) &&
      meets(targeting.languages, parseList(r.languages)) &&
      meets(targeting.themes, parseList(r.themes)) &&
      (!targeting.genders.length || (r.gender !== null && targeting.genders.includes(r.gender))) &&
      (!targeting.ageRanges.length || (r.ageRange !== null && targeting.ageRanges.includes(r.ageRange))),
  ).length;
}

// --- Profile ideas -----------------------------------------------------------

interface IdeaInput {
  brandName: string;
  network: SocialNetwork;
  niche: string;
  keywords: string[];
  language: string;
  cities: string[];
}

/** Three ideas without the AI, so the step never stays empty. */
function plainIdeas(i: IdeaInput) {
  const city = i.cities[0] ?? "";
  const base = i.brandName.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "");
  const town = city.toLowerCase().normalize("NFD").replace(/[^a-z]+/g, "");
  const topic = i.keywords[0] ?? i.niche;
  return [
    { name: `${base}.${town}`.slice(0, 30), bio: `${i.niche} à ${city}. Partenaire de ${i.brandName}.` },
    { name: `${base}_${town}`.slice(0, 30), bio: `Les bons plans ${topic} de ${city}. Partenaire de ${i.brandName}.` },
    { name: `${town}.${base}`.slice(0, 30), bio: `${topic} au quotidien, depuis ${city}. Partenaire de ${i.brandName}.` },
  ].map((p) => ({ name: p.name, bio: p.bio.slice(0, 150) }));
}

async function profileIdeas(env: Env, i: IdeaInput) {
  if (!env.ANTHROPIC_API_KEY || !(await aiAllowed(env, "brand-ideas"))) return plainIdeas(i);
  try {
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    const res = await client.messages.create({
      model: AI_MODEL,
      max_tokens: 600,
      system:
        "Tu proposes des profils de comptes de réseaux sociaux tenus par des créateurs locaux pour une marque. " +
        "Réponds seulement en JSON : une liste de 3 objets {\"name\": nom d’utilisateur sans @, 30 caractères au plus, lettres minuscules, chiffres, point ou tiret bas, \"bio\": 150 caractères au plus, se terminant par « Partenaire de <marque>. »}. " +
        "Pas de promesse trompeuse, pas de faux chiffres.",
      messages: [
        {
          role: "user",
          content: JSON.stringify({
            marque: i.brandName,
            reseau: i.network,
            niche: i.niche,
            motsCles: i.keywords,
            langue: i.language,
            villes: i.cities,
          }),
        },
      ],
    });
    await recordAiUsage(env, "brand-ideas", AI_MODEL, res.usage);
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const list = JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1)) as { name?: unknown; bio?: unknown }[];
    const ideas = list
      .filter((p) => typeof p.name === "string" && typeof p.bio === "string")
      .map((p) => ({
        name: (p.name as string).replace(/[^a-z0-9._]/gi, "").toLowerCase().slice(0, 30),
        bio: (p.bio as string).trim().slice(0, 150),
      }))
      .filter((p) => p.name.length >= 2 && p.bio.length >= 2)
      .slice(0, 3);
    return ideas.length ? ideas : plainIdeas(i);
  } catch (e) {
    console.error("brand profile ideas", e);
    return plainIdeas(i);
  }
}

// --- Public charter ----------------------------------------------------------

/** The charter and the sectors, for the public page: no sign-in, module on or off. */
export const brandCharter = new Hono<{ Bindings: Env }>();
brandCharter.get("/", (c) => c.json({ charter: BRAND_CHARTER, sectors: publicSectors() }));

// --- Brand routes ----------------------------------------------------------

export const brandOrders = new Hono<App>();
brandOrders.use("*", requireAuth, requireModule("COMPTES_MARQUE"));

/** Limits and prices of a country, for the order form. */
brandOrders.get("/pricing", async (c) => {
  const country = (c.req.query("country") ?? "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) fail(400, "Code pays invalide");
  const s = await brandSettingsFor(prismaFor(c.env), country);
  return c.json({
    maxAccounts: Object.fromEntries(ONLINE_PLANS.map((p) => [p, maxAccounts(p, s)])),
    modes: PLAN_MODES,
    trialMinimumPerMonth: s.trialMinMonthly,
    trialPerPost: s.trialPerPost,
    trialPer1000Views: s.trialPer1000Views,
    trialCreationFee: s.trialCreationFee,
    growthPricePerMonth: s.growthMonthly,
    growthPostsPerMonth: s.growthPosts,
    growthViewsPerPost: s.growthViewsPerPost,
    growthPer1000ViewsBeyond: s.growthPer1000ViewsBeyond,
    smePricePerMonth: smeMonthly(s),
    maxMonths: maxMonths(s),
    beforeTax: true,
    vatPct: s.vatPct,
    accountsPerCity: s.brandAccountsPerCity,
    sectors: publicSectors(),
  });
});

brandOrders.post("/quote", async (c) => {
  const dto = await body<Parameters<typeof priceOf>[1]>(c, QUOTE_SPEC);
  const q = await priceOf(prismaFor(c.env), { ...dto, country: dto.country.toUpperCase() });
  return c.json({ ...dto, ...q });
});

brandOrders.post("/match", async (c) => {
  const dto = await body<{ network: SocialNetwork; country: string; targeting: unknown }>(c, {
    network: { rules: [isEnum(NETWORKS)] },
    country: { rules: [isString, minLength(2), maxLength(2)] },
    targeting: { rules: [] },
  });
  return c.json({ creators: await matchingCreators(prismaFor(c.env), dto.country, targetingOf(dto.targeting)) });
});

brandOrders.post("/profile-ideas", async (c) => {
  const dto = await body<IdeaInput>(c, {
    brandName: { rules: [isString, minLength(2), maxLength(40)] },
    network: { rules: [isEnum(NETWORKS)] },
    niche: { rules: [isString, minLength(2), maxLength(80)] },
    keywords: textList(5, 40),
    language: { rules: [isString, minLength(2), maxLength(40)] },
    cities: textList(10, 60),
  });
  return c.json(await profileIdeas(c.env, dto));
});

brandOrders.get("/contract", (c) =>
  c.json({ version: BRAND_CONTRACT_VERSION, title: BRAND_CONTRACT_TITLE, text: BRAND_CONTRACT_TEXT }),
);

brandOrders.post("/", async (c) => {
  const db = prismaFor(c.env);
  const input = await orderInput(c);
  await checkCityCap(db, c.var.userId, input);
  const price = await priceOf(db, input);
  const order = await db.brandAccountOrder.create({
    data: { advertiserId: c.var.userId, code: await orderCode(db), ...orderColumns(input, price) },
  });
  await syncAccounts(c.env, db, order.id, input);
  return c.json(orderView(await ownOrder(db, c.var.userId, order.id)), 201);
});

/**
 * Changes a draft. An order waiting for its payment goes back to draft: its
 * price may change, so the brand accepts the contract again.
 */
brandOrders.put("/:id", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const db = prismaFor(c.env);
  const order = await ownOrder(db, c.var.userId, id);
  if (!EDITABLE.includes(order.status)) fail(409, "Cette commande ne se modifie plus");
  if (await payinOpen(db, id)) fail(409, "Un paiement Mobile Money est en cours : attends sa confirmation", { code: "PAYIN_OPEN" });
  const input = await orderInput(c);
  await checkCityCap(db, c.var.userId, input, id);
  const price = await priceOf(db, input);
  if (order.status === "PENDING_PAYMENT") {
    const [moved] = await c.env.DB.batch(
      moveStatements(c.env, {
        machine: "BrandAccountOrder",
        id,
        from: "PENDING_PAYMENT",
        to: "DRAFT",
        actor: { userId: c.var.userId, ip: clientIp(c.req.raw) },
        reason: "Modifiée par la marque avant paiement",
        set: { contractVersion: null, contractAcceptedAt: null, contractIp: null },
        private: ["contractIp"],
      }),
    );
    if (moved.meta.changes !== 1) fail(409, "Cette commande ne se modifie plus");
  }
  // Only a draft changes: a payment that landed meanwhile leaves it as it was.
  const changed = await db.brandAccountOrder.updateMany({
    where: { id, status: "DRAFT" },
    data: orderColumns(input, price),
  });
  if (changed.count !== 1) fail(409, "Cette commande ne se modifie plus");
  await syncAccounts(c.env, db, id, input);
  return c.json(orderView(await ownOrder(db, c.var.userId, id)));
});

/**
 * The brand accepts the contract on the total it saw: the draft is ready to
 * be paid. An order accepted under an older contract is accepted again.
 */
brandOrders.post("/:id/contract", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ version: string; total?: number }>(c, {
    version: { rules: [isString, maxLength(40)] },
    total: { optional: true, rules: [isInt] },
  });
  if (dto.version !== BRAND_CONTRACT_VERSION) fail(409, "Le contrat a changé : relis-le avant d’accepter", { code: "CONTRACT_CHANGED" });
  const db = prismaFor(c.env);
  const order = await ownOrder(db, c.var.userId, id);
  if (order.status === "PENDING_PAYMENT" && order.contractVersion === dto.version) return c.json(orderView(order));
  if (order.status !== "DRAFT" && order.status !== "PENDING_PAYMENT") fail(409, "Cette commande ne se modifie plus");
  if (dto.total !== undefined && dto.total !== order.budget) {
    fail(409, "Le prix a changé : vérifie le total avant d’accepter", { code: "PRICE_CHANGED" });
  }
  if (order.status === "PENDING_PAYMENT" && (await payinOpen(db, id))) {
    fail(409, "Un paiement Mobile Money est en cours : attends sa confirmation", { code: "PAYIN_OPEN" });
  }
  const ip = clientIp(c.req.raw) ?? null;
  const actor = { userId: c.var.userId, ip: ip ?? undefined };
  const now = new Date();
  const statements = [
    // Accepted under an older contract: back to a draft first, in the same batch.
    ...(order.status === "PENDING_PAYMENT"
      ? moveStatements(c.env, { machine: "BrandAccountOrder", id, from: "PENDING_PAYMENT", to: "DRAFT", actor, reason: "Nouvelle version du contrat" }, now)
      : []),
    ...moveStatements(
      c.env,
      {
        machine: "BrandAccountOrder",
        id,
        from: "DRAFT",
        to: "PENDING_PAYMENT",
        actor,
        reason: `Contrat ${dto.version} accepté`,
        set: { contractVersion: dto.version, contractAcceptedAt: now, contractIp: ip },
        private: ["contractIp"],
        // The total the brand saw: an edit meanwhile needs a new acceptance.
        unchanged: { budget: order.budget },
      },
      now,
    ),
  ];
  const results = await c.env.DB.batch(statements);
  if (results[statements.length - 2].meta.changes !== 1) fail(409, "La commande a changé entre-temps : recharge la page");
  return c.json(orderView(await ownOrder(db, c.var.userId, id)));
});

/** Into escrow, from the wallet or by Mobile Money. */
brandOrders.post("/:id/pay", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ method: "WALLET" | "MOBILE_MONEY"; phone?: string }>(c, {
    method: { rules: [isEnum(["WALLET", "MOBILE_MONEY"])] },
    phone: { optional: true, rules: [isString, maxLength(20)] },
  });
  const db = prismaFor(c.env);
  const order = await ownOrder(db, c.var.userId, id);
  if (order.fundedAt) fail(409, "Commande déjà payée");
  if (order.status === "DRAFT") fail(400, "Accepte d’abord le contrat", { code: "CONTRACT_REQUIRED" });
  if (order.status !== "PENDING_PAYMENT") fail(409, "Cette commande ne peut plus être payée");
  if (!order.contractAcceptedAt || order.contractVersion !== BRAND_CONTRACT_VERSION) {
    fail(400, "Le contrat a changé : relis-le et accepte-le à nouveau", { code: "CONTRACT_REQUIRED" });
  }
  if (dto.method === "MOBILE_MONEY") {
    if (await payinOpen(db, id)) {
      fail(409, "Un paiement Mobile Money est déjà en cours : confirme-le sur ton téléphone", { code: "PAYIN_OPEN" });
    }
    return c.json(await startBrandPayin(c.env, c.var.userId, order.budget + order.vat, dto.phone, order));
  }
  let results: D1Result[];
  try {
    results = await c.env.DB.batch(brandEscrowStatements(c.env, order, await invoiceLines(db, order), { method: "WALLET" }));
  } catch (err) {
    if (String(err).includes("INSUFFICIENT_BALANCE")) fail(400, "Solde insuffisant");
    throw err;
  }
  if (results[0].meta.changes !== 1) fail(409, "La commande a changé entre-temps : recharge la page");
  return c.json({ funded: true as const });
});

/** The brand gives up before creators took the order: what it paid comes back. */
brandOrders.post("/:id/cancel", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const db = prismaFor(c.env);
  const order = await ownOrder(db, c.var.userId, id);
  if (!["DRAFT", "PENDING_PAYMENT", "PENDING_REVIEW"].includes(order.status)) {
    fail(409, "Cette commande ne s’annule plus ici : écris à l’équipe");
  }
  const accounts = await db.brandAccount.findMany({ where: { orderId: id }, select: { id: true, status: true } });
  const [moved] = await c.env.DB.batch(
    closeStatements(c.env, order, accounts, "CANCELLED", { userId: c.var.userId, ip: clientIp(c.req.raw) }, "Annulée par la marque"),
  );
  if (moved.meta.changes !== 1) fail(409, "La commande a changé entre-temps : recharge la page");
  return c.json(orderView(await ownOrder(db, c.var.userId, id)));
});

/**
 * Contract, article 15: the brand ends a running order with 7 days' notice.
 * Posts already planned in those 7 days go on; the rest of the escrow comes
 * back 15 days after the end.
 */
brandOrders.post("/:id/end", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const db = prismaFor(c.env);
  const order = await ownOrder(db, c.var.userId, id);
  if (order.status !== "ACTIVE") fail(409, "Seule une commande en cours se termine ainsi");
  if (order.endRequestedAt) fail(409, "La fin est déjà demandée");
  const ends = await giveNotice(c.env, id, { userId: c.var.userId, ip: clientIp(c.req.raw) });
  if (!ends) fail(409, "La commande a changé entre-temps : recharge la page");
  return c.json({ ...orderView(await ownOrder(db, c.var.userId, id)), noticeDays: END_NOTICE_DAYS, settleAfterDays: SETTLE_AFTER_DAYS });
});

/** The brand's orders and invoices, under /me. */
export const myBrandOrders = new Hono<App>();
// Mounted on /me with other routers: only its own paths take the module's check.
for (const path of ["/brand-orders", "/brand-orders/*", "/invoices/*"]) {
  myBrandOrders.use(path, requireAuth, requireModule("COMPTES_MARQUE"));
}

myBrandOrders.get("/brand-orders", async (c) => {
  const rows = await prismaFor(c.env).brandAccountOrder.findMany({
    where: { advertiserId: c.var.userId, status: { not: "CANCELLED" } },
    include: WITH_ROWS,
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return c.json(rows.map(orderView));
});

myBrandOrders.get("/brand-orders/:id", async (c) => {
  const id = uuidParam(c.req.param("id"));
  return c.json(orderView(await ownOrder(prismaFor(c.env), c.var.userId, id)));
});

myBrandOrders.get("/invoices/:number", async (c) => {
  const db = prismaFor(c.env);
  const invoice = await db.invoice.findUnique({ where: { number: c.req.param("number") } });
  if (!invoice || invoice.advertiserId !== c.var.userId) fail(404, "Facture introuvable");
  const [order, buyer, payment] = await Promise.all([
    invoice.brandOrderId ? db.brandAccountOrder.findUnique({ where: { id: invoice.brandOrderId }, select: { id: true, code: true, brandName: true } }) : null,
    db.user.findUniqueOrThrow({ where: { id: invoice.advertiserId }, select: { firstName: true, email: true, phone: true, country: true } }),
    invoice.paymentId ? db.payment.findUnique({ where: { id: invoice.paymentId }, select: { reference: true } }) : null,
  ]);
  await fillContacts(c.env, [buyer], () => invoice.advertiserId);
  let lines: { label: string; amount: number; tax?: boolean }[] = [];
  try {
    lines = JSON.parse(invoice.lines);
  } catch {
    lines = [{ label: `Commande ${order?.code ?? ""}`.trim(), amount: invoice.amount }];
  }
  return c.json({
    number: invoice.number,
    amount: invoice.amount,
    currency: invoice.currency,
    issuedAt: invoice.createdAt,
    orderId: order?.id ?? null,
    orderCode: order?.code ?? null,
    brandName: order?.brandName ?? null,
    lines,
    method: invoice.method,
    paymentReference: payment?.reference ?? null,
    // Older invoices have no VAT line: their amounts were before tax.
    beforeTax: !lines.some((l) => l.tax),
    subtotal: lines.filter((l) => !l.tax).reduce((t, l) => t + l.amount, 0),
    vat: lines.filter((l) => l.tax).reduce((t, l) => t + l.amount, 0),
    buyer: {
      // As invoiced; older invoices read the account.
      name: invoice.buyerName ?? buyer.firstName,
      email: invoice.buyerEmail ?? buyer.email,
      phone: buyer.phone,
      country: invoice.buyerCountry ?? buyer.country,
    },
  });
});

// --- Team routes -------------------------------------------------------------

export const staffBrandOrders = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffBrandOrders.use("*", requireAuth);

const STATUSES: BrandOrderStatus[] = ["DRAFT", "PENDING_PAYMENT", "PENDING_REVIEW", "ACTIVE", "COMPLETED", "REJECTED", "CANCELLED"];

staffBrandOrders.get("/", requireBrandPermission("read"), requireModule("COMPTES_MARQUE"), async (c) => {
  const status = (c.req.query("status") ?? "PENDING_REVIEW") as BrandOrderStatus;
  if (!STATUSES.includes(status)) fail(400, "État inconnu");
  const scope = countryScope(c.var.staff);
  const rows = await prismaFor(c.env).brandAccountOrder.findMany({
    where: { status, ...(scope ? { country: { in: scope } } : {}) },
    include: { ...WITH_ROWS, advertiser: { select: { id: true, firstName: true, email: true, phone: true } } },
    // Oldest first: the queue is served in the order it came.
    orderBy: { fundedAt: "asc" },
    take: 100,
  });
  await fillContacts(c.env, rows.map((o) => o.advertiser));
  return c.json(
    rows.map((o) => ({
      ...orderView(o),
      brand: {
        id: o.advertiser.id,
        name: o.advertiser.firstName,
        email: o.advertiser.email,
        phone: o.advertiser.phone,
      },
    })),
  );
});

async function staffOrder(db: Db, actor: StaffActor, id: string) {
  const order = await db.brandAccountOrder.findUnique({ where: { id } });
  if (!order) fail(404, "Commande introuvable");
  assertCountry(actor, order.country);
  if (order.advertiserId === actor.userId) fail(403, "Tu ne peux pas décider de ta propre commande");
  if (order.status !== "PENDING_REVIEW") fail(409, "Commande déjà traitée");
  return order;
}

const reasonSpec = (required: boolean) => ({
  reason: { optional: !required, rules: [isString, minLength(required ? 3 : 0), maxLength(500)] },
});

/** Sector, content and partner mention checked: creators see the missions. */
staffBrandOrders.post("/:id/approve", requireBrandPermission("reviewOrder"), requireModule("COMPTES_MARQUE"), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ reason?: string }>(c, reasonSpec(false));
  const db = prismaFor(c.env);
  const actor = { ...c.var.staff, ip: clientIp(c.req.raw) };
  const order = await staffOrder(db, actor, id);
  const now = new Date();
  const ends = new Date(now);
  ends.setUTCMonth(ends.getUTCMonth() + order.months);
  const [moved] = await c.env.DB.batch(
    moveStatements(
      c.env,
      {
        machine: "BrandAccountOrder",
        id,
        from: "PENDING_REVIEW",
        to: "ACTIVE",
        actor,
        reason: dto.reason?.trim() || "Secteur, contenu et mention partenaire vérifiés",
        set: { statusReason: null, startsAt: now, endsAt: ends },
      },
      now,
    ),
  );
  if (moved.meta.changes !== 1) fail(409, "Commande déjà traitée");
  await notify(c.env, order.advertiserId, {
    type: "CAMPAIGN_REVIEWED",
    title: "Commande de comptes validée",
    body: `Ta commande ${order.code} est validée : les créateurs peuvent prendre les comptes.`,
    link: `/comptes-marque/commandes/${id}`,
  });
  // "Nouvelle mission" to the creators who can take a place (phase 6).
  await announceMissions(c.env, id);
  return c.json({ id, status: "ACTIVE" });
});

/** Refused with its reason; the escrow goes back to the brand's wallet. */
staffBrandOrders.post("/:id/reject", requireBrandPermission("reviewOrder"), requireModule("COMPTES_MARQUE"), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ reason: string }>(c, reasonSpec(true));
  const db = prismaFor(c.env);
  const actor = { ...c.var.staff, ip: clientIp(c.req.raw) };
  const order = await staffOrder(db, actor, id);
  const accounts = await db.brandAccount.findMany({ where: { orderId: id }, select: { id: true, status: true } });
  const reason = dto.reason.trim();
  const [moved] = await c.env.DB.batch(closeStatements(c.env, order, accounts, "REJECTED", actor, reason));
  if (moved.meta.changes !== 1) fail(409, "Commande déjà traitée");
  const back = order.fundedAt ? order.budget - order.spent - order.refunded : 0;
  await notify(c.env, order.advertiserId, {
    type: "CAMPAIGN_REVIEWED",
    title: "Commande de comptes refusée",
    body: `${reason}${back ? ` Les ${back.toLocaleString("fr-FR")} FCFA en garantie sont revenus sur ton solde.` : ""}`,
    link: `/comptes-marque/commandes/${id}`,
  });
  return c.json({ id, status: "REJECTED", refunded: back });
});



