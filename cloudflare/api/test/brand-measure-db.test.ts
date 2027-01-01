import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { brandVerificationCode, loginEmailFor } from "../src/brand-accounts";
import { checkBrandPost, computeHealth, decideGuarantee, judgePosts, markBlocked, payRegularity, refreshEarnings, resumeAccount, runBrandJobs, verifyPost } from "../src/brand-measure";
import { sendMondayReports } from "../src/brand-measure-routes";
import { prismaFor } from "../src/db";
import { makeUser, tokenFor } from "./helpers";

const db = () => prismaFor(env);
const DAY = 86_400_000;
const HOUR = 3_600_000;

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    /* CSV */
  }
  return { status: res.status, body: parsed };
}

async function setModule(enabled: boolean) {
  await db().platformModule.upsert({ where: { key: "COMPTES_MARQUE" }, create: { key: "COMPTES_MARQUE", enabled }, update: { enabled } });
}

async function staff(role = "SUPER_ADMIN") {
  const { user, email } = await makeUser({ staffRole: role });
  return { user, token: await tokenFor(email), actor: { userId: user.id, role: role as never, countries: [] as string[] } };
}

/** A funded order, an active account held by a level 2 creator. */
async function setup(plan: "TRIAL" | "GROWTH" = "TRIAL", budget = 200_000) {
  const brand = await makeUser();
  const creator = await makeUser({ level: 2 });
  const order = await db().brandAccountOrder.create({
    data: { advertiserId: brand.user.id, code: `CM-${crypto.randomUUID().slice(0, 8)}`, brandName: "Kiosque", network: "TIKTOK", country: "TG", quantity: 1, plan, budget, fundedAt: new Date(), status: "ACTIVE" },
  });
  const account = await db().brandAccount.create({
    data: {
      orderId: order.id,
      network: "TIKTOK",
      country: "TG",
      city: "Lomé",
      handle: "kiosque.lome",
      creatorId: creator.user.id,
      loginEmail: loginEmailFor(env, "Kiosque", "Lomé"),
      verificationCode: await brandVerificationCode(db()),
      status: "ACTIVE",
    },
  });
  return { brand, creator, order, account };
}

async function publishedPost(accountId: string, creatorId: string, publishedAt: Date, opts: { lateMinutes?: number; views?: number[] } = {}) {
  const post = await db().brandPost.create({
    data: {
      accountId,
      creatorId,
      status: "PUBLISHED",
      windowStart: new Date(publishedAt.getTime() - HOUR),
      windowEnd: new Date(publishedAt.getTime() + 2 * HOUR),
      publishedAt,
      lateMinutes: opts.lateMinutes ?? null,
      lateAt: opts.lateMinutes ? publishedAt : null,
      url: "https://www.tiktok.com/@kiosque.lome/video/1",
      brandedFlag: true,
    },
  });
  for (const [i, v] of (opts.views ?? []).entries()) {
    await db().viewSnapshot.create({ data: { brandPostId: post.id, views: v, source: "API", takenAt: new Date(publishedAt.getTime() + (i + 1) * HOUR) } });
  }
  return post;
}

const earnings = (userId: string) =>
  db().transaction.findMany({ where: { userId, type: "EARNING", payKey: { startsWith: "brand:" } }, orderBy: { createdAt: "asc" } });

describe("phase 8 · interrupteur éteint", () => {
  it("les routes répondent 404 et les tâches ne font rien", async () => {
    await setModule(false);
    const { brand, order } = await setup();
    const token = await tokenFor(brand.email);
    expect((await call("GET", `/me/brand-reports/${order.id}`, token)).body.code).toBe("MODULE_OFF");
    expect((await call("GET", "/me/brand-earnings", token)).status).toBe(404);
    expect((await call("GET", "/me/wallet/sources", token)).status).toBe(404);
    expect(await runBrandJobs(env)).toBe("module off");
    // The usual withdrawal minimum stays.
    expect((await call("GET", "/me/wallet", token)).body.minWithdrawal).toBe(1_000);
  });
});

