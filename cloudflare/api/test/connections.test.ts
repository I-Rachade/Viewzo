import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectionCallback, connectionsFor, state } from "../src/connections";
import { prismaFor } from "../src/db";
import type { Env } from "../src/env";
import { makeUser, tokenFor } from "./helpers";

const enabled = { ...env, OAUTH_CONNECTIONS_ENABLED: "1", TIKTOK_CLIENT_KEY: "key", TIKTOK_CLIENT_SECRET: "secret" } as Env;

/** TikTok's token endpoint, answering for one open_id. */
function tiktokAnswers(openId: string) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({ access_token: "plain-access", refresh_token: "plain-refresh", expires_in: 86400, refresh_expires_in: 864000, open_id: openId }),
  );
}

async function declareTiktok(userId: string) {
  await prismaFor(env).socialAccount.create({
    data: { userId, network: "TIKTOK", handle: "@ama", handleKey: `ama-${crypto.randomUUID()}`, verificationCode: crypto.randomUUID(), status: "ELIGIBLE" },
  });
}

afterEach(() => vi.restoreAllMocks());

describe("account connections", () => {
  it("lists the platforms and stays closed until turned on", async () => {
    const { email } = await makeUser();
    const token = await tokenFor(email);
    const get = (path: string) => SELF.fetch(`https://api.test${path}`, { headers: { authorization: `Bearer ${token}` } });
    const list = (await (await get("/me/connections")).json()) as any[];
    expect(list.map((p) => [p.network, p.available, p.connected])).toEqual([
      ["TIKTOK", false, false],
      ["INSTAGRAM", false, false],
      ["FACEBOOK", false, false],
      ["THREADS", false, false],
    ]);
    const start = await get("/me/connections/TIKTOK/start");
    expect(((await start.json()) as any).message).toBe("Connexion pas encore disponible pour ce réseau");
    expect((await get("/me/connections/MYSPACE/start")).status).toBe(400);
  });

  it("keeps tokens encrypted and refuses an undeclared or already linked account", async () => {
    const { user } = await makeUser();
    const openId = `open-${crypto.randomUUID()}`;
    tiktokAnswers(openId);
    await expect(connectionCallback(enabled, "TIKTOK", "code", state(enabled, user.id, "TIKTOK"))).rejects.toMatchObject({ code: "NOT_DECLARED" });

    await declareTiktok(user.id);
    await connectionCallback(enabled, "TIKTOK", "code", state(enabled, user.id, "TIKTOK"));
    const row = await prismaFor(env).socialConnection.findFirstOrThrow({ where: { userId: user.id } });
    expect(row.accessToken).not.toContain("plain-access");
    expect(row.externalId).toBe(openId);
    expect(await connectionsFor(enabled).usable(user.id, "TIKTOK")).toMatchObject({ accessToken: "plain-access", externalId: openId });

    const other = await makeUser();
    await declareTiktok(other.user.id);
    await expect(connectionCallback(enabled, "TIKTOK", "code", state(enabled, other.user.id, "TIKTOK"))).rejects.toMatchObject({
      code: "LINKED_ELSEWHERE",
    });
    // A state for another network, or a forged one, is refused.
    await expect(connectionCallback(enabled, "INSTAGRAM", "code", state(enabled, user.id, "TIKTOK"))).rejects.toThrow(
      "Lien de connexion expiré, recommence",
    );
  });

  it("sends the creator back to the website after the platform login", async () => {
    const res = await SELF.fetch("https://api.test/connections/tiktok/callback?error=access_denied", { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("http://localhost:3000/connexions?network=TIKTOK&status=cancelled");
    const bad = await SELF.fetch("https://api.test/connections/tiktok/callback?code=x&state=forged", { redirect: "manual" });
    expect(bad.headers.get("location")).toBe("http://localhost:3000/connexions?network=TIKTOK&status=error");
  });
});
