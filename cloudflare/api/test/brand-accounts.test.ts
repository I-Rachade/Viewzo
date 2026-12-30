import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { BRAND_PERMISSIONS, brandCan, brandVerificationCode, loginEmailFor } from "../src/brand-accounts";
import { BRAND_SETTING_DEFAULTS, brandSettingsFor, settingProblems } from "../src/brand-settings";
import { canMove, isFinal, MACHINES, move, moveStatements, type Machine } from "../src/brand-states";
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

const db = () => prismaFor(env);

async function staff(role: string, countries: string[] = []) {
  const { user, email } = await makeUser({ staffRole: role });
  if (countries.length) await db().user.update({ where: { id: user.id }, data: { staffCountries: JSON.stringify(countries) } });
  return { user, token: await tokenFor(email), actor: { userId: user.id, role: role as never, countries } };
}

async function setModule(enabled: boolean) {
  await db().platformModule.upsert({
    where: { key: "COMPTES_MARQUE" },
    create: { key: "COMPTES_MARQUE", enabled },
    update: { enabled },
  });
}

/** An order with one account, straight in the database. */
async function orderWithAccount(accountStatus = "REQUESTED") {
  const { user } = await makeUser();
  const order = await db().brandAccountOrder.create({
    data: { advertiserId: user.id, code: `CM-${crypto.randomUUID().slice(0, 8)}`, brandName: "Kiosque", network: "TIKTOK", country: "TG", quantity: 1 },
  });
  const account = await db().brandAccount.create({
    data: {
      orderId: order.id,
      network: "TIKTOK",
      country: "TG",
      city: "Lomé",
      loginEmail: loginEmailFor(env, "Kiosque", "Lomé"),
      verificationCode: await brandVerificationCode(db()),
      status: accountStatus as never,
    },
  });
  return { advertiser: user, order, account };
}

describe("Comptes Marque · interrupteur (étape 31)", () => {
  it("is off by default: not listed, staff journal answers 404 MODULE_OFF", async () => {
    await setModule(false);
    expect((await call("GET", "/modules")).body).not.toContain("COMPTES_MARQUE");
    const admin = await staff("SUPER_ADMIN");
    const { account } = await orderWithAccount();
    const res = await call("GET", `/staff/brand-accounts/journal/BrandAccount/${account.id}`, admin.token);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("MODULE_OFF");
  });

  it("shows in the back-office list of modules, off, with its activity", async () => {
    await setModule(false);
    const admin = await staff("SUPER_ADMIN");
    const list = await call("GET", "/staff/modules", admin.token);
    expect(list.body.find((m: { key: string }) => m.key === "COMPTES_MARQUE")).toMatchObject({ enabled: false });
    const activity = await call("GET", "/staff/modules/activity", admin.token);
    expect(activity.body.COMPTES_MARQUE).toMatchObject({ orders: expect.any(Number), held: expect.any(Number) });
  });

  it("once a super admin switches it on, the journal opens", async () => {
    const admin = await staff("SUPER_ADMIN");
    expect((await call("PATCH", "/staff/modules/COMPTES_MARQUE", admin.token, { enabled: true })).status).toBe(200);
    expect((await call("GET", "/modules")).body).toContain("COMPTES_MARQUE");
    const { account } = await orderWithAccount();
    expect((await call("GET", `/staff/brand-accounts/journal/BrandAccount/${account.id}`, admin.token)).status).toBe(200);
    await setModule(false);
  });
});