describe("phase 8 · paie d'une publication (72, 74)", () => {
  it("valide, crédite la publication, puis le bonus vues au jour 30, une seule fois", async () => {
    await setModule(true);
    const { creator, order, account } = await setup("TRIAL");
    const admin = await staff();
    const t0 = new Date(Date.now() - 31 * DAY);
    const post = await publishedPost(account.id, creator.user.id, t0, { views: [400, 2_600] });

    const v = await verifyPost(env, { postId: post.id, actor: admin.actor, approve: true, reason: "Lien, mention et étiquette vus" });
    expect(v).toMatchObject({ ok: true, base: 400 });
    // Trial: 800 per post taken from the escrow.
    expect((await db().brandAccountOrder.findUniqueOrThrow({ where: { id: order.id } })).spent).toBe(800);

    // A reading after day 30 is ignored.
    await db().viewSnapshot.create({ data: { brandPostId: post.id, views: 90_000, source: "API", takenAt: new Date(t0.getTime() + 30.5 * DAY) } });
    await refreshEarnings(env);
    await refreshEarnings(env);
    const after = await db().brandPost.findUniqueOrThrow({ where: { id: post.id } });
    expect(after).toMatchObject({ status: "PAID", views: 2_600, earned: 400 + 390, cost: 800 + 1_040 });
    const paid = await earnings(creator.user.id);
    expect(paid.map((t) => [t.payKey, t.amount])).toEqual([
      [`brand:post:${post.id}`, 400],
      [`brand:views:${post.id}`, 390],
    ]);
    expect((await db().brandAccountOrder.findUniqueOrThrow({ where: { id: order.id } })).spent).toBe(1_840);
  });

  it("paie moitié prix en retard et estime le gain chaque heure", async () => {
    await setModule(true);
    const { creator, account } = await setup("GROWTH");
    const admin = await staff();
    const post = await publishedPost(account.id, creator.user.id, new Date(Date.now() - 5 * HOUR), { lateMinutes: 40, views: [1_000, 4_000] });
    await refreshEarnings(env);
    const est = await db().brandPost.findUniqueOrThrow({ where: { id: post.id } });
    expect(est).toMatchObject({ views: 4_000, estimatedEarning: 200 + 600 });
    await verifyPost(env, { postId: post.id, actor: admin.actor, approve: true, reason: "ok" });
    const res = await call("GET", "/me/brand-earnings", await tokenFor(creator.email));
    expect(res.body).toMatchObject({ credited: 200, estimated: 600 });
    expect(res.body.posts[0]).toMatchObject({ late: true, views: 4_000, earned: 200 });
  });

  it("refuse une publication sans rien payer", async () => {
    await setModule(true);
    const { creator, account } = await setup();
    const admin = await staff();
    const post = await publishedPost(account.id, creator.user.id, new Date());
    const res = await call("POST", `/staff/brand-accounts/posts/${post.id}/verify`, admin.token, { approve: false, reason: "Mention absente" });
    expect(res.body.status).toBe("REJECTED");
    expect(await earnings(creator.user.id)).toEqual([]);
  });
});

