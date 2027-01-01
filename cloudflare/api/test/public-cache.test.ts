import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { setCountriesCacheMs } from "../src/countries";
import { setModuleCacheMs } from "../src/modules";
import worker from "../src/index";
import { makeUser, tokenFor } from "./helpers";

// src/public-cache.ts: public reads kept by Cloudflare's cache with PUBLIC_CACHE=on.

const db = () => prismaFor(env);
const setModule = (key: string, enabled: boolean) =>
  db().platformModule.upsert({ where: { key }, create: { key, enabled }, update: { enabled } });

// Each test on its own host: entries of one test never answer another.
let host = "";
beforeEach(async () => {
  host = `https://cache-${crypto.randomUUID().slice(0, 8)}.test`;
  setCountriesCacheMs(0);
  setModuleCacheMs(0);
  await setModule("MARKETPLACE", true);
  await db().allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
});

async function get(path: string, on = true, init: RequestInit = {}) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${host}${path}`, init), { ...env, PUBLIC_CACHE: on ? "on" : undefined }, ctx);
  const text = await res.text();
  await waitOnExecutionContext(ctx);
  return { res, status: res.status, body: text ? JSON.parse(text) : null, cache: res.headers.get("x-viewzo-cache") };
}

async function call(method: string, path: string, token: string, body?: unknown) {
  const res = await worker.fetch(
    new Request(`${host}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    createExecutionContext(),
  );
  return { status: res.status, body: (await res.json()) as any };
}

describe("public cache", () => {
  it("changes nothing when off", async () => {
    const first = await get("/countries", false);
    const second = await get("/countries", false);
    expect(first.status).toBe(200);
    expect(first.cache).toBeNull();
    expect(second.cache).toBeNull();
  });

  it("answers the second read from the cache, with CORS and without any cookie", async () => {
    const origin = { headers: { origin: "http://localhost:3000" } };
    const first = await get("/countries", true, origin);
    expect(first.cache).toBe("MISS");
    expect(first.body).toContain("TG");

    // Changed in D1: the cached answer stays until it expires.
    const code = "BJ";
    await db().allowedCountry.upsert({ where: { code }, create: { code, enabled: false }, update: { enabled: false } });
    await db().allowedCountry.update({ where: { code }, data: { enabled: true } });
    const second = await get("/countries", true, origin);
    expect(second.cache).toBe("HIT");
    expect(second.body).toEqual(first.body);
    expect(second.res.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
    expect(second.res.headers.get("set-cookie")).toBeNull();
    await db().allowedCountry.update({ where: { code }, data: { enabled: false } });
  });

  it("shares one entry whatever the order of the parameters", async () => {
    expect((await get("/market/products?sort=recent&page=1")).cache).toBe("MISS");
    expect((await get("/market/products?page=1&sort=recent")).cache).toBe("HIT");
    expect((await get("/market/products?page=2&sort=recent")).cache).toBe("MISS");
  });

  it("never keeps an error, a module switched off included", async () => {
    await setModule("MARKETPLACE", false);
    const off = await get("/market/categories");
    expect(off.status).toBe(404);
    expect(off.cache).toBeNull();
    await setModule("MARKETPLACE", true);
    const on = await get("/market/categories");
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.cache).toBe("MISS");

    // And a module switched off after the answer was kept: closed at once.
    await setModule("MARKETPLACE", false);
    expect((await get("/market/categories")).status).toBe(404);
  });

  it("counts every visit of a product, even from the cache", async () => {
    const { user, email } = await makeUser();
    await db().userProfile.create({ data: { userId: user.id, type: "ADVERTISER", level: 1 } });
    const token = await tokenFor(email);
    const shop = await call("PUT", "/me/market/shop", token, {
      name: "Chez Ama",
      slug: `boutique-${crypto.randomUUID().slice(0, 8)}`,
      country: "TG",
      whatsapp: "90 11 22 33",
    });
    expect(shop.status).toBe(200);
    const form = new FormData();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1]);
    form.append("file", new File([png], "photo.png", { type: "image/png" }));
    const image = (await (
      await worker.fetch(
        new Request(`${host}/me/market/images`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: form }),
        env,
        createExecutionContext(),
      )
    ).json()) as { id: string };
    const categoryId = `cat-${crypto.randomUUID().slice(0, 8)}`;
    await db().marketCategory.create({ data: { id: categoryId, name: `Mode ${categoryId}` } });
    const product = await call("POST", "/me/market/products", token, {
      name: "Sac en cuir",
      price: 12_000,
      images: [image.id],
      categoryId,
      published: true,
    });
    expect(product.status).toBe(201);

    const first = await get(`/market/products/${product.body.id}`);
    const second = await get(`/market/products/${product.body.id}`);
    expect([first.cache, second.cache]).toEqual(["MISS", "HIT"]);
    expect(second.body.id).toBe(product.body.id);
    const row = await db().liveProduct.findUniqueOrThrow({ where: { id: product.body.id } });
    expect(row.views).toBe(2);

    // An unknown product: 404, not counted, not kept.
    const missing = await get(`/market/products/${crypto.randomUUID()}`);
    expect(missing.status).toBe(404);
    expect(missing.cache).toBeNull();
  });
});
