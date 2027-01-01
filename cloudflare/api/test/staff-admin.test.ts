import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { login, makeUser } from "./helpers";

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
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
let plain: Awaited<ReturnType<typeof tokenOf>>;

beforeAll(async () => {
  const db = prismaFor(env);
  for (const code of ["TG", "BJ"]) {
    await db.allowedCountry.upsert({ where: { code }, create: { code }, update: { enabled: true } });
  }
  admin = await tokenOf({ staffRole: "SUPER_ADMIN" });
  moderator = await tokenOf({ staffRole: "MODERATOR" });
  plain = await tokenOf();
});

describe("countries", () => {
  it("lists the open countries publicly and lets only super admins change them", async () => {
    expect((await call("GET", "/countries")).body).toEqual(expect.arrayContaining(["TG", "BJ"]));

    expect((await call("POST", "/staff/countries", moderator.token, { code: "ci" })).status).toBe(403);
    expect((await call("POST", "/staff/countries", plain.token, { code: "ci" })).status).toBe(403);
    expect((await call("POST", "/staff/countries", undefined, { code: "ci" })).status).toBe(401);

    const bad = await call("POST", "/staff/countries", admin.token, { code: "XX" });
    expect(bad).toEqual({ status: 400, body: { statusCode: 400, message: "Code pays inconnu", error: "Bad Request" } });
    const shape = await call("POST", "/staff/countries", admin.token, { code: "CIV" });
    expect(shape.status).toBe(400);
    expect(shape.body.message).toEqual(["code must match /^[A-Za-z]{2}$/ regular expression"]);

    expect(await call("POST", "/staff/countries", admin.token, { code: "ci" })).toEqual({
      status: 201,
      body: { code: "CI", enabled: true },
    });
    expect((await call("GET", "/countries")).body).toContain("CI");

    expect((await call("PATCH", "/staff/countries/ci", admin.token, { enabled: false })).body).toEqual({
      code: "CI",
      enabled: false,
    });
    expect((await call("GET", "/countries")).body).not.toContain("CI");
    // Every team member reads the full list.
    expect((await call("GET", "/staff/countries", moderator.token)).body).toContainEqual(
      expect.objectContaining({ code: "CI", enabled: false }),
    );

    expect((await call("PATCH", "/staff/countries/ml", admin.token, { enabled: true })).status).toBe(404);
    const notBool = await call("PATCH", "/staff/countries/ci", admin.token, { enabled: "yes" });
    expect(notBool.body.message).toEqual(["enabled must be a boolean value"]);

    const journal = await call("GET", "/staff/audit?entity=AllowedCountry&entityId=CI", admin.token);
    expect(journal.body.map((r: { action: string }) => r.action)).toEqual(["country.disable", "country.add"]);
    expect(journal.body[0]).toMatchObject({
      actorId: admin.user.id,
      actorRole: "SUPER_ADMIN",
      before: { code: "CI", enabled: true },
      after: { code: "CI", enabled: false },
    });
  });
});

describe("modules", () => {
  it("are off until a super admin switches them on, with a journal entry", async () => {
    expect((await call("GET", "/modules")).body).toEqual([]);
    const list = await call("GET", "/staff/modules", moderator.token);
    expect(list.body.map((m: { key: string; enabled: boolean }) => [m.key, m.enabled])).toEqual([
      ["LIVE_SALES", false],
      ["MARKETPLACE", false],
      ["ZEDEKA", false],
      ["VIDEO_STUDIO", false],
      ["COMPTES_MARQUE", false],
    ]);

    expect((await call("PATCH", "/staff/modules/MARKETPLACE", moderator.token, { enabled: true })).status).toBe(403);
    expect((await call("PATCH", "/staff/modules/NOPE", admin.token, { enabled: true })).status).toBe(404);
    expect((await call("PATCH", "/staff/modules/MARKETPLACE", admin.token, { enabled: true })).body).toEqual({
      key: "MARKETPLACE",
      enabled: true,
    });
    expect((await call("GET", "/modules")).body).toEqual(["MARKETPLACE"]);

    const journal = await call("GET", "/staff/audit?entity=PlatformModule", admin.token);
    expect(journal.body[0]).toMatchObject({
      action: "module.enable",
      before: { key: "MARKETPLACE", enabled: false },
      after: { key: "MARKETPLACE", enabled: true },
    });
  });
});

describe("audit journal", () => {
  it("is for super admins only and checks its filters", async () => {
    expect((await call("GET", "/staff/audit", moderator.token)).status).toBe(403);
    const bad = await call("GET", "/staff/audit?actorId=nope&color=red", admin.token);
    expect(bad.status).toBe(400);
    expect(bad.body.message).toEqual(["property color should not exist", "actorId must be a UUID"]);
  });
});