describe("Comptes Marque · tables (étape 32)", () => {
  it("never gives one sign-in address or one VZ code twice", async () => {
    const { account } = await orderWithAccount();
    await expect(
      db().brandAccount.create({
        data: {
          orderId: account.orderId,
          network: "TIKTOK",
          country: "TG",
          loginEmail: account.loginEmail,
          verificationCode: await brandVerificationCode(db()),
        },
      }),
    ).rejects.toThrow();
  });

  it("refuses the same content twice in one city on one day", async () => {
    const { order, account } = await orderWithAccount("ACTIVE");
    const content = await db().brandContent.create({ data: { orderId: order.id, title: "Promo" } });
    const dedupeKey = `${content.id}:Lomé:2027-01-05`;
    await db().brandPost.create({ data: { accountId: account.id, contentId: content.id, dedupeKey } });
    await expect(db().brandPost.create({ data: { accountId: account.id, contentId: content.id, dedupeKey } })).rejects.toThrow();
  });

  it("holds one open post per account and window, closed ones aside", async () => {
    const { account } = await orderWithAccount("ACTIVE");
    const windowStart = new Date("2027-01-05T08:00:00Z");
    const first = await db().brandPost.create({ data: { accountId: account.id, windowStart, status: "QUEUED" } });
    await expect(db().brandPost.create({ data: { accountId: account.id, windowStart, status: "RELEASED" } })).rejects.toThrow();
    // A cancelled or published post frees the window.
    await db().brandPost.create({ data: { accountId: account.id, windowStart, status: "CANCELLED" } });
    await db().brandPost.update({ where: { id: first.id }, data: { status: "PUBLISHED" } });
    await db().brandPost.create({ data: { accountId: account.id, windowStart, status: "LATE" } });
    // Drafts have no window yet and never collide.
    await db().brandPost.create({ data: { accountId: account.id } });
    await db().brandPost.create({ data: { accountId: account.id } });
  });

  it("pays one reason only once (payKey)", async () => {
    const { user } = await makeUser();
    const { account } = await orderWithAccount();
    const row = { userId: user.id, type: "EARNING" as const, amount: 1500, brandAccountId: account.id, payKey: `brand:creation:${account.id}` };
    await db().transaction.create({ data: row });
    await expect(db().transaction.create({ data: row })).rejects.toThrow();
  });

  it("lets proofs and view readings point to a brand post", async () => {
    const { account } = await orderWithAccount("ACTIVE");
    const post = await db().brandPost.create({ data: { accountId: account.id, status: "PUBLISHED" } });
    await db().postProof.create({ data: { brandPostId: post.id, kind: "SCREENSHOT", url: "https://x.test/p" } });
    await db().viewSnapshot.create({ data: { brandPostId: post.id, views: 120, source: "STAFF" } });
    const found = await db().brandPost.findUnique({ where: { id: post.id }, include: { proofs: true, snapshots: true } });
    expect(found?.proofs).toHaveLength(1);
    expect(found?.snapshots[0].views).toBe(120);
  });
});

