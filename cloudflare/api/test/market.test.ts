import { env, SELF } from "cloudflare:test";
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prismaFor } from "../src/db";
import { syncOpenDeliveries } from "../src/zedeka";
import { makeUser, tokenFor } from "./helpers";

// Lot 8a: the Marché (shops, products, orders on WhatsApp, moderation) and
// the deliveries by Zedeka.

async function call(method: string, path: string, token?: string, body?: unknown, ip?: string) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(ip ? { "cf-connecting-ip": ip } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const db = () => prismaFor(env);
const setModule = (key: string, enabled: boolean) =>
  db().platformModule.upsert({ where: { key }, create: { key, enabled }, update: { enabled } });

async function seller() {
  const { user, email } = await makeUser();
  await db().userProfile.create({ data: { userId: user.id, type: "ADVERTISER", level: 1 } });
  return { user, token: await tokenFor(email) };
}

async function staff(role = "SUPER_ADMIN") {
  const { user, email } = await makeUser({ staffRole: role });
  return { user, token: await tokenFor(email) };
}

// A tiny PNG: the signature and the start of a header are enough to sniff.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1]);

async function upload(token: string, bytes: Uint8Array = PNG, name = "photo.png") {
  const form = new FormData();
  form.append("file", new File([bytes], name, { type: "image/png" }));
  const res = await SELF.fetch("https://api.test/me/market/images", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  return { status: res.status, body: (await res.json()) as any };
}

const slug = () => `boutique-${crypto.randomUUID().slice(0, 8)}`;
const LOME = { latitude: 6.1319, longitude: 1.2228 };
const KARA = { latitude: 9.5511, longitude: 1.1861 };

async function category() {
  const id = `cat-${crypto.randomUUID().slice(0, 8)}`;
  await db().marketCategory.create({ data: { id, name: `Mode ${id}` } });
  return id;
}

/** A seller with a shop and one published product. */
async function shopWithProduct(product: Record<string, unknown> = {}, shop: Record<string, unknown> = {}) {
  const s = await seller();
  const saved = await call("PUT", "/me/market/shop", s.token, {
    name: "Chez Ama",
    slug: slug(),
    country: "TG",
    city: "Lomé",
    whatsapp: "90 11 22 33",
    ...shop,
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const image = await upload(s.token);
  const created = await call("POST", "/me/market/products", s.token, {
    name: "Sac en cuir",
    price: 12_000,
    images: [image.body.id],
    categoryId: await category(),
    published: true,
    ...product,
  });
  expect(created.status).toBe(201);
  return { ...s, shop: saved.body, product: created.body };
}

beforeEach(async () => {
  await setModule("MARKETPLACE", true);
  for (const code of ["TG", "BJ"]) {
    await db().allowedCountry.upsert({ where: { code }, create: { code }, update: { enabled: true } });
  }
});

describe("the seller's shop", () => {
  it("stays hidden while the module is off", async () => {
    await setModule("MARKETPLACE", false);
    const res = await call("GET", "/market/products");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("MODULE_OFF");
  });

  it("lets only advertisers open a shop, with a free and allowed link", async () => {
    const { email } = await makeUser();
    const creator = await tokenFor(email);
    const shop = { name: "Chez Ama", country: "TG", whatsapp: "90 11 22 33" };
    expect((await call("PUT", "/me/market/shop", creator, shop)).status).toBe(403);

    const a = await seller();
    const link = slug();
    const saved = await call("PUT", "/me/market/shop", a.token, { ...shop, slug: link, tiktok: "@chez.ama" });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ slug: link, whatsapp: "+22890112233", tiktok: "chez.ama", zedekaAvailable: false });

    const b = await seller();
    const taken = await call("PUT", "/me/market/shop", b.token, { ...shop, slug: link });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe("SLUG_TAKEN");
    expect((await call("PUT", "/me/market/shop", b.token, { ...shop, slug: "admin" })).status).toBe(400);
    expect((await call("PUT", "/me/market/shop", b.token, { ...shop, slug: "Pas Bon" })).status).toBe(400);
    expect((await call("PUT", "/me/market/shop", b.token, { ...shop, whatsapp: "123456" })).status).toBe(400);

    const mine = await call("GET", "/me/market/shop", a.token);
    expect(mine.body.shop.slug).toBe(link);
    expect(mine.body.stats).toEqual({ products: 0, published: 0, orders30d: 0, views: 0 });
  });

  it("keeps the pictures on R2 and serves them publicly", async () => {
    const s = await seller();
    const image = await upload(s.token);
    expect(image.status).toBe(201);
    const res = await SELF.fetch(`https://api.test/files/shop/${image.body.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toContain("public");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);

    const text = await upload(s.token, new TextEncoder().encode("not a picture at all"), "x.png");
    expect(text.status).toBe(400);

    // Someone else's picture cannot be used as a logo.
    const other = await seller();
    const shop = { name: "Autre", country: "TG", whatsapp: "90 11 22 34", logoId: image.body.id };
    expect((await call("PUT", "/me/market/shop", other.token, shop)).status).toBe(400);
  });

  it("publishes a product only with a shop, a photo and a category", async () => {
    const s = await seller();
    const draft = await call("POST", "/me/market/products", s.token, { name: "Robe", price: 8_000, published: true });
    expect(draft.status).toBe(400);
    expect(draft.body.message).toContain("boutique");

    await call("PUT", "/me/market/shop", s.token, { name: "Robes", country: "TG", whatsapp: "90 11 22 35", slug: slug() });
    const kept = await call("POST", "/me/market/products", s.token, {
      name: "Robe",
      price: 8_000,
      variants: [{ name: " Taille ", values: ["M", "M", " L "] }],
    });
    expect(kept.status, JSON.stringify(kept.body)).toBe(201);
    expect(kept.body.variants).toEqual([{ name: "Taille", values: ["M", "L"] }]);

    const noPhoto = await call("PATCH", `/me/market/products/${kept.body.id}`, s.token, { published: true });
    expect(noPhoto.body.message).toContain("photo");
    const image = await upload(s.token);
    const noCategory = await call("PATCH", `/me/market/products/${kept.body.id}`, s.token, { published: true, images: [image.body.id] });
    expect(noCategory.body.message).toContain("catégorie");
    const unknown = await call("PATCH", `/me/market/products/${kept.body.id}`, s.token, { categoryId: "nope" });
    expect(unknown.status).toBe(400);
    const published = await call("PATCH", `/me/market/products/${kept.body.id}`, s.token, {
      published: true,
      images: [image.body.id],
      categoryId: await category(),
    });
    expect(published.status).toBe(200);
    expect(published.body).toMatchObject({ published: true, images: [{ id: image.body.id }] });

    const list = await call("GET", "/me/market/products", s.token);
    expect(list.body.map((p: any) => p.id)).toEqual([kept.body.id]);
    // Unknown fields are refused.
    expect((await call("POST", "/me/market/products", s.token, { name: "X", price: 1, color: "red" })).status).toBe(400);
  });
});

describe("the public Marché", () => {
  it("lists visible products with filters, the city whatever its case", async () => {
    const a = await shopWithProduct({ name: "Pagne wax rouge", price: 5_000 }, { city: "Kpalimé", country: "TG" });
    const b = await shopWithProduct({ name: "Pagne bleu", price: 30_000 }, { city: "Cotonou", country: "BJ", whatsapp: "+229 01 97 00 00 00" });

    const byCity = await call("GET", "/market/products?city=KPALIMÉ");
    expect(byCity.status).toBe(200);
    const ids = byCity.body.items.map((p: any) => p.id);
    expect(ids).toContain(a.product.id);
    expect(ids).not.toContain(b.product.id);

    const search = await call("GET", "/market/products?q=PAGNE&min=10000");
    expect(search.body.items.map((p: any) => p.id)).toEqual(expect.arrayContaining([b.product.id]));
    expect(search.body.items.map((p: any) => p.id)).not.toContain(a.product.id);

    const country = await call("GET", "/market/products?country=bj");
    expect(country.body.items.every((p: any) => p.shop.country === "BJ")).toBe(true);
    expect((await call("GET", "/market/products?sort=nope")).status).toBe(400);

    const page = await call("GET", `/market/products/${a.product.id}`);
    expect(page.body).toMatchObject({ name: "Pagne wax rouge", zedeka: false, live: null, shop: { slug: a.shop.slug } });
    expect((await db().liveProduct.findUniqueOrThrow({ where: { id: a.product.id } })).views).toBe(1);

    const shop = await call("GET", `/market/shops/${a.shop.slug.toUpperCase()}`);
    expect(shop.body.products.map((p: any) => p.id)).toEqual([a.product.id]);
    expect(shop.body.whatsappUrl).toMatch(/^https:\/\/wa\.me\/22890112233\?text=/);

    const categories = await call("GET", "/market/categories");
    expect(categories.body.find((c: any) => c.id === a.product.categoryId).count).toBe(1);
    const stats = await call("GET", "/market/stats");
    expect(stats.body.products).toBeGreaterThanOrEqual(2);
  });

  it("gives buyers a code for the shop's WhatsApp, within the stock and the hourly limit", async () => {
    const s = await shopWithProduct({ stock: 2, variants: [{ name: "Couleur", values: ["Noir", "Marron"] }] });
    const path = `/market/products/${s.product.id}/order`;
    expect((await call("POST", path, undefined, {})).body.message).toBe("Choisis : couleur");
    expect((await call("POST", path, undefined, { variant: "Noir", quantity: 3 })).body.message).toBe("Il n’en reste que 2");

    const ip = `10.0.${Math.floor(Math.random() * 250)}.1`;
    const ordered = await call("POST", path, undefined, { variant: "Noir", quantity: 2 }, ip);
    expect(ordered.status).toBe(200);
    expect(ordered.body).toMatchObject({ delivery: false, total: 24_000 });
    expect(ordered.body.code).toMatch(/^[A-Z0-9]{7}$/);
    expect(ordered.body.whatsappUrl).toContain(encodeURIComponent(ordered.body.code));
    expect((await db().liveProduct.findUniqueOrThrow({ where: { id: s.product.id } })).orders).toBe(1);

    const orders = await call("GET", "/me/market/orders", s.token);
    expect(orders.body).toHaveLength(1);
    expect(orders.body[0]).toMatchObject({ code: ordered.body.code, variant: "Noir", quantity: 2, delivery: null });

    for (let i = 1; i < 20; i++) {
      await db().marketInquiry.create({
        data: {
          code: `T${crypto.randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}`,
          shopId: s.shop.id,
          productId: s.product.id,
          name: "x",
          unitPrice: 1,
          ipHash: (await db().marketInquiry.findFirstOrThrow({ where: { code: ordered.body.code } })).ipHash,
        },
      });
    }
    expect((await call("POST", path, undefined, { variant: "Noir" }, ip)).status).toBe(429);
  });

  it("shows buyers the shop's hours, delivery and exchange, kept when an older app saves the shop", async () => {
    const s = await shopWithProduct({}, { hours: "Lundi à samedi, 9 h à 18 h", deliveryInfo: "Lomé 1 000 F", deliveryDelay: " ", exchangePolicy: "Sous 3 jours" });
    const terms = { hours: "Lundi à samedi, 9 h à 18 h", deliveryInfo: "Lomé 1 000 F", deliveryDelay: null, exchangePolicy: "Sous 3 jours" };
    expect((await call("GET", `/market/products/${s.product.id}`)).body.terms).toEqual(terms);
    await call("PUT", "/me/market/shop", s.token, { name: "Chez Ama", country: "TG", city: "Lomé", whatsapp: "90 11 22 33", exchangePolicy: null });
    expect((await call("GET", `/market/shops/${s.shop.slug}`)).body.terms).toEqual({ ...terms, exchangePolicy: null });
    expect((await call("GET", "/market/stats")).body.cities).toContain("Lomé");
  });

  it("lets the shop close an order it settled on WhatsApp, and open it again", async () => {
    const s = await shopWithProduct();
    await call("POST", `/market/products/${s.product.id}/order`, undefined, {});
    const [order] = (await call("GET", "/me/market/orders", s.token)).body;
    expect(order).toMatchObject({ state: "WHATSAPP", imageUrl: s.product.images[0].url });
    const path = `/me/market/orders/${order.id}`;
    expect((await call("PATCH", path, s.token, { state: "DELIVERED" })).body.state).toBe("DELIVERED");
    expect((await call("PATCH", path, s.token, { state: "CANCELLED" })).body).toMatchObject({ state: "CANCELLED", handedOverAt: null });
    expect((await call("PATCH", path, s.token, { state: "OPEN" })).body.state).toBe("WHATSAPP");
    expect((await call("PATCH", path, s.token, { state: "WHATSAPP" })).status).toBe(400);
    const other = await seller();
    expect((await call("PATCH", path, other.token, { state: "CANCELLED" })).status).toBe(404);
  });

  it("takes reports and lets moderation hide, suspend and resolve them with a journal", async () => {
    const s = await shopWithProduct();
    expect((await call("POST", "/market/reports", undefined, { productId: s.product.id, reason: "Contrefaçon" })).status).toBe(200);

    const finance = await staff("FINANCE");
    expect((await call("POST", `/staff/market/products/${s.product.id}/hide`, finance.token, { reason: "Contrefaçon" })).status).toBe(403);
    const admin = await staff();
    const reports = await call("GET", "/staff/market/reports", admin.token);
    const open = reports.body.find((r: any) => r.product?.id === s.product.id);
    expect(open).toMatchObject({ reason: "Contrefaçon", shop: { id: s.shop.id } });

    const hidden = await call("POST", `/staff/market/products/${s.product.id}/hide`, admin.token, { reason: "Contrefaçon" });
    expect(hidden.body.hiddenReason).toBe("Contrefaçon");
    expect((await call("GET", `/market/products/${s.product.id}`)).status).toBe(404);
    await call("POST", `/staff/market/products/${s.product.id}/show`, admin.token, { reason: "Vérifié" });
    expect((await call("GET", `/market/products/${s.product.id}`)).status).toBe(200);

    await call("POST", `/staff/market/shops/${s.shop.id}/suspend`, admin.token, { reason: "Arnaques" });
    expect((await call("GET", `/market/shops/${s.shop.slug}`)).status).toBe(404);
    const suspended = await call("GET", "/staff/market/shops?status=suspended", admin.token);
    expect(suspended.body.find((x: any) => x.id === s.shop.id)).toMatchObject({ suspendReason: "Arnaques", openReports: 1 });

    await call("POST", `/staff/market/reports/${open.id}/resolve`, admin.token);
    await call("POST", `/staff/market/reports/${open.id}/resolve`, admin.token);
    const journal = await db().auditLog.findMany({ where: { entityId: { in: [s.product.id, s.shop.id, open.id] } } });
    expect(journal.map((j) => j.action).sort()).toEqual([
      "market.product.hide",
      "market.product.show",
      "market.report.resolve",
      "market.shop.suspend",
    ]);
  });

  it("lets only super admins edit the categories", async () => {
    const moderator = await staff("MODERATOR");
    const id = `cat-${crypto.randomUUID().slice(0, 8)}`;
    expect((await call("POST", "/staff/market/categories", moderator.token, { id, name: "Beauté" })).status).toBe(403);
    const admin = await staff();
    expect((await call("POST", "/staff/market/categories", admin.token, { id, name: "Beauté", emoji: "💄" })).status).toBe(201);
    expect((await call("POST", "/staff/market/categories", admin.token, { id, name: "Beauté" })).status).toBe(409);
    expect((await call("PATCH", `/staff/market/categories/${id}`, admin.token, { active: false })).status).toBe(200);
    expect((await call("GET", "/market/categories")).body.some((c: any) => c.id === id)).toBe(false);
  });
});

// --- Zedeka -------------------------------------------------------------------------

/** Zedeka's partner API, in memory, behind globalThis.fetch. */
class FakeZedeka {
  deliveries = new Map<string, any>();
  sent: any[] = [];

  handle(url: URL, init?: RequestInit) {
    const path = url.pathname.replace("/api/partenaires/v1", "");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path === "/livraisons" && init?.method === "POST") {
      this.sent.push(body);
      const d = {
        ref: body.ref,
        code: `ZD-${this.deliveries.size + 1}`,
        status: "pending",
        acceptBy: new Date(Date.now() + 900_000).toISOString(),
        courier: null,
        fee: 700,
        cashToCollect: body.codAmount + 700,
        codAmount: body.codAmount,
        pickedUpAt: null,
        deliveredAt: null,
        cancelledAt: null,
        reason: null,
      };
      this.deliveries.set(body.ref, d);
      return d;
    }
    const ref = decodeURIComponent(path.split("/")[2]);
    if (path.endsWith("/annuler")) return this.move(ref, "cancelled", body?.reason);
    return this.deliveries.get(ref);
  }

  move(ref: string, status: string, reason?: string) {
    const d = this.deliveries.get(ref);
    const now = new Date().toISOString();
    Object.assign(d, {
      status,
      courier: status === "pending" ? null : { firstName: "Komi" },
      pickedUpAt: status === "picked_up" ? now : d.pickedUpAt,
      deliveredAt: status === "delivered" ? now : d.deliveredAt,
      cancelledAt: status === "cancelled" ? now : d.cancelledAt,
      reason: reason ?? d.reason,
    });
    return d;
  }
}

describe("deliveries by Zedeka", () => {
  let fake: FakeZedeka;
  beforeEach(async () => {
    await setModule("ZEDEKA", true);
    fake = new FakeZedeka();
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host !== "zedeka.test") return real(input, init);
      const found = fake.handle(url, init);
      return found ? Response.json(found) : Response.json({ error: "Introuvable" }, { status: 404 });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const zedekaShop = { zedeka: true, pickupAddress: "Marché de Bè", pickupLatitude: 6.13, pickupLongitude: 1.23 };
  const buyer = { name: "Kossi", phone: "91 22 33 44", address: "Rue des Cocotiers, Bè", ...LOME };

  it("sends a confirmed order, then credits the shop once when delivered", async () => {
    // A pickup point out of Lomé is refused.
    const out = await seller();
    const far = await call("PUT", "/me/market/shop", out.token, {
      name: "Kara",
      country: "TG",
      whatsapp: "90 11 22 36",
      ...zedekaShop,
      pickupLatitude: KARA.latitude,
      pickupLongitude: KARA.longitude,
    });
    expect(far.status).toBe(400);

    const s = await shopWithProduct({}, zedekaShop);
    expect((await call("GET", `/market/products/${s.product.id}`)).body.zedeka).toBe(true);
    const path = `/market/products/${s.product.id}/order`;
    expect((await call("POST", path, undefined, { delivery: { ...buyer, ...KARA } })).status).toBe(400);
    const ordered = await call("POST", path, undefined, { quantity: 2, delivery: buyer });
    expect(ordered.body.delivery).toBe(true);
    const inquiry = await db().marketInquiry.findFirstOrThrow({ where: { code: ordered.body.code } });
    expect(inquiry).toMatchObject({ buyerPhone: "+22891223344", buyerName: "Kossi" });

    const other = await seller();
    expect((await call("POST", `/me/market/orders/${inquiry.id}/delivery`, other.token)).status).toBe(404);
    const sent = await call("POST", `/me/market/orders/${inquiry.id}/delivery`, s.token);
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ status: "PENDING", codAmount: 24_000, cashToCollect: 24_700 });
    expect(fake.sent[0]).toMatchObject({ ref: `${ordered.body.code}-1`, codAmount: 24_000, payer: "CUSTOMER" });
    expect((await call("POST", `/me/market/orders/${inquiry.id}/delivery`, s.token)).status).toBe(409);

    // Tracking needs the phone given with the order.
    expect((await call("POST", "/market/orders/track", undefined, { code: ordered.body.code, phone: "90000000" })).status).toBe(404);
    const tracked = await call("POST", "/market/orders/track", undefined, { code: ordered.body.code, phone: "+228 91 22 33 44" });
    expect(tracked.body).toMatchObject({ total: 24_000, delivery: { status: "PENDING" } });

    const ref = `${ordered.body.code}-1`;
    fake.move(ref, "accepted");
    expect(await syncOpenDeliveries(env)).toBeGreaterThanOrEqual(1);
    fake.move(ref, "delivered");
    // The webhook and the sync arrive together: one credit.
    const raw = JSON.stringify({ event: "delivery.updated", delivery: { ref } });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = "sha256=" + createHmac("sha256", "zedeka-test-secret").update(`${ts}.${raw}`).digest("hex");
    const hook = () =>
      SELF.fetch("https://api.test/webhooks/zedeka", {
        method: "POST",
        headers: { "content-type": "application/json", "x-zedeka-timestamp": ts, "x-zedeka-signature": sig },
        body: raw,
      });
    const [first, second] = await Promise.all([hook(), syncOpenDeliveries(env)]);
    expect(first.status).toBe(200);
    expect(second).toBeGreaterThanOrEqual(0);
    expect((await hook()).status).toBe(200);

    const earnings = await db().transaction.findMany({ where: { userId: s.user.id, type: "EARNING" } });
    expect(earnings).toHaveLength(1);
    expect(earnings[0].amount).toBe(24_000);
    expect(earnings[0].availableAt.getTime()).toBeGreaterThan(Date.now() + 2 * 86_400_000);
    // A late "cancelled" never reopens it.
    fake.move(ref, "cancelled");
    expect((await hook()).status).toBe(200);
    expect((await db().marketDelivery.findUniqueOrThrow({ where: { ref } })).status).toBe("DELIVERED");

    // What Zedeka owes Viewzo, marked paid by finance.
    const finance = await staff("FINANCE");
    const due = await call("GET", "/staff/market/deliveries?filter=due", finance.token);
    const row = due.body.deliveries.find((d: any) => d.ref === ref);
    expect(row).toMatchObject({ status: "DELIVERED", cashToCollect: 24_700 });
    const moderator = await staff("MODERATOR");
    expect((await call("POST", `/staff/market/deliveries/${row.id}/remitted`, moderator.token, { paid: true })).status).toBe(403);
    const paid = await call("POST", `/staff/market/deliveries/${row.id}/remitted`, finance.token, { paid: true });
    expect(paid.body.remittedAt).not.toBeNull();
    expect(await db().auditLog.count({ where: { entityId: row.id, action: "market.delivery.remitted" } })).toBe(1);
  });

  it("lets the shop cancel, and send again after a release", async () => {
    const s = await shopWithProduct({}, zedekaShop);
    const ordered = await call("POST", `/market/products/${s.product.id}/order`, undefined, { delivery: buyer });
    const inquiry = await db().marketInquiry.findFirstOrThrow({ where: { code: ordered.body.code } });
    const path = `/me/market/orders/${inquiry.id}/delivery`;
    const state = async () => (await call("GET", "/me/market/orders", s.token)).body[0].state;
    const close = (to: string) => call("PATCH", `/me/market/orders/${inquiry.id}`, s.token, { state: to });
    expect(await state()).toBe("TO_CONFIRM");
    // An order the shop cancelled is not sent; opened again, it can be.
    expect((await close("CANCELLED")).status).toBe(200);
    expect((await call("POST", path, s.token)).status).toBe(409);
    await close("OPEN");
    await call("POST", path, s.token);
    expect(await state()).toBe("DELIVERING");
    expect((await close("CANCELLED")).status).toBe(409);
    const cancelled = await call("POST", `${path}/cancel`, s.token);
    expect(cancelled.body.status).toBe("CANCELLED");
    expect(await state()).toBe("TO_CONFIRM");
    expect((await call("POST", `${path}/cancel`, s.token)).status).toBe(409);

    const again = await call("POST", path, s.token);
    expect(again.body.status).toBe("PENDING");
    fake.move(`${ordered.body.code}-2`, "released");
    await syncOpenDeliveries(env);
    const notes = await db().notification.findMany({ where: { userId: s.user.id } });
    expect(notes.map((n) => n.title)).toEqual(
      expect.arrayContaining([`Livraison ${ordered.body.code} annulée`, `Commande ${ordered.body.code} : aucun livreur Zedeka libre`]),
    );
    expect((await call("POST", path, s.token)).body.status).toBe("PENDING");
    expect(fake.sent.map((x) => x.ref)).toEqual([1, 2, 3].map((n) => `${ordered.body.code}-${n}`));
  });

  it("refuses a webhook with a bad or old signature", async () => {
    const raw = JSON.stringify({ delivery: { ref: "X-1" } });
    const old = String(Math.floor(Date.now() / 1000) - 3600);
    const oldSig = "sha256=" + createHmac("sha256", "zedeka-test-secret").update(`${old}.${raw}`).digest("hex");
    for (const headers of <Record<string, string>[]>[
      { "x-zedeka-timestamp": String(Math.floor(Date.now() / 1000)), "x-zedeka-signature": "sha256=00" },
      { "x-zedeka-timestamp": old, "x-zedeka-signature": oldSig },
      {},
    ]) {
      const res = await SELF.fetch("https://api.test/webhooks/zedeka", { method: "POST", headers, body: raw });
      expect(res.status).toBe(403);
    }
  });
});