describe("team", () => {
  it("adds, changes and removes a member, and ends their sessions", async () => {
    const { user, email } = await makeUser();
    const memberLogin = await login(email);
    const phone = user.phone!;

    expect((await call("POST", "/staff/members", moderator.token, { phone, staffRole: "MODERATOR" })).status).toBe(403);
    const missing = await call("POST", "/staff/members", admin.token, { phone: "+22870999999", staffRole: "MODERATOR" });
    expect(missing.status).toBe(404);
    const manager = await call("POST", "/staff/members", admin.token, { phone, staffRole: "COUNTRY_MANAGER" });
    expect(manager.body.message).toBe("Indique le ou les pays du responsable");
    const closed = await call("POST", "/staff/members", admin.token, {
      phone,
      staffRole: "COUNTRY_MANAGER",
      countries: ["ml"],
    });
    expect(closed.body).toMatchObject({ code: "COUNTRY_NOT_ALLOWED", countries: ["ML"] });
    const invalid = await call("POST", "/staff/members", admin.token, { phone, staffRole: "BOSS", countries: ["TGO"] });
    expect(invalid.body.message).toEqual([
      "staffRole must be one of the following values: SUPER_ADMIN, COUNTRY_MANAGER, MODERATOR, FINANCE, SUPPORT",
      "each value in countries must be longer than or equal to 2 and shorter than or equal to 2 characters",
    ]);

    const added = await call("POST", "/staff/members", admin.token, {
      phone,
      staffRole: "COUNTRY_MANAGER",
      countries: ["tg", "TG"],
    });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ id: user.id, staffRole: "COUNTRY_MANAGER", staffCountries: ["TG"] });

    const members = await call("GET", "/staff/members", admin.token);
    expect(members.body.find((m: { id: string }) => m.id === user.id).staffCountries).toEqual(["TG"]);

    // The new member sees the back-office, limited to their country.
    const overview = await call("GET", "/staff/overview", memberLogin.body.accessToken);
    expect(overview.status).toBe(200);
    expect(overview.body.me).toEqual({ staffRole: "COUNTRY_MANAGER", countries: ["TG"] });

    const changed = await call("PATCH", `/staff/members/${user.id}`, admin.token, { staffRole: "SUPPORT" });
    expect(changed.body).toMatchObject({ staffRole: "SUPPORT", staffCountries: [] });
    expect((await call("PATCH", `/staff/members/${admin.user.id}`, admin.token, { staffRole: "SUPPORT" })).status).toBe(
      400,
    );
    expect((await call("PATCH", "/staff/members/not-a-uuid", admin.token, { staffRole: "SUPPORT" })).body.message).toBe(
      "Validation failed (uuid is expected)",
    );

    expect((await call("DELETE", `/staff/members/${user.id}`, admin.token)).status).toBe(204);
    expect((await call("DELETE", `/staff/members/${user.id}`, admin.token)).status).toBe(404);
    expect((await call("DELETE", `/staff/members/${admin.user.id}`, admin.token)).status).toBe(400);
    // Their session ended with the removal.
    expect((await call("GET", "/me", memberLogin.body.accessToken)).status).toBe(401);

    const journal = await call("GET", `/staff/audit?entity=User&entityId=${user.id}`, admin.token);
    expect(journal.body.map((r: { action: string }) => r.action)).toEqual(["STAFF_REMOVE", "STAFF_UPDATE", "STAFF_ADD"]);
    expect(journal.body[0].before).toEqual({ staffRole: "SUPPORT", countries: [] });
  });

  it("counts the queues of the member's countries only", async () => {
    const db = prismaFor(env);
    const owner = await makeUser();
    await db.user.update({ where: { id: owner.user.id }, data: { country: "BJ" } });
    await db.campaign.create({
      data: {
        code: `C-${crypto.randomUUID().slice(0, 6)}`,
        advertiserId: owner.user.id,
        title: "Lancement",
        objective: "AWARENESS",
        package: "BASIC",
        contentCase: "READY",
        budget: 50_000,
        language: "fr",
        startsAt: new Date(),
        endsAt: new Date(Date.now() + 7 * 86_400_000),
        status: "PENDING_REVIEW",
        countries: JSON.stringify(["BJ"]),
      },
    });
    const tgManager = await tokenOf({ staffRole: "COUNTRY_MANAGER" });
    await db.user.update({ where: { id: tgManager.user.id }, data: { staffCountries: JSON.stringify(["TG"]) } });

    const all = await call("GET", "/staff/overview", admin.token);
    const tg = await call("GET", "/staff/overview", tgManager.token);
    expect(all.body.campaigns).toBeGreaterThanOrEqual(1);
    expect(tg.body.campaigns).toBe(all.body.campaigns - 1);
    expect(tg.body.me).toEqual({ staffRole: "COUNTRY_MANAGER", countries: ["TG"] });
    expect((await call("GET", "/staff/assignments", tgManager.token)).status).toBe(200);
    expect((await call("GET", "/staff/assignments", (await tokenOf({ staffRole: "FINANCE" })).token)).status).toBe(403);
  });
});

