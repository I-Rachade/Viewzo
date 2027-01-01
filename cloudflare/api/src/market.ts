import { createHmac, randomUUID } from "node:crypto";
import { publicCache } from "./public-cache";
import { Hono } from "hono";
import { fillContacts } from "./accounts";
import { auditStatement } from "./audit";
import { requireAuth, type AuthVars } from "./auth";
import { dbDate, insertStatement, prismaFor, type Db } from "./db";
import { notify } from "./notifications";
import type { Env } from "./env";
import { fail } from "./errors";
import { sniffFile } from "./file-types";
import type { LiveSaleStatus, Prisma, ProductCondition } from "./generated/prisma/client";
import {
  cleanVariants,
  imageIds as ids,
  imageUrl,
  isReservedSlug,
  newOrderCode,
  normalizeTiktok,
  orderMessage,
  slugify,
  whatsappOrderLink,
  type Variant,
} from "./market-rules";
import { isModuleEnabled, requireModule } from "./modules";
import { clientIp, limit } from "./ratelimit";
import { assertCountry, assertNotSelf, countryScope, FINANCE, MODERATION, requireStaff, type StaffActor, type StaffVars } from "./staff";
import { assertCountriesAllowed, isUniqueViolation, parsePhone } from "./users";
import {
  arrayMaxSize,
  body,
  check,
  each,
  isArray,
  isBoolean,
  isEnum,
  isInt,
  isString,
  isUuid,
  matches,
  max,
  maxLength,
  min,
  minLength,
  uuidParam,
  type Rule,
  type Spec,
} from "./validate";
import {
  assertPickup,
  buyerDelivery,
  cancelDelivery,
  deliveryEnabled,
  deliveryView,
  markRemitted,
  offeredBy,
  sendDelivery,
  staffDeliveries,
  trackOrder,
  type OrderDelivery,
} from "./zedeka";

// "Viewzo Marché" (backend/src/market/market.service.ts and its
// controllers): public shops and products, orders sent to the shop's
// WhatsApp with a code, shop pictures on R2, and the team's moderation.
// Its lives programme is in market-lives.ts.

// Pictures: JPEG, PNG or WebP up to 8 MB, 300 per seller.
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES = 300;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const PAGE_SIZE = 24;
// "Commander" presses per visitor address and hour, to slow down fake orders.
const ORDERS_PER_HOUR = 20;
const REPORTS_PER_HOUR = 10;
// "Acheter" pressed just after a live still counts for that live.
const ORDER_AFTER_LIVE_MS = 6 * 3600 * 1000;
// A planned live that has not started yet stays shown this long.
export const LATE_START_MS = 60 * 60 * 1000;
// Shop and product pages announce a live up to a week ahead.
const BADGE_AHEAD_MS = 7 * 24 * 3600 * 1000;
const CONDITIONS: ProductCondition[] = ["NEW", "LIKE_NEW", "GOOD", "FAIR"];
const SORTS = ["recent", "price_asc", "price_desc", "popular"] as const;

// Lives the Marché may show: approved, public, not demos, not hidden by the
// team, from a shop that is not suspended.
export const PUBLIC_LIVE: Prisma.LiveSaleWhereInput = {
  status: "ACTIVE" as LiveSaleStatus,
  public: true,
  hiddenAt: null,
  demo: false,
  seller: { shop: { is: { suspendedAt: null } } },
};

export const tiktokLiveUrl = (username: string) => `https://www.tiktok.com/@${encodeURIComponent(username)}/live`;

// A product the Marché shows: published, on sale, not hidden by the team, in
// a shop that is not suspended.
export const VISIBLE: Prisma.LiveProductWhereInput = {
  published: true,
  active: true,
  hiddenAt: null,
  seller: { shop: { is: { suspendedAt: null } } },
};

export const SHOP_CARD = {
  id: true,
  slug: true,
  name: true,
  tagline: true,
  logoId: true,
  coverId: true,
  country: true,
  city: true,
  tiktok: true,
  createdAt: true,
  owner: { select: { profiles: { select: { level: true } } } },
} as const;

// What decides whether buyers can ask for a delivery by Zedeka.
const DELIVERY_FIELDS = {
  country: true,
  zedeka: true,
  pickupAddress: true,
  pickupLatitude: true,
  pickupLongitude: true,
} as const;

// What the shop tells buyers about itself, on its page and its products.
const TERMS_FIELDS = { hours: true, deliveryInfo: true, deliveryDelay: true, exchangePolicy: true } as const;
const terms = (s: Prisma.ShopGetPayload<{ select: typeof TERMS_FIELDS }>) => ({
  hours: s.hours,
  deliveryInfo: s.deliveryInfo,
  deliveryDelay: s.deliveryDelay,
  exchangePolicy: s.exchangePolicy,
});

