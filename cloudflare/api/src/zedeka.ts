import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { auditStatement } from "./audit";
import { dbDate, insertStatement, prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { DeliveryStatus, MarketDelivery, Prisma } from "./generated/prisma/client";
import { DELIVERY_CREDIT_HOLD_MS, formatFcfa, inZedekaArea } from "./market-rules";
import { isModuleEnabled } from "./modules";
import { notify } from "./notifications";
import { assertCountry, countryScope, type StaffActor } from "./staff";
import { isUniqueViolation, parsePhone } from "./users";

// Marché orders delivered by Zedeka (backend/src/market/zedeka.client.ts and
// market-delivery.service.ts). The buyer leaves a drop-off point with the
// order, the shop confirms and sends it to Zedeka, a Zedeka courier collects
// the items' price and the delivery in cash. When delivered, the items' price
// goes to the shop's wallet; Zedeka pays the cash to Viewzo, which the team
// marks in the back-office.

// --- Zedeka's partner API ("API 1") ----------------------------------------------

export type ZedekaStatus = "pending" | "accepted" | "picked_up" | "delivered" | "cancelled" | "released";

export type ZedekaDelivery = {
  ref: string;
  code: string;
  status: ZedekaStatus;
  acceptBy: string | null;
  courier: { firstName: string } | null;
  fee: number;
  cashToCollect: number;
  codAmount: number;
  pickedUpAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  reason: string | null;
};

type ZedekaPlace = { address: string; latitude: number; longitude: number; name: string; phone: string };

const TIMEOUT_MS = 10_000;
// Zedeka signs its calls; an older message is refused (replay).
const MAX_AGE_S = 300;

const base = (env: Env) => (env.ZEDEKA_API_URL ?? "").trim().replace(/\/+$/, "");
const key = (env: Env) => (env.ZEDEKA_API_KEY ?? "").trim();

/** The key and the address are set: deliveries can be sent. */
export const zedekaConfigured = (env: Env) => Boolean(base(env) && key(env).startsWith("zdk_"));

async function call(env: Env, method: "GET" | "POST", path: string, body?: unknown): Promise<ZedekaDelivery> {
  if (!zedekaConfigured(env)) fail(503, "Livraison Zedeka indisponible");
  let res: Response;
  try {
    res = await fetch(`${base(env)}/api/partenaires/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${key(env)}`, "Content-Type": "application/json", Accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    console.warn(`Zedeka ${method} ${path} : ${(err as Error).message}`);
    fail(503, "Zedeka ne répond pas : réessaie dans un instant");
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string } & Partial<ZedekaDelivery>;
  if (res.ok) return data as ZedekaDelivery;
  const message = data.error ?? `Erreur Zedeka ${res.status}`;
  console.warn(`Zedeka ${method} ${path} : ${res.status} ${message}`);
  if (res.status === 409) fail(409, message);
  if (res.status === 400) fail(400, message);
  // 401 (our key), 404, 429, 5xx: nothing the shop can fix.
  fail(503, "Zedeka n’a pas pu traiter la demande : réessaie plus tard");
}

export const zedeka = {
  create: (
    env: Env,
    input: {
      ref: string;
      pickup: ZedekaPlace;
      dropoff: ZedekaPlace;
      codAmount: number;
      payer: "MERCHANT" | "CUSTOMER";
      paymentMethod: "CASH" | "MOBILE_MONEY";
      note?: string;
    },
  ) => call(env, "POST", "/livraisons", input),
  get: (env: Env, ref: string) => call(env, "GET", `/livraisons/${encodeURIComponent(ref)}`),
  cancel: (env: Env, ref: string, reason?: string) =>
    call(env, "POST", `/livraisons/${encodeURIComponent(ref)}/annuler`, { reason }),
};

/**
 * Checks the X-Zedeka-Signature of a webhook: HMAC-SHA256 of
 * "timestamp.raw body" with our secret. Without a secret nothing is trusted
 * from the body anyway: the delivery is re-read from Zedeka.
 */
export function verifyZedeka(env: Env, rawBody: string, timestamp?: string, signature?: string) {
  const secret = (env.ZEDEKA_WEBHOOK_SECRET ?? "").trim();
  if (!secret) return true;
  if (!timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > MAX_AGE_S) return false;
  const expected = "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  return signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

// --- Deliveries ---------------------------------------------------------------------

const STATUS: Record<ZedekaStatus, DeliveryStatus> = {
  pending: "PENDING",
  accepted: "ACCEPTED",
  picked_up: "PICKED_UP",
  delivered: "DELIVERED",
  cancelled: "CANCELLED",
  released: "RELEASED",
};
// A delivery that still counts: no second one can be sent meanwhile.
const ACTIVE: DeliveryStatus[] = ["PENDING", "ACCEPTED", "PICKED_UP", "DELIVERED"];
const OPEN: DeliveryStatus[] = ["PENDING", "ACCEPTED", "PICKED_UP"];
const FINISHED: DeliveryStatus[] = ["DELIVERED", "CANCELLED", "RELEASED"];

export type ShopForDelivery = {
  country: string;
  zedeka: boolean;
  pickupAddress: string | null;
  pickupLatitude: number | null;
  pickupLongitude: number | null;
};

/** What the shop and the buyer see of a delivery. */
export function deliveryView(d: MarketDelivery) {
  return {
    id: d.id,
    status: d.status,
    code: d.zedekaCode,
    fee: d.fee,
    codAmount: d.codAmount,
    cashToCollect: d.cashToCollect,
    courier: d.courierName,
    reason: d.reason,
    acceptBy: d.acceptBy,
    pickedUpAt: d.pickedUpAt,
    deliveredAt: d.deliveredAt,
    cancelledAt: d.cancelledAt,
    createdAt: d.createdAt,
  };
}

/** Module on and Zedeka's key set. */
export async function deliveryEnabled(env: Env, db: Db) {
  return zedekaConfigured(env) && (await isModuleEnabled(db, "ZEDEKA"));
}

/** Whether buyers of this shop can ask for a Zedeka delivery. */
export function offeredBy(shop: ShopForDelivery, enabled: boolean) {
  return (
    enabled &&
    shop.zedeka &&
    shop.country === "TG" &&
    Boolean(shop.pickupAddress) &&
    inZedekaArea(shop.pickupLatitude, shop.pickupLongitude)
  );
}

/** Checks the shop's own settings before they are saved. */
export function assertPickup(shop: ShopForDelivery) {
  if (!shop.zedeka) return;
  if (shop.country !== "TG") fail(400, "La livraison Zedeka n’existe qu’à Lomé pour l’instant");
  if (!shop.pickupAddress || !inZedekaArea(shop.pickupLatitude, shop.pickupLongitude)) {
    fail(400, "Indique ton point de retrait à Lomé : adresse, repère et position");
  }
}

export interface OrderDelivery {
  name: string;
  phone: string;
  address: string;
  latitude: number;
  longitude: number;
}

/** The buyer's drop-off point for a new order, cleaned. */
export async function buyerDelivery(env: Env, db: Db, shop: ShopForDelivery, dto?: OrderDelivery) {
  if (!dto) return null;
  if (!offeredBy(shop, await deliveryEnabled(env, db))) {
    fail(400, "Cette boutique ne livre pas avec Zedeka : commande sur WhatsApp");
  }
  if (!inZedekaArea(dto.latitude, dto.longitude)) fail(400, "Zedeka livre seulement à Lomé : vérifie ta position");
  let phone: string;
  try {
    phone = parsePhone(dto.phone, "TG").e164;
  } catch {
    fail(400, "Numéro de téléphone invalide");
  }
  return {
    buyerName: dto.name.trim(),
    buyerPhone: phone,
    deliveryAddress: dto.address.trim(),
    deliveryLatitude: dto.latitude,
    deliveryLongitude: dto.longitude,
  };
}

async function ownInquiry(db: Db, ownerId: string, inquiryId: string) {
  const inquiry = await db.marketInquiry.findUnique({
    where: { id: inquiryId },
    include: { shop: true, deliveries: { orderBy: { createdAt: "desc" } } },
  });
  if (!inquiry || inquiry.shop.ownerId !== ownerId) fail(404, "Commande introuvable");
  return inquiry;
}

/** "Confirmer et envoyer à Zedeka", also after a cancellation or release. */
export async function sendDelivery(env: Env, ownerId: string, inquiryId: string) {
  const db = prismaFor(env);
  const inquiry = await ownInquiry(db, ownerId, inquiryId);
  const shop = inquiry.shop;
  if (shop.suspendedAt) fail(403, "Ta boutique est suspendue");
  if (inquiry.handedOverAt || inquiry.cancelledAt) fail(409, "Cette commande est fermée : rouvre-la d’abord");
  if (
    inquiry.deliveryLatitude == null ||
    inquiry.deliveryLongitude == null ||
    !inquiry.buyerPhone ||
    !inquiry.deliveryAddress
  ) {
    fail(400, "L’acheteur n’a pas demandé de livraison Zedeka");
  }
  if (!offeredBy(shop, await deliveryEnabled(env, db))) {
    fail(400, "Active la livraison Zedeka et ton point de retrait dans ta boutique");
  }
  if (inquiry.deliveries.some((d) => ACTIVE.includes(d.status))) fail(409, "Cette commande est déjà chez Zedeka");
  const codAmount = inquiry.unitPrice * inquiry.quantity;
  // The attempt number in the reference: two presses at once take the same
  // one, and the unique reference keeps only the first.
  const ref = `${inquiry.code}-${inquiry.deliveries.length + 1}`;
  let row: MarketDelivery;
  try {
    row = await db.marketDelivery.create({ data: { id: randomUUID(), inquiryId, ref, codAmount } });
  } catch (e) {
    if (isUniqueViolation(e) || /UNIQUE constraint failed/.test(String(e))) fail(409, "Envoi déjà en cours : patiente");
    throw e;
  }
  let sent: ZedekaDelivery;
  try {
    sent = await zedeka.create(env, {
      ref,
      pickup: {
        address: shop.pickupAddress!,
        latitude: shop.pickupLatitude!,
        longitude: shop.pickupLongitude!,
        name: shop.name.slice(0, 80),
        phone: shop.whatsapp,
      },
      dropoff: {
        address: inquiry.deliveryAddress,
        latitude: inquiry.deliveryLatitude,
        longitude: inquiry.deliveryLongitude,
        name: (inquiry.buyerName ?? "Client").slice(0, 80),
        phone: inquiry.buyerPhone,
      },
      codAmount,
      payer: "CUSTOMER",
      paymentMethod: "CASH",
      note: `Viewzo ${inquiry.code} · ${inquiry.quantity} × ${inquiry.name}${
        inquiry.variant ? ` (${inquiry.variant})` : ""
      }`.slice(0, 500),
    });
  } catch (err) {
    // Nothing was created at Zedeka: the reference can be used again.
    await db.marketDelivery.delete({ where: { id: row.id } });
    throw err;
  }
  return deliveryView(await applyDelivery(env, row.id, sent));
}

/** Cancelled by the shop while the parcel is not picked up. */
export async function cancelDelivery(env: Env, ownerId: string, inquiryId: string) {
  const db = prismaFor(env);
  const inquiry = await ownInquiry(db, ownerId, inquiryId);
  const current = inquiry.deliveries.find((d) => OPEN.includes(d.status));
  if (!current) fail(409, "Aucune livraison à annuler");
  if (current.status === "PICKED_UP") fail(409, "Le colis est déjà récupéré : appelle le support Zedeka");
  const view = await zedeka.cancel(env, current.ref, "Annulée par la boutique");
  return deliveryView(await applyDelivery(env, current.id, view));
}

/**
 * Saves what Zedeka says; credits the shop once when delivered. The status
 * moves only from the one read, so a webhook and the sync arriving together
 * tell the shop once, and a late message never reopens a finished delivery.
 */
export async function applyDelivery(env: Env, id: string, view: ZedekaDelivery) {
  const db = prismaFor(env);
  const status = STATUS[view.status] ?? "PENDING";
  const before = await db.marketDelivery.findUniqueOrThrow({
    where: { id },
    include: { inquiry: { select: { code: true, shop: { select: { ownerId: true } } } } },
  });
  const finished = FINISHED.includes(before.status);
  const date = (v: string | null) => (v ? new Date(v) : null);
  const moved = await db.marketDelivery.updateMany({
    where: { id, status: before.status },
    data: {
      ...(finished ? {} : { status }),
      zedekaCode: view.code ?? before.zedekaCode,
      fee: Number.isInteger(view.fee) ? view.fee : before.fee,
      cashToCollect: Number.isInteger(view.cashToCollect) ? view.cashToCollect : before.cashToCollect,
      courierName: view.courier?.firstName?.slice(0, 40) ?? before.courierName,
      reason: view.reason?.slice(0, 300) ?? before.reason,
      acceptBy: date(view.acceptBy) ?? before.acceptBy,
      pickedUpAt: date(view.pickedUpAt) ?? before.pickedUpAt,
      deliveredAt: date(view.deliveredAt) ?? before.deliveredAt,
      cancelledAt: date(view.cancelledAt) ?? before.cancelledAt,
    },
  });
  const saved = await db.marketDelivery.findUniqueOrThrow({ where: { id } });
  if (moved.count === 0 || finished || status === before.status) return saved;
  const ownerId = before.inquiry.shop.ownerId;
  const code = before.inquiry.code;
  if (status === "DELIVERED") {
    await credit(env, id, ownerId, code, before.codAmount);
  } else if (status === "RELEASED") {
    await notify(env, ownerId, {
      type: "MARKET_DELIVERY",
      title: `Commande ${code} : aucun livreur Zedeka libre`,
      body: "Renvoie-la à Zedeka ou livre-la toi-même.",
      link: "/boutique",
    });
  } else if (status === "CANCELLED") {
    await notify(env, ownerId, {
      type: "MARKET_DELIVERY",
      title: `Livraison ${code} annulée`,
      body: saved.reason ?? "La livraison Zedeka a été annulée.",
      link: "/boutique",
    });
  } else if (status === "ACCEPTED") {
    await notify(env, ownerId, {
      type: "MARKET_DELIVERY",
      title: `Commande ${code} : livreur en route`,
      body: `${saved.courierName ?? "Un livreur Zedeka"} vient récupérer le colis.`,
      link: "/boutique",
    });
  }
  return saved;
}

/** The items' price to the shop's wallet, once (creditedAt is the guard). */
async function credit(env: Env, id: string, ownerId: string, code: string, amount: number) {
  const now = new Date();
  const stamp = dbDate(now);
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE "MarketDelivery" SET "creditedAt" = ?, "updatedAt" = ? WHERE "id" = ? AND "creditedAt" IS NULL`).bind(
      stamp,
      stamp,
      id,
    ),
    ...(amount > 0
      ? [
          insertStatement(
            env,
            "Transaction",
            {
              id: randomUUID(),
              userId: ownerId,
              type: "EARNING",
              amount,
              currency: "XOF",
              status: "COMPLETED",
              availableAt: new Date(now.getTime() + DELIVERY_CREDIT_HOLD_MS),
              frozen: false,
              note: `Vente ${code} livrée par Zedeka`,
              createdAt: now,
              updatedAt: now,
            },
            "changes() = 1",
          ),
        ]
      : []),
  ]);
  if (amount > 0 && results[1].meta.changes === 1) {
    await notify(env, ownerId, {
      type: "MARKET_DELIVERY",
      title: `Commande ${code} livrée`,
      body: `${formatFcfa(amount)} sur ton solde, retirables dans 3 jours.`,
      link: "/portefeuille",
    });
  }
}

/** Re-reads the open deliveries (webhooks can be missed); run by the jobs. */
export async function syncOpenDeliveries(env: Env) {
  const db = prismaFor(env);
  if (!(await deliveryEnabled(env, db))) return 0;
  const open = await db.marketDelivery.findMany({
    where: { status: { in: OPEN }, createdAt: { gte: new Date(Date.now() - 48 * 3600 * 1000) } },
    select: { id: true, ref: true },
    take: 100,
  });
  let synced = 0;
  for (const d of open) {
    try {
      await applyDelivery(env, d.id, await zedeka.get(env, d.ref));
      synced++;
    } catch (err) {
      console.warn(`Livraison ${d.ref} : ${(err as Error).message}`);
    }
  }
  return synced;
}

/** Tracking page: the order code and the phone number given with it. */
export async function trackOrder(db: Db, code: string, phone: string) {
  const inquiry = await db.marketInquiry.findUnique({
    where: { code: code.trim().toUpperCase() },
    include: {
      shop: { select: { name: true, slug: true, whatsapp: true } },
      deliveries: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  let e164: string | null = null;
  try {
    e164 = parsePhone(phone, "TG").e164;
  } catch {
    e164 = null;
  }
  if (!inquiry || !inquiry.buyerPhone || inquiry.buyerPhone !== e164) fail(404, "Commande introuvable avec ce numéro");
  const d = inquiry.deliveries[0];
  return {
    code: inquiry.code,
    name: inquiry.name,
    variant: inquiry.variant,
    quantity: inquiry.quantity,
    total: inquiry.unitPrice * inquiry.quantity,
    address: inquiry.deliveryAddress,
    shop: inquiry.shop,
    createdAt: inquiry.createdAt,
    // Closed by the shop itself, without Zedeka.
    handedOverAt: inquiry.handedOverAt,
    cancelledAt: inquiry.cancelledAt,
    delivery: d ? deliveryView(d) : null,
  };
}

// --- The team --------------------------------------------------------------------

export async function staffDeliveries(db: Db, actor: StaffActor, filter: "open" | "due" | "all") {
  const scope = countryScope(actor);
  const inScope: Prisma.MarketDeliveryWhereInput = scope ? { inquiry: { shop: { country: { in: scope } } } } : {};
  const where: Prisma.MarketDeliveryWhereInput = {
    ...inScope,
    ...(filter === "open"
      ? { status: { in: [...OPEN, "RELEASED"] } }
      : filter === "due"
        ? { status: "DELIVERED", remittedAt: null }
        : {}),
  };
  const [rows, due] = await Promise.all([
    db.marketDelivery.findMany({
      where,
      include: {
        inquiry: { select: { code: true, name: true, quantity: true, shop: { select: { name: true, slug: true, country: true } } } },
      },
      orderBy: { updatedAt: "desc" },
      take: 200,
    }),
    db.marketDelivery.aggregate({
      where: { ...inScope, status: "DELIVERED", remittedAt: null },
      _sum: { cashToCollect: true },
      _count: true,
    }),
  ]);
  return {
    due: { count: due._count, amount: due._sum.cashToCollect ?? 0 },
    deliveries: rows.map((r) => ({
      ...deliveryView(r),
      ref: r.ref,
      remittedAt: r.remittedAt,
      remittedBy: r.remittedBy,
      order: { code: r.inquiry.code, name: r.inquiry.name, quantity: r.inquiry.quantity },
      shop: r.inquiry.shop,
    })),
  };
}

/** Zedeka paid Viewzo the cash of a delivery (or a mistake is undone). */
export async function markRemitted(env: Env, actor: StaffActor, id: string, paid: boolean) {
  const db = prismaFor(env);
  const row = await db.marketDelivery.findUnique({
    where: { id },
    include: { inquiry: { select: { shop: { select: { country: true } } } } },
  });
  if (!row || row.status !== "DELIVERED") fail(404, "Livraison livrée introuvable");
  assertCountry(actor, row.inquiry.shop.country);
  const now = new Date();
  const remittedAt = paid ? now : null;
  await env.DB.batch([
    env.DB.prepare(`UPDATE "MarketDelivery" SET "remittedAt" = ?, "remittedBy" = ?, "updatedAt" = ? WHERE "id" = ?`).bind(
      remittedAt && dbDate(remittedAt),
      paid ? actor.userId : null,
      dbDate(now),
      id,
    ),
    auditStatement(
      env,
      {
        actor,
        action: paid ? "market.delivery.remitted" : "market.delivery.unremitted",
        entity: "MarketDelivery",
        entityId: id,
        before: { remittedAt: row.remittedAt },
        after: { remittedAt },
      },
      {},
      now,
    ),
  ]);
  return { id, remittedAt };
}

// --- Zedeka's webhook ---------------------------------------------------------------

/**
 * POST /webhooks/zedeka. No login: the signature is checked, then the
 * delivery is always re-read from Zedeka, so a forged or replayed body
 * changes nothing.
 */
export const zedekaWebhook = new Hono<{ Bindings: Env }>();

zedekaWebhook.post("/", async (c) => {
  const raw = await c.req.text();
  if (!verifyZedeka(c.env, raw, c.req.header("x-zedeka-timestamp"), c.req.header("x-zedeka-signature"))) {
    fail(403, "Signature invalide");
  }
  let body: unknown = null;
  try {
    body = JSON.parse(raw);
  } catch {
    body = null;
  }
  const ref = (body as { delivery?: { ref?: unknown } } | null)?.delivery?.ref;
  if (typeof ref === "string" && ref.length <= 64) {
    const row = await prismaFor(c.env).marketDelivery.findUnique({ where: { ref }, select: { id: true } });
    if (row) await applyDelivery(c.env, row.id, await zedeka.get(c.env, ref));
  }
  return c.json({ received: true });
});