describe("phase 8 · contrôle automatique et lecture (71, 75)", () => {
  it("lit la capture, garde la plus basse des vues et note le résultat", async () => {
    await setModule(true);
    const { creator, account } = await setup();
    const post = await publishedPost(account.id, creator.user.id, new Date());
    await env.FILES.put("proofs/test.png", new Uint8Array([1, 2, 3]));
    await db().postProof.create({ data: { brandPostId: post.id, kind: "SCREENSHOT", fileKey: "proofs/test.png", mimeType: "image/png", declaredViews: 1_500, sha256: "abc", capturedAt: new Date() } });
    const r = await checkBrandPost(env, post.id, {
      read: async () => ({ views: 1_000, shownTime: null, handle: "kiosque.lome", partnerMention: true, brandedLabel: true }),
    });
    expect(r?.color).toBe("ORANGE");
    expect(r?.checks.find((c) => c.code === "VIEWS_READ")).toBeTruthy();
    const saved = await db().brandPost.findUniqueOrThrow({ where: { id: post.id }, include: { snapshots: true } });
    expect(saved.checkResult).toBe("ORANGE");
    expect(saved.snapshots.map((s) => [s.views, s.source])).toEqual([[1_000, "AI"]]);
  });

  it("une capture lue par l'IA ne crée aucun bonus vues sans le chiffre de l'équipe", async () => {
    await setModule(true);
    const { creator, account } = await setup();
    const admin = await staff();
    const t0 = new Date(Date.now() - 31 * DAY);
    const post = await publishedPost(account.id, creator.user.id, t0);
    await db().viewSnapshot.create({ data: { brandPostId: post.id, views: 80_000, source: "AI", takenAt: new Date(t0.getTime() + HOUR) } });
    await verifyPost(env, { postId: post.id, actor: admin.actor, approve: true, reason: "ok" });
    await refreshEarnings(env);
    const after = await db().brandPost.findUniqueOrThrow({ where: { id: post.id } });
    expect(after.views).toBe(0);
    expect(await db().transaction.count({ where: { payKey: `brand:views:${post.id}` } })).toBe(0);
  });

  it("l'équipe doit donner les vues comptées pour valider", async () => {
    await setModule(true);
    const { creator, account } = await setup();
    const admin = await staff();
    const post = await publishedPost(account.id, creator.user.id, new Date());
    const res = await call("POST", `/staff/brand-accounts/posts/${post.id}/verify`, admin.token, { approve: true, reason: "Tout est vu" });
    expect(res.status).toBe(400);
  });

  it("rouge et créateur prévenu quand la mention manque", async () => {
    await setModule(true);
    const { creator, account } = await setup();
    const post = await publishedPost(account.id, creator.user.id, new Date());
    await env.FILES.put("proofs/t2.png", new Uint8Array([1]));
    await db().postProof.create({ data: { brandPostId: post.id, kind: "SCREENSHOT", fileKey: "proofs/t2.png", mimeType: "image/png", capturedAt: new Date() } });
    const r = await checkBrandPost(env, post.id, { read: async () => ({ views: null, shownTime: null, handle: null, partnerMention: false, brandedLabel: null }) });
    expect(r?.color).toBe("RED");
    const n = await db().notification.findFirst({ where: { userId: creator.user.id, type: "POST_NEEDS_FIX" } });
    expect(n?.body).toContain("Mention");
  });
});