export const PRODUCT_FIELDS = {
  id: true,
  name: true,
  price: true,
  stock: true,
  active: true,
  description: true,
  categoryId: true,
  condition: true,
  images: true,
  variants: true,
  published: true,
  hiddenAt: true,
  hiddenReason: true,
  views: true,
  orders: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type ProductRow = Prisma.LiveProductGetPayload<{ select: typeof PRODUCT_FIELDS }>;
export type ShopCardRow = Prisma.ShopGetPayload<{ select: typeof SHOP_CARD }>;

const variantsOf = (value: Prisma.JsonValue): Variant[] => (Array.isArray(value) ? (value as unknown as Variant[]) : []);
const isUnique = (e: unknown) => isUniqueViolation(e) || /UNIQUE constraint failed/.test(String(e));

// --- Pictures ------------------------------------------------------------------


async function assertOwnImages(db: Db, ownerId: string, list: (string | null | undefined)[]) {
  const wanted = [...new Set(list.filter((v): v is string => !!v))];
  if (!wanted.length) return;
  const found = await db.shopImage.count({ where: { id: { in: wanted }, ownerId } });
  if (found !== wanted.length) fail(400, "Photo introuvable : renvoie-la");
}

// --- The seller's shop ---------------------------------------------------------

export async function assertMarketSeller(db: Db, userId: string) {
  const profile = await db.userProfile.findUnique({
    where: { userId_type: { userId, type: "ADVERTISER" } },
    select: { id: true },
  });
  if (!profile) fail(403, "Active d'abord le profil Annonceur");
}

async function ownShopView(env: Env, db: Db, shop: Prisma.ShopGetPayload<object>) {
  return {
    ...shop,
    // The module is on and Zedeka's key is set: the shop can offer it.
    zedekaAvailable: await deliveryEnabled(env, db),
    logoUrl: imageUrl(env, shop.logoId),
    coverUrl: imageUrl(env, shop.coverId),
  };
}

async function myShop(env: Env, ownerId: string) {
  const db = prismaFor(env);
  const shop = await db.shop.findUnique({ where: { ownerId } });
  if (!shop) return { shop: null, stats: null };
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  const [products, published, orders, views] = await Promise.all([
    db.liveProduct.count({ where: { sellerId: ownerId } }),
    db.liveProduct.count({ where: { sellerId: ownerId, ...VISIBLE } }),
    db.marketInquiry.count({ where: { shopId: shop.id, createdAt: { gte: since } } }),
    db.liveProduct.aggregate({ where: { sellerId: ownerId }, _sum: { views: true } }),
  ]);
  return {
    shop: await ownShopView(env, db, shop),
    stats: { products, published, orders30d: orders, views: views._sum.views ?? 0 },
  };
}

interface ShopInput {
  name: string;
  slug?: string;
  tagline?: string | null;
  description?: string | null;
  logoId?: string | null;
  coverId?: string | null;
  country: string;
  city?: string | null;
  address?: string | null;
  whatsapp: string;
  tiktok?: string | null;
  zedeka?: boolean;
  pickupAddress?: string | null;
  pickupLatitude?: number | null;
  pickupLongitude?: number | null;
  hours?: string | null;
  deliveryInfo?: string | null;
  deliveryDelay?: string | null;
  exchangePolicy?: string | null;
}

async function saveShop(env: Env, ownerId: string, dto: ShopInput) {
  const db = prismaFor(env);
  await assertMarketSeller(db, ownerId);
  const country = dto.country.toUpperCase();
  await assertCountriesAllowed(db, country);
  let whatsapp: string;
  try {
    whatsapp = parsePhone(dto.whatsapp, country).e164;
  } catch {
    fail(400, "Numéro de téléphone invalide");
  }
  await assertOwnImages(db, ownerId, [dto.logoId, dto.coverId]);
  const existing = await db.shop.findUnique({ where: { ownerId } });
  const slug = dto.slug ?? existing?.slug ?? slugify(dto.name);
  if (isReservedSlug(slug)) fail(400, "Ce lien est réservé : choisis-en un autre");
  const taken = await db.shop.findUnique({ where: { slug }, select: { ownerId: true } });
  const slugTaken = () => fail(409, "Ce lien est déjà pris : choisis-en un autre", { code: "SLUG_TAKEN" });
  if (taken && taken.ownerId !== ownerId) slugTaken();
  // The app does not send these yet: missing means unchanged.
  const kept = (field: keyof typeof TERMS_FIELDS) =>
    dto[field] === undefined ? (existing?.[field] ?? null) : dto[field]?.trim() || null;
  const data = {
    name: dto.name.trim(),
    slug,
    tagline: dto.tagline?.trim() || null,
    description: dto.description?.trim() || null,
    logoId: dto.logoId ?? null,
    coverId: dto.coverId ?? null,
    country,
    city: dto.city?.trim() || null,
    address: dto.address?.trim() || null,
    whatsapp,
    tiktok: normalizeTiktok(dto.tiktok),
    zedeka: dto.zedeka ?? existing?.zedeka ?? false,
    pickupAddress: dto.pickupAddress === undefined ? (existing?.pickupAddress ?? null) : dto.pickupAddress?.trim() || null,
    pickupLatitude: dto.pickupLatitude === undefined ? (existing?.pickupLatitude ?? null) : dto.pickupLatitude,
    pickupLongitude: dto.pickupLongitude === undefined ? (existing?.pickupLongitude ?? null) : dto.pickupLongitude,
    hours: kept("hours"),
    deliveryInfo: kept("deliveryInfo"),
    deliveryDelay: kept("deliveryDelay"),
    exchangePolicy: kept("exchangePolicy"),
  };
  assertPickup(data);
  try {
    const shop = await db.shop.upsert({
      where: { ownerId },
      create: { id: randomUUID(), ownerId, ...data },
      update: data,
    });
    return ownShopView(env, db, shop);
  } catch (e) {
    // Another shop took the link meanwhile.
    if (isUnique(e)) slugTaken();
    throw e;
  }
}

// --- The seller's products -----------------------------------------------------

interface ProductInput {
  name?: string;
  price?: number;
  stock?: number | null;
  description?: string | null;
  categoryId?: string | null;
  condition?: ProductCondition | null;
  images?: string[];
  variants?: Variant[];
  published?: boolean;
  active?: boolean;
}

function productView(env: Env, p: ProductRow) {
  return {
    ...p,
    images: ids(p.images).map((id) => ({ id, url: imageUrl(env, id) })),
    variants: variantsOf(p.variants),
  };
}

async function productData(db: Db, sellerId: string, dto: ProductInput) {
  if (dto.categoryId) {
    const category = await db.marketCategory.findFirst({ where: { id: dto.categoryId, active: true }, select: { id: true } });
    if (!category) fail(400, "Catégorie inconnue");
  }
  if (dto.images) await assertOwnImages(db, sellerId, dto.images);
  return {
    description: dto.description === undefined ? undefined : dto.description?.trim() || null,
    categoryId: dto.categoryId,
    condition: dto.condition,
    images: dto.images ? [...new Set(dto.images)] : undefined,
    variants: dto.variants ? (cleanVariants(dto.variants) as unknown as Prisma.InputJsonValue) : undefined,
    published: dto.published,
  };
}

// Publishing needs a shop, a photo and a category, so the Marché stays tidy.
async function assertPublishable(db: Db, sellerId: string, p: { published: boolean; images: Prisma.JsonValue; categoryId: string | null }) {
  if (!p.published) return;
  const shop = await db.shop.findUnique({ where: { ownerId: sellerId }, select: { id: true } });
  if (!shop) fail(400, "Crée d’abord ta boutique pour publier sur le Marché");
  if (!ids(p.images).length) fail(400, "Ajoute au moins une photo pour publier");
  if (!p.categoryId) fail(400, "Choisis une catégorie pour publier");
}

async function createProduct(env: Env, sellerId: string, dto: ProductInput & { name: string; price: number }) {
  const db = prismaFor(env);
  await assertMarketSeller(db, sellerId);
  const data = await productData(db, sellerId, dto);
  // Checked before saving, so a refused product is not kept half-made.
  await assertPublishable(db, sellerId, {
    published: dto.published ?? false,
    images: data.images ?? [],
    categoryId: data.categoryId ?? null,
  });
  const created = await db.liveProduct.create({
    data: {
      id: randomUUID(),
      sellerId,
      name: dto.name.trim(),
      price: dto.price,
      stock: dto.stock ?? null,
      active: dto.active ?? true,
      ...data,
    },
    select: PRODUCT_FIELDS,
  });
  return productView(env, created);
}

async function updateProduct(env: Env, sellerId: string, id: string, dto: ProductInput) {
  const db = prismaFor(env);
  const before = await db.liveProduct.findFirst({ where: { id, sellerId }, select: PRODUCT_FIELDS });
  if (!before) fail(404, "Produit introuvable");
  const data = await productData(db, sellerId, dto);
  // undefined = unchanged.
  await assertPublishable(db, sellerId, {
    published: data.published ?? before.published,
    images: data.images ?? before.images,
    categoryId: data.categoryId === undefined ? before.categoryId : data.categoryId,
  });
  const updated = await db.liveProduct.update({
    where: { id },
    data: { name: dto.name?.trim(), price: dto.price, stock: dto.stock, active: dto.active, ...data },
    select: PRODUCT_FIELDS,
  });
  return productView(env, updated);
}

const ORDER_FIELDS = {
  id: true,
  code: true,
  productId: true,
  name: true,
  variant: true,
  quantity: true,
  unitPrice: true,
  createdAt: true,
  buyerName: true,
  buyerPhone: true,
  deliveryAddress: true,
  deliveryLatitude: true,
  deliveryLongitude: true,
  handedOverAt: true,
  cancelledAt: true,
  sessionId: true,
  product: { select: { images: true } },
  deliveries: { orderBy: { createdAt: "desc" }, take: 1 },
} as const;
type OrderRow = Prisma.MarketInquiryGetPayload<{ select: typeof ORDER_FIELDS }>;

export type OrderState = "TO_CONFIRM" | "DELIVERING" | "WHATSAPP" | "DELIVERED" | "CANCELLED";

/**
 * Where an order stands for the shop. A delivery by Zedeka says it by itself;
 * the shop marks the orders it settles on WhatsApp.
 */
function orderState(o: Pick<OrderRow, "handedOverAt" | "cancelledAt" | "deliveryAddress" | "deliveries">): OrderState {
  const delivery = o.deliveries[0]?.status;
  if (delivery === "DELIVERED" || o.handedOverAt) return "DELIVERED";
  if (delivery === "PENDING" || delivery === "ACCEPTED" || delivery === "PICKED_UP") return "DELIVERING";
  if (o.cancelledAt) return "CANCELLED";
  return o.deliveryAddress ? "TO_CONFIRM" : "WHATSAPP";
}

function orderView(env: Env, { deliveries, product, ...o }: OrderRow) {
  return {
    ...o,
    state: orderState({ ...o, deliveries }),
    imageUrl: imageUrl(env, product && ids(product.images)[0]),
    delivery: deliveries[0] ? deliveryView(deliveries[0]) : null,
  };
}

async function myOrders(env: Env, ownerId: string) {
  const db = prismaFor(env);
  const shop = await db.shop.findUnique({ where: { ownerId }, select: { id: true } });
  if (!shop) return [];
  const rows = await db.marketInquiry.findMany({
    where: { shopId: shop.id },
    select: ORDER_FIELDS,
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return rows.map((o) => orderView(env, o));
}

/** The shop closes an order itself, or opens it again after a mistake. */
async function setOrderState(env: Env, ownerId: string, id: string, state: "DELIVERED" | "CANCELLED" | "OPEN") {
  const db = prismaFor(env);
  const now = new Date();
  const { count } = await db.marketInquiry.updateMany({
    where: {
      id,
      shop: { ownerId },
      // Zedeka's own word wins while it has the parcel, and once delivered.
      deliveries: { none: { status: { in: ["PENDING", "ACCEPTED", "PICKED_UP", "DELIVERED"] } } },
    },
    data: { handedOverAt: state === "DELIVERED" ? now : null, cancelledAt: state === "CANCELLED" ? now : null },
  });
  const order = await db.marketInquiry.findFirst({ where: { id, shop: { ownerId } }, select: ORDER_FIELDS });
  if (!order) fail(404, "Commande introuvable");
  if (!count) fail(409, "Cette commande est chez Zedeka : annule d’abord la livraison");
  return orderView(env, order);
}

// --- The public Marché -----------------------------------------------------------

export function shopCard(env: Env, s: ShopCardRow) {
  return {
    id: s.id,
    slug: s.slug,
    name: s.name,
    tagline: s.tagline,
    country: s.country,
    city: s.city,
    tiktok: s.tiktok,
    logoUrl: imageUrl(env, s.logoId),
    coverUrl: imageUrl(env, s.coverId),
    verified: s.owner.profiles.some((p) => p.level >= 2),
    since: s.createdAt,
  };
}

export function publicProduct(env: Env, p: ProductRow, shop: ShopCardRow) {
  return {
    id: p.id,
    name: p.name,
    price: p.price,
    // Only "how many are left" matters to a buyer.
    stock: p.stock,
    condition: p.condition,
    categoryId: p.categoryId,
    images: ids(p.images).map((id) => imageUrl(env, id)!),
    variants: variantsOf(p.variants),
    createdAt: p.createdAt,
    shop: {
      slug: shop.slug,
      name: shop.name,
      city: shop.city,
      country: shop.country,
      logoUrl: imageUrl(env, shop.logoId),
      verified: shop.owner.profiles.some((x) => x.level >= 2),
    },
  };
}

async function categories(db: Db) {
  const [rows, counts] = await Promise.all([
    db.marketCategory.findMany({
      where: { active: true },
      orderBy: [{ position: "asc" }, { name: "asc" }],
      select: { id: true, name: true, emoji: true },
    }),
    db.liveProduct.groupBy({ by: ["categoryId"], where: VISIBLE, _count: { _all: true } }),
  ]);
  return rows.map((c) => ({ ...c, count: counts.find((x) => x.categoryId === c.id)?._count._all ?? 0 }));
}

async function stats(db: Db) {
  const [shops, products, sellers] = await Promise.all([
    db.shop.count({ where: { suspendedAt: null } }),
    db.liveProduct.count({ where: VISIBLE }),
    db.shop.findMany({ where: { suspendedAt: null }, select: { city: true, owner: { select: { profiles: { select: { level: true } } } } } }),
  ]);
  const cities = [...new Set(sellers.map((s) => s.city).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b, "fr"));
  return { cities, shops, products, verifiedShops: sellers.filter((s) => s.owner.profiles.some((p) => p.level >= 2)).length };
}

interface MarketQuery {
  category?: string;
  q?: string;
  country?: string;
  city?: string;
  min?: number;
  max?: number;
  sort?: (typeof SORTS)[number];
  page?: number;
}

/**
 * Shops of a city, whatever its case (PostgreSQL's mode: "insensitive").
 * SQLite folds only ASCII letters ("KPALIMÉ" is not "Kpalimé"), so the
 * names of the same length are compared here.
 */
async function shopsInCity(env: Env, city: string) {
  const wanted = city.toLowerCase();
  const rows = await env.DB.prepare(`SELECT "id", "city" FROM "Shop" WHERE length("city") = length(?)`)
    .bind(city)
    .all<{ id: string; city: string }>();
  return rows.results.filter((r) => r.city.toLowerCase() === wanted).map((r) => r.id);
}

async function products(env: Env, query: MarketQuery) {
  const db = prismaFor(env);
  const page = query.page ?? 1;
  const q = query.q?.trim();
  const cityShops = query.city ? await shopsInCity(env, query.city.trim()) : null;
  // SQLite's LIKE ignores the case of ASCII letters, as PostgreSQL's ILIKE.
  const where: Prisma.LiveProductWhereInput = {
    ...VISIBLE,
    ...(query.category ? { categoryId: query.category } : {}),
    ...(q ? { OR: [{ name: { contains: q } }, { description: { contains: q } }] } : {}),
    ...(query.min !== undefined || query.max !== undefined ? { price: { gte: query.min, lte: query.max } } : {}),
    seller: {
      shop: {
        is: {
          suspendedAt: null,
          ...(query.country ? { country: query.country.toUpperCase() } : {}),
          ...(cityShops ? { id: { in: cityShops } } : {}),
        },
      },
    },
  };
  const orderBy: Prisma.LiveProductOrderByWithRelationInput[] =
    query.sort === "price_asc"
      ? [{ price: "asc" }]
      : query.sort === "price_desc"
        ? [{ price: "desc" }]
        : query.sort === "popular"
          ? [{ orders: "desc" }, { views: "desc" }]
          : [{ createdAt: "desc" }];
  const [total, rows] = await Promise.all([
    db.liveProduct.count({ where }),
    db.liveProduct.findMany({
      where,
      orderBy: [...orderBy, { id: "asc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: { ...PRODUCT_FIELDS, seller: { select: { shop: { select: SHOP_CARD } } } },
    }),
  ]);
  return {
    total,
    page,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    items: rows.map((p) => publicProduct(env, p, p.seller.shop!)),
  };
}

async function product(env: Env, id: string) {
  const db = prismaFor(env);
  const p = await db.liveProduct.findFirst({
    where: { id, ...VISIBLE },
    select: {
      ...PRODUCT_FIELDS,
      sellerId: true,
      category: { select: { id: true, name: true, emoji: true } },
      seller: { select: { shop: { select: { ...SHOP_CARD, ...DELIVERY_FIELDS, ...TERMS_FIELDS } } } },
    },
  });
  if (!p) fail(404, "Produit introuvable");
  const more = await db.liveProduct.findMany({
    where: { ...VISIBLE, sellerId: p.sellerId, id: { not: id } },
    orderBy: { createdAt: "desc" },
    take: 8,
    select: PRODUCT_FIELDS,
  });
  const shop = p.seller.shop!;
  const lives = await liveBadges(db, [p.sellerId]);
  return {
    ...publicProduct(env, p, shop),
    description: p.description,
    category: p.category,
    zedeka: offeredBy(shop, await deliveryEnabled(env, db)),
    terms: terms(shop),
    live: lives.get(p.sellerId) ?? null,
    more: more.map((m) => publicProduct(env, m, shop)),
  };
}

async function shops(env: Env, query: { country?: string; q?: string; page?: number }) {
  const db = prismaFor(env);
  const page = query.page ?? 1;
  const q = query.q?.trim();
  const where: Prisma.ShopWhereInput = {
    suspendedAt: null,
    owner: { liveProducts: { some: VISIBLE } },
    ...(query.country ? { country: query.country.toUpperCase() } : {}),
    ...(q ? { name: { contains: q } } : {}),
  };
  const [total, rows] = await Promise.all([
    db.shop.count({ where }),
    db.shop.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * 12,
      take: 12,
      select: {
        ...SHOP_CARD,
        owner: {
          select: {
            profiles: { select: { level: true } },
            liveProducts: { where: VISIBLE, orderBy: { createdAt: "desc" }, take: 6, select: PRODUCT_FIELDS },
            _count: { select: { liveProducts: { where: VISIBLE } } },
          },
        },
      },
    }),
  ]);
  return {
    total,
    page,
    pages: Math.max(1, Math.ceil(total / 12)),
    items: rows.map((s) => ({
      ...shopCard(env, s),
      productCount: s.owner._count.liveProducts,
      products: s.owner.liveProducts.map((p) => publicProduct(env, p, s)),
    })),
  };
}

async function shop(env: Env, slug: string) {
  const db = prismaFor(env);
  const s = await db.shop.findFirst({
    where: { slug, suspendedAt: null },
    select: {
      ...SHOP_CARD,
      ...DELIVERY_FIELDS,
      ...TERMS_FIELDS,
      ownerId: true,
      description: true,
      address: true,
      whatsapp: true,
      owner: {
        select: {
          profiles: { select: { level: true } },
          liveProducts: { where: VISIBLE, orderBy: { createdAt: "desc" }, take: 200, select: PRODUCT_FIELDS },
        },
      },
    },
  });
  if (!s) fail(404, "Boutique introuvable");
  const lives = await liveBadges(db, [s.ownerId]);
  return {
    ...shopCard(env, s),
    live: lives.get(s.ownerId) ?? null,
    description: s.description,
    address: s.address,
    terms: terms(s),
    zedeka: offeredBy(s, await deliveryEnabled(env, db)),
    whatsappUrl: whatsappOrderLink(s.whatsapp, `Bonjour, je viens de votre boutique sur Viewzo Marché.`),
    products: s.owner.liveProducts.map((p) => publicProduct(env, p, s)),
  };
}

const hashIp = (env: Env, ip?: string) =>
  ip ? createHmac("sha256", env.JWT_SECRET).update(`market:${ip}`).digest("hex") : null;

interface OrderInput {
  quantity?: number;
  variant?: string;
  sessionId?: string;
  delivery?: OrderDelivery;
}

/**
 * "Commander": a code for the shop's WhatsApp. Nothing about the buyer, unless
 * they ask for a delivery by Zedeka (name, phone, drop-off point).
 */
async function order(env: Env, id: string, dto: OrderInput, ip?: string) {
  const db = prismaFor(env);
  const p = await db.liveProduct.findFirst({
    where: { id, ...VISIBLE },
    select: {
      id: true,
      name: true,
      price: true,
      stock: true,
      variants: true,
      sellerId: true,
      seller: { select: { shop: { select: { id: true, whatsapp: true, ...DELIVERY_FIELDS } } } },
    },
  });
  if (!p) fail(404, "Produit introuvable");
  const sessionId = await orderSession(db, dto.sessionId, p.sellerId);
  const quantity = dto.quantity ?? 1;
  if (p.stock !== null && p.stock < quantity) {
    fail(400, p.stock === 0 ? "Ce produit est en rupture de stock" : `Il n’en reste que ${p.stock}`);
  }
  const variants = variantsOf(p.variants);
  const variant = dto.variant?.trim() || null;
  if (variants.length && !variant) fail(400, `Choisis : ${variants.map((v) => v.name.toLowerCase()).join(", ")}`);
  const ipHash = hashIp(env, ip);
  if (ipHash) {
    const recent = await db.marketInquiry.count({ where: { ipHash, createdAt: { gte: new Date(Date.now() - 3600 * 1000) } } });
    if (recent >= ORDERS_PER_HOUR) fail(429, "Trop de commandes en peu de temps : réessaie plus tard");
  }
  const shop = p.seller.shop!;
  const delivery = await buyerDelivery(env, db, shop, dto.delivery);
  for (let attempt = 0; ; attempt++) {
    const now = new Date();
    const inquiry = {
      id: randomUUID(),
      code: newOrderCode(),
      shopId: shop.id,
      productId: p.id,
      name: p.name,
      variant: variants.length ? variant : null,
      quantity,
      unitPrice: p.price,
      ipHash,
      sessionId,
      ...(delivery ?? {}),
      createdAt: now,
    };
    try {
      // The order and the product's count together.
      await env.DB.batch([
        insertStatement(env, "MarketInquiry", inquiry),
        env.DB.prepare(`UPDATE "LiveProduct" SET "orders" = "orders" + 1 WHERE "id" = ? AND changes() = 1`).bind(p.id),
      ]);
    } catch (e) {
      // Another order took the same code: draw again.
      if (attempt < 4 && isUnique(e)) continue;
      throw e;
    }
    const message = orderMessage(inquiry);
    return {
      code: inquiry.code,
      delivery: Boolean(delivery),
      message,
      total: inquiry.unitPrice * inquiry.quantity,
      whatsappUrl: whatsappOrderLink(shop.whatsapp, message),
    };
  }
}

/**
 * The live an order came from: only a live of the same seller that is on now
 * or ended in the last hours counts. Anything else is ignored, the order
 * still goes through.
 */
async function orderSession(db: Db, sessionId: string | undefined, sellerId: string) {
  if (!sessionId) return null;
  const session = await db.liveSession.findUnique({
    where: { id: sessionId },
    select: { status: true, endedAt: true, live: { select: { sellerId: true } } },
  });
  if (!session || session.live.sellerId !== sellerId) return null;
  if (session.status === "RUNNING") return sessionId;
  const recent = Date.now() - ORDER_AFTER_LIVE_MS;
  return session.status === "ENDED" && session.endedAt && session.endedAt.getTime() > recent ? sessionId : null;
}

/**
 * "En direct" or the next live of each seller, for the shop and product
 * pages. Empty while the live module is off.
 */
export async function liveBadges(db: Db, sellerIds: string[]) {
  const badges = new Map<
    string,
    { sessionId: string; status: "LIVE" | "SCHEDULED"; at: Date; title: string; with: string | null; tiktokUrl: string }
  >();
  if (!sellerIds.length || !(await isModuleEnabled(db, "LIVE_SALES"))) return badges;
  const now = Date.now();
  const sessions = await db.liveSession.findMany({
    where: {
      live: { sellerId: { in: sellerIds }, ...PUBLIC_LIVE },
      OR: [
        { status: "RUNNING" },
        { status: "ACCEPTED", scheduledAt: { gte: new Date(now - LATE_START_MS), lte: new Date(now + BADGE_AHEAD_MS) } },
      ],
    },
    // As PostgreSQL's DESC: sessions not started yet first.
    orderBy: [{ startedAt: { sort: "desc", nulls: "first" } }, { scheduledAt: "asc" }],
    select: { id: true, status: true, scheduledAt: true, startedAt: true, tiktokUsername: true, live: { select: { sellerId: true, title: true } }, creator: { select: { firstName: true } } },
  });
  for (const s of sessions) {
    const current = badges.get(s.live.sellerId);
    const running = s.status === "RUNNING";
    if (current && (current.status === "LIVE" || !running)) continue;
    badges.set(s.live.sellerId, {
      sessionId: s.id,
      status: running ? "LIVE" : "SCHEDULED",
      at: (running ? s.startedAt : s.scheduledAt) ?? new Date(),
      title: s.live.title,
      // The creator who sells, when it is not the shop itself.
      with: s.creator?.firstName ?? null,
      tiktokUrl: tiktokLiveUrl(s.tiktokUsername),
    });
  }
  return badges;
}

async function report(env: Env, dto: { productId?: string; shopId?: string; reason: string }, ip?: string) {
  const db = prismaFor(env);
  let shopId = dto.shopId;
  if (dto.productId) {
    const p = await db.liveProduct.findUnique({
      where: { id: dto.productId },
      select: { seller: { select: { shop: { select: { id: true } } } } },
    });
    shopId = p?.seller.shop?.id;
  }
  if (!shopId) fail(404, "Introuvable");
  const ipHash = hashIp(env, ip);
  if (ipHash) {
    const recent = await db.marketReport.count({ where: { ipHash, createdAt: { gte: new Date(Date.now() - 3600 * 1000) } } });
    if (recent >= REPORTS_PER_HOUR) fail(429, "Trop de signalements : réessaie plus tard");
  }
  await db.marketReport.create({
    data: { id: randomUUID(), shopId, productId: dto.productId ?? null, reason: dto.reason.trim(), reporterId: null, ipHash },
  });
  return { ok: true };
}

// --- Back-office -------------------------------------------------------------------

async function staffShops(env: Env, actor: StaffActor, filter: { status?: "active" | "suspended"; q?: string }) {
  const scope = countryScope(actor);
  const rows = await prismaFor(env).shop.findMany({
    where: {
      ...(scope ? { country: { in: scope } } : {}),
      ...(filter.status === "suspended"
        ? { suspendedAt: { not: null } }
        : filter.status === "active"
          ? { suspendedAt: null }
          : {}),
      ...(filter.q ? { OR: [{ name: { contains: filter.q } }, { slug: { contains: filter.q.toLowerCase() } }] } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      ...SHOP_CARD,
      whatsapp: true,
      suspendedAt: true,
      suspendReason: true,
      ownerId: true,
      owner: {
        select: {
          id: true,
          phone: true,
          profiles: { select: { level: true } },
          _count: { select: { liveProducts: { where: VISIBLE } } },
        },
      },
      _count: { select: { reports: { where: { resolvedAt: null } }, inquiries: true } },
    },
  });
  await fillContacts(env, rows.map((s) => s.owner));
  return rows.map((s) => ({
    ...shopCard(env, s),
    ownerId: s.ownerId,
    ownerPhone: s.owner.phone,
    whatsapp: s.whatsapp,
    suspendedAt: s.suspendedAt,
    suspendReason: s.suspendReason,
    products: s.owner._count.liveProducts,
    openReports: s._count.reports,
    orders: s._count.inquiries,
  }));
}

async function suspendShop(env: Env, actor: StaffActor, id: string, suspend: boolean, reason: string) {
  const db = prismaFor(env);
  const before = await db.shop.findUnique({ where: { id } });
  if (!before) fail(404, "Boutique introuvable");
  assertCountry(actor, before.country);
  assertNotSelf(actor, before.ownerId);
  const now = new Date();
  const suspendedAt = suspend ? now : null;
  await env.DB.batch([
    env.DB.prepare(`UPDATE "Shop" SET "suspendedAt" = ?, "suspendReason" = ?, "updatedAt" = ? WHERE "id" = ?`).bind(
      suspendedAt && dbDate(suspendedAt),
      suspend ? reason : null,
      dbDate(now),
      id,
    ),
    auditStatement(
      env,
      {
        actor,
        action: suspend ? "market.shop.suspend" : "market.shop.restore",
        entity: "Shop",
        entityId: id,
        before: { suspendedAt: before.suspendedAt },
        after: { suspendedAt },
        reason,
      },
      {},
      now,
    ),
  ]);
  return { id, suspendedAt, suspendReason: suspend ? reason : null };
}

async function staffProducts(env: Env, actor: StaffActor, filter: { status?: "visible" | "hidden" | "reported"; q?: string }) {
  const scope = countryScope(actor);
  const rows = await prismaFor(env).liveProduct.findMany({
    where: {
      seller: { shop: scope ? { is: { country: { in: scope } } } : { isNot: null } },
      ...(filter.status === "hidden"
        ? { hiddenAt: { not: null } }
        : filter.status === "visible"
          ? VISIBLE
          : filter.status === "reported"
            ? { reports: { some: { resolvedAt: null } } }
            : { published: true }),
      ...(filter.q ? { name: { contains: filter.q } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      ...PRODUCT_FIELDS,
      seller: { select: { shop: { select: SHOP_CARD } } },
      _count: { select: { reports: { where: { resolvedAt: null } } } },
    },
  });
  return rows.map((p) => ({
    ...publicProduct(env, p, p.seller.shop!),
    published: p.published,
    active: p.active,
    hiddenAt: p.hiddenAt,
    hiddenReason: p.hiddenReason,
    views: p.views,
    orders: p.orders,
    openReports: p._count.reports,
  }));
}

async function hideProduct(env: Env, actor: StaffActor, id: string, hide: boolean, reason: string) {
  const db = prismaFor(env);
  const before = await db.liveProduct.findUnique({
    where: { id },
    select: { sellerId: true, hiddenAt: true, seller: { select: { shop: { select: { country: true } } } } },
  });
  if (!before?.seller.shop) fail(404, "Produit introuvable");
  assertCountry(actor, before.seller.shop.country);
  assertNotSelf(actor, before.sellerId);
  const now = new Date();
  const hiddenAt = hide ? now : null;
  const hiddenReason = hide ? reason : null;
  await env.DB.batch([
    env.DB.prepare(`UPDATE "LiveProduct" SET "hiddenAt" = ?, "hiddenReason" = ?, "updatedAt" = ? WHERE "id" = ?`).bind(
      hiddenAt && dbDate(hiddenAt),
      hiddenReason,
      dbDate(now),
      id,
    ),
    auditStatement(
      env,
      {
        actor,
        action: hide ? "market.product.hide" : "market.product.show",
        entity: "LiveProduct",
        entityId: id,
        before: { hiddenAt: before.hiddenAt },
        after: { hiddenAt },
        reason,
      },
      {},
      now,
    ),
  ]);
  return { id, hiddenAt, hiddenReason };
}

const ORDERS_WINDOW_MS = 30 * 24 * 3600 * 1000;

/** The reports with what is needed to judge them: the product, and the shop's record. */
async function staffReports(env: Env, actor: StaffActor, open = true) {
  const scope = countryScope(actor);
  const db = prismaFor(env);
  const rows = await db.marketReport.findMany({
    where: {
      ...(open ? { resolvedAt: null } : { resolvedAt: { not: null } }),
      ...(scope ? { shop: { country: { in: scope } } } : {}),
    },
    orderBy: open ? { createdAt: "asc" } : { resolvedAt: "desc" },
    take: 200,
    select: {
      id: true,
      reason: true,
      question: true,
      askedAt: true,
      answer: true,
      answeredAt: true,
      createdAt: true,
      resolvedAt: true,
      shop: {
        select: {
          id: true,
          slug: true,
          name: true,
          country: true,
          createdAt: true,
          suspendedAt: true,
          owner: {
            select: { profiles: { select: { level: true } }, _count: { select: { liveProducts: { where: VISIBLE } } } },
          },
          _count: {
            select: { inquiries: { where: { createdAt: { gte: new Date(Date.now() - ORDERS_WINDOW_MS) } } }, reports: true },
          },
        },
      },
      product: { select: { id: true, name: true, price: true, stock: true, orders: true, images: true, hiddenAt: true } },
    },
  });
  return rows.map(({ shop: { owner, _count, ...shop }, product, ...r }) => ({
    ...r,
    shop: {
      ...shop,
      verified: owner.profiles.some((p) => p.level >= 2),
      products: owner._count.liveProducts,
      ordersMonth: _count.inquiries,
      reports: _count.reports,
    },
    product: product && {
      id: product.id,
      name: product.name,
      price: product.price,
      stock: product.stock,
      orders: product.orders,
      hiddenAt: product.hiddenAt,
      imageUrl: imageUrl(env, ids(product.images)[0]),
    },
  }));
}

/** Asks the shop about a report; it answers from "Ma boutique". */
async function askShop(env: Env, actor: StaffActor, id: string, question: string) {
  const db = prismaFor(env);
  const report = await db.marketReport.findUnique({
    where: { id },
    select: { shop: { select: { country: true, ownerId: true } }, product: { select: { name: true } } },
  });
  if (!report) fail(404, "Signalement introuvable");
  assertCountry(actor, report.shop.country);
  assertNotSelf(actor, report.shop.ownerId);
  const now = new Date();
  const [claimed] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE "MarketReport" SET "question" = ?, "askedAt" = ?, "answer" = NULL, "answeredAt" = NULL WHERE "id" = ? AND "resolvedAt" IS NULL`,
    ).bind(question, dbDate(now), id),
    auditStatement(
      env,
      { actor, action: "market.report.ask", entity: "MarketReport", entityId: id, reason: question },
      { onlyIfChanged: true },
      now,
    ),
  ]);
  if (claimed.meta.changes !== 1) fail(409, "Ce signalement est déjà classé");
  await notify(env, report.shop.ownerId, {
    type: "SHOP_QUESTION",
    title: report.product ? `Question sur « ${report.product.name} »` : "Question sur ta boutique",
    body: question,
    link: "/boutique/questions",
  });
  return { id, question, askedAt: now };
}

/** What the team asked this shop. The buyer's complaint itself is not shown. */
const shopQuestions = (db: Db, ownerId: string) =>
  db.marketReport.findMany({
    where: { shop: { ownerId }, askedAt: { not: null } },
    orderBy: { askedAt: "desc" },
    take: 50,
    select: {
      id: true,
      question: true,
      askedAt: true,
      answer: true,
      answeredAt: true,
      resolvedAt: true,
      product: { select: { id: true, name: true } },
    },
  });

async function answerQuestion(env: Env, ownerId: string, id: string, answer: string) {
  const db = prismaFor(env);
  const { count } = await db.marketReport.updateMany({
    where: { id, shop: { ownerId }, askedAt: { not: null }, answeredAt: null, resolvedAt: null },
    data: { answer, answeredAt: new Date() },
  });
  if (!count) fail(409, "Cette question n’attend plus de réponse");
  return shopQuestions(db, ownerId);
}

async function resolveReport(env: Env, actor: StaffActor, id: string) {
  const report = await prismaFor(env).marketReport.findUnique({
    where: { id },
    select: { resolvedAt: true, shop: { select: { country: true } } },
  });
  if (!report) fail(404, "Signalement introuvable");
  assertCountry(actor, report.shop.country);
  const now = new Date();
  // Compare-and-set: two clicks resolve it once.
  await env.DB.batch([
    env.DB.prepare(`UPDATE "MarketReport" SET "resolvedAt" = ?, "resolvedBy" = ? WHERE "id" = ? AND "resolvedAt" IS NULL`).bind(
      dbDate(now),
      actor.userId,
      id,
    ),
    auditStatement(env, { actor, action: "market.report.resolve", entity: "MarketReport", entityId: id }, { onlyIfChanged: true }, now),
  ]);
  return { id, resolved: true };
}

// --- Routes -------------------------------------------------------------------------

const variantsRule: Rule = (v, f) => {
  if (!Array.isArray(v)) return `${f} must be an array`;
  if (v.length > 3) return `${f} must contain no more than 3 elements`;
  for (const [i, item] of v.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return `nested property ${f} must be either object or array`;
    const bad = check_(item as Record<string, unknown>, {
      name: { rules: [isString, minLength(1), maxLength(30)] },
      values: { rules: [isArray, arrayMaxSize(20), each(isString), each(minLength(1)), each(maxLength(30))] },
    });
    if (bad.length) return bad.map((m) => `${f}.${i}.${m}`).join(", ");
  }
  return null;
};

const deliveryRule: Rule = (v, f) => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return `nested property ${f} must be either object or array`;
  const bad = check_(v as Record<string, unknown>, {
    name: { rules: [isString, minLength(2), maxLength(60)] },
    phone: { rules: [isString, minLength(6), maxLength(24)] },
    address: { rules: [isString, minLength(5), maxLength(200)] },
    latitude: { rules: [isNumber, min(-90), max(90)] },
    longitude: { rules: [isNumber, min(-180), max(180)] },
  });
  return bad.length ? bad.map((m) => `${f}.${m}`).join(", ") : null;
};

function isNumber(v: unknown, f: string) {
  return typeof v === "number" && Number.isFinite(v) ? null : `${f} must be a number conforming to the specified constraints`;
}

/** Problems of a nested object, as class-validator lists them. */
function check_(input: Record<string, unknown>, spec: Spec) {
  const messages: string[] = [];
  for (const key of Object.keys(input)) if (!(key in spec)) messages.push(`property ${key} should not exist`);
  for (const [field, { optional, rules }] of Object.entries(spec)) {
    if ((input[field] === undefined || input[field] === null) && optional) continue;
    for (const rule of rules) {
      const m = rule(input[field], field);
      if (m) messages.push(m);
    }
  }
  return messages;
}

const shopSpec: Spec = {
  name: { rules: [isString, minLength(2), maxLength(60)] },
  slug: {
    optional: true,
    rules: [
      isString,
      matches(
        /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$/,
        "Le lien ne peut contenir que des lettres minuscules, des chiffres et des tirets (3 à 40)",
      ),
    ],
  },
  tagline: { optional: true, rules: [isString, maxLength(80)] },
  description: { optional: true, rules: [isString, maxLength(1500)] },
  logoId: { optional: true, rules: [isUuid] },
  coverId: { optional: true, rules: [isUuid] },
  country: { rules: [isString, matches(/^[A-Za-z]{2}$/)] },
  city: { optional: true, rules: [isString, maxLength(60)] },
  address: { optional: true, rules: [isString, maxLength(160)] },
  whatsapp: { rules: [isString, minLength(6), maxLength(24)] },
  tiktok: {
    optional: true,
    rules: [(v, f) => (v === "" ? null : isString(v, f) ?? matches(/^@?[A-Za-z0-9._]{2,24}$/, "Nom TikTok invalide")(v, f))],
  },
  zedeka: { optional: true, rules: [isBoolean] },
  pickupAddress: { optional: true, rules: [isString, maxLength(200)] },
  pickupLatitude: { optional: true, rules: [isNumber, min(-90), max(90)] },
  pickupLongitude: { optional: true, rules: [isNumber, min(-180), max(180)] },
  hours: { optional: true, rules: [isString, maxLength(160)] },
  deliveryInfo: { optional: true, rules: [isString, maxLength(200)] },
  deliveryDelay: { optional: true, rules: [isString, maxLength(80)] },
  exchangePolicy: { optional: true, rules: [isString, maxLength(200)] },
};

const productSpec = (partial: boolean): Spec => ({
  name: { optional: partial, rules: [isString, minLength(2), maxLength(120)] },
  price: { optional: partial, rules: [isInt, min(0), max(100_000_000)] },
  stock: { optional: true, rules: [isInt, min(0), max(1_000_000)] },
  description: { optional: true, rules: [isString, maxLength(2000)] },
  categoryId: { optional: true, rules: [isString, maxLength(40)] },
  condition: { optional: true, rules: [isEnum(CONDITIONS)] },
  images: { optional: true, rules: [isArray, arrayMaxSize(8), each(isUuid)] },
  variants: { optional: true, rules: [variantsRule] },
  published: { optional: true, rules: [isBoolean] },
  active: { optional: true, rules: [isBoolean] },
});

const reasonSpec: Spec = { reason: { rules: [isString, minLength(5), maxLength(500)] } };

/** Query values arrive as text; numbers are converted first (class-transformer). */
function marketQuery(raw: Record<string, string>): MarketQuery {
  const input: Record<string, unknown> = { ...raw };
  for (const k of ["min", "max", "page"]) if (k in input) input[k] = Number(input[k]);
  return check<MarketQuery>(input, {
    category: { optional: true, rules: [isString, maxLength(40)] },
    q: { optional: true, rules: [isString, maxLength(80)] },
    country: { optional: true, rules: [isString, matches(/^[A-Za-z]{2}$/)] },
    city: { optional: true, rules: [isString, maxLength(60)] },
    min: { optional: true, rules: [isInt, min(0)] },
    max: { optional: true, rules: [isInt, min(0)] },
    sort: { optional: true, rules: [(v, f) => (SORTS.includes(v as never) ? null : `${f} must be one of the following values: ${SORTS.join(", ")}`)] },
    page: { optional: true, rules: [isInt, min(1), max(500)] },
  });
}

const pick = <T extends string>(v: string | undefined, allowed: T[]) => (allowed.includes(v as T) ? (v as T) : undefined);

/** The public Marché, /market: no login, so shops can share their link anywhere. */
export const market = new Hono<{ Bindings: Env }>();
market.use("*", requireModule("MARKETPLACE"));

// Tracking of a delivery: the code and the phone given with the order.
market.post("/orders/track", limit("CHECK_LIMIT"), async (c) => {
  const dto = await body<{ code: string; phone: string }>(c, {
    code: { rules: [isString, matches(/^[A-Za-z0-9]{7}$/, "Code de commande invalide")] },
    phone: { rules: [isString, minLength(6), maxLength(24)] },
  });
  return c.json(await trackOrder(prismaFor(c.env), dto.code, dto.phone));
});

// Public reads: the same answer for everyone, kept a minute by Cloudflare (src/public-cache.ts).
market.get("/categories", publicCache(60), async (c) => c.json(await categories(prismaFor(c.env))));
market.get("/stats", publicCache(60), async (c) => c.json(await stats(prismaFor(c.env))));
market.get("/products", publicCache(60), async (c) => c.json(await products(c.env, marketQuery(c.req.query()))));
// Each visit of a product counts, even when the page comes from the cache.
market.get(
  "/products/:id",
  async (c, next) => {
    const id = uuidParam(c.req.param("id"));
    await next();
    if (c.res.status === 200) await c.env.DB.prepare(`UPDATE "LiveProduct" SET "views" = "views" + 1 WHERE "id" = ?`).bind(id).run();
  },
  publicCache(60),
  async (c) => c.json(await product(c.env, uuidParam(c.req.param("id")))),
);

market.post("/products/:id/order", limit("CHECK_LIMIT"), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<OrderInput>(c, {
    quantity: { optional: true, rules: [isInt, min(1), max(999)] },
    variant: { optional: true, rules: [isString, maxLength(120)] },
    sessionId: { optional: true, rules: [isUuid] },
    delivery: { optional: true, rules: [deliveryRule] },
  });
  return c.json(await order(c.env, id, dto, clientIp(c.req.raw)));
});

market.get("/shops", publicCache(60), async (c) => {
  const q = marketQuery(c.req.query());
  return c.json(await shops(c.env, { country: q.country, q: q.q, page: q.page }));
});

market.get("/shops/:slug", publicCache(60), async (c) => c.json(await shop(c.env, c.req.param("slug").toLowerCase())));

market.post("/reports", limit("CHECK_LIMIT"), async (c) => {
  const dto = await body<{ productId?: string; shopId?: string; reason: string }>(c, {
    productId: { optional: true, rules: [isUuid] },
    shopId: { optional: true, rules: [isUuid] },
    reason: { rules: [isString, minLength(5), maxLength(500)] },
  });
  return c.json(await report(c.env, dto, clientIp(c.req.raw)));
});

/** GET /files/shop/:id: shop pictures are public (products, logos, covers). */
export const shopImages = new Hono<{ Bindings: Env }>();

shopImages.get("/:id", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const image = await prismaFor(c.env).shopImage.findUnique({ where: { id } });
  if (!image) fail(404, "Not Found");
  const object = await c.env.FILES.get(image.key);
  if (!object) fail(404, "Not Found");
  return new Response(object.body, {
    headers: {
      "Content-Type": image.mimeType,
      "Cache-Control": "public, max-age=604800, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

/** The seller's side, /me/market: their shop, products and orders. */
export const sellerMarket = new Hono<{ Bindings: Env; Variables: AuthVars }>();
sellerMarket.use("*", requireAuth, requireModule("MARKETPLACE"));

sellerMarket.get("/shop", async (c) => c.json(await myShop(c.env, c.var.userId)));
sellerMarket.put("/shop", async (c) => c.json(await saveShop(c.env, c.var.userId, await body<ShopInput>(c, shopSpec))));

sellerMarket.post("/images", async (c) => {
  const env = c.env;
  const db = prismaFor(env);
  const ownerId = c.var.userId;
  await assertMarketSeller(db, ownerId);
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const file = form.file;
  if (!(file instanceof File) || file.size === 0) fail(400, "Choisis une photo");
  if (file.size > MAX_IMAGE_BYTES) fail(413, "File too large");
  const buffer = Buffer.from(await file.arrayBuffer());
  const type = sniffFile(buffer);
  if (!type || !IMAGE_TYPES.includes(type.mime)) fail(400, "Photo JPEG, PNG ou WebP uniquement");
  const count = await db.shopImage.count({ where: { ownerId } });
  if (count >= MAX_IMAGES) fail(400, "Tu as atteint 300 photos : supprime des produits avant d’en ajouter");
  const id = randomUUID();
  const key = `shop/${id}.${type.ext}`;
  await env.FILES.put(key, buffer, { httpMetadata: { contentType: type.mime } });
  await db.shopImage.create({ data: { id, ownerId, key, mimeType: type.mime, size: file.size } });
  return c.json({ id, url: imageUrl(env, id) }, 201);
});

sellerMarket.get("/products", async (c) => {
  const rows = await prismaFor(c.env).liveProduct.findMany({
    where: { sellerId: c.var.userId },
    select: PRODUCT_FIELDS,
    orderBy: { createdAt: "desc" },
  });
  return c.json(rows.map((p) => productView(c.env, p)));
});

sellerMarket.post("/products", async (c) => {
  const dto = await body<ProductInput & { name: string; price: number }>(c, productSpec(false));
  return c.json(await createProduct(c.env, c.var.userId, dto), 201);
});

sellerMarket.patch("/products/:id", async (c) => {
  const id = uuidParam(c.req.param("id"));
  return c.json(await updateProduct(c.env, c.var.userId, id, await body<ProductInput>(c, productSpec(true))));
});

sellerMarket.delete("/products/:id", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const db = prismaFor(c.env);
  const found = await db.liveProduct.findFirst({ where: { id, sellerId: c.var.userId }, select: { id: true } });
  if (!found) fail(404, "Produit introuvable");
  await db.liveProduct.delete({ where: { id } });
  return c.body(null, 204);
});

sellerMarket.get("/orders", async (c) => c.json(await myOrders(c.env, c.var.userId)));

sellerMarket.patch("/orders/:id", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ state: "DELIVERED" | "CANCELLED" | "OPEN" }>(c, {
    state: { rules: [isEnum(["DELIVERED", "CANCELLED", "OPEN"])] },
  });
  return c.json(await setOrderState(c.env, c.var.userId, id, dto.state));
});

// "Confirmer et envoyer à Zedeka" (again after a cancellation or release).
sellerMarket.post("/orders/:id/delivery", async (c) =>
  c.json(await sendDelivery(c.env, c.var.userId, uuidParam(c.req.param("id"))), 201),
);

sellerMarket.post("/orders/:id/delivery/cancel", async (c) =>
  c.json(await cancelDelivery(c.env, c.var.userId, uuidParam(c.req.param("id")))),
);

sellerMarket.get("/questions", async (c) => c.json(await shopQuestions(prismaFor(c.env), c.var.userId)));

sellerMarket.post("/questions/:id/answer", async (c) => {
  const dto = await body<{ answer: string }>(c, { answer: { rules: [isString, maxLength(1000), matches(/\S{2,}/)] } });
  return c.json(await answerQuestion(c.env, c.var.userId, uuidParam(c.req.param("id")), dto.answer.trim()));
});

/**
 * Back-office, /staff/market: every member sees the shops of their
 * countries; moderation suspends shops, hides products and closes reports.
 * Super admins edit the categories.
 */
export const staffMarket = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffMarket.use("*", requireAuth);

const anyStaff = [requireStaff(), requireModule("MARKETPLACE")] as const;
const moderation = [requireStaff(MODERATION), requireModule("MARKETPLACE")] as const;

// Deliveries by Zedeka: open ones, and the cash Zedeka still owes Viewzo.
staffMarket.get("/deliveries", ...anyStaff, async (c) =>
  c.json(await staffDeliveries(prismaFor(c.env), c.var.staff, pick(c.req.query("filter"), ["open", "due", "all"]) ?? "open")),
);

staffMarket.post("/deliveries/:id/remitted", requireStaff(FINANCE), requireModule("MARKETPLACE"), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ paid: boolean }>(c, { paid: { rules: [isBoolean] } });
  return c.json(await markRemitted(c.env, c.var.staff, id, dto.paid));
});

staffMarket.get("/shops", ...anyStaff, async (c) =>
  c.json(
    await staffShops(c.env, c.var.staff, {
      status: pick(c.req.query("status"), ["active", "suspended"]),
      q: c.req.query("q")?.slice(0, 80),
    }),
  ),
);

staffMarket.post("/shops/:id/suspend", ...moderation, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ reason: string }>(c, reasonSpec);
  return c.json(await suspendShop(c.env, c.var.staff, id, true, dto.reason));
});

staffMarket.post("/shops/:id/restore", ...moderation, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ reason: string }>(c, reasonSpec);
  return c.json(await suspendShop(c.env, c.var.staff, id, false, dto.reason));
});

staffMarket.get("/products", ...anyStaff, async (c) =>
  c.json(
    await staffProducts(c.env, c.var.staff, {
      status: pick(c.req.query("status"), ["visible", "hidden", "reported"]),
      q: c.req.query("q")?.slice(0, 80),
    }),
  ),
);

staffMarket.post("/products/:id/hide", ...moderation, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ reason: string }>(c, reasonSpec);
  return c.json(await hideProduct(c.env, c.var.staff, id, true, dto.reason));
});

staffMarket.post("/products/:id/show", ...moderation, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ reason: string }>(c, reasonSpec);
  return c.json(await hideProduct(c.env, c.var.staff, id, false, dto.reason));
});

staffMarket.get("/reports", ...anyStaff, async (c) =>
  c.json(await staffReports(c.env, c.var.staff, c.req.query("done") !== "1")),
);

staffMarket.post("/reports/:id/resolve", ...moderation, async (c) =>
  c.json(await resolveReport(c.env, c.var.staff, uuidParam(c.req.param("id")))),
);

staffMarket.post("/reports/:id/ask", ...moderation, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ question: string }>(c, { question: { rules: [isString, maxLength(500), matches(/\S{3,}/)] } });
  return c.json(await askShop(c.env, c.var.staff, id, dto.question.trim()));
});

staffMarket.get("/categories", ...anyStaff, async (c) =>
  c.json(
    await prismaFor(c.env).marketCategory.findMany({
      orderBy: [{ position: "asc" }, { name: "asc" }],
      include: { _count: { select: { products: true } } },
    }),
  ),
);

const categorySpec = (partial: boolean): Spec => ({
  ...(partial ? {} : { id: { rules: [isString, matches(/^[a-z0-9-]{2,40}$/)] } }),
  name: { optional: partial, rules: [isString, minLength(2), maxLength(40)] },
  emoji: { optional: true, rules: [isString, maxLength(8)] },
  position: { optional: true, rules: [isInt, min(0), max(1000)] },
  active: { optional: true, rules: [isBoolean] },
});

staffMarket.post("/categories", requireStaff(["SUPER_ADMIN"]), requireModule("MARKETPLACE"), async (c) => {
  const dto = await body<{ id: string; name: string; emoji?: string | null; position?: number; active?: boolean }>(c, categorySpec(false));
  const now = new Date();
  const created = {
    id: dto.id,
    name: dto.name.trim(),
    emoji: dto.emoji?.trim() || null,
    position: dto.position ?? 0,
    active: dto.active ?? true,
    createdAt: now,
    updatedAt: now,
  };
  try {
    await c.env.DB.batch([
      insertStatement(c.env, "MarketCategory", created),
      auditStatement(
        c.env,
        { actor: c.var.staff, action: "market.category.create", entity: "MarketCategory", entityId: dto.id, after: created },
        {},
        now,
      ),
    ]);
  } catch (e) {
    if (isUnique(e)) fail(409, "Cette catégorie existe déjà");
    throw e;
  }
  return c.json(created, 201);
});

staffMarket.patch("/categories/:id", requireStaff(["SUPER_ADMIN"]), requireModule("MARKETPLACE"), async (c) => {
  const id = c.req.param("id");
  const dto = await body<{ name?: string; emoji?: string | null; position?: number; active?: boolean }>(c, categorySpec(true));
  const db = prismaFor(c.env);
  const before = await db.marketCategory.findUnique({ where: { id } });
  if (!before) fail(404, "Catégorie introuvable");
  const after = await db.marketCategory.update({
    where: { id },
    data: {
      name: dto.name?.trim(),
      emoji: dto.emoji === undefined ? undefined : dto.emoji?.trim() || null,
      position: dto.position,
      active: dto.active,
    },
  });
  await auditStatement(c.env, {
    actor: c.var.staff,
    action: "market.category.update",
    entity: "MarketCategory",
    entityId: id,
    before,
    after,
  }).run();
  return c.json(after);
});
