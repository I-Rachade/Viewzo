import { env, SELF } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prismaFor } from "../src/db";
import { codeHash } from "../src/otp";

const API = "https://api.test";
const CODE = "123456";
let seq = 0;

function post(path: string, body?: unknown) {
  return SELF.fetch(`${API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function newPhone() {
  seq++;
  return `+2289${String(6_000_000 + seq).padStart(7, "0")}`;
}

async function phoneTicket(phone: string) {
  expect((await post("/auth/register/start", { identifier: phone })).status).toBe(200);
  const db = prismaFor(env);
  const last = await db.otpChallenge.findFirstOrThrow({ where: { target: phone }, orderBy: { createdAt: "desc" } });
  await db.otpChallenge.update({ where: { id: last.id }, data: { codeHash: codeHash(env, phone, CODE) } });
  const verify = await post("/auth/register/verify", { identifier: phone, code: CODE });
  expect(verify.status).toBe(200);
  return ((await verify.json()) as { ticket: string }).ticket;
}

// Google's keys, made here: fetch of the certificates answers with ours.
let privateJwk: JsonWebKey;
let publicJwk: JsonWebKey;

async function googleToken(claims: Record<string, unknown>) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", kid: "test-key", typ: "JWT" };
  const payload = {
    iss: "https://accounts.google.com",
    aud: "web-client.test",
    iat: now,
    exp: now + 600,
    email_verified: true,
    ...claims,
  };
  // hono's sign() sets no kid, so the token is put together by hand.
  const enc = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  const data = `${enc(header)}.${enc(payload)}`;
  const key = await crypto.subtle.importKey("jwk", privateJwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(data)));
  const b64 = btoa(String.fromCharCode(...sig)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `${data}.${b64}`;
}

beforeAll(async () => {
  const db = prismaFor(env);
  await db.allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  privateJwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://www.googleapis.com/oauth2/v3/certs")) {
      return Response.json({ keys: [{ ...publicJwk, kid: "test-key", alg: "RS256", use: "sig" }] });
    }
    return real(input, init);
  });
});

afterAll(() => {
  vi.restoreAllMocks();
});

describe("phone first", () => {
  it("a new number signs up with an e-mail kept to confirm; a known one asks for the password", async () => {
    const phone = newPhone();
    const email = `kofi-${seq}@viewzo.test`;
    const before = await post("/auth/phone/check", { identifier: phone });
    expect(await before.json()).toEqual({ phone, exists: false, hasPassword: false });

    const ticket = await phoneTicket(phone);
    const res = await post("/auth/register/complete", {
      ticket,
      password: "motdepasse1",
      role: "CREATOR",
      firstName: "Kofi",
      email: email.toUpperCase(),
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as any).user).toMatchObject({ phone, email: null, pendingEmail: email });

    const after = await post("/auth/phone/check", { identifier: phone });
    expect(await after.json()).toEqual({ phone, exists: true, hasPassword: true });
    // The typed e-mail opens nothing until it is confirmed.
    expect((await post("/auth/login", { identifier: email, password: "motdepasse1" })).status).toBe(401);
    expect((await post("/auth/login", { identifier: phone, password: "motdepasse1" })).status).toBe(200);
  });

  it("needs a password without Google, and refuses a proven e-mail of another account", async () => {
    const ticket = await phoneTicket(newPhone());
    expect((await post("/auth/register/complete", { ticket, role: "CREATOR" })).status).toBe(400);
    const g = await post("/auth/google", { idToken: await googleToken({ email: "owner@viewzo.test", given_name: "Ama" }) });
    const { signup } = (await g.json()) as any;
    expect((await post("/auth/register/complete", { ticket: signup.ticket, role: "ADVERTISER", country: "TG" })).status).toBe(201);
    const taken = await post("/auth/register/complete", { ticket, password: "motdepasse1", role: "CREATOR", email: "owner@viewzo.test" });
    expect(taken.status).toBe(409);
  });

  it("only takes a phone number on the first screen", async () => {
    expect((await post("/auth/phone/check", { identifier: "awa@viewzo.test" })).status).toBe(400);
  });
});

describe("Google", () => {
  it("gives the web client id", async () => {
    const res = await SELF.fetch(`${API}/auth/google/config`);
    expect(await res.json()).toEqual({ webClientId: "web-client.test" });
  });

  it("signs in the account with that address, or hands a sign-up ticket", async () => {
    const email = `ama-${crypto.randomUUID().slice(0, 6)}@viewzo.test`;
    const first = await post("/auth/google", { idToken: await googleToken({ email, given_name: "Ama" }) });
    expect(first.status).toBe(200);
    const { signup } = (await first.json()) as any;
    expect(signup).toMatchObject({ email, firstName: "Ama" });
    const created = await post("/auth/register/complete", { ticket: signup.ticket, role: "CREATOR", country: "TG", firstName: "Ama" });
    expect(created.status).toBe(201);
    expect(((await created.json()) as any).user).toMatchObject({ email, hasPassword: false, phoneRequired: true });

    const again = await post("/auth/google", { idToken: await googleToken({ email, aud: "android-client.test" }) });
    expect(again.status).toBe(200);
    expect((await again.json()) as any).toMatchObject({ isNew: false, user: { email } });
  });

  it("refuses another audience, an unverified address and a forged signature", async () => {
    const other = await post("/auth/google", { idToken: await googleToken({ email: "x@viewzo.test", aud: "someone-else" }) });
    expect(other.status).toBe(401);
    const unverified = await post("/auth/google", { idToken: await googleToken({ email: "x@viewzo.test", email_verified: false }) });
    expect(unverified.status).toBe(401);
    const token = await googleToken({ email: "x@viewzo.test" });
    const forged = token.slice(0, -4) + (token.endsWith("AAAA") ? "BBBB" : "AAAA");
    expect((await post("/auth/google", { idToken: forged })).status).toBe(401);
  });

  it("takes an e-mail away from an account that only typed it", async () => {
    const email = `yao-${crypto.randomUUID().slice(0, 6)}@viewzo.test`;
    const ticket = await phoneTicket(newPhone());
    const squatter = await post("/auth/register/complete", { ticket, password: "motdepasse1", role: "CREATOR", email });
    expect(squatter.status).toBe(201);
    const { accessToken } = (await squatter.json()) as any;
    const g = await post("/auth/google", { idToken: await googleToken({ email }) });
    const { signup } = (await g.json()) as any;
    expect((await post("/auth/register/complete", { ticket: signup.ticket, role: "ADVERTISER", country: "TG" })).status).toBe(201);
    const me = await SELF.fetch(`${API}/me`, { headers: { authorization: `Bearer ${accessToken}` } });
    expect(await me.json()).toMatchObject({ email: null, pendingEmail: null });
  });
});