describe("phase 8 · pause, garantie de bout en bout, santé (77, 78)", () => {
  it("met en pause après 2 publications sous 50 vues, puis l'équipe relance", async () => {
    await setModule(true);
    const { creator, account } = await setup();
    const admin = await staff();
    for (const d of [5, 4]) await publishedPost(account.id, creator.user.id, new Date(Date.now() - d * DAY), { views: [30] });
    await judgePosts(env);
    expect((await db().brandAccount.findUniqueOrThrow({ where: { id: account.id } })).status).toBe("PAUSED");
    expect(await resumeAccount(env, account.id, admin.actor, "Contenu vérifié, on reprend")).toBe(true);
    // The two posts already acted on no longer count.
    await judgePosts(env);
    expect((await db().brandAccount.findUniqueOrThrow({ where: { id: account.id } })).status).toBe("ACTIVE");
  });

  it("garantie : 3 publications sous 100, compte remplacé, crédits rendus dans le wallet de la marque", async () => {
    await setModule(true);
    const { brand, creator, order, account } = await setup("TRIAL");
    const admin = await staff();
    const posts = [];
    for (const [d, v] of [[6, 80], [5, 60], [4, 90]] as const) {
      const p = await publishedPost(account.id, creator.user.id, new Date(Date.now() - d * DAY), { views: [v] });
      await verifyPost(env, { postId: p.id, actor: admin.actor, approve: true, reason: "ok" });
      posts.push(p);
    }
    expect((await db().brandAccountOrder.findUniqueOrThrow({ where: { id: order.id } })).spent).toBe(2_400);
    await judgePosts(env);
    expect((await db().brandAccount.findUniqueOrThrow({ where: { id: account.id } })).status).toBe("FRAGILE");
    const g = await db().guarantee.findFirstOrThrow({ where: { accountId: account.id } });
    expect(JSON.parse(g.postIds)).toEqual(posts.map((p) => p.id));

    // The brand sees the request and its reason.
    const brandToken = await tokenFor(brand.email);
    const report = await call("GET", `/me/brand-reports/${order.id}`, brandToken);
    expect(report.body.guarantees[0]).toMatchObject({ status: "REQUESTED" });

    const moderator = await staff("MODERATOR");
    expect((await call("POST", `/staff/brand-accounts/guarantees/${g.id}/decide`, moderator.token, { accept: true, reason: "x".repeat(5) })).status).toBe(403);
    const res = await call("POST", `/staff/brand-accounts/guarantees/${g.id}/decide`, admin.token, { accept: true, reason: "Trois publications faibles sans faute" });
    expect(res.body).toMatchObject({ ok: true, status: "ACCEPTED", refunded: 2_400 });
    expect((await call("POST", `/staff/brand-accounts/guarantees/${g.id}/decide`, admin.token, { accept: true, reason: "encore" })).status).toBe(409);

    const refund = await db().transaction.findMany({ where: { userId: brand.user.id, type: "REFUND" } });
    expect(refund.map((t) => t.amount)).toEqual([2_400]);
    // Given back, not returned to the escrow.
    expect(await db().brandAccountOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ spent: 2_400, refunded: 2_400 });
    const old = await db().brandAccount.findUniqueOrThrow({ where: { id: account.id } });
    expect(old.status).toBe("REPLACED");
    expect(await db().brandAccount.findUniqueOrThrow({ where: { id: old.replacedById! } })).toMatchObject({ status: "REQUESTED", orderId: order.id });
    // The creator keeps the pay of posts made without fault.
    expect((await earnings(creator.user.id)).length).toBe(3);
  });

  it("garantie refusée : le compte reprend", async () => {
    await setModule(true);
    const { creator, account } = await setup("GROWTH");
    const admin = await staff();
    for (const d of [6, 5, 4]) await publishedPost(account.id, creator.user.id, new Date(Date.now() - d * DAY), { views: [70] });
    await judgePosts(env);
    const g = await db().guarantee.findFirstOrThrow({ where: { accountId: account.id } });
    const r = await decideGuarantee(env, { guaranteeId: g.id, accept: false, reason: "Le réseau a coupé la portée ce jour-là", actor: admin.actor }, { newAccount: async () => { throw new Error("no"); } });
    expect(r).toMatchObject({ ok: true, status: "REFUSED" });
    expect((await db().brandAccount.findUniqueOrThrow({ where: { id: account.id } })).status).toBe("ACTIVE");
  });

  it("calcule la santé une fois par jour, visible par la marque", async () => {
    await setModule(true);
    const { brand, creator, order, account } = await setup();
    for (const d of [4, 3, 2]) await publishedPost(account.id, creator.user.id, new Date(Date.now() - d * DAY), { views: [3_000] });
    await judgePosts(env);
    expect(await computeHealth(env)).toBeGreaterThanOrEqual(1);
    await computeHealth(env);
    expect(await db().accountHealth.count({ where: { accountId: account.id } })).toBe(1);
    const report = await call("GET", `/me/brand-reports/${order.id}`, await tokenFor(brand.email));
    expect(report.body.accounts[0]).toMatchObject({ health: 100 });
  });
});

