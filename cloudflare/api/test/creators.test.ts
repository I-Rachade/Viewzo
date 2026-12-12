import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { makeUser, tokenFor } from "./helpers";

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function creatorToken() {
  const { email, user } = await makeUser();
  return { token: await tokenFor(email), user };
}

const handle = () => `viewzo_${crypto.randomUUID().slice(0, 8)}`;

beforeAll(async () => {
  const db = prismaFor(env);
  for (const code of ["TG", "BJ"]) {
    await db.allowedCountry.upsert({ where: { code }, create: { code }, update: { enabled: true } });
  }
});

describe("creator accounts", () => {
  it("adds an account with its bio code, once per network and once on Viewzo", async () => {
    const { token } = await creatorToken();
    const name = handle();
    const added = await call("POST", "/me/accounts", token, {
      network: "TIKTOK",
      handle: `https://www.tiktok.com/@${name}`,
      followers: 1500,
      notAnonymous: true,
    });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ network: "TIKTOK", handle: name, status: "PENDING", declaredFollowers: 1500 });
    expect(added.body.verification).toMatchObject({ kind: "BIO_CODE" });
    expect(added.body.verification.code).toMatch(/^VZ-\d{6}$/);
    expect(added.body.reviewDueAt).not.toBeNull();

    const again = await call("POST", "/me/accounts", token, { network: "TIKTOK", handle: handle(), notAnonymous: true });
    expect(again).toMatchObject({ status: 409, body: { message: "Tu as déjà un compte sur ce réseau dans Mes comptes" } });
    const other = await creatorToken();
    const taken = await call("POST", "/me/accounts", other.token, { network: "TIKTOK", handle: `@${name}`, notAnonymous: true });
    expect(taken.body.message).toBe("Ce compte est déjà inscrit sur Viewzo. Si c’est le tien, contacte le support.");

    const anonymous = await call("POST", "/me/accounts", token, { network: "INSTAGRAM", handle: handle(), notAnonymous: false });
    expect(anonymous.body.message).toEqual(["Confirme que le compte est à toi et n’est pas anonyme"]);
    const noWhatsapp = await call("POST", "/me/accounts", token, {
      network: "WHATSAPP_STATUS",
      handle: "+22890123456",
      notAnonymous: true,
    });
    expect(noWhatsapp.status).toBe(503);
    expect((await call("GET", "/me/accounts", token)).body).toHaveLength(1);
  });

  it("goes through review, waits 30 days after a refusal and can then be sent again", async () => {
    const { token, user } = await creatorToken();
    const account = (await call("POST", "/me/accounts", token, { network: "INSTAGRAM", handle: handle(), notAnonymous: true }))
      .body;
    const moderator = await makeUser({ staffRole: "MODERATOR" });
    const modToken = await tokenFor(moderator.email);

    const queue = await call("GET", "/staff/accounts", modToken);
    expect(queue.body.some((a: { id: string }) => a.id === account.id)).toBe(true);
    const byCode = await call("GET", `/staff/accounts/by-code/${account.verification.code.toLowerCase()}`, modToken);
    expect(byCode.body).toMatchObject({ id: account.id, user: { id: user.id }, otherAccounts: [] });

    const tooSmall = await call("POST", `/staff/accounts/${account.id}/review`, modToken, { status: "ELIGIBLE", followers: 200 });
    expect(tooSmall.body.message).toBe("Éligible seulement à partir de 1000 abonnés");
    const noReason = await call("POST", `/staff/accounts/${account.id}/review`, modToken, { status: "NOT_ELIGIBLE" });
    expect(noReason.body.message).toEqual(["reason must be a string", "reason must be shorter than or equal to 500 characters"]);

    const refused = await call("POST", `/staff/accounts/${account.id}/review`, modToken, {
      status: "NOT_ELIGIBLE",
      reason: "Compte trop récent",
    });
    expect(refused.body).toMatchObject({ status: "NOT_ELIGIBLE", statusReason: "Compte trop récent" });
    expect((await call("DELETE", `/me/accounts/${account.id}`, token)).status).toBe(403);
    const early = await call("POST", `/me/accounts/${account.id}/resubmit`, token);
    expect(early.body.message).toMatch(/^Nouvel essai possible à partir du /);

    const db = prismaFor(env);
    await db.socialAccount.update({ where: { id: account.id }, data: { retryAfter: new Date(Date.now() - 1000) } });
    const resent = await call("POST", `/me/accounts/${account.id}/resubmit`, token);
    expect(resent.body.status).toBe("PENDING");

    const eligible = await call("POST", `/staff/accounts/${account.id}/review`, modToken, { status: "ELIGIBLE", followers: 5000 });
    expect(eligible.body).toMatchObject({ status: "ELIGIBLE", followers: 5000, followersSource: "ADMIN" });
    expect(await db.accountReview.count({ where: { accountId: account.id } })).toBe(2);
    expect(await db.auditLog.count({ where: { entityId: account.id, action: "ACCOUNT_REVIEW" } })).toBe(2);
    const notes = await db.notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } });
    expect(notes.map((n) => n.title)).toEqual([
      `Compte ${account.handle} : non éligible`,
      `Compte ${account.handle} : éligible`,
    ]);

    // Nobody reviews their own account; support only reads.
    const support = await makeUser({ staffRole: "SUPPORT" });
    expect((await call("POST", `/staff/accounts/${account.id}/review`, await tokenFor(support.email), { status: "SUSPENDED", reason: "x" })).status).toBe(403);
  });
});

describe("creator skills", () => {
  const skills = {
    taskTypes: ["POST_PROVIDED_VIDEO", "POST_PROVIDED_VIDEO"],
    showsFace: true,
    languages: ["fr", "ewe"],
    countries: ["TG"],
    themes: ["mode"],
    tasksPerWeek: 3,
  };

  it("saves the skills with their lists", async () => {
    const { token } = await creatorToken();
    const empty = await SELF.fetch("https://api.test/me/skills", { headers: { authorization: `Bearer ${token}` } });
    expect(empty.status).toBe(200);
    expect(await empty.text()).toBe("");
    const saved = await call("PUT", "/me/skills", token, skills);
    expect(saved.body).toMatchObject({
      taskTypes: ["POST_PROVIDED_VIDEO"],
      specialties: [],
      exampleLinks: [],
      languages: ["fr", "ewe"],
      countries: ["TG"],
      cities: [],
      showsFace: true,
      tasksPerWeek: 3,
    });
    expect(saved.body.userId).toBeUndefined();
    expect((await call("GET", "/me/skills", token)).body).toEqual(saved.body);
  });

  it("checks the rules for original videos and the countries", async () => {
    const { token } = await creatorToken();
    const originals = { ...skills, taskTypes: ["CREATE_ORIGINAL_VIDEO"] };
    expect((await call("PUT", "/me/skills", token, originals)).body.message).toBe("Choisis au moins une spécialité");
    expect(
      (await call("PUT", "/me/skills", token, { ...originals, specialties: ["VLOG"], exampleLinks: ["https://a.co/1"] })).body
        .message,
    ).toBe("Ajoute 3 à 5 liens de vidéos");
    const closed = await call("PUT", "/me/skills", token, { ...skills, countries: ["ML"] });
    expect(closed.body.code).toBe("COUNTRY_NOT_ALLOWED");
    const bad = await call("PUT", "/me/skills", token, { ...skills, countries: ["tg"], taskTypes: [], exampleLinks: ["ftp://x"] });
    expect(bad.body.message).toEqual([
      "taskTypes must contain at least 1 elements",
      "each value in exampleLinks must be a URL address",
      "Code pays invalide",
    ]);
  });
});