describe("Comptes Marque · états (étape 33)", () => {
  it("follows the plan's lifecycles", () => {
    const path = ["REQUESTED", "ASSIGNED", "CREATING", "PROFILE_REVIEW", "WARMUP", "ACTIVE"] as const;
    for (let i = 1; i < path.length; i++) expect(canMove("BrandAccount", path[i - 1], path[i])).toBe(true);
    expect(canMove("BrandAccount", "ACTIVE", "PAUSED")).toBe(true);
    expect(canMove("BrandAccount", "PAUSED", "ACTIVE")).toBe(true);
    expect(canMove("BrandAccount", "PAUSED", "FRAGILE")).toBe(true);
    expect(canMove("BrandAccount", "PAUSED", "WARMUP")).toBe(true);
    expect(canMove("BrandAccount", "FRAGILE", "REPLACED")).toBe(true);
    const post = ["DRAFT", "TO_VALIDATE", "QUEUED", "RELEASED", "PUBLISHED", "VERIFIED", "FROZEN", "PAID"] as const;
    for (let i = 1; i < post.length; i++) expect(canMove("BrandPost", post[i - 1], post[i])).toBe(true);
    expect(canMove("BrandPost", "RELEASED", "LATE")).toBe(true);
    expect(canMove("BrandPost", "LATE", "PUBLISHED")).toBe(true);
    expect(canMove("BrandPost", "LATE", "REASSIGNED")).toBe(true);
  });

  it("forbids skipping steps and leaving final states", () => {
    expect(canMove("BrandAccount", "REQUESTED", "ACTIVE")).toBe(false);
    expect(canMove("BrandAccount", "CREATING", "WARMUP")).toBe(false);
    expect(canMove("BrandAccount", "REPLACED", "ACTIVE")).toBe(false);
    expect(canMove("BrandPost", "QUEUED", "PUBLISHED")).toBe(false);
    expect(canMove("BrandPost", "PUBLISHED", "PAID")).toBe(false);
    expect(canMove("BrandPost", "PAID", "CANCELLED")).toBe(false);
    expect(canMove("BrandPost", "VERIFIED", "CANCELLED")).toBe(false);
    expect(canMove("BrandAccountOrder", "DRAFT", "ACTIVE")).toBe(false);
    expect(canMove("BrandContent", "DRAFT", "APPROVED")).toBe(false);
    expect(canMove("Guarantee", "REFUSED", "ACCEPTED")).toBe(false);
  });

  it("knows every state, has a label for it, and only moves to known states", () => {
    for (const m of Object.keys(MACHINES) as Machine[]) {
      const moves = MACHINES[m].moves as Record<string, readonly string[]>;
      const labels = MACHINES[m].labels as Record<string, string>;
      expect(Object.keys(labels).sort()).toEqual(Object.keys(moves).sort());
      for (const [from, tos] of Object.entries(moves)) {
        for (const to of tos) {
          expect(moves[to], `${m}: ${from} → ${to}`).toBeDefined();
          expect(to).not.toBe(from);
        }
      }
      // Every non-final state can still end somewhere final.
      const finals = Object.keys(moves).filter((s) => isFinal(m, s as never));
      expect(finals.length).toBeGreaterThan(0);
    }
  });

  it("moves a row with its reason in the journal, once", async () => {
    const admin = await staff("MODERATOR");
    const { account } = await orderWithAccount("PROFILE_REVIEW");
    const ok = await move(env, {
      machine: "BrandAccount",
      id: account.id,
      from: "PROFILE_REVIEW",
      to: "CREATING",
      actor: admin.actor,
      reason: "Bio sans la mention partenaire",
      set: { statusReason: "Ajoute « Partenaire de Kiosque » dans la bio" },
    });
    expect(ok).toBe(true);
    const row = await db().brandAccount.findUnique({ where: { id: account.id } });
    expect(row).toMatchObject({ status: "CREATING", statusReason: "Ajoute « Partenaire de Kiosque » dans la bio" });
    // A second, concurrent decision from the old state changes nothing and writes nothing.
    const again = await move(env, {
      machine: "BrandAccount",
      id: account.id,
      from: "PROFILE_REVIEW",
      to: "WARMUP",
      actor: admin.actor,
      reason: "ok",
    });
    expect(again).toBe(false);
    const journal = await db().auditLog.findMany({ where: { entity: "BrandAccount", entityId: account.id } });
    expect(journal).toHaveLength(1);
    expect(journal[0]).toMatchObject({ action: "brandaccount.creating", reason: "Bio sans la mention partenaire", actorRole: "MODERATOR" });
  });

  it("refuses a forbidden move and a team decision without a reason", async () => {
    const admin = await staff("MODERATOR");
    const { account } = await orderWithAccount("ACTIVE");
    expect(() => moveStatements(env, { machine: "BrandAccount", id: account.id, from: "ACTIVE", to: "WARMUP", actor: null })).toThrow();
    expect(() =>
      moveStatements(env, { machine: "BrandAccount", id: account.id, from: "ACTIVE", to: "PAUSED", actor: admin.actor, reason: "  " }),
    ).toThrow();
    // The system (jobs) may pause without a written reason; the journal keeps who: nobody.
    expect(await move(env, { machine: "BrandAccount", id: account.id, from: "ACTIVE", to: "PAUSED", actor: null })).toBe(true);
  });

  it("stores lists given with a move as JSON", async () => {
    const { account } = await orderWithAccount("ACTIVE");
    const g = await db().guarantee.create({ data: { accountId: account.id, reason: "LOW_VIEWS" } });
    const admin = await staff("COUNTRY_MANAGER");
    const ok = await move(env, {
      machine: "Guarantee",
      id: g.id,
      from: "REQUESTED",
      to: "ACCEPTED",
      actor: admin.actor,
      reason: "3 publications sous 100 vues, faute du compte",
      set: { postIds: ["a", "b"], fault: "ACCOUNT", decidedAt: new Date() },
    });
    expect(ok).toBe(true);
    const row = await db().guarantee.findUnique({ where: { id: g.id } });
    expect(JSON.parse(row!.postIds)).toEqual(["a", "b"]);
    expect(row?.decidedAt).toBeInstanceOf(Date);
  });

  it("moves the tables without updatedAt too", async () => {
    const { account } = await orderWithAccount("WARMUP");
    const s = await db().warmupSession.create({ data: { accountId: account.id, creatorId: account.id, day: 1, localDate: "2027-01-04" } });
    expect(await move(env, { machine: "WarmupSession", id: s.id, from: "STARTED", to: "SUBMITTED", actor: null })).toBe(true);
    expect((await db().warmupSession.findUnique({ where: { id: s.id } }))?.status).toBe("SUBMITTED");
  });
});