describe("phase 8 · rapport, wallet, seuil de retrait (73, 79, 80)", () => {
  it("rapport et CSV pour la marque seulement, résumé du lundi une fois", async () => {
    await setModule(true);
    const { brand, creator, order, account } = await setup();
    const admin = await staff();
    const p = await publishedPost(account.id, creator.user.id, new Date(Date.now() - 2 * DAY), { views: [5_000] });
    await verifyPost(env, { postId: p.id, actor: admin.actor, approve: true, reason: "ok" });
    await refreshEarnings(env);
    const token = await tokenFor(brand.email);
    const r = await call("GET", `/me/brand-reports/${order.id}`, token);
    expect(r.body.report.total).toMatchObject({ posts: 1, views: 5_000, cost: 800 });
    const csv = await call("GET", `/me/brand-reports/${order.id}/csv`, token);
    expect(csv.body).toContain("kiosque.lome;TIKTOK;Lomé;5000;0;800");
    expect((await call("GET", `/me/brand-reports/${order.id}`, await tokenFor(creator.email))).status).toBe(404);

    const monday = new Date("2027-01-11T08:30:00Z");
    expect(await sendMondayReports(env, monday)).toBeGreaterThanOrEqual(1);
    const again = await sendMondayReports(env, monday);
    const notes = await db().notification.findMany({ where: { userId: brand.user.id, type: "BRAND_UPDATE" } });
    expect(notes.filter((n) => n.title.startsWith("Rapport")).length).toBe(1);
    expect(again).toBe(0);
  });

  it("wallet par source et retrait dès 500 FCFA une fois le module ouvert", async () => {
    await setModule(true);
    const { creator, account } = await setup();
    const admin = await staff();
    const p = await publishedPost(account.id, creator.user.id, new Date(), { views: [10] });
    await verifyPost(env, { postId: p.id, actor: admin.actor, approve: true, reason: "ok" });
    const token = await tokenFor(creator.email);
    expect((await call("GET", "/me/wallet/sources", token)).body).toEqual([
      { source: "CAMPAIGN", label: "Campagnes", amount: 0 },
      { source: "LIVE", label: "Lives", amount: 0 },
      { source: "BRAND_ACCOUNT", label: "Comptes marque", amount: 400 },
    ]);
    expect((await call("GET", "/me/wallet", token)).body.minWithdrawal).toBe(500);
  });
});

describe("point de contrôle 8 · 200 publications en base, paie au franc près", () => {
  it("chaque créateur reçoit exactement le calcul fait à part", async () => {
    await setModule(true);
    const admin = await staff();
    const trial = await setup("TRIAL", 10_000_000);
    const growth = await setup("GROWTH", 10_000_000);
    let seed = 7;
    const next = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648);
    const expected = new Map<string, number>();
    const expectedSpent = new Map<string, number>();
    const t0 = Date.now() - 31 * DAY;
    for (let i = 0; i < 200; i++) {
      const s = i % 2 ? growth : trial;
      const late = next() % 5 === 0;
      const views = next() % 200_000;
      const p = await publishedPost(s.account.id, s.creator.user.id, new Date(t0 + i * 60_000), { lateMinutes: late ? 30 : undefined, views: [views] });
      await verifyPost(env, { postId: p.id, actor: admin.actor, approve: true, reason: "ok" });
      // Written from the settings table, not from the code under test.
      const post = 400;
      const bonus = Math.min(22_500, Math.floor((views * 150) / 1000));
      expected.set(s.creator.user.id, (expected.get(s.creator.user.id) ?? 0) + (late ? post / 2 : post) + bonus);
      const brandCost = s === growth ? Math.round((Math.max(0, views - 3_000) * 400) / 1000) : 800 + Math.min(60_000, Math.round((views * 400) / 1000));
      expectedSpent.set(s.order.id, (expectedSpent.get(s.order.id) ?? 0) + brandCost);
    }
    for (let i = 0; i < 3; i++) await refreshEarnings(env);
    for (const s of [trial, growth]) {
      const total = (await earnings(s.creator.user.id)).reduce((t, x) => t + x.amount, 0);
      expect(total).toBe(expected.get(s.creator.user.id));
      expect((await db().brandAccountOrder.findUniqueOrThrow({ where: { id: s.order.id } })).spent).toBe(expectedSpent.get(s.order.id));
    }
    expect(await db().brandPost.count({ where: { status: "PAID" } })).toBeGreaterThanOrEqual(200);
  }, 120_000);
});