describe("opening countries one by one", () => {
  it("keeps the opening date, lists coming countries and counts each one", async () => {
    const db = prismaFor(env);
    await call("POST", "/staff/countries", admin.token, { code: "gh" });
    const first = (await db.allowedCountry.findUnique({ where: { code: "GH" } }))!.openedAt!;
    expect(first).toBeInstanceOf(Date);
    // Switching on an open country again keeps its date.
    await call("PATCH", "/staff/countries/gh", admin.token, { enabled: true });
    expect((await db.allowedCountry.findUnique({ where: { code: "GH" } }))!.openedAt).toEqual(first);
    await call("PATCH", "/staff/countries/gh", admin.token, { enabled: false });
    expect((await call("GET", "/countries/coming")).body).toContain("GH");
    expect((await call("GET", "/countries/coming")).body).not.toContain("TG");

    await new Promise((r) => setTimeout(r, 5));
    await call("PATCH", "/staff/countries/gh", admin.token, { enabled: true });
    const again = (await db.allowedCountry.findUnique({ where: { code: "GH" } }))!.openedAt!;
    expect(again.getTime()).toBeGreaterThan(first.getTime());

    const list = await call("GET", "/staff/countries", moderator.token);
    const tg = list.body.find((c: { code: string }) => c.code === "TG");
    expect(tg).toMatchObject({ code: "TG", enabled: true, users: expect.any(Number), activeCampaigns: 0, waiting: 0 });
    expect(tg.users).toBeGreaterThan(0);
  });

  it("puts people from a closed country on the waiting list, and lets the team tell them", async () => {
    await call("POST", "/staff/countries", admin.token, { code: "sn" });
    await call("PATCH", "/staff/countries/sn", admin.token, { enabled: false });

    // Open country: nothing to wait for.
    const open = await call("POST", "/countries/waitlist", undefined, { identifier: "+22890112233" });
    expect(open).toMatchObject({ status: 409, body: { code: "COUNTRY_OPEN" } });

    const phone = await call("POST", "/countries/waitlist", undefined, { identifier: "+221 77 123 45 67" });
    expect(phone).toEqual({ status: 201, body: { country: "SN" } });
    // Twice is once.
    expect((await call("POST", "/countries/waitlist", undefined, { identifier: "+221771234567" })).status).toBe(201);
    const noCountry = await call("POST", "/countries/waitlist", undefined, { identifier: "awa@example.com" });
    expect(noCountry.status).toBe(400);
    expect(
      (await call("POST", "/countries/waitlist", undefined, { identifier: "Awa@Example.com", country: "sn" })).body,
    ).toEqual({ country: "SN" });
    // A country nobody listed yet still counts, apart.
    await call("POST", "/countries/waitlist", undefined, { identifier: "+254712345678" });

    const sn = (await call("GET", "/staff/countries", moderator.token)).body.find((c: { code: string }) => c.code === "SN");
    expect(sn.waiting).toBe(2);
    expect((await call("GET", "/staff/countries/elsewhere", moderator.token)).body).toEqual([{ code: "KE", waiting: 1 }]);

    // Numbers and e-mails: super admins only.
    expect((await call("GET", "/staff/countries/sn/waitlist", moderator.token)).status).toBe(403);
    const people = (await call("GET", "/staff/countries/sn/waitlist", admin.token)).body;
    expect(people.map((p: { contact: string }) => p.contact).sort()).toEqual(["+221771234567", "awa@example.com"]);

    // Closed country: nobody to tell yet.
    expect((await call("POST", "/staff/countries/sn/waitlist/notify", admin.token, {})).status).toBe(409);
    await call("PATCH", "/staff/countries/sn", admin.token, { enabled: true });
    expect((await call("POST", "/staff/countries/sn/waitlist/notify", admin.token, { name: "Sénégal" })).body).toEqual({
      sent: 1,
      failed: 0,
    });
    // The number is told by hand, then marked.
    const number = people.find((p: { kind: string }) => p.kind === "phone");
    expect((await call("POST", `/staff/countries/sn/waitlist/${number.id}/notified`, admin.token)).body).toEqual({ marked: true });
    expect((await call("POST", `/staff/countries/sn/waitlist/${number.id}/notified`, admin.token)).body).toEqual({ marked: false });
    const after = (await call("GET", "/staff/countries", moderator.token)).body.find((c: { code: string }) => c.code === "SN");
    expect(after.waiting).toBe(0);
  });
});
