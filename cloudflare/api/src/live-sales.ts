import { randomUUID } from "node:crypto";
import { fillContacts } from "./accounts";
import { prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { LiveLeadStatus, Prisma as Flux } from "./generated/flux/client";
import type { LiveSaleStatus } from "./generated/prisma/client";
import { feedDb, type FeedDb } from "./shards";
import { contactLine, whatsappLink } from "./live-billing";
import { cartTotal, guessQuantity, matchProduct, newLeadCode, toItems, type CartItem } from "./live-cart";
import {
  isInterested,
  maskPhones,
  type CatalogEntry,
  type CustomerContext,
  type IntentResult,
  type LiveCommentIn,
} from "./live-intent";
import { imageIds, imageUrl } from "./market-rules";
import { countryScope, type StaffActor } from "./staff";
import { isUniqueViolation, jsonList } from "./users";

// Sellers' products, offers, and the customers found in the comments
// (backend/src/live/live.service.ts). Lists stored as JSON text on D1
// (countries, productIds) are turned back into arrays in every view.

export const PRODUCT_SELECT = { id: true, name: true, price: true, stock: true, active: true } as const;

export const LIVE_SELECT = {
  id: true,
  title: true,
  mode: true,
  whatsapp: true,
  startsAt: true,
  endsAt: true,
  slots: true,
  countries: true,
  demo: true,
  productIds: true,
  budget: true,
  fundedAt: true,
  spent: true,
  refunded: true,
  serviceFee: true,
  status: true,
  statusReason: true,
  completedAt: true,
  createdAt: true,
} as const;

export const SESSION_SELECT = {
  id: true,
  liveId: true,
  creatorId: true,
  tiktokUsername: true,
  followers: true,
  status: true,
  scheduledAt: true,
  invitedAt: true,
  acceptedAt: true,
  startedAt: true,
  endedAt: true,
  viewers: true,
  peakViewers: true,
  sourceState: true,
  sourceMessage: true,
  flag: true,
  payout: true,
  earned: true,
  cost: true,
  payoutReason: true,
  creator: { select: { firstName: true } },
} as const;

const STAFF_SESSION_SELECT = {
  ...SESSION_SELECT,
  creator: { select: { id: true, firstName: true, country: true } },
} as const;

export const LEAD_SELECT = {
  id: true,
  sessionId: true,
  code: true,
  tiktokUser: true,
  nickname: true,
  intent: true,
  items: true,
  total: true,
  reply: true,
  status: true,
  phoneSeen: true,
  firstAt: true,
  lastAt: true,
} as const;

// Statuses a seller may set by hand from the live screen.
export const SELLER_LEAD_STATUSES: LiveLeadStatus[] = ["NEW", "CONTACTED", "PAID", "DELIVERED", "CANCELLED"];

export const asItems = (json: unknown): CartItem[] => (Array.isArray(json) ? (json as CartItem[]) : []);

/** A live with its JSON lists as arrays, as the backend returns it. */
export function liveView<T extends { countries: string; productIds: string }>(live: T) {
  return { ...live, countries: jsonList(live.countries), productIds: jsonList(live.productIds) } as Omit<
    T,
    "countries" | "productIds"
  > & { countries: string[]; productIds: string[] };
}

export interface SessionRef {
  id: string;
  liveId: string;
}

/** Selling in a live uses the advertiser profile. */
export async function assertSeller(db: Db, userId: string) {
  const profile = await db.userProfile.findUnique({
    where: { userId_type: { userId, type: "ADVERTISER" } },
    select: { id: true },
  });
  if (!profile) fail(403, "Active d'abord le profil Annonceur");
}

// --- Products ----------------------------------------------------------------

export function listProducts(db: Db, sellerId: string) {
  return db.liveProduct.findMany({ where: { sellerId }, select: PRODUCT_SELECT, orderBy: { createdAt: "asc" } });
}

export async function createProduct(
  db: Db,
  sellerId: string,
  dto: { name: string; price: number; stock?: number | null; active?: boolean },
) {
  await assertSeller(db, sellerId);
  return db.liveProduct.create({
    data: { sellerId, name: dto.name.trim(), price: dto.price, stock: dto.stock ?? null, active: dto.active ?? true },
    select: PRODUCT_SELECT,
  });
}

export async function updateProduct(
  db: Db,
  sellerId: string,
  id: string,
  dto: { name?: string; price?: number; stock?: number | null; active?: boolean },
) {
  await ownProduct(db, sellerId, id);
  return db.liveProduct.update({
    where: { id },
    data: { name: dto.name?.trim(), price: dto.price, stock: dto.stock, active: dto.active },
    select: PRODUCT_SELECT,
  });
}

export async function deleteProduct(db: Db, sellerId: string, id: string) {
  await ownProduct(db, sellerId, id);
  await db.liveProduct.delete({ where: { id } });
}

async function ownProduct(db: Db, sellerId: string, id: string) {
  const product = await db.liveProduct.findFirst({ where: { id, sellerId }, select: { id: true } });
  if (!product) fail(404, "Produit introuvable");
}

// --- Offers (advertiser) -----------------------------------------------------

export async function ownLive(db: Db, sellerId: string, id: string) {
  const live = await db.liveSale.findFirst({ where: { id, sellerId }, select: { ...LIVE_SELECT, sellerId: true } });
  if (!live) fail(404, "Live introuvable");
  return live;
}

export async function checkProducts(db: Db, sellerId: string, ids: string[] = []) {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const found = await db.liveProduct.count({ where: { id: { in: unique }, sellerId } });
  if (found !== unique.length) fail(400, "Produit introuvable dans ton catalogue");
  return unique;
}

export async function listLives(db: Db, sellerId: string) {
  const lives = await db.liveSale.findMany({
    where: { sellerId },
    select: {
      ...LIVE_SELECT,
      sessions: { select: { id: true, status: true, tiktokUsername: true, scheduledAt: true, startedAt: true }, orderBy: { createdAt: "asc" } },
      _count: { select: { leads: true } },
    },
    orderBy: { startsAt: "desc" },
    take: 100,
  });
  return lives.map(liveView);
}

/** Everything the offer screen shows, read again every few seconds. */
export async function dashboard(env: Env, sellerId: string, id: string) {
  const db = prismaFor(env);
  const live = await ownLive(db, sellerId, id);
  const board = await liveBoard(env, live.id, live.whatsapp);
  return { live: liveView(live), ...board };
}

/**
 * Sessions, buyers, comments and stock of an offer, or of one session when a
 * creator looks at their own live.
 */
export async function liveBoard(env: Env, liveId: string, whatsapp: string | null, sessionId?: string) {
  const db = prismaFor(env);
  // Comments and buyers are in the feed base (src/shards.ts).
  const feed = feedDb(env);
  const where = sessionId ? { sessionId } : { liveId };
  const [sessions, leads, comments, commentCount, products] = await Promise.all([
    db.liveSession.findMany({
      where: sessionId ? { id: sessionId } : { liveId },
      select: SESSION_SELECT,
      orderBy: { createdAt: "asc" },
    }),
    feed.liveLead.findMany({
      where,
      // Their last words, quoted beside the cart.
      select: { ...LEAD_SELECT, comments: { select: { text: true }, orderBy: { at: "desc" }, take: 1 } },
      orderBy: { lastAt: "desc" },
    }),
    feed.liveComment.findMany({
      where,
      // Not "by": the seller never learns how a comment was read.
      select: { id: true, sessionId: true, tiktokUser: true, nickname: true, text: true, intent: true, at: true },
      orderBy: { at: "desc" },
      take: 40,
    }),
    feed.liveComment.count({ where }),
    catalog(db, feed, liveId),
  ]);
  const open = leads.filter((l) => l.status !== "CANCELLED");
  const buyers = open.filter((l) => asItems(l.items).length > 0);
  return {
    sessions,
    stats: {
      comments: commentCount,
      interested: open.length,
      buyers: buyers.length,
      cancelled: leads.length - open.length,
      paid: leads.filter((l) => l.status === "PAID" || l.status === "DELIVERED").length,
      // "Ventes prévues": what the open carts are worth.
      forecast: buyers.reduce((sum, l) => sum + (l.total ?? 0), 0),
    },
    // The answer read out in the live sends the buyer to the shop's WhatsApp
    // with their code; Viewzo never contacts them itself.
    leads: leads.map(({ comments: said, ...l }) => ({
      ...l,
      comment: said[0]?.text ?? null,
      reply: whatsapp ? [l.reply, contactLine(whatsapp, l.code)].filter(Boolean).join(" ") : l.reply,
      whatsappLink: whatsapp ? whatsappLink(whatsapp, l.code) : null,
    })),
    comments,
    products: products.map((p) => ({
      id: p.id,
      name: p.name,
      price: p.price,
      stock: p.stock,
      left: p.left,
      imageUrl: imageUrl(env, imageIds(p.images)[0]),
    })),
  };
}

/** The products of a live, with what is left once the carts are counted. */
export async function catalog(db: Db, feed: FeedDb, liveId: string) {
  const live = await db.liveSale.findUniqueOrThrow({ where: { id: liveId }, select: { sellerId: true, productIds: true } });
  const productIds = jsonList(live.productIds);
  const [products, leads] = await Promise.all([
    db.liveProduct.findMany({
      where: { sellerId: live.sellerId, active: true, ...(productIds.length ? { id: { in: productIds } } : {}) },
      select: { ...PRODUCT_SELECT, images: true },
      orderBy: { createdAt: "asc" },
    }),
    feed.liveLead.findMany({ where: { liveId, status: { not: "CANCELLED" } }, select: { items: true } }),
  ]);
  const reserved = new Map<string, number>();
  for (const l of leads) {
    for (const i of asItems(l.items)) {
      if (i.productId) reserved.set(i.productId, (reserved.get(i.productId) ?? 0) + i.quantity);
    }
  }
  return products.map((p) => ({
    ...p,
    left: p.stock == null ? null : Math.max(0, p.stock - (reserved.get(p.id) ?? 0)),
  }));
}

export async function catalogForAi(db: Db, feed: FeedDb, liveId: string): Promise<CatalogEntry[]> {
  return (await catalog(db, feed, liveId)).map((p) => ({
    id: p.id,
    nom: p.name,
    prix: p.price,
    ...(p.left != null ? { stock_restant: p.left } : {}),
  }));
}

export async function customersForAi(feed: FeedDb, sessionId: string, users: string[]): Promise<CustomerContext[]> {
  const leads = await feed.liveLead.findMany({
    where: { sessionId, tiktokUser: { in: users } },
    select: {
      tiktokUser: true,
      items: true,
      status: true,
      comments: { select: { text: true }, orderBy: { at: "desc" }, take: 5 },
    },
  });
  return users.map((user) => {
    const lead = leads.find((l) => l.tiktokUser === user);
    return {
      auteur: user,
      panier: asItems(lead?.items ?? []).map((i) => ({
        product_id: i.productId,
        produit: i.name,
        quantite: i.quantity,
        variante: i.variant,
      })),
      commande_annulee: lead?.status === "CANCELLED",
      derniers_commentaires: (lead?.comments ?? []).map((c) => c.text).reverse(),
    };
  });
}

/** Creates a lead with a fresh code, trying again on the rare collision. */
export async function createLead(
  db: FeedDb,
  session: SessionRef,
  data: Omit<Flux.LiveLeadUncheckedCreateInput, "liveId" | "sessionId" | "code">,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      const lead = await db.liveLead.create({
        data: { ...data, id: randomUUID(), liveId: session.liveId, sessionId: session.id, code: newLeadCode() },
        select: { id: true },
      });
      return lead.id;
    } catch (e) {
      if (!(isUniqueViolation(e) || /UNIQUE constraint failed/.test(String(e))) || attempt >= 5) throw e;
      const taken = await db.liveLead.findUnique({
        where: { sessionId_tiktokUser: { sessionId: session.id, tiktokUser: String(data.tiktokUser) } },
        select: { id: true },
      });
      if (taken) return taken.id;
    }
  }
}

