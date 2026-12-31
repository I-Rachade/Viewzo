import { createHash } from "node:crypto";
import { applyD1Migrations, createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import worker from "../src/index";
import { report, setAlertWriteEvery } from "../src/alerts";
import { backupBases } from "../src/backup";
import { createLead, recordComment } from "../src/live-sales";
import { notify } from "../src/notifications";
import { issueCode } from "../src/otp";
import { setSessionMemoryMs } from "../src/sessions";
import { ACCOUNT_BASES, accountBinding, accountD1, accountDb, allAccountD1s, bucketOf, commonDb, feedDb } from "../src/shards";

// With SHARDS on (src/shards.ts), an account lives in its own base: the whole
// User row, its sessions, codes and messages. The common base keeps its card.
// These go through the real routes, with the env of a Worker where SHARDS=on.

const on = { ...env, SHARDS: "on" } as typeof env;

async function call(path: string, init: { method?: string; body?: unknown; token?: string } = {}) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`https://api.test${path}`, {
      method: init.method ?? (init.body ? "POST" : "GET"),
      headers: {
        "content-type": "application/json",
        ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
    }),
    on,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

async function signUp(email: string, password = "Mot-de-passe-2026") {
  const code = await issueCode(on, email);
  const { body: v } = await call("/auth/register/verify", { body: { identifier: email, code } });
  return call("/auth/register/complete", {
    body: { ticket: v.ticket, password, role: "CREATOR", firstName: "Ama", country: "TG", acceptTerms: true },
  });
}

const otherBases = (userId: string) => allAccountD1s(on).filter((d1) => d1 !== accountD1(on, userId));
const countIn = async (d1: D1Database, table: string, userId: string) =>
  (await d1.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE "userId" = ?`).bind(userId).first<{ n: number }>())!.n;

beforeAll(async () => {
  for (let n = 0; n < ACCOUNT_BASES; n++) await applyD1Migrations(env[accountBinding(n)]!, env.TEST_ACCOUNT_MIGRATIONS);
  await applyD1Migrations(env.FEED!, env.TEST_FEED_MIGRATIONS);
  await commonDb(env).allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
  setSessionMemoryMs(0);
});

describe("an account in its own base (SHARDS=on)", () => {
  it("signs up: the whole account in its base, the card in the common base", async () => {
    const email = `base-${crypto.randomUUID().slice(0, 8)}@viewzo.test`;
    const { status, body } = await signUp(email);
    expect(status).toBe(201);
    const id = body.user.id as string;
    const full = await accountDb(on, id).user.findUniqueOrThrow({ where: { id }, include: { profiles: true } });
    expect(full).toMatchObject({ email, firstName: "Ama", country: "TG" });
    expect(full.passwordHash).toBeTruthy();
    expect(full.profiles.map((p) => p.type)).toEqual(["CREATOR"]);
    // The card: name, country, rank, no e-mail and no password.
    const card = await env.DB.prepare(`SELECT * FROM "User" WHERE "id" = ?`).bind(id).first<Record<string, unknown>>();
    expect(card).toMatchObject({ firstName: "Ama", country: "TG", priorityRank: full.priorityRank, email: null, passwordHash: null });
    expect(await commonDb(env).userProfile.count({ where: { userId: id } })).toBe(1);
    // Its session is in its base, and nowhere else.
    expect(await countIn(accountD1(on, id), "Session", id)).toBe(1);
    for (const d1 of otherBases(id)) expect(await countIn(d1, "Session", id)).toBe(0);
    expect(body.refreshToken.slice(1, 3)).toBe(bucketOf(id).toString(16).padStart(2, "0"));
  });

  it("logs in, reads /me, renews and logs out from the base of the account", async () => {
    const email = `base-${crypto.randomUUID().slice(0, 8)}@viewzo.test`;
    await signUp(email);
    const login = await call("/auth/login", { body: { identifier: email, password: "Mot-de-passe-2026" } });
    expect(login.status).toBe(200);
    expect((await call("/me", { token: login.body.accessToken })).body.email).toBe(email);
    const renewed = await call("/auth/refresh", { body: { refreshToken: login.body.refreshToken } });
    expect(renewed.status).toBe(200);
    expect((await call("/me", { token: renewed.body.accessToken })).status).toBe(200);
    await call("/auth/logout", { body: { refreshToken: renewed.body.refreshToken } });
    expect((await call("/me", { token: renewed.body.accessToken })).status).toBe(401);
  });

  it("finds a session from before (id without its bucket) in whichever base holds it", async () => {
    const email = `base-${crypto.randomUUID().slice(0, 8)}@viewzo.test`;
    const { body } = await signUp(email);
    const id = body.user.id as string;
    const old = crypto.randomUUID().replace(/-/g, "");
    const fresh = body.refreshToken.split(".")[0];
    const token = `${old}.${body.refreshToken.split(".")[1]}`;
    await accountD1(on, id)
      .prepare(`UPDATE "Session" SET "id" = ?, "tokenHash" = ? WHERE "id" = ?`)
      .bind(old, createHash("sha256").update(token).digest("hex"), fresh)
      .run();
    const renewed = await call("/auth/refresh", { body: { refreshToken: token } });
    expect(renewed.status).toBe(200);
  });

  it("locks the account after five wrong passwords, on the account and on its card", async () => {
    const email = `base-${crypto.randomUUID().slice(0, 8)}@viewzo.test`;
    const { body } = await signUp(email);
    const id = body.user.id as string;
    for (let i = 0; i < 5; i++) await call("/auth/login", { body: { identifier: email, password: "faux-mot-de-passe" } });
    const locked = await call("/auth/login", { body: { identifier: email, password: "Mot-de-passe-2026" } });
    expect(locked.status).toBe(429);
    expect((await accountDb(on, id).user.findUniqueOrThrow({ where: { id } })).lockedUntil).not.toBeNull();
    expect((await commonDb(env).user.findUniqueOrThrow({ where: { id } })).lockedUntil).not.toBeNull();
  });

  it("changes the first name on the account and on its card", async () => {
    const email = `base-${crypto.randomUUID().slice(0, 8)}@viewzo.test`;
    const { body } = await signUp(email);
    const id = body.user.id as string;
    const res = await call("/me", { method: "PATCH", body: { firstName: "Kofi" }, token: body.accessToken });
    expect(res.body.firstName).toBe("Kofi");
    expect((await commonDb(env).user.findUniqueOrThrow({ where: { id } })).firstName).toBe("Kofi");
  });

  it("keeps messages in the base of the account", async () => {
    const email = `base-${crypto.randomUUID().slice(0, 8)}@viewzo.test`;
    const { body } = await signUp(email);
    const id = body.user.id as string;
    await notify(on, id, { type: "NEW_TASK", title: "Bonjour", body: "Test" });
    expect((await call("/me/notifications/unread", { token: body.accessToken })).body.unread).toBe(1);
    expect(await countIn(accountD1(on, id), "Notification", id)).toBe(1);
    expect(await countIn(env.DB, "Notification", id)).toBe(0);
  });

  it("decides on an identity check in the base of the account, journal and level in both", async () => {
    const person = await signUp(`base-${crypto.randomUUID().slice(0, 8)}@viewzo.test`);
    const staff = await signUp(`staff-${crypto.randomUUID().slice(0, 8)}@viewzo.test`);
    const userId = person.body.user.id as string;
    const staffId = staff.body.user.id as string;
    // A moderator: role on the card (read by requireStaff) and on the account.
    for (const d1 of [env.DB, accountD1(on, staffId)]) {
      await d1.prepare(`UPDATE "User" SET "role" = 'STAFF', "staffRole" = 'SUPER_ADMIN' WHERE "id" = ?`).bind(staffId).run();
    }
    const checkId = crypto.randomUUID();
    await accountD1(on, userId)
      .prepare(`INSERT INTO "IdentityCheck" ("id","userId","provider","status","fullName","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?)`)
      .bind(checkId, userId, "local", "IN_REVIEW", "Ama Mensah", new Date().toISOString(), new Date().toISOString())
      .run();
    const queue = await call("/staff/identity", { token: staff.body.accessToken });
    expect(queue.body.map((c: { id: string }) => c.id)).toContain(checkId);
    const res = await call(`/staff/identity/${checkId}/review`, { body: { decision: "APPROVE" }, token: staff.body.accessToken });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("APPROVED");
    const level = async (d1: D1Database) =>
      (await d1.prepare(`SELECT "level" FROM "UserProfile" WHERE "userId" = ? AND "type" = 'CREATOR'`).bind(userId).first<{ level: number }>())!.level;
    expect(await level(accountD1(on, userId))).toBe(2);
    expect(await level(env.DB)).toBe(2);
    const audit = await env.DB.prepare(`SELECT COUNT(*) AS n FROM "AuditLog" WHERE "entityId" = ? AND "action" = 'identity.approve'`)
      .bind(checkId)
      .first<{ n: number }>();
    expect(audit!.n).toBe(1);
    // A second decision finds nothing to claim.
    expect((await call(`/staff/identity/${checkId}/review`, { body: { decision: "DECLINE", reason: "Flou" }, token: staff.body.accessToken })).status).toBe(409);
  });

  it("shows the back-office the e-mail and phone from the base of the account, and finds people by them", async () => {
    const mail = `trouve-${crypto.randomUUID().slice(0, 8)}@viewzo.test`;
    const person = await signUp(mail);
    const staff = await signUp(`staff-${crypto.randomUUID().slice(0, 8)}@viewzo.test`);
    const staffId = staff.body.user.id as string;
    for (const d1 of [env.DB, accountD1(on, staffId)]) {
      await d1.prepare(`UPDATE "User" SET "role" = 'STAFF', "staffRole" = 'SUPER_ADMIN' WHERE "id" = ?`).bind(staffId).run();
    }
    // Nameless, so the list falls back on the e-mail, which only the account base has.
    await accountDb(on, person.body.user.id).user.update({ where: { id: person.body.user.id }, data: { firstName: null } });
    await env.DB.prepare(`UPDATE "User" SET "firstName" = NULL WHERE "id" = ?`).bind(person.body.user.id).run();
    const res = await call(`/staff/users?q=${encodeURIComponent(mail.slice(0, 14))}`, { token: staff.body.accessToken });
    expect(res.status).toBe(200);
    const item = res.body.items.find((i: { id: string }) => i.id === person.body.user.id);
    expect(item).toBeTruthy();
    expect(item.email).toBe(mail);
    expect(item.name).toBe(mail);
    // The team list reads the members' e-mails the same way.
    const members = await call("/staff/members", { token: staff.body.accessToken });
    const self = members.body.find((m: { id: string }) => m.id === staffId);
    expect(self.email).toMatch(/^staff-/);
  });
  it("exports, then deletes an account across its base and the common base", async () => {
    const email = `fin-${crypto.randomUUID().slice(0, 8)}@viewzo.test`;
    const { body } = await signUp(email);
    const id = body.user.id as string;
    await notify(on, id, { type: "NEW_TASK", title: "Bonjour", body: "Message" });
    const exported = await call("/me/export", { token: body.accessToken });
    expect(exported.status).toBe(200);
    expect(exported.body.account.email).toBe(email);
    expect(exported.body.devices.length).toBe(1);
    expect(exported.body.notifications).toHaveLength(1);

    const gone = await call("/me/deletion", { body: { password: "Mot-de-passe-2026" }, token: body.accessToken });
    expect(gone.status).toBe(204);
    const row = await accountD1(on, id).prepare(`SELECT "email", "passwordHash", "deletedAt" FROM "User" WHERE "id" = ?`).bind(id).first<any>();
    expect(row.deletedAt).toBeTruthy();
    expect(row.email).not.toBe(email);
    const card = await env.DB.prepare(`SELECT "deletedAt", "firstName" FROM "User" WHERE "id" = ?`).bind(id).first<any>();
    expect(card.deletedAt).toBeTruthy();
    expect(card.firstName).toBeNull();
    for (const table of ["Session", "Notification", "UserProfile"]) expect(await countIn(accountD1(on, id), table, id)).toBe(0);
    expect(await countIn(env.DB, "UserProfile", id)).toBe(0);
    // The address is free again: someone can sign up with it.
    expect((await signUp(email)).status).toBe(201);
  });

  it("keeps the comments and buyers of a live, and the alerts, in the feed base; deletes them with the seller", async () => {
    const { body } = await signUp(`vendeur-${crypto.randomUUID().slice(0, 8)}@viewzo.test`);
    const sellerId = body.user.id as string;
    const live = await commonDb(env).liveSale.create({ data: { sellerId, title: "Live test", startsAt: new Date() } });
    const ref = { id: crypto.randomUUID(), liveId: live.id };
    const feed = feedDb(on);
    expect(await recordComment(feed, ref, { id: "c1", user: "ama", nickname: "Ama", text: "Je prends 2", at: Date.now() })).toBeTruthy();
    await createLead(feed, ref, { tiktokUser: "ama", nickname: "Ama", intent: "achat" });
    const inFeed = async (d1: D1Database, table: string) =>
      (await d1.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE "liveId" = ?`).bind(live.id).first<{ n: number }>())!.n;
    expect([await inFeed(env.FEED!, "LiveComment"), await inFeed(env.FEED!, "LiveLead")]).toEqual([1, 1]);
    expect([await inFeed(env.DB, "LiveComment"), await inFeed(env.DB, "LiveLead")]).toEqual([0, 0]);

    setAlertWriteEvery(0);
    const key = `test.flux.${crypto.randomUUID().slice(0, 8)}`;
    await report(on, key, "Problème de test");
    const alert = (d1: D1Database) => d1.prepare(`SELECT "count" FROM "OpsAlert" WHERE "key" = ?`).bind(key).first<{ count: number }>();
    expect((await alert(env.FEED!))?.count).toBe(1);
    expect(await alert(env.DB)).toBeNull();

    expect((await call("/me/deletion", { body: { password: "Mot-de-passe-2026" }, token: body.accessToken })).status).toBe(204);
    expect([await inFeed(env.FEED!, "LiveComment"), await inFeed(env.FEED!, "LiveLead")]).toEqual([0, 0]);
  });

  it("copies each account base and the feed base, one per run", async () => {
    const at = new Date("2027-01-02T03:00:00Z");
    const names: unknown[] = [];
    for (let i = 0; i < ACCOUNT_BASES + 2; i++) names.push(await backupBases(on, at));
    expect(names.slice(0, ACCOUNT_BASES + 1)).toEqual([...Array.from({ length: ACCOUNT_BASES }, (_, n) => `accounts-${n}`), "flux"]);
    expect(names.at(-1)).toBe("done");
    const copy = await (await on.BACKUPS.get("db/2027-01-02.accounts-0.json"))!.json<any>();
    expect(copy.tables.User).toBeGreaterThanOrEqual(0);
    expect(await backupBases(env, at)).toBe("later");
  });
});
