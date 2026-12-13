import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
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

async function ticketFor(phone: string) {
  expect((await post("/auth/register/start", { identifier: phone })).status).toBe(200);
  const db = prismaFor(env);
  const last = await db.otpChallenge.findFirstOrThrow({ where: { target: phone }, orderBy: { createdAt: "desc" } });
  await db.otpChallenge.update({ where: { id: last.id }, data: { codeHash: codeHash(env, phone, CODE) } });
  const verify = await post("/auth/register/verify", { identifier: phone, code: CODE });
  expect(verify.status).toBe(200);
  return ((await verify.json()) as { ticket: string }).ticket;
}

beforeAll(async () => {
  const db = prismaFor(env);
  await db.allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
});

describe("phone first", () => {
  it("a new number signs up with an e-mail kept to confirm; a known one asks for the password", async () => {
    const phone = newPhone();
    const email = `kofi-${seq}@viewzo.test`;
    const before = await post("/auth/phone/check", { identifier: phone });
    expect(await before.json()).toEqual({ phone, exists: false, hasPassword: false });

    const ticket = await ticketFor(phone);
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

  it("needs a password, and refuses a proven e-mail of another account", async () => {
    const ticket = await ticketFor(newPhone());
    expect((await post("/auth/register/complete", { ticket, role: "CREATOR" })).status).toBe(400);
    const owner = await ticketFor("owner@viewzo.test");
    expect((await post("/auth/register/complete", { ticket: owner, password: "motdepasse1", role: "ADVERTISER", country: "TG" })).status).toBe(201);
    const taken = await post("/auth/register/complete", { ticket, password: "motdepasse1", role: "CREATOR", email: "owner@viewzo.test" });
    expect(taken.status).toBe(409);
  });

  it("only takes a phone number on the first screen", async () => {
    expect((await post("/auth/phone/check", { identifier: "awa@viewzo.test" })).status).toBe(400);
  });
});

describe("typed e-mail", () => {
  it("takes an e-mail away from an account that only typed it", async () => {
    const email = `yao-${crypto.randomUUID().slice(0, 6)}@viewzo.test`;
    const ticket = await ticketFor(newPhone());
    const squatter = await post("/auth/register/complete", { ticket, password: "motdepasse1", role: "CREATOR", email });
    expect(squatter.status).toBe(201);
    const { accessToken } = (await squatter.json()) as any;
    const owner = await ticketFor(email);
    expect((await post("/auth/register/complete", { ticket: owner, password: "motdepasse1", role: "ADVERTISER", country: "TG" })).status).toBe(201);
    const me = await SELF.fetch(`${API}/me`, { headers: { authorization: `Bearer ${accessToken}` } });
    expect(await me.json()).toMatchObject({ email: null, pendingEmail: null });
  });
});