/** Manual mode: the seller adds a customer the AI missed. */
export async function addManualLead(
  db: Db,
  feed: FeedDb,
  sellerId: string,
  liveId: string,
  dto: { sessionId?: string; tiktokUser: string; items?: { productId: string; quantity: number; variant?: string }[] },
) {
  await ownLive(db, sellerId, liveId);
  const running = await db.liveSession.findMany({
    where: { liveId, status: "RUNNING", ...(dto.sessionId ? { id: dto.sessionId } : {}) },
    select: { id: true, liveId: true },
  });
  if (running.length === 0) fail(409, "Aucun live de cette offre n’est en cours");
  if (running.length > 1) fail(400, "Choisis le live du client");
  const session = running[0];
  const user = dto.tiktokUser.replace(/^@/, "").trim();
  const exists = await feed.liveLead.findUnique({
    where: { sessionId_tiktokUser: { sessionId: session.id, tiktokUser: user } },
    select: { id: true },
  });
  if (exists) fail(409, "Ce client a déjà une carte");
  const products = await catalog(db, feed, liveId);
  const items: CartItem[] = [];
  for (const line of dto.items ?? []) {
    const p = products.find((x) => x.id === line.productId);
    if (!p) fail(400, "Produit introuvable dans ce live");
    items.push({
      productId: p.id,
      name: p.name,
      variant: line.variant?.trim() || null,
      quantity: line.quantity,
      unitPrice: p.price,
    });
  }
  const id = await createLead(feed, session, {
    tiktokUser: user,
    nickname: user,
    intent: "achat",
    items: items as unknown as Flux.InputJsonValue,
    total: cartTotal(items),
  });
  return feed.liveLead.findUniqueOrThrow({ where: { id }, select: LEAD_SELECT });
}

