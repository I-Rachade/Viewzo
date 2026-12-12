import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { codeHash } from "../src/otp";
import { login, makeUser } from "./helpers";

const API = "https://api.test";
const CODE = "123456";
let phoneSeq = 0;

function post(path: string, body?: unknown, headers: Record<string, string> = {}) {
  return SELF.fetch(`${API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Sets the code of the last challenge sent to target, as if read from the SMS. */
async function knowCode(target: string) {
  const db = prismaFor(env);
  const last = await db.otpChallenge.findFirstOrThrow({ where: { target }, orderBy: { createdAt: "desc" } });
  await db.otpChallenge.update({ where: { id: last.id }, data: { codeHash: codeHash(env, target, CODE) } });
}

/** Pushes the resend cooldown of a target into the past. */
async function age(target: string) {
  await prismaFor(env).otpChallenge.updateMany({ where: { target }, data: { createdAt: new Date(Date.now() - 120_000) } });
}

function newPhone() {
  phoneSeq++;
  return `+2289${String(5_000_000 + phoneSeq).padStart(7, "0")}`;
}

function newEmail() {
  return `new-${crypto.randomUUID().slice(0, 8)}@viewzo.test`;
}

async function signUp(identifier: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  expect((await post("/auth/register/start", { identifier })).status).toBe(200);
  const target = identifier.includes("@") ? identifier : identifier;
  await knowCode(target);
  const verify = await post("/auth/register/verify", { identifier, code: CODE });
  expect(verify.status).toBe(200);
  const { ticket } = (await verify.json()) as { ticket: string };
  return post("/auth/register/complete", { ticket, password: "motdepasse1", role: "CREATOR", ...extra }, headers);
}

beforeAll(async () => {
  const db = prismaFor(env);
  for (const code of ["TG", "BJ"]) {
    await db.allowedCountry.upsert({ where: { code }, create: { code }, update: { enabled: true } });
  }
});

describe("sign-up", () => {
  it("with a phone: code, ticket, password, a ranked account", async () => {
    const phone = newPhone();
    const res = await signUp(phone, { firstName: "  Ama   Koffi " });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.isNew).toBe(true);
    expect(body.user).toMatchObject({ phone, country: "TG", firstName: "Ama Koffi", hasPassword: true, phoneRequired: false });
    expect(body.user.profiles).toEqual([{ type: "CREATOR", level: 1 }]);
    expect(body.user.priorityRank).toBeGreaterThan(0);
    expect((await login(phone, "motdepasse1")).res.status).toBe(200);
  });

  it("with an e-mail: the country is required, and the creator must add a phone", async () => {
    const email = newEmail();
    expect((await post("/auth/register/start", { identifier: email })).status).toBe(200);
    await knowCode(email);
    const { ticket } = (await (await post("/auth/register/verify", { identifier: email, code: CODE })).json()) as any;
    const noCountry = await post("/auth/register/complete", { ticket, password: "motdepasse1", role: "CREATOR" });
    expect(noCountry.status).toBe(400);
    expect(((await noCountry.json()) as any).message).toBe("Choisis ton pays");
    const ok = await post("/auth/register/complete", { ticket, password: "motdepasse1", role: "CREATOR", country: "BJ" });
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as any).user).toMatchObject({ email, country: "BJ", phoneRequired: true });
  });

  it("gives each new account the next rank of its country, even in parallel", async () => {
    const phones = Array.from({ length: 6 }, newPhone);
    const results = await Promise.all(phones.map((p) => signUp(p)));
    const ranks = await Promise.all(results.map(async (r) => ((await r.json()) as any).user.priorityRank));
    expect(new Set(ranks).size).toBe(6);
  });

  it("refuses an identifier already registered, and a closed country", async () => {
    const { email } = await makeUser();
    const taken = await post("/auth/register/start", { identifier: email });
    expect(taken.status).toBe(409);
    const closed = await post("/auth/register/start", { identifier: "+33612345678" });
    expect(closed.status).toBe(400);
    expect(await closed.json()).toMatchObject({ code: "COUNTRY_NOT_ALLOWED", countries: ["FR"] });
  });

  it("refuses a wrong code, a forged ticket and a weak password", async () => {
    const phone = newPhone();
    await post("/auth/register/start", { identifier: phone });
    const wrong = await post("/auth/register/verify", { identifier: phone, code: "000000" });
    expect(wrong.status).toBe(401);
    const forged = await post("/auth/register/complete", { ticket: "x.y.z", password: "motdepasse1", role: "CREATOR" });
    expect(forged.status).toBe(401);
    const weak = await post("/auth/register/complete", { ticket: "x", password: "court", role: "CREATOR" });
    expect(weak.status).toBe(400);
    const body = (await weak.json()) as any;
    expect(body.message).toEqual(
      expect.arrayContaining([
        "Le mot de passe doit contenir au moins 8 caractères",
        "Le mot de passe doit contenir au moins un chiffre",
      ]),
    );
    expect(body.error).toBe("Bad Request");
  });

  it("asks a minute between two codes and refuses unknown fields", async () => {
    const phone = newPhone();
    expect((await post("/auth/register/start", { identifier: phone })).status).toBe(200);
    expect((await post("/auth/register/start", { identifier: phone })).status).toBe(429);
    const extra = await post("/auth/register/start", { identifier: newPhone(), admin: true });
    expect(extra.status).toBe(400);
    expect(((await extra.json()) as any).message).toContain("property admin should not exist");
  });

  it("stops guessing after 5 wrong codes on one challenge", async () => {
    const phone = newPhone();
    await post("/auth/register/start", { identifier: phone });
    await knowCode(phone);
    const guesses = await Promise.all(
      Array.from({ length: 8 }, () => post("/auth/register/verify", { identifier: phone, code: "999999" })),
    );
    expect(guesses.every((r) => r.status === 401)).toBe(true);
    // The right code no longer works on this challenge.
    expect((await post("/auth/register/verify", { identifier: phone, code: CODE })).status).toBe(401);
    const attempts = await prismaFor(env).otpChallenge.findFirstOrThrow({ where: { target: phone } });
    expect(attempts.attempts).toBe(5);
  });
});

describe("sessions", () => {
  it("rotates the refresh token; an old one ends the session", async () => {
    const { email } = await makeUser();
    const first = (await login(email)).body;
    const refreshed = await post("/auth/refresh", { refreshToken: first.refreshToken });
    expect(refreshed.status).toBe(200);
    const second = (await refreshed.json()) as any;
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.user.email).toBe(email);

    // The token just replaced, within 30 s: another tab, no alarm.
    expect((await post("/auth/refresh", { refreshToken: first.refreshToken })).status).toBe(409);
    expect((await post("/auth/refresh", { refreshToken: second.refreshToken })).status).toBe(200);
    // An old token again, after the grace: copied, the session ends.
    await prismaFor(env).session.updateMany({ data: { rotatedAt: new Date(Date.now() - 60_000) } });
    expect((await post("/auth/refresh", { refreshToken: first.refreshToken })).status).toBe(401);
    const me = await SELF.fetch(`${API}/me`, { headers: { authorization: `Bearer ${second.accessToken}` } });
    expect(me.status).toBe(401);
  });

  it("web: the refresh token stays in an httpOnly cookie", async () => {
    const { email } = await makeUser();
    const res = await post("/auth/login", { identifier: email, password: "secret-password" }, { "x-viewzo-client": "web" });
    const body = (await res.json()) as any;
    expect(body.refreshToken).toBeUndefined();
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^vz_refresh=/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Path=/auth");
    const token = cookie.split(";")[0];
    const refreshed = await post("/auth/refresh", undefined, { "x-viewzo-client": "web", cookie: token });
    expect(refreshed.status).toBe(200);
    expect(((await refreshed.json()) as any).refreshToken).toBeUndefined();
    const out = await post("/auth/logout", undefined, { cookie: refreshed.headers.get("set-cookie")!.split(";")[0] });
    expect(out.status).toBe(204);
    expect(out.headers.get("set-cookie")).toContain("vz_refresh=;");
  });

  it("logout ends the session on the server", async () => {
    const { email } = await makeUser();
    const { body } = await login(email);
    expect((await post("/auth/logout", { refreshToken: body.refreshToken })).status).toBe(204);
    const me = await SELF.fetch(`${API}/me`, { headers: { authorization: `Bearer ${body.accessToken}` } });
    expect(me.status).toBe(401);
    expect((await post("/auth/refresh")).status).toBe(401);
  });
});

describe("forgotten password", () => {
  it("answers the same for unknown accounts, resets and logs out the other devices", async () => {
    const unknown = await post("/auth/password/forgot", { identifier: "nobody@viewzo.test" });
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toEqual({ sentTo: "nobody@viewzo.test" });

    const { email } = await makeUser();
    const other = (await login(email)).body;
    expect((await post("/auth/password/forgot", { identifier: email })).status).toBe(200);
    await knowCode(email);
    const reset = await post("/auth/password/reset", { identifier: email, code: CODE, password: "nouveau-mdp-2" });
    expect(reset.status).toBe(200);
    expect(((await reset.json()) as any).accessToken).toBeTruthy();
    const oldDevice = await SELF.fetch(`${API}/me`, { headers: { authorization: `Bearer ${other.accessToken}` } });
    expect(oldDevice.status).toBe(401);
    expect((await login(email, "nouveau-mdp-2")).res.status).toBe(200);
  });
});

describe("adding a phone or an e-mail", () => {
  it("adds a phone of the account's country after its code", async () => {
    const { email, user } = await makeUser();
    await prismaFor(env).user.update({ where: { id: user.id }, data: { phone: null, phoneVerifiedAt: null } });
    const token = (await login(email)).body.accessToken;
    const auth = { authorization: `Bearer ${token}` };
    const foreign = await post("/auth/contact/request", { identifier: "+2290197123456" }, auth);
    expect(foreign.status).toBe(400);
    expect(await foreign.json()).toMatchObject({ code: "PHONE_COUNTRY_MISMATCH", country: "TG" });

    const phone = newPhone();
    expect((await post("/auth/contact/request", { identifier: phone }, auth)).status).toBe(200);
    await knowCode(phone);
    const done = await post("/auth/contact/verify", { identifier: phone, code: CODE }, auth);
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ phone, phoneRequired: false });
  });

  it("refuses an identifier of another account", async () => {
    const { email } = await makeUser();
    const { email: taken } = await makeUser();
    const token = (await login(email)).body.accessToken;
    const res = await post("/auth/contact/request", { identifier: taken }, { authorization: `Bearer ${token}` });
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).message).toBe("Cet identifiant est déjà utilisé par un autre compte");
  });
});

describe("code-only login (accounts from before passwords)", () => {
  it("creates the account on first use, refuses it once a password is set", async () => {
    const phone = newPhone();
    expect((await post("/auth/otp/request", { phone })).status).toBe(200);
    await knowCode(phone);
    const first = await post("/auth/otp/verify", { phone, code: CODE });
    expect(first.status).toBe(200);
    expect(((await first.json()) as any).isNew).toBe(true);

    const { user } = await makeUser();
    await age(user.phone!);
    await post("/auth/otp/request", { phone: user.phone });
    await knowCode(user.phone!);
    const refused = await post("/auth/otp/verify", { phone: user.phone, code: CODE });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ code: "PASSWORD_LOGIN_REQUIRED", message: "Connecte-toi avec ton mot de passe" });
  });
});

describe("/me", () => {
  it("changes the first name and adds a profile", async () => {
    const { email } = await makeUser();
    const auth = { authorization: `Bearer ${(await login(email)).body.accessToken}` };
    const named = await SELF.fetch(`${API}/me`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify({ firstName: " Kossi " }),
    });
    expect(((await named.json()) as any).firstName).toBe("Kossi");
    const added = await post("/me/profiles", { type: "ADVERTISER" }, auth);
    expect(added.status).toBe(201);
    expect(((await added.json()) as any).profiles).toEqual(
      expect.arrayContaining([
        { type: "CREATOR", level: 1 },
        { type: "ADVERTISER", level: 1 },
      ]),
    );
    expect((await post("/me/profiles", { type: "ADMIN" }, auth)).status).toBe(400);
  });

  it("answers unknown routes like NestJS", async () => {
    const res = await SELF.fetch(`${API}/nothing-here`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: "Cannot GET /nothing-here", error: "Not Found", statusCode: 404 });
  });
});