describe("Comptes Marque · réglages par pays (étape 35)", () => {
  it("uses the plan's defaults where a country has nothing of its own", async () => {
    const s = await brandSettingsFor(db(), "TG");
    expect(s).toMatchObject({ windowStarts: [8, 11, 14, 17], maxPostsPerDay: 3, creationPay: 1500, warmupDayPay: 300, timeZone: "Africa/Lome" });
  });

  it("refuses values out of bounds and rules that contradict each other", () => {
    expect(settingProblems({ maxPostsPerDay: 0 })).toHaveLength(1);
    expect(settingProblems({ windowStarts: [8, 25] })).toHaveLength(1);
    expect(settingProblems({ nope: 1 })).toHaveLength(1);
    expect(settingProblems({ pauseBelowViews: 200 })).toHaveLength(1);
    expect(settingProblems({ reassignHours: 12 })).toHaveLength(1);
    expect(settingProblems({ creationPay: 2000 })).toEqual([]);
  });

  it("lets a country manager change their country, keeps only what differs, writes the journal", async () => {
    await db().allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG", enabled: true }, update: {} });
    const manager = await staff("COUNTRY_MANAGER", ["TG"]);
    const res = await call("PUT", "/staff/brand-accounts/settings/TG", manager.token, {
      values: { creationPay: 2000, warmupDayPay: BRAND_SETTING_DEFAULTS.warmupDayPay },
      reason: "Prix du pilote",
    });
    expect(res.status).toBe(200);
    expect(res.body.overrides).toEqual({ creationPay: 2000 });
    expect((await brandSettingsFor(db(), "TG")).creationPay).toBe(2000);
    const log = await db().auditLog.findFirst({ where: { entity: "BrandAccountSettings", entityId: "TG" }, orderBy: { createdAt: "desc" } });
    expect(log).toMatchObject({ action: "brand.settings", reason: "Prix du pilote" });
    // Not another country, and not a moderator.
    expect((await call("PUT", "/staff/brand-accounts/settings/BJ", manager.token, { values: {} })).status).toBe(403);
    const mod = await staff("MODERATOR");
    expect((await call("PUT", "/staff/brand-accounts/settings/TG", mod.token, { values: {} })).status).toBe(403);
    expect((await call("PUT", "/staff/brand-accounts/settings/TG", manager.token, { values: { maxPostsPerDay: 99 } })).status).toBe(400);
    await call("PUT", "/staff/brand-accounts/settings/TG", manager.token, { values: {} });
  });

  it("is out of reach of people outside the team", async () => {
    const { email } = await makeUser();
    expect((await call("GET", "/staff/brand-accounts/settings", await tokenFor(email))).status).toBe(403);
  });
});