export async function setLeadStatus(
  db: Db,
  feed: FeedDb,
  sellerId: string,
  liveId: string,
  leadId: string,
  status: LiveLeadStatus,
) {
  await ownLive(db, sellerId, liveId);
  if (!SELLER_LEAD_STATUSES.includes(status)) fail(400, "Statut inconnu");
  const lead = await feed.liveLead.findFirst({ where: { id: leadId, liveId }, select: { id: true } });
  if (!lead) fail(404, "Client introuvable");
  return feed.liveLead.update({ where: { id: leadId }, data: { status }, select: LEAD_SELECT });
}

// --- While a session runs (the live reader, src/live.ts) ----------------------

const isUnique = (e: unknown) => isUniqueViolation(e) || /UNIQUE constraint failed/.test(String(e));

/**
 * Saves a comment with its phone numbers masked. Returns the masked comment,
 * or null when TikTok sent the same message twice.
 */
export async function recordComment(db: FeedDb, session: SessionRef, c: LiveCommentIn) {
  const { text, found } = maskPhones(c.text.slice(0, 500));
  try {
    await db.liveComment.create({
      data: {
        id: randomUUID(),
        liveId: session.liveId,
        sessionId: session.id,
        externalId: c.id.slice(0, 100),
        tiktokUser: c.user.slice(0, 100),
        nickname: c.nickname.slice(0, 100),
        text,
        at: new Date(c.at),
      },
    });
  } catch (e) {
    if (isUnique(e)) return null;
    throw e;
  }
  return { comment: { ...c, text }, phoneSeen: found };
}

