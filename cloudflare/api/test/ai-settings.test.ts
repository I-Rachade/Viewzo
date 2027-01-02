import { env, SELF } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { aiAllowed, forgetAiTotal } from "../src/ai-budget";
import { aiFeatureOn, forgetAiSettings, setAiSettingsCacheMs } from "../src/ai-settings";
import { prismaFor } from "../src/db";
import { login, makeUser } from "./helpers";

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function tokenOf(opts: Parameters<typeof makeUser>[0] = {}) {
  const { email, user } = await makeUser(opts);
  return { token: (await login(email)).body.accessToken as string, user };
}

let admin: Awaited<ReturnType<typeof tokenOf>>;
let moderator: Awaited<ReturnType<typeof tokenOf>>;

beforeAll(async () => {
  admin = await tokenOf({ staffRole: "SUPER_ADMIN" });
  await prismaFor(env).user.update({ where: { id: admin.user.id }, data: { firstName: "Rachade" } });
  moderator = await tokenOf({ staffRole: "MODERATOR" });
});

beforeEach(async () => {
  setAiSettingsCacheMs(0);
  forgetAiTotal();
  await env.DB.prepare(`DELETE FROM "AiSetting"`).run();
});

describe("interrupteurs de l'IA", () => {
  it("tout est allumé tant que personne n'a rien coupé", async () => {
    expect(await aiFeatureOn(env, "live-intent")).toBe(true);
    expect(await aiAllowed(env, "capture")).toBe(true);
    const list = await call("GET", "/staff/ai-settings", admin.token);
    expect(list.status).toBe(200);
    expect(list.body.enabled).toBe(true);
    expect(list.body.features.map((f: { key: string }) => f.key)).toEqual([
      "live-intent",
      "brand-replies",
      "capture",
      "brand-ideas",
      "fraud-capture",
      "eval",
    ]);
    expect(list.body.features.every((f: { enabled: boolean }) => f.enabled)).toBe(true);
  });

  it("une tâche coupée passe sans IA, les autres continuent, et c'est noté au journal", async () => {
    const off = await call("PATCH", "/staff/ai-settings/brand-ideas", admin.token, { enabled: false });
    expect(off).toEqual({ status: 200, body: { feature: "brand-ideas", enabled: false } });
    expect(await aiAllowed(env, "brand-ideas")).toBe(false);
    expect(await aiAllowed(env, "live-intent")).toBe(true);

    const list = await call("GET", "/staff/ai-settings", admin.token);
    expect(list.body.features.find((f: { key: string }) => f.key === "brand-ideas")).toMatchObject({ enabled: false, updatedBy: "Rachade" });
    expect(list.body.log[0]).toMatchObject({ feature: "brand-ideas", enabled: false, by: "Rachade" });

    const journal = await call("GET", "/staff/audit?entity=AiSetting&entityId=brand-ideas", admin.token);
    expect(journal.body[0]).toMatchObject({ action: "ai.disable", before: { enabled: true }, after: { enabled: false } });

    await call("PATCH", "/staff/ai-settings/brand-ideas", admin.token, { enabled: true });
    expect(await aiAllowed(env, "brand-ideas")).toBe(true);
  });

  it("l'interrupteur général coupe toutes les tâches", async () => {
    await call("PATCH", "/staff/ai-settings/ALL", admin.token, { enabled: false });
    for (const f of ["live-intent", "brand-replies", "capture", "brand-ideas", "fraud-capture", "eval"]) {
      expect(await aiAllowed(env, f)).toBe(false);
    }
    expect((await call("GET", "/staff/ai-settings", admin.token)).body.enabled).toBe(false);
  });

  it("réservé aux super admins, et seulement aux tâches connues", async () => {
    expect((await call("GET", "/staff/ai-settings", moderator.token)).status).toBe(403);
    expect((await call("PATCH", "/staff/ai-settings/capture", moderator.token, { enabled: false })).status).toBe(403);
    expect((await call("GET", "/staff/ai-settings")).status).toBe(401);
    expect((await call("PATCH", "/staff/ai-settings/nope", admin.token, { enabled: false })).status).toBe(404);
    expect((await call("PATCH", "/staff/ai-settings/capture", admin.token, { enabled: "non" })).status).toBe(400);
  });

  it("garde la réponse 30 s, et l'oublie au changement", async () => {
    setAiSettingsCacheMs(30_000);
    expect(await aiFeatureOn(env, "capture")).toBe(true);
    await env.DB.prepare(`INSERT INTO "AiSetting" ("feature","enabled","updatedAt") VALUES ('capture', 0, CURRENT_TIMESTAMP)`).run();
    expect(await aiFeatureOn(env, "capture")).toBe(true);
    forgetAiSettings();
    expect(await aiFeatureOn(env, "capture")).toBe(false);
  });
});