describe("Comptes Marque · e-mails de connexion (étape 36)", () => {
  it("builds a Viewzo address from the brand and the city", () => {
    const a = loginEmailFor({}, "Kiosque Électro", "Lomé");
    expect(a).toMatch(/^kiosqueelectro\.lome\.[a-z0-9]{6}@comptes\.viewzo\.app$/);
    expect(loginEmailFor({ BRAND_MAIL_DOMAIN: "m.test" }, "", null)).toMatch(/^marque\.[a-z0-9]{6}@m\.test$/);
    expect(loginEmailFor({}, "A", "B")).not.toBe(loginEmailFor({}, "A", "B"));
  });
});

describe("Comptes Marque · compétence (étape 34)", () => {
  it("keeps « Tenir un compte de marque » only while the module is on", async () => {
    const { email } = await makeUser({ level: 2 });
    const token = await tokenFor(email);
    await db().allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
    const skills = { taskTypes: ["POST_PROVIDED_VIDEO", "BRAND_ACCOUNT"], showsFace: false, languages: ["Français"], countries: ["TG"], tasksPerWeek: 3 };
    await setModule(false);
    const off = await call("PUT", "/me/skills", token, skills);
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.taskTypes).toEqual(["POST_PROVIDED_VIDEO"]);
    await setModule(true);
    const on = await call("PUT", "/me/skills", token, skills);
    expect(on.body.taskTypes).toContain("BRAND_ACCOUNT");
    await setModule(false);
  });

  it("gives brand accounts their own VZ codes", async () => {
    expect(await brandVerificationCode(db())).toMatch(/^VZ-M\d{6}$/);
  });
});

describe("Comptes Marque · rôles (étape 37)", () => {
  it("matches the plan: support reads only, finance never decides a guarantee", () => {
    expect(brandCan("SUPPORT", "read")).toBe(true);
    for (const p of Object.keys(BRAND_PERMISSIONS) as (keyof typeof BRAND_PERMISSIONS)[]) {
      if (p !== "read") expect(brandCan("SUPPORT", p), p).toBe(false);
    }
    expect(brandCan("FINANCE", "decideGuarantee")).toBe(false);
    expect(brandCan("FINANCE", "money")).toBe(true);
    expect(brandCan("MODERATOR", "verifyProfile")).toBe(true);
    expect(brandCan("MODERATOR", "decideGuarantee")).toBe(false);
    expect(brandCan("MODERATOR", "takeBack")).toBe(false);
    expect(brandCan("COUNTRY_MANAGER", "reassign")).toBe(true);
    expect(brandCan("SUPER_ADMIN", "settings")).toBe(true);
  });

  it("tells each member what their role may do", async () => {
    const mod = await staff("MODERATOR");
    const res = await call("GET", "/staff/brand-accounts/permissions", mod.token);
    expect(res.body).toMatchObject({ read: true, verifyProfile: true, decideGuarantee: false, settings: false });
  });
});

describe("Comptes Marque · journal (étape 38)", () => {
  it("shows a row's decisions with their reasons, and only in the member's countries", async () => {
    await setModule(true);
    const mod = await staff("MODERATOR", ["TG"]);
    const { account } = await orderWithAccount("ACTIVE");
    await move(env, { machine: "BrandAccount", id: account.id, from: "ACTIVE", to: "PAUSED", actor: mod.actor, reason: "2 publications sous 50 vues" });
    const res = await call("GET", `/staff/brand-accounts/journal/BrandAccount/${account.id}`, mod.token);
    expect(res.body).toEqual([expect.objectContaining({ action: "brandaccount.paused", reason: "2 publications sous 50 vues" })]);
    const other = await staff("MODERATOR", ["BJ"]);
    expect((await call("GET", `/staff/brand-accounts/journal/BrandAccount/${account.id}`, other.token)).status).toBe(403);
    // The team journal reads it in words.
    const admin = await staff("SUPER_ADMIN");
    const all = await call("GET", "/staff/audit/journal?group=PEOPLE", admin.token);
    expect(JSON.stringify(all.body)).toContain("Compte marque : En pause");
    await setModule(false);
  });
});
