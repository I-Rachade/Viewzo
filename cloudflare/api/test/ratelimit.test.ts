import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { HTTPException } from "hono/http-exception";
import { limit } from "../src/ratelimit";

// The limits count per person first, per address only as a wide net, so
// that thousands of subscribers behind one operator address (CGNAT) are not
// blocked together. Fake limiters stand in for Cloudflare's binding.

function fakeLimiter(max: number) {
  const counts = new Map<string, number>();
  return {
    counts,
    limit: async ({ key }: { key: string }) => {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { success: n <= max };
    },
  };
}

function setup() {
  const limiters = {
    SEND_CODE_LIMIT: fakeLimiter(5),
    SEND_CODE_IP_LIMIT: fakeLimiter(30),
    GLOBAL_LIMIT: fakeLimiter(600),
    GLOBAL_IP_LIMIT: fakeLimiter(3000),
  };
  const env = { DEFAULT_REGION: "TG", ...limiters } as unknown as Env;
  const app = new Hono<{ Bindings: Env }>();
  app.onError((err) => (err instanceof HTTPException ? err.getResponse() : new Response("boom", { status: 500 })));
  app.use("*", limit("GLOBAL_LIMIT"));
  app.post("/code", limit("SEND_CODE_LIMIT"), async (c) => {
    // The route still reads its body after the limiter did.
    const body = (await c.req.json()) as { identifier: string };
    return c.json({ sentTo: body.identifier });
  });
  app.get("/page", (c) => c.json({ ok: true }));
  const send = (identifier: string, ip = "41.207.0.1") =>
    app.request(
      "/code",
      {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": ip },
        body: JSON.stringify({ identifier }),
      },
      env,
    );
  return { app, env, limiters, send };
}

describe("limits per person, with a net per address", () => {
  it("lets 25 different people behind one address ask for a code", async () => {
    const { send } = setup();
    for (let i = 0; i < 25; i++) {
      const res = await send(`+228 90 00 00 ${String(i).padStart(2, "0")}`);
      expect(res.status).toBe(200);
    }
  });

  it("still stops one number after 5 codes a minute, from any address", async () => {
    const { send } = setup();
    for (let i = 0; i < 5; i++) expect((await send("+22890000000", `41.207.0.${i}`)).status).toBe(200);
    expect((await send("+22890000000", "41.207.0.99")).status).toBe(429);
  });

  it("counts one number written three ways as one person", async () => {
    const { send } = setup();
    for (const written of ["+228 90 00 00 00", "0022890000000", "90000000", "+22890000000", "90 00 00 00"]) {
      expect((await send(written)).status).toBe(200);
    }
    expect((await send("+22890000000")).status).toBe(429);
  });

  it("stops one address that changes the number every time, past the net", async () => {
    const { send } = setup();
    for (let i = 0; i < 30; i++) expect((await send(`+2289${String(i).padStart(7, "0")}`)).status).toBe(200);
    expect((await send("+22899999999")).status).toBe(429);
  });

  it("keeps no number or token in clear in the keys", async () => {
    const { send, limiters } = setup();
    await send("+22890000000");
    const keys = [...limiters.SEND_CODE_LIMIT.counts.keys()];
    expect(keys).toHaveLength(1);
    expect(keys[0]).not.toContain("22890000000");
  });

  it("lets anonymous visitors of one address browse past the strict global number", async () => {
    const { app, env } = setup();
    for (let i = 0; i < 700; i++) {
      const res = await app.request("/page", { headers: { "cf-connecting-ip": "41.207.0.1" } }, env);
      expect(res.status).toBe(200);
    }
  });

  it("counts a signed-in person by token for the global limit", async () => {
    const { app, env } = setup();
    const get = (token: string) =>
      app.request("/page", { headers: { "cf-connecting-ip": "41.207.0.1", authorization: `Bearer ${token}` } }, env);
    for (let i = 0; i < 600; i++) expect((await get("a")).status).toBe(200);
    expect((await get("a")).status).toBe(429);
    expect((await get("b")).status).toBe(200);
  });

  it("does nothing when limits are off (tests, local)", async () => {
    const { app, env } = setup();
    const off = { ...env, RATE_LIMITS: "off" } as Env;
    for (let i = 0; i < 10; i++) {
      const res = await app.request(
        "/code",
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "+22890000000" }) },
        off,
      );
      expect(res.status).toBe(200);
    }
  });
});
