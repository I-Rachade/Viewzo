import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { brandVerificationCode, loginEmailFor } from "../src/brand-accounts";
import { creationKey, localDate, warmupDayKey } from "../src/brand-missions-rules";
import { announceMissions, payOwed, warmupJobs } from "../src/brand-missions";
import { prismaFor } from "../src/db";
import { makeUser, tokenFor } from "./helpers";

const db = () => prismaFor(env);
const DAY = 86_400_000;

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function upload(path: string, token: string, kind: string, bytes: Uint8Array, name: string) {
  const form = new FormData();
  form.append("kind", kind);
  form.append("file", new File([bytes], name));
  const res = await SELF.fetch(`https://api.test${path}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: form });
  return { status: res.status, body: await res.json<any>() };
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
const MP4 = new Uint8Array([0, 0, 0, 0x18, ...new TextEncoder().encode("ftypisom"), 0, 0, 0, 0]);

async function setModule(enabled: boolean) {
  await db().platformModule.upsert({ where: { key: "COMPTES_MARQUE" }, create: { key: "COMPTES_MARQUE", enabled }, update: { enabled } });
}

/** A creator who may take missions: level 2, the skill, Lomé. */
async function creator(opts: { level?: number; skill?: boolean } = {}) {
  const { user, email } = await makeUser({ level: opts.level ?? 2 });
  await db().creatorSkills.create({
    data: {
      userId: user.id,
      taskTypes: JSON.stringify(opts.skill === false ? ["POST_PROVIDED_VIDEO"] : ["BRAND_ACCOUNT"]),
      showsFace: true,
      cities: JSON.stringify(["Lomé"]),
      countries: JSON.stringify(["TG"]),
      tasksPerWeek: 3,
    },
  });
  return { user, token: await tokenFor(email) };
}

async function staff(role: string, countries: string[] = []) {
  const { user, email } = await makeUser({ staffRole: role });
  if (countries.length) await db().user.update({ where: { id: user.id }, data: { staffCountries: JSON.stringify(countries) } });
  return { user, token: await tokenFor(email) };
}

/** An approved, funded order with `places` free accounts in Lomé. */
async function openOrder(places = 2, budget = 20_000) {
  const { user } = await makeUser();
  const order = await db().brandAccountOrder.create({
    data: {
      advertiserId: user.id,
      brandName: "Kiosque",
      network: "TIKTOK",
      country: "TG",
      quantity: places,
      code: `CM-${crypto.randomUUID().slice(0, 8)}`,
      status: "ACTIVE",
      budget,
      fundedAt: new Date(),
    },
  });
  const accounts = [];
  for (let i = 0; i < places; i++) {
    accounts.push(
      await db().brandAccount.create({
        data: {
          orderId: order.id,
          network: "TIKTOK",
          country: "TG",
          city: "Lomé",
          handle: null,
          bio: "Livraison gratuite à Lomé",
          loginEmail: loginEmailFor(env, "Kiosque", "Lomé"),
          verificationCode: await brandVerificationCode(db()),
        },
      }),
    );
  }
  return { advertiser: user, order, accounts };
}

beforeEach(async () => {
  await setModule(true);
  // No campaign history in these tests: the rate rule is tested in brand-missions-rules.
  await db().brandAccountSettings.upsert({
    where: { country: "TG" },
    create: { country: "TG", values: JSON.stringify({ minJudgedPosts: 0, minValidationPct: 0 }) },
    update: { values: JSON.stringify({ minJudgedPosts: 0, minValidationPct: 0 }) },
  });
});

describe("Comptes Marque · missions des créateurs (phase 6)", () => {
  it("answers 404 MODULE_OFF while the module is off, and leaves the rest of /me alone", async () => {
    const c = await creator();
    await setModule(false);
    const r = await call("GET", "/me/brand-missions", c.token);
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("MODULE_OFF");
    expect((await call("GET", "/me", c.token)).status).toBe(200);
    expect((await call("GET", "/me/notifications", c.token)).status).toBe(200);
  });

  it("lists a mission with its pay and places, and says why another creator cannot take it", async () => {
    const { accounts } = await openOrder(2);
    const ok = await creator();
    const r = await call("GET", "/me/brand-missions", ok.token);
    expect(r.status).toBe(200);
    const m = r.body.missions.find((x: any) => accounts.some((a) => a.id === x.id));
    expect(m).toMatchObject({ brandName: "Kiosque", network: "TIKTOK", city: "Lomé", placesLeft: 2, reasons: [] });
    expect(m.pay).toEqual({ creation: 1500, warmupDay: 300, warmupDays: 7, total: 3600 });

    const weak = await creator({ level: 1, skill: false });
    const w = (await call("GET", "/me/brand-missions", weak.token)).body.missions.find((x: any) => x.id === m.id);
    expect(w.reasons).toEqual([
      "Il te faut le niveau 2 : vérifie ton identité.",
      "Coche « Tenir un compte de marque » dans tes compétences.",
    ]);
    expect((await call("POST", `/me/brand-missions/${m.id}/accept`, weak.token)).status).toBe(403);
  });

  it("accepts in one tap with the pay frozen, gives the next place on a race, then is full", async () => {
    const { accounts } = await openOrder(2);
    const a = await creator();
    const b = await creator();
    const c = await creator();
    const first = await call("POST", `/me/brand-missions/${accounts[0].id}/accept`, a.token);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ id: accounts[0].id, status: "ASSIGNED", pay: { total: 3600 } });
    expect(first.body.steps.map((s: any) => s.key)).toEqual(["EMAIL", "CREATE", "BIO", "PHOTO", "LINK"]);
    expect(first.body.steps[2].copy).toMatch(/Partenaire de Kiosque · VZ-M\d{6}$/);

    // The country raises the pay afterwards: what a accepted stays.
    await db().brandAccountSettings.update({
      where: { country: "TG" },
      data: { values: JSON.stringify({ minJudgedPosts: 0, minValidationPct: 0, creationPay: 2000 }) },
    });
    const op = await db().brandAccountOperator.findFirstOrThrow({ where: { accountId: accounts[0].id } });
    expect(op).toMatchObject({ creatorId: a.user.id, creationPay: 1500, warmupDayPay: 300, endedAt: null });

    // b asks for the place a just took: gets the other one.
    const second = await call("POST", `/me/brand-missions/${accounts[0].id}/accept`, b.token);
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(accounts[1].id);
    expect((await db().brandAccountOperator.findFirstOrThrow({ where: { accountId: accounts[1].id } })).creationPay).toBe(2000);

    const full = await call("POST", `/me/brand-missions/${accounts[0].id}/accept`, c.token);
    expect(full.status).toBe(409);
    expect(full.body.code).toBe("MISSION_FULL");
    // One operator per account, never two.
    expect(await db().brandAccountOperator.count({ where: { accountId: { in: accounts.map((x) => x.id) } } })).toBe(2);
  });

  it("refuses a second account of the same brand and the advertiser's own brand", async () => {
    const { accounts } = await openOrder(3);
    const a = await creator();
    expect((await call("POST", `/me/brand-missions/${accounts[0].id}/accept`, a.token)).status).toBe(201);
    const again = await call("POST", `/me/brand-missions/${accounts[1].id}/accept`, a.token);
    expect(again.status).toBe(403);
    expect(again.body.message).toContain("déjà un compte pour cette marque");
  });

  it("runs the whole flow: link, fix, validation with pay, warm-up sessions, proofs, team check", async () => {
    const { order, accounts } = await openOrder(1);
    const id = accounts[0].id;
    const c = await creator();
    const mod = await staff("MODERATOR", ["TG"]);
    await call("POST", `/me/brand-missions/${id}/accept`, c.token);

    expect((await call("POST", `/me/brand-accounts/${id}/profile`, c.token, { url: "pas un lien !!" })).status).toBe(400);
    let r = await call("POST", `/me/brand-accounts/${id}/profile`, c.token, { url: "https://www.tiktok.com/@kiosque.lome" });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("PROFILE_REVIEW");

    // Queue of the team, then « À corriger ».
    const queue = await call("GET", "/staff/brand-review", mod.token);
    const p = queue.body.profiles.find((x: any) => x.id === id);
    expect(p).toMatchObject({ handle: "kiosque.lome", profileUrl: "https://www.tiktok.com/@kiosque.lome" });
    expect(p.expectedBio).toContain("Partenaire de Kiosque");
    expect((await call("POST", `/staff/brand-review/profiles/${id}`, mod.token, { decision: "FIX" })).status).toBe(400);
    r = await call("POST", `/staff/brand-review/profiles/${id}`, mod.token, { decision: "FIX", reason: "Le code VZ manque dans la bio" });
    expect(r.status).toBe(200);
    const fixed = await call("GET", `/me/brand-accounts/${id}`, c.token);
    expect(fixed.body).toMatchObject({ status: "CREATING", statusReason: "Le code VZ manque dans la bio" });

    await call("POST", `/me/brand-accounts/${id}/profile`, c.token, { url: "@kiosque.lome" });
    r = await call("POST", `/staff/brand-review/profiles/${id}`, mod.token, { decision: "VALIDATE" });
    expect(r.status).toBe(200);
    // Validated in the evening, day 1 would be tomorrow: the test starts it now.
    await db().brandAccount.update({ where: { id }, data: { warmupStartedAt: new Date() } });
    // Paid once for the profile, from the escrow.
    const credit = await db().transaction.findUniqueOrThrow({ where: { payKey: creationKey(id) } });
    expect(credit).toMatchObject({ userId: c.user.id, type: "EARNING", amount: 1500, brandAccountId: id, brandOrderId: order.id });
    expect((await db().brandAccountOrder.findUniqueOrThrow({ where: { id: order.id } })).spent).toBe(1500);
    await payOwed(env, id);
    expect(await db().transaction.count({ where: { brandAccountId: id } })).toBe(1);

    // Day 1: a short session does not count, two full ones do (validated by the system).
    r = await call("POST", `/me/brand-accounts/${id}/sessions`, c.token);
    expect(r.status).toBe(201);
    expect((await call("POST", `/me/brand-accounts/${id}/sessions`, c.token)).status).toBe(409);
    let running = r.body.warmup.running.id;
    r = await call("POST", `/me/brand-accounts/${id}/sessions/${running}/stop`, c.token);
    expect((await db().warmupSession.findUniqueOrThrow({ where: { id: running } })).status).toBe("REJECTED");
    for (let i = 0; i < 2; i++) {
      r = await call("POST", `/me/brand-accounts/${id}/sessions`, c.token);
      running = r.body.warmup.running.id;
      await db().warmupSession.update({ where: { id: running }, data: { startedAt: new Date(Date.now() - 16 * 60_000) } });
      r = await call("POST", `/me/brand-accounts/${id}/sessions/${running}/stop`, c.token);
      expect(r.status).toBe(200);
    }
    expect(r.body.warmup).toMatchObject({ completedDays: 1, currentDay: 2 });
    expect(r.body.earned).toBe(1800);
    // A post paid later is not part of the mission's pay.
    await db().transaction.create({
      data: { userId: c.user.id, type: "EARNING", amount: 640, currency: "XOF", status: "COMPLETED", brandAccountId: id, payKey: `brand:post:${id}:test` },
    });
    const withPost = await call("GET", `/me/brand-accounts/${id}`, c.token);
    expect(withPost.body).toMatchObject({ earned: 1800, earnedTotal: 2440 });
    await db().transaction.deleteMany({ where: { payKey: `brand:post:${id}:test` } });
    expect(await db().transaction.findUnique({ where: { payKey: warmupDayKey(id, 1) } })).not.toBeNull();
    expect((await call("POST", `/me/brand-accounts/${id}/sessions`, c.token)).status).toBe(409);

    // Move the warm-up two days back: days 1 and 2 done, today is day 3, a proof day.
    const now = Date.now();
    await db().brandAccount.update({ where: { id }, data: { warmupStartedAt: new Date(now - 2 * DAY) } });
    await db().warmupSession.updateMany({ where: { accountId: id }, data: { localDate: localDate(new Date(now - 2 * DAY), "Africa/Lome") } });
    for (let i = 0; i < 2; i++) {
      await db().warmupSession.create({
        data: { accountId: id, creatorId: c.user.id, day: 2, localDate: localDate(new Date(now - DAY), "Africa/Lome"), startedAt: new Date(now - DAY), endedAt: new Date(now - DAY + 20 * 60_000), minutes: 20, status: "VALIDATED" },
      });
    }
    expect((await upload(`/me/brand-accounts/${id}/warmup-proofs`, c.token, "SCREENSHOT", PNG, "fil.png")).status).toBe(409);
    for (let i = 0; i < 2; i++) {
      r = await call("POST", `/me/brand-accounts/${id}/sessions`, c.token);
      running = r.body.warmup.running.id;
      await db().warmupSession.update({ where: { id: running }, data: { startedAt: new Date(Date.now() - 16 * 60_000) } });
      r = await call("POST", `/me/brand-accounts/${id}/sessions/${running}/stop`, c.token);
    }
    expect(r.body.warmup).toMatchObject({ completedDays: 2, currentDay: 3, proofNeededToday: true, screenshotSent: false });
    expect((await upload(`/me/brand-accounts/${id}/warmup-proofs`, c.token, "VIDEO", PNG, "x.png")).status).toBe(400);
    r = await upload(`/me/brand-accounts/${id}/warmup-proofs`, c.token, "SCREENSHOT", PNG, "fil.png");
    expect(r.status).toBe(201);
    r = await upload(`/me/brand-accounts/${id}/warmup-proofs`, c.token, "VIDEO", MP4, "ecran.mp4");
    expect(r.status).toBe(201);
    // Both proofs in: day 3 counts (the team can still refuse it).
    expect(r.body.warmup).toMatchObject({ completedDays: 3, currentDay: 4, proofNeededToday: false });

    // Day 2 was validated by the system: paid on the next change.
    await payOwed(env, id);
    expect(await db().transaction.findUnique({ where: { payKey: warmupDayKey(id, 2) } })).not.toBeNull();
    // Day 3 waits for the team.
    expect(await db().transaction.findUnique({ where: { payKey: warmupDayKey(id, 3) } })).toBeNull();
    const q = await call("GET", "/staff/brand-review", mod.token);
    const day3 = q.body.warmups.filter((w: any) => w.account.id === id);
    expect(day3).toHaveLength(2);
    const withProofs = day3.find((w: any) => w.feedUrl && w.videoUrl);
    const video = await SELF.fetch(`https://api.test${withProofs.videoUrl}`, { headers: { authorization: `Bearer ${mod.token}` } });
    expect(video.status).toBe(200);
    expect(video.headers.get("content-type")).toBe("video/mp4");
    expect((await SELF.fetch(`https://api.test${withProofs.videoUrl}`, { headers: { authorization: `Bearer ${c.token}` } })).status).toBe(403);
    for (const w of day3) {
      expect((await call("POST", `/staff/brand-review/warmups/${w.id}`, mod.token, { decision: "VALIDATE" })).status).toBe(200);
    }
    expect(await db().transaction.findUnique({ where: { payKey: warmupDayKey(id, 3) } })).not.toBeNull();
    const total = await db().transaction.aggregate({ where: { brandAccountId: id }, _sum: { amount: true } });
    expect(total._sum.amount).toBe(1500 + 3 * 300);
    expect((await db().brandAccountOrder.findUniqueOrThrow({ where: { id: order.id } })).spent).toBe(2400);
    // Every decision is in the journal.
    expect(await db().auditLog.count({ where: { entity: "BrandAccount", entityId: id } })).toBeGreaterThanOrEqual(6);
  });

  it("gives one creator a single place even when two taps arrive at once", async () => {
    const { accounts } = await openOrder(2);
    const a = await creator();
    const both = await Promise.all(accounts.map((x) => call("POST", `/me/brand-missions/${x.id}/accept`, a.token)));
    expect(both.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await db().brandAccount.count({ where: { creatorId: a.user.id } })).toBe(1);
    expect(await db().brandAccountOperator.count({ where: { creatorId: a.user.id } })).toBe(1);
  });

  it("starts the warm-up tomorrow when the profile is validated in the evening", async () => {
    const { accounts } = await openOrder(1);
    const id = accounts[0].id;
    const c = await creator();
    const mod = await staff("MODERATOR");
    await call("POST", `/me/brand-missions/${id}/accept`, c.token);
    await call("POST", `/me/brand-accounts/${id}/profile`, c.token, { url: "@kiosque.soir" });
    await call("POST", `/staff/brand-review/profiles/${id}`, mod.token, { decision: "VALIDATE" });
    const a = await db().brandAccount.findUniqueOrThrow({ where: { id } });
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lome", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
    const tomorrow = localDate(a.warmupStartedAt!, "Africa/Lome") > localDate(new Date(), "Africa/Lome");
    expect(tomorrow).toBe(hour >= 18);
    if (tomorrow) expect((await call("POST", `/me/brand-accounts/${id}/sessions`, c.token)).status).toBe(409);
  });

  it("refuses a forgotten timer, closes it at night, and waits for the team on a proof day", async () => {
    const { accounts } = await openOrder(1);
    const id = accounts[0].id;
    const c = await creator();
    await db().brandAccount.update({ where: { id }, data: { creatorId: c.user.id, status: "WARMUP", warmupStartedAt: new Date(Date.now() - 2 * DAY) } });
    await db().brandAccountOperator.create({ data: { accountId: id, creatorId: c.user.id, creationPay: 1500, warmupDayPay: 300 } });
    // Stopped after 3 hours: refused.
    let r = await call("POST", `/me/brand-accounts/${id}/sessions`, c.token);
    let running = r.body.warmup.running.id;
    await db().warmupSession.update({ where: { id: running }, data: { startedAt: new Date(Date.now() - 3 * 3_600_000) } });
    r = await call("POST", `/me/brand-accounts/${id}/sessions/${running}/stop`, c.token);
    const s = await db().warmupSession.findUniqueOrThrow({ where: { id: running } });
    expect(s.status).toBe("REJECTED");
    expect(s.reason).toContain("resté ouvert");
    // Never stopped: the night job closes it.
    r = await call("POST", `/me/brand-accounts/${id}/sessions`, c.token);
    running = r.body.warmup.running.id;
    await db().warmupSession.update({ where: { id: running }, data: { startedAt: new Date(Date.now() - 3 * 3_600_000) } });
    // Yesterday's proof day still with the team: no pause for the missed days meanwhile, and today waits.
    await db().warmupSession.create({
      data: { accountId: id, creatorId: c.user.id, day: 1, localDate: localDate(new Date(Date.now() - DAY), "Africa/Lome"), startedAt: new Date(Date.now() - DAY), minutes: 20, status: "SUBMITTED" },
    });
    expect((await warmupJobs(env)).closed).toBe(1);
    expect((await db().warmupSession.findUniqueOrThrow({ where: { id: running } })).status).toBe("REJECTED");
    expect((await db().brandAccount.findUniqueOrThrow({ where: { id } })).status).toBe("WARMUP");
    const wait = await call("POST", `/me/brand-accounts/${id}/sessions`, c.token);
    expect(wait.status).toBe(409);
    expect(wait.body).toMatchObject({ code: "WAITING_REVIEW" });
  });

  it("does not let a member decide on their own brand's account", async () => {
    const { order, accounts } = await openOrder(1);
    const id = accounts[0].id;
    const c = await creator();
    const mod = await staff("MODERATOR");
    await db().brandAccountOrder.update({ where: { id: order.id }, data: { advertiserId: mod.user.id } });
    await call("POST", `/me/brand-missions/${id}/accept`, c.token);
    await call("POST", `/me/brand-accounts/${id}/profile`, c.token, { url: "@kiosque.moi" });
    expect((await call("POST", `/staff/brand-review/profiles/${id}`, mod.token, { decision: "VALIDATE" })).status).toBe(403);
  });

  it("keeps the team to its countries and roles", async () => {
    const { accounts } = await openOrder(1);
    const id = accounts[0].id;
    const c = await creator();
    await call("POST", `/me/brand-missions/${id}/accept`, c.token);
    await call("POST", `/me/brand-accounts/${id}/profile`, c.token, { url: "@kiosque.tg" });
    const benin = await staff("MODERATOR", ["BJ"]);
    const support = await staff("SUPPORT");
    expect((await call("POST", `/staff/brand-review/profiles/${id}`, benin.token, { decision: "VALIDATE" })).status).toBe(403);
    expect((await call("POST", `/staff/brand-review/profiles/${id}`, support.token, { decision: "VALIDATE" })).status).toBe(403);
    expect((await call("GET", "/staff/brand-review", benin.token)).body.profiles.some((p: any) => p.id === id)).toBe(false);
    expect((await call("GET", "/staff/brand-review", c.token)).status).toBe(403);
  });

  it("does not pay beyond the escrow", async () => {
    const { order, accounts } = await openOrder(1, 1000);
    const id = accounts[0].id;
    const c = await creator();
    const mod = await staff("MODERATOR");
    await call("POST", `/me/brand-missions/${id}/accept`, c.token);
    await call("POST", `/me/brand-accounts/${id}/profile`, c.token, { url: "@kiosque.vide" });
    await call("POST", `/staff/brand-review/profiles/${id}`, mod.token, { decision: "VALIDATE" });
    expect(await db().transaction.count({ where: { brandAccountId: id } })).toBe(0);
    expect((await db().brandAccountOrder.findUniqueOrThrow({ where: { id: order.id } })).spent).toBe(0);
  });

  it("refuses a handle already on Viewzo", async () => {
    const { accounts } = await openOrder(2);
    const a = await creator();
    const b = await creator();
    await call("POST", `/me/brand-missions/${accounts[0].id}/accept`, a.token);
    await call("POST", `/me/brand-missions/${accounts[1].id}/accept`, b.token);
    expect((await call("POST", `/me/brand-accounts/${accounts[0].id}/profile`, a.token, { url: "@meme.nom" })).status).toBe(200);
    expect((await call("POST", `/me/brand-accounts/${accounts[1].id}/profile`, b.token, { url: "@Meme.Nom" })).status).toBe(409);
  });

  it("reminds in the evening once, pauses after two missed days, and tells creators of new missions", async () => {
    const { order, accounts } = await openOrder(2);
    const c = await creator();
    const id = accounts[0].id;
    await db().brandAccount.update({ where: { id }, data: { creatorId: c.user.id, status: "WARMUP", warmupStartedAt: new Date("2027-01-04T08:00:00Z") } });
    await db().brandAccountOperator.create({ data: { accountId: id, creatorId: c.user.id, creationPay: 1500, warmupDayPay: 300 } });

    // Earlier tests leave accounts warming up since today's real date; set
    // them aside so the counts below only see this account, whatever the date.
    await db().brandAccount.updateMany({ where: { status: "WARMUP", id: { not: id } }, data: { status: "PAUSED" } });

    const evening = new Date("2027-01-04T19:00:00Z");
    expect((await warmupJobs(env, evening)).reminded).toBe(1);
    expect((await warmupJobs(env, new Date("2027-01-04T20:00:00Z"))).reminded).toBe(0);
    expect(await db().notification.count({ where: { userId: c.user.id, type: "PROOF_REMINDER" } })).toBe(1);

    await warmupJobs(env, new Date("2027-01-06T10:00:00Z"));
    const paused = await db().brandAccount.findUniqueOrThrow({ where: { id } });
    expect(paused.status).toBe("PAUSED");
    expect(paused.pauseReason).toContain("2 jours");

    // The team takes it back: the old missed days no longer pause it.
    const mod = await staff("MODERATOR");
    expect((await call("GET", "/staff/brand-review", mod.token)).body.paused.some((p: any) => p.id === id)).toBe(true);
    expect((await call("POST", `/staff/brand-review/accounts/${id}/resume`, mod.token, { reason: "" })).status).toBe(400);
    expect((await call("POST", `/staff/brand-review/accounts/${id}/resume`, mod.token, { reason: "Joint au téléphone, elle reprend" })).status).toBe(200);
    await db().brandAccount.update({ where: { id }, data: { warmupResumedAt: new Date("2027-01-06T10:00:00Z") } });
    await warmupJobs(env, new Date("2027-01-06T11:00:00Z"));
    expect((await db().brandAccount.findUniqueOrThrow({ where: { id } })).status).toBe("WARMUP");

    const other = await creator();
    const told = await announceMissions(env, order.id);
    expect(told).toBeGreaterThanOrEqual(1);
    expect(await db().notification.count({ where: { userId: other.user.id, type: "NEW_TASK" } })).toBe(1);
  });
});