describe("phase 8 · double contrôle : droits, comptage, régularité, blocage", () => {
  it("un responsable d'un autre pays ne décide rien ici, ni personne sur sa propre publication", async () => {
    await setModule(true);
    const { creator, account } = await setup();
    const p = await publishedPost(account.id, creator.user.id, new Date(Date.now() - DAY));
    const manager = await staff("COUNTRY_MANAGER");
    await db().user.update({ where: { id: manager.user.id }, data: { staffCountries: JSON.stringify(["SN"]) } });
    expect((await call("POST", `/staff/brand-accounts/posts/${p.id}/verify`, manager.token, { approve: true, reason: "Tout est bon" })).status).toBe(403);
    expect((await call("POST", `/staff/brand-accounts/accounts/${account.id}/network-block`, manager.token, { blocked: true })).status).toBe(403);
    // The creator, made staff, can't verify their own post.
    await db().user.update({ where: { id: creator.user.id }, data: { role: "STAFF", staffRole: "SUPER_ADMIN" } });
    expect((await call("POST", `/staff/brand-accounts/posts/${p.id}/verify`, await tokenFor(creator.email), { approve: true, reason: "Tout est bon" })).status).toBe(403);
    expect((await db().brandPost.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("PUBLISHED");
  });

  it("le nombre de vues de l'équipe remplace une lecture plus haute faite avant", async () => {
    await setModule(true);
    const { creator, account } = await setup("GROWTH");
    const admin = await staff();
    const at = new Date(Date.now() - 31 * DAY);
    const p = await publishedPost(account.id, creator.user.id, at, { views: [50_000] });
    await verifyPost(env, { postId: p.id, actor: admin.actor, approve: true, views: 5_000, reason: "Compté sur le réseau" });
    // The team counted at publication + 2 h, after the creator's reading.
    await db().viewSnapshot.updateMany({ where: { brandPostId: p.id, source: "STAFF" }, data: { takenAt: new Date(at.getTime() + 2 * HOUR) } });
    await refreshEarnings(env);
    const paid = await db().brandPost.findUniqueOrThrow({ where: { id: p.id } });
    expect(paid).toMatchObject({ status: "PAID", views: 5_000 });
    expect(paid.earned).toBe(400 + 750);
  });

  it("bonus régularité : attend que l'équipe ait tout décidé, payé une fois sur la paie des publications", async () => {
    await setModule(true);
    const { creator, account } = await setup("GROWTH");
    // 0 % since 2027-01-01 (plan point 4); the team may set it again per country.
    await db().brandAccountSettings.upsert({
      where: { country: "TG" },
      create: { country: "TG", values: JSON.stringify({ regularityBonusPct: 10 }) },
      update: { values: JSON.stringify({ regularityBonusPct: 10 }) },
    });
    const admin = await staff();
    const now = new Date();
    const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 10, 12));
    const a = await publishedPost(account.id, creator.user.id, lastMonth);
    const b = await publishedPost(account.id, creator.user.id, new Date(lastMonth.getTime() + DAY));
    await verifyPost(env, { postId: a.id, actor: admin.actor, approve: true, reason: "ok ok" });
    const bonuses = () => db().transaction.findMany({ where: { userId: creator.user.id, payKey: { startsWith: "brand:regularity:" } } });
    await payRegularity(env, now);
    expect(await bonuses()).toHaveLength(0); // b still waits for the team
    await verifyPost(env, { postId: b.id, actor: admin.actor, approve: true, reason: "ok ok" });
    await payRegularity(env, now);
    await payRegularity(env, now);
    expect((await bonuses()).map((t) => t.amount)).toEqual([80]); // 10 % of 2 × 400, once
  });

  it("un blocage du réseau compte tout de suite dans la santé", async () => {
    await setModule(true);
    const { creator, account } = await setup();
    for (const d of [4, 3, 2]) await publishedPost(account.id, creator.user.id, new Date(Date.now() - d * DAY), { views: [3_000] });
    await judgePosts(env);
    await computeHealth(env);
    expect(await markBlocked(env, account.id, true)).toBe(true);
    const a = await db().brandAccount.findUniqueOrThrow({ where: { id: account.id } });
    expect(a.health).toBe(80);
    const last = await db().accountHealth.findFirstOrThrow({ where: { accountId: account.id }, orderBy: { computedAt: "desc" } });
    expect(last.blocked).toBe(true);
  });
});