/**
 * One lead per customer and session; each new buying comment updates it. The
 * live reader runs the batches of a session one after another, so two
 * comments of the same session never write the same lead at once.
 */
export async function recordIntent(
  db: Db,
  feed: FeedDb,
  session: SessionRef,
  c: LiveCommentIn,
  result: IntentResult,
  phoneSeen = false,
) {
  const sessionId = session.id;
  const externalId = c.id.slice(0, 100);
  const comment = await feed.liveComment.update({
    where: { sessionId_externalId: { sessionId, externalId } },
    data: { intent: result.intent, by: result.by },
    select: { id: true },
  });
  const existing = await feed.liveLead.findUnique({
    where: { sessionId_tiktokUser: { sessionId, tiktokUser: c.user.slice(0, 100) } },
    select: { id: true, intent: true, items: true, status: true },
  });
  if (!existing && !isInterested(result.intent)) return null;

  const products = (await catalog(db, feed, session.liveId)).filter((p) => p.left == null || p.left > 0);
  let items = asItems(existing?.items ?? []);
  if (result.cart) {
    items = toItems(result.cart, products);
  } else if (result.intent === "achat") {
    // Keyword mode: no cart from the AI, so look for the product in the text.
    const product = matchProduct(products, c.text);
    if (product) {
      const quantity = guessQuantity(c.text, product.name);
      const item = items.find((i) => i.productId === product.id);
      if (item) item.quantity = quantity ?? item.quantity;
      else
        items.push({
          productId: product.id,
          name: product.name,
          variant: null,
          quantity: quantity ?? 1,
          unitPrice: product.price,
        });
    }
  }

  // A purchase outranks a question; never downgrade a lead that wants to buy.
  const strong = (i: string) => i === "achat" || i === "annulation";
  const intent = !existing || strong(result.intent) || !strong(existing.intent) ? result.intent : existing.intent;
  let status: LiveLeadStatus = existing?.status ?? "NEW";
  if (result.intent === "annulation" && status !== "PAID") status = "CANCELLED";
  else if (result.intent === "achat" && status === "CANCELLED") status = "NEW";
  const data = {
    intent,
    items: items as unknown as Flux.InputJsonValue,
    total: cartTotal(items),
    reply: result.reply?.trim().slice(0, 300) || null,
    status,
    lastAt: new Date(c.at),
    ...(phoneSeen ? { phoneSeen: true } : {}),
  };

  let leadId: string;
  if (existing) {
    leadId = existing.id;
    await feed.liveLead.update({ where: { id: leadId }, data });
  } else {
    leadId = await createLead(feed, session, {
      ...data,
      tiktokUser: c.user.slice(0, 100),
      nickname: c.nickname.slice(0, 100),
      firstAt: new Date(c.at),
    });
  }
  await feed.liveComment.update({ where: { id: comment.id }, data: { leadId } });
  return leadId;
}

