import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { report, setAlertWriteEvery } from "../src/alerts";
import { prismaFor } from "../src/db";
import { isModuleEnabled, setModuleCacheMs } from "../src/modules";
import { isSessionActive, revokeSession, setSessionMemoryMs } from "../src/sessions";
import { makeUser, tokenFor } from "./helpers";

// Phase 2: fewer D1 queries per request, without loosening any check.

const me = (token: string) => SELF.fetch("https://api.test/me", { headers: { authorization: `Bearer ${token}` } });

describe("session check in one statement", () => {
  it("accepts an open session and refuses a revoked, expired or outdated one", async () => {
    const { user, email } = await makeUser();
    const token = await tokenFor(email);
    expect((await me(token)).status).toBe(200);

    const db = prismaFor(env);
    const session = await db.session.findFirstOrThrow({ where: { userId: user.id }, orderBy: { createdAt: "desc" } });
    expect(await isSessionActive(env.DB, session.id, user.id, user.tokenVersion)).toBe(true);
    // Another user's id, another token version: refused.
    expect(await isSessionActive(env.DB, session.id, "someone-else", user.tokenVersion)).toBe(false);
    expect(await isSessionActive(env.DB, session.id, user.id, user.tokenVersion + 1)).toBe(false);
    expect(await isSessionActive(env.DB, "no-such-session", user.id, user.tokenVersion)).toBe(false);

    await db.session.update({ where: { id: session.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await me(token)).status).toBe(401);

    await db.session.update({ where: { id: session.id }, data: { expiresAt: new Date(Date.now() + 3600_000) } });
    expect((await me(token)).status).toBe(200);
    await db.user.update({ where: { id: user.id }, data: { tokenVersion: { increment: 1 } } });
    expect((await me(token)).status).toBe(401);
  });

  it("refuses a revoked session", async () => {
    const { user, email } = await makeUser();
    const token = await tokenFor(email);
    await prismaFor(env).session.updateMany({ where: { userId: user.id }, data: { revokedAt: new Date() } });
    expect((await me(token)).status).toBe(401);
  });
});

describe("modules kept in memory", () => {
  beforeEach(() => setModuleCacheMs(30_000));
  afterEach(() => setModuleCacheMs(0));

  it("reads the list once, and forgets it when a super admin switches a module", async () => {
    const db = prismaFor(env);
    await db.platformModule.upsert({
      where: { key: "MARKETPLACE" },
      create: { key: "MARKETPLACE", enabled: true },
      update: { enabled: true },
    });
    expect(await isModuleEnabled(db, "MARKETPLACE")).toBe(true);
    // Changed behind its back: still the remembered value.
    await db.platformModule.update({ where: { key: "MARKETPLACE" }, data: { enabled: false } });
    expect(await isModuleEnabled(db, "MARKETPLACE")).toBe(true);

    const { email } = await makeUser({ staffRole: "SUPER_ADMIN" });
    const res = await SELF.fetch("https://api.test/staff/modules/MARKETPLACE", {
      method: "PATCH",
      headers: { authorization: `Bearer ${await tokenFor(email)}`, "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(res.status).toBe(200);
    expect(await isModuleEnabled(db, "MARKETPLACE")).toBe(false);
  });
});

describe("alerts while D1 is overloaded", () => {
  beforeEach(async () => {
    await env.DB.prepare(`DELETE FROM "OpsAlert"`).run();
    setAlertWriteEvery(60_000);
  });
  afterEach(() => setAlertWriteEvery(0));

  it("writes a problem once a minute and keeps the count of the times in between", async () => {
    const t0 = new Date("2026-12-31T12:00:00Z");
    const at = (s: number) => new Date(t0.getTime() + s * 1000);
    for (let s = 0; s < 50; s++) await report(env, "GET /me", new Error("D1 DB is overloaded"), at(s));
    const first = await env.DB.prepare(`SELECT "count" FROM "OpsAlert" WHERE "key" = 'GET /me'`).first<{ count: number }>();
    expect(first?.count).toBe(1);

    await report(env, "GET /me", new Error("D1 DB is overloaded"), at(61));
    const later = await env.DB.prepare(`SELECT "count" FROM "OpsAlert" WHERE "key" = 'GET /me'`).first<{ count: number }>();
    expect(later?.count).toBe(51);
  });
});

describe("read replicas", () => {
  it("answers through a D1 session and hands back a bookmark when D1_REPLICAS is on", async () => {
    const { default: worker } = await import("../src/index");
    const { createExecutionContext, waitOnExecutionContext } = await import("cloudflare:test");
    const { email } = await makeUser();
    const token = await tokenFor(email);
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request("https://api.test/me", { headers: { authorization: `Bearer ${token}` } }),
      { ...env, D1_REPLICAS: "on" },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    const bookmark = res.headers.get("x-d1-bookmark");
    expect(bookmark).toBeTruthy();
    expect(res.headers.get("set-cookie")).toContain("vz_d1=");

    // Sent back: accepted. Garbage: ignored, the request still works.
    for (const sent of [bookmark!, "not a bookmark!"]) {
      const again = await worker.fetch(
        new Request("https://api.test/me", { headers: { authorization: `Bearer ${token}`, "x-d1-bookmark": sent } }),
        { ...env, D1_REPLICAS: "on" },
        createExecutionContext(),
      );
      expect(again.status).toBe(200);
    }
  });

  it("changes nothing when off", async () => {
    const res = await SELF.fetch("https://api.test/countries");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-d1-bookmark")).toBeNull();
  });
});

describe("session kept in memory 10 s", () => {
  beforeEach(() => setSessionMemoryMs(10_000));
  afterEach(() => setSessionMemoryMs(0));

  it("remembers an open session, and forgets it when this instance revokes it", async () => {
    const { user, email } = await makeUser();
    const token = await tokenFor(email);
    const db = prismaFor(env);
    const session = await db.session.findFirstOrThrow({ where: { userId: user.id }, orderBy: { createdAt: "desc" } });
    expect((await me(token)).status).toBe(200);
    // Revoked behind its back: still open here for at most 10 s.
    await db.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    expect((await me(token)).status).toBe(200);
    // Revoked through the API code: forgotten at once.
    await revokeSession(env, session.id);
    expect((await me(token)).status).toBe(401);
  });
});
