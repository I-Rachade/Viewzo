import { env, SELF } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import type { Env } from "../src/env";
import { notify } from "../src/notifications";
import { forgetPushToken, sendPushes } from "../src/push";
import { makeUser, tokenFor } from "./helpers";

// Step 6 of the audit, lot C: push notifications to the app.

const db = () => prismaFor(env);
const TOKEN = "fcm-token-of-a-phone-0123456789";
let withPush: Env;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const der = (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer;
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...new Uint8Array(der)))}\n-----END PRIVATE KEY-----\n`;
  withPush = {
    ...(env as Env),
    FCM_SERVICE_ACCOUNT: JSON.stringify({ project_id: "viewzo-test", client_email: "push@viewzo-test.iam", private_key: pem }),
  };
});

const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
  forgetPushToken();
});

/** Google, in memory: answers the token and each push, and keeps what was pushed. */
function fakeGoogle(answer: (to: string) => number = () => 200) {
  const pushed: { to: string; title: string; link: string }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://oauth2.googleapis.com/token") {
      expect(String(init?.body)).toContain("assertion=");
      return Response.json({ access_token: "google-access", expires_in: 3600 });
    }
    if (url === "https://fcm.googleapis.com/v1/projects/viewzo-test/messages:send") {
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer google-access");
      const { message } = JSON.parse(String(init?.body));
      pushed.push({ to: message.token, title: message.notification.title, link: message.data.link });
      const status = answer(message.token);
      return new Response(status === 200 ? "{}" : '{"error":{}}', { status });
    }
    return real(input, init);
  }) as typeof fetch;
  return pushed;
}

async function signedInPhone(token = TOKEN) {
  const { user, email } = await makeUser();
  const access = await tokenFor(email);
  const res = await SELF.fetch("https://api.test/me/notifications/push-token", {
    method: "PUT",
    headers: { authorization: `Bearer ${access}`, "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  expect(res.status).toBe(200);
  return { user, access };
}

const message = { type: "POST_VALIDATED" as const, title: "Publication validée", body: "Tes vues sont validées.", link: "/posts" };

describe("push notifications", () => {
  it("keeps the token on the session of the phone, and drops it on demand", async () => {
    const { user, access } = await signedInPhone();
    const session = await db().session.findFirstOrThrow({ where: { userId: user.id, revokedAt: null } });
    expect(session.pushToken).toBe(TOKEN);

    const res = await SELF.fetch("https://api.test/me/notifications/push-token", {
      method: "PUT",
      headers: { authorization: `Bearer ${access}`, "content-type": "application/json" },
      body: JSON.stringify({ token: null }),
    });
    expect(res.status).toBe(200);
    expect((await db().session.findUniqueOrThrow({ where: { id: session.id } })).pushToken).toBeNull();
  });

  it("refuses what is not a token", async () => {
    const { email } = await makeUser();
    const access = await tokenFor(email);
    const res = await SELF.fetch("https://api.test/me/notifications/push-token", {
      method: "PUT",
      headers: { authorization: `Bearer ${access}`, "content-type": "application/json" },
      body: JSON.stringify({ token: 42 }),
    });
    expect(res.status).toBe(400);
  });

  it("marks nothing and sends nothing without a Firebase key", async () => {
    const { user } = await signedInPhone();
    await notify(env, user.id, message);
    expect(await db().notification.count({ where: { userId: user.id, pushDue: true } })).toBe(0);
    expect(await sendPushes(env as Env)).toBe(0);
  });

  it("pushes a notification to the phone once, with its link", async () => {
    await db().notification.updateMany({ data: { pushDue: false } });
    const { user } = await signedInPhone();
    await notify(withPush, user.id, message);
    const pushed = fakeGoogle();
    expect(await sendPushes(withPush)).toBe(1);
    expect(pushed).toEqual([{ to: TOKEN, title: "Publication validée", link: "/posts" }]);
    // Claimed: the next minute sends nothing again.
    expect(await sendPushes(withPush)).toBe(0);
  });

  it("forgets a token Firebase no longer knows", async () => {
    await db().notification.updateMany({ data: { pushDue: false } });
    const { user } = await signedInPhone("fcm-token-of-an-uninstalled-app");
    await notify(withPush, user.id, message);
    fakeGoogle(() => 404);
    expect(await sendPushes(withPush)).toBe(0);
    const session = await db().session.findFirstOrThrow({ where: { userId: user.id, revokedAt: null } });
    expect(session.pushToken).toBeNull();
  });

  it("never pushes to a signed-out phone", async () => {
    await db().notification.updateMany({ data: { pushDue: false } });
    const { user } = await signedInPhone();
    await db().session.updateMany({ where: { userId: user.id }, data: { revokedAt: new Date() } });
    await notify(withPush, user.id, message);
    const pushed = fakeGoogle();
    expect(await sendPushes(withPush)).toBe(0);
    expect(pushed).toEqual([]);
  });

  it("drops pushes older than an hour", async () => {
    await db().notification.updateMany({ data: { pushDue: false } });
    const { user } = await signedInPhone();
    await notify(withPush, user.id, message);
    const pushed = fakeGoogle();
    expect(await sendPushes(withPush, new Date(Date.now() + 2 * 3600_000))).toBe(0);
    expect(pushed).toEqual([]);
  });

  it("tells the team when Firebase refuses every push", async () => {
    await db().notification.updateMany({ data: { pushDue: false } });
    const { user } = await signedInPhone();
    await notify(withPush, user.id, message);
    fakeGoogle(() => 500);
    await expect(sendPushes(withPush)).rejects.toThrow(/refused by Firebase/);
  });
});