/** Connection state; written only while the session runs. */
export function setSource(db: Db, sessionId: string, state: string, message: string) {
  return db.liveSession.updateMany({
    where: { id: sessionId, status: "RUNNING" },
    data: {
      sourceState: state,
      sourceMessage: message.slice(0, 300),
      ...(state === "connected" ? { lastSeenAt: new Date() } : {}),
    },
  });
}

/** Current viewers, the peak so far, and a flag when the jump looks bought. */
export function setViewers(db: Db, sessionId: string, viewers: number, peak: number, flag?: string) {
  return db.liveSession.updateMany({
    where: { id: sessionId, status: "RUNNING" },
    data: { viewers, peakViewers: peak, lastSeenAt: new Date(), ...(flag ? { flag } : {}) },
  });
}

/** Ends a running session; false when it was not running any more. */
export async function markEnded(db: Db, sessionId: string) {
  const ended = await db.liveSession.updateMany({
    where: { id: sessionId, status: "RUNNING" },
    data: { status: "ENDED", endedAt: new Date(), sourceState: "stopped", sourceMessage: "Live terminé." },
  });
  return ended.count === 1;
}

// --- Back-office -------------------------------------------------------------

export async function staffList(env: Env, actor: StaffActor, status?: LiveSaleStatus) {
  const scope = countryScope(actor);
  const lives = await prismaFor(env).liveSale.findMany({
    where: {
      ...(status ? { status } : {}),
      ...(scope ? { seller: { country: { in: scope } } } : {}),
    },
    select: {
      ...LIVE_SELECT,
      seller: {
        select: { id: true, firstName: true, phone: true, email: true, country: true, shop: { select: { name: true } } },
      },
      sessions: { select: STAFF_SESSION_SELECT, orderBy: { createdAt: "asc" } },
      _count: { select: { leads: true, comments: true } },
    },
    orderBy: { startsAt: "desc" },
    take: 200,
  });
  await fillContacts(env, lives.map((l) => l.seller));
  return lives.map(liveView);
}
