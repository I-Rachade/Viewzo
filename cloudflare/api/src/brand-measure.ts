import { completeEndedOrders, settleOrders } from "./brand-ends";
// Comptes marque, phase 8: measure, fraud, pay, health and guarantee, wired
// to the tables of phase 4. The rules live in pure files (brand-pay,
// brand-precheck, brand-health, brand-report, capture-reading); this one
// loads rows, applies them and writes the result.
//
// Money is written with a payKey (unique) and a NOT EXISTS guard, so a job
// that runs twice, or a retried request, never pays or refunds twice.

import Anthropic from "@anthropic-ai/sdk";
import { randomUUID } from "node:crypto";
import { auditStatement } from "./audit";
import { accountVerdict, detectBreakout, healthScore, JUDGED_AFTER_HOURS, median, type JudgedPost } from "./brand-health";
import { brandPostCharge, countedViews, creatorPostPay, estimateDue, type BrandPlan, type BrandRates, type CreatorRates } from "./brand-pay";
import { precheck, RISK_ALERT } from "./brand-precheck";
import { brandSettingsFor, type BrandSettings } from "./brand-settings";
import { moveStatements } from "./brand-states";
import { aiAllowed, recordAiUsage } from "./ai-budget";
import { compareViews, DEFAULT_CAPTURE_MODEL, readCapture, type CaptureReading, type ImageType } from "./capture-reading";
import { dbDate, prismaFor, type Db } from "./db";
import { availableAt, LEVEL1_EARNINGS_CAP } from "./earnings";
import type { Env } from "./env";
import type { BrandPlan as DbPlan } from "./generated/prisma/client";
import { isModuleEnabled } from "./modules";
import { notify } from "./notifications";
import { assessRisk } from "./risk";

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/** Essai is paid per post; every other plan is a monthly package (Croissance prices). */
export const planKind = (plan: DbPlan): BrandPlan => (plan === "TRIAL" ? "TRIAL" : "GROWTH");

export function ratesFor(s: BrandSettings, plan: DbPlan): { creator: CreatorRates; brand: BrandRates } {
  const trial = planKind(plan) === "TRIAL";
  return {
    creator: {
      post: trial ? s.postPayTrial : s.postPayGrowth,
      latePayPercent: s.latePayPct,
      viewBonusPer1000: s.viewBonusPer1000,
      viewBonusCap: s.viewBonusCapPerPost,
      regularityBonusPercent: s.regularityBonusPct,
    },
    brand: trial
      ? { post: s.trialPerPost, per1000: s.trialPer1000Views, includedViews: 0, viewsCap: s.trialViewCapPerPost }
      : { post: 0, per1000: s.growthPer1000ViewsBeyond, includedViews: s.growthViewsPerPost, viewsCap: null },
  };
}

/** A post the creator is at fault for: late, refused, or failed the automatic check. */
const creatorFault = (p: { lateMinutes: number | null; status: string; checkResult: string | null }) =>
  (p.lateMinutes ?? 0) > 0 || p.status === "REJECTED" || p.checkResult === "RED";

// ---- Money statements ----------------------------------------------------------

/**
 * Credits the creator once per payKey. Held like any earning (next month,
 * 3 days for Certified creators). Level 1 creators stay under the level 1
 * cap: the amount is cut, never the rule.
 */
async function creatorCredit(
  env: Env,
  db: Db,
  t: { creatorId: string; amount: number; payKey: string; postId: string; accountId: string; orderId: string; note: string },
  now: Date,
  /** Pays only while the post is in this state (same batch as the move that put it there). */
  onlyIf?: { postStatus: string },
): Promise<{ statement: D1PreparedStatement; amount: number } | null> {
  const user = await db.user.findUnique({ where: { id: t.creatorId }, include: { profiles: { select: { level: true } } } });
  if (!user) return null;
  const level = Math.max(1, ...user.profiles.map((p) => p.level));
  let amount = t.amount;
  if (level < 2) {
    const r = await db.transaction.aggregate({ where: { userId: t.creatorId, type: "EARNING", status: "COMPLETED" }, _sum: { amount: true } });
    amount = Math.max(0, Math.min(amount, LEVEL1_EARNINGS_CAP - (r._sum.amount ?? 0)));
  }
  if (amount <= 0) return null;
  const at = dbDate(now);
  const guard = onlyIf ? ` AND EXISTS (SELECT 1 FROM "BrandPost" WHERE "id" = ? AND "status" = ?)` : "";
  const statement = env.DB.prepare(
    `INSERT INTO "Transaction" ("id","userId","type","amount","currency","status","availableAt","frozen","brandPostId","brandAccountId","brandOrderId","payKey","note","createdAt","updatedAt")
     SELECT ?,?,'EARNING',?,'XOF','COMPLETED',?,0,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM "Transaction" WHERE "payKey" = ?)${guard}`,
  ).bind(
    randomUUID(), t.creatorId, amount, dbDate(availableAt(level, now)), t.postId, t.accountId, t.orderId, t.payKey, t.note, at, at, t.payKey,
    ...(onlyIf ? [t.postId, onlyIf.postStatus] : []),
  );
  return { statement, amount };
}

/**
 * Takes a charge from the order's escrow, at most what is left. The post
 * keeps what was really taken, so the report and a guarantee refund add up.
 */
function chargeStatements(env: Env, orderId: string, postId: string, charge: number, guard: string) {
  if (charge <= 0) return [];
  return [
    env.DB.prepare(
      `UPDATE "BrandPost" SET "cost" = "cost" + MIN(?, (SELECT MAX(0, "budget" - "spent" - "refunded") FROM "BrandAccountOrder" WHERE "id" = ?)) WHERE "id" = ? AND ${guard}`,
    ).bind(charge, orderId, postId),
    // Only when the post took the charge just above.
    env.DB.prepare(`UPDATE "BrandAccountOrder" SET "spent" = MIN("budget" - "refunded", "spent" + ?), "updatedAt" = ? WHERE "id" = ? AND changes() = 1`).bind(
      charge,
      dbDate(new Date()),
      orderId,
    ),
  ];
}

// ---- Step 71 + 75 · the automatic check -------------------------------------

export interface CheckDeps {
  /** Reads a capture; default: Claude when ANTHROPIC_API_KEY is set. */
  read?: (image: { base64: string; mediaType: ImageType }) => Promise<CaptureReading | null>;
}

function defaultReader(env: Env) {
  const client = env.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }) : null;
  const model = env.BRAND_CAPTURE_MODEL || DEFAULT_CAPTURE_MODEL;
  return async (image: { base64: string; mediaType: ImageType }) => {
    // Past the month's AI cap, the team checks the capture itself.
    if (!client || !(await aiAllowed(env, "capture"))) return null;
    return readCapture(client, model, image, (usage) => recordAiUsage(env, "capture", model, usage));
  };
}

const IMAGE_TYPES: ImageType[] = ["image/jpeg", "image/png", "image/webp", "image/gif"];

async function imageOf(env: Env, key: string, mime: string | null) {
  const type = (IMAGE_TYPES as string[]).includes(mime ?? "") ? (mime as ImageType) : null;
  if (!type) return null;
  const object = await env.FILES.get(key);
  if (!object) return null;
  const bytes = new Uint8Array(await object.arrayBuffer());
  // Claude takes images up to 5 MB once in base64 (4 characters for 3 bytes).
  if (Math.ceil(bytes.length / 3) * 4 > 5 * 1024 * 1024) return null;
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { base64: btoa(bin), mediaType: type };
}

/**
 * Checks a post the creator just sent (phase 7 calls it right after the
 * post becomes PUBLISHED). Reads the newest capture, stores the reading as a
 * view snapshot, runs the fraud score and the automatic check, keeps the
 * result on the post and tells the creator when it is red.
 */
export async function checkBrandPost(env: Env, postId: string, deps: CheckDeps = {}) {
  if (!(await isModuleEnabled(prismaFor(env), "COMPTES_MARQUE"))) return null;
  const db = prismaFor(env);
  const post = await db.brandPost.findUnique({
    where: { id: postId },
    include: {
      account: { select: { id: true, network: true, handle: true, creatorId: true } },
      proofs: { orderBy: { uploadedAt: "desc" } },
      snapshots: { orderBy: { takenAt: "asc" } },
    },
  });
  if (!post || !post.publishedAt || !post.windowStart || !post.windowEnd) return null;

  const shot = post.proofs.find((p) => p.kind === "SCREENSHOT" && p.fileKey);
  let reading: CaptureReading | null = null;
  if (shot?.fileKey) {
    const image = await imageOf(env, shot.fileKey, shot.mimeType);
    if (image) {
      try {
        reading = await (deps.read ?? defaultReader(env))(image);
      } catch (e) {
        // A reading that fails leaves the check to the team, it never blocks the post.
        console.error("capture reading failed", e);
      }
    }
  }
  const compared = compareViews(shot?.declaredViews ?? null, reading?.views ?? null);

  const hashes = post.proofs.map((p) => p.sha256).filter((h): h is string => !!h);
  const duplicates = hashes.length
    ? await db.postProof.count({ where: { sha256: { in: hashes }, OR: [{ brandPostId: null }, { brandPostId: { not: post.id } }] } })
    : 0;
  // Other creators who sent proofs from the same phone or connection (campaigns or brand posts).
  const devices = post.proofs.map((p) => p.deviceId).filter((d): d is string => !!d);
  const ips = post.proofs.map((p) => p.ip).filter((d): d is string => !!d);
  const others =
    devices.length || ips.length
      ? await db.postProof.findMany({
          where: { OR: [...(devices.length ? [{ deviceId: { in: devices } }] : []), ...(ips.length ? [{ ip: { in: ips } }] : [])], AND: [{ OR: [{ brandPostId: null }, { brandPostId: { not: post.id } }] }] },
          select: { brandPost: { select: { creatorId: true } }, assignment: { select: { creatorId: true } } },
          take: 200,
        })
      : [];
  const sharedDeviceCreators = new Set(
    others.map((o) => o.brandPost?.creatorId ?? o.assignment?.creatorId).filter((id) => id && id !== post.creatorId),
  ).size;
  const risk = assessRisk({
    network: post.account.network,
    acceptedAt: post.releasedAt ?? post.windowStart,
    postUrl: post.url,
    snapshots: post.snapshots.map((s) => ({ views: s.views, source: s.source, takenAt: s.takenAt })),
    proofs: post.proofs.map((p) => ({ kind: p.kind, capturedAt: p.capturedAt, uploadedAt: p.uploadedAt, declaredViews: p.declaredViews })),
    audience: null,
    duplicateImages: duplicates,
    sharedDeviceCreators,
    history: { reviewed: 0, rejected: 0 },
  });
  const result = precheck({
    network: post.account.network,
    handle: post.account.handle ?? "",
    postUrl: post.url,
    windowStart: post.windowStart,
    windowEnd: post.windowEnd,
    publishedAt: post.publishedAt,
    brandedContentDeclared: post.brandedFlag,
    read: reading,
    duplicateImage: duplicates > 0,
    riskScore: risk.score,
  });
  if (compared.agree === false) {
    result.checks.push({
      code: "VIEWS_READ",
      status: "WARN",
      message: `Vues déclarées ${shot?.declaredViews} mais ${reading?.views} lues sur la capture`,
    });
    if (result.color === "GREEN") result.color = "ORANGE";
  }

  const now = new Date();
  const statements = [
    env.DB.prepare(`UPDATE "BrandPost" SET "checkResult" = ?, "checkReasons" = ?, "updatedAt" = ? WHERE "id" = ?`).bind(
      result.color,
      JSON.stringify({ checks: result.checks, risk: risk.score, signals: risk.signals, reading }),
      dbDate(now),
      post.id,
    ),
    auditStatement(env, { actor: null, action: "brandpost.check", entity: "BrandPost", entityId: post.id, after: { color: result.color, risk: risk.score } }, {}, now),
  ];
  if (reading?.views != null && shot) {
    statements.push(
      env.DB.prepare(`INSERT INTO "ViewSnapshot" ("id","brandPostId","views","source","proofId","takenAt") VALUES (?,?,?,'AI',?,?)`).bind(
        randomUUID(),
        post.id,
        compared.kept,
        shot.id,
        dbDate(shot.capturedAt ?? shot.uploadedAt),
      ),
    );
  }
  await env.DB.batch(statements);
  if (result.color === "RED" && post.creatorId) {
    const reasons = result.checks.filter((c) => c.status === "FAIL").map((c) => c.message);
    await notify(env, post.creatorId, {
      type: "POST_NEEDS_FIX",
      title: "Publication à corriger",
      body: reasons.join(" · "),
      link: "/comptes-marque/missions",
    });
  }
  return { ...result, risk: risk.score, reading };
}

// ---- Team decision on a post: verified (base pay) or rejected ----------------

export async function verifyPost(
  env: Env,
  input: { postId: string; actor: Parameters<typeof moveStatements>[1]["actor"]; approve: boolean; views?: number; reason: string },
  now = new Date(),
) {
  const db = prismaFor(env);
  const post = await db.brandPost.findUnique({ where: { id: input.postId }, include: { account: { include: { order: true } } } });
  if (!post) return { ok: false as const, error: "Publication introuvable" };
  if (post.status !== "PUBLISHED") return { ok: false as const, error: "Seule une publication envoyée peut être vérifiée" };
  const order = post.account.order;
  const statements: D1PreparedStatement[] = [];
  // The team's count, kept only if this request decided the post.
  const snapshot = (status: string) =>
    input.views === undefined
      ? []
      : [
          env.DB.prepare(
            `INSERT INTO "ViewSnapshot" ("id","brandPostId","views","source","recordedById","takenAt") SELECT ?,?,?,'STAFF',?,? WHERE EXISTS (SELECT 1 FROM "BrandPost" WHERE "id" = ? AND "status" = ?)`,
          ).bind(randomUUID(), post.id, input.views, input.actor && "userId" in input.actor ? input.actor.userId : null, dbDate(now), post.id, status),
        ];
  if (!input.approve) {
    statements.push(...snapshot("REJECTED"));
    statements.unshift(...moveStatements(env, { machine: "BrandPost", id: post.id, from: "PUBLISHED", to: "REJECTED", actor: input.actor, reason: input.reason, set: { statusReason: input.reason } }, now));
    const done = await env.DB.batch(statements);
    if (done[0].meta.changes !== 1) return { ok: false as const, error: "Publication déjà décidée" };
    if (post.creatorId) {
      await notify(env, post.creatorId, { type: "POST_REJECTED", title: "Publication refusée", body: input.reason, link: "/comptes-marque/missions" });
    }
    return { ok: true as const, status: "REJECTED" };
  }
  const settings = await brandSettingsFor(db, post.account.country);
  const rates = ratesFor(settings, order.plan);
  const late = (post.lateMinutes ?? 0) > 0;
  const base = creatorPostPay({ views: 0, late }, rates.creator).base;
  const credit = post.creatorId
    ? await creatorCredit(
        env,
        db,
        { creatorId: post.creatorId, amount: base, payKey: `brand:post:${post.id}`, postId: post.id, accountId: post.accountId, orderId: order.id, note: `Publication @${post.account.handle ?? ""}${late ? " (en retard)" : ""}` },
        now,
        { postStatus: "VERIFIED" },
      )
    : null;
  const paid = credit?.amount ?? 0;
  // One batch: the move, then the money guarded on the new state, so either
  // all of it happens or none (a retry finds the post still PUBLISHED).
  const done = await env.DB.batch([
    ...moveStatements(env, { machine: "BrandPost", id: post.id, from: "PUBLISHED", to: "VERIFIED", actor: input.actor, reason: input.reason, set: { earned: paid } }, now),
    ...(credit ? [credit.statement] : []),
    ...chargeStatements(env, order.id, post.id, rates.brand.post, `"status" = 'VERIFIED' AND "cost" = 0`),
    ...snapshot("VERIFIED"),
  ]);
  if (done[0].meta.changes !== 1) return { ok: false as const, error: "Publication déjà décidée" };
  if (post.creatorId) {
    const body = paid
      ? `${paid} FCFA crédités, le bonus vues suit pendant ${settings.earningDays} jours.`
      : "Plafond des gains du niveau 1 atteint : passe au niveau 2 pour être payé.";
    await notify(env, post.creatorId, { type: "POST_VALIDATED", title: "Publication validée", body, link: "/comptes-marque/gains" });
  }
  return { ok: true as const, status: "VERIFIED", base: paid };
}

// ---- Step 74 · hourly estimates; step 72 · freeze and pay at day 30 ------------

/** Refreshes the estimate of every post due (at most hourly), then freezes and pays the posts at the end of their 30 days. */
export async function refreshEarnings(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const posts = await db.brandPost.findMany({
    // A PUBLISHED post past its window waits for the team and needs no new
    // estimate: left out, so it never crowds out posts due to be paid.
    where: {
      publishedAt: { not: null },
      OR: [{ status: "VERIFIED" }, { status: "PUBLISHED", OR: [{ countsUntil: null }, { countsUntil: { gt: now } }] }],
    },
    include: { snapshots: { select: { views: true, takenAt: true, source: true } }, account: { include: { order: true } } },
    orderBy: { estimatedAt: { sort: "asc", nulls: "first" } },
    take: 300,
  });
  let estimated = 0;
  let frozen = 0;
  const settingsCache = new Map<string, BrandSettings>();
  for (const p of posts) {
    const country = p.account.country;
    if (!settingsCache.has(country)) settingsCache.set(country, await brandSettingsFor(db, country));
    const s = settingsCache.get(country)!;
    const rates = ratesFor(s, p.account.order.plan);
    const end = p.countsUntil ?? new Date(p.publishedAt!.getTime() + s.earningDays * DAY);
    const views = countedViews(p.snapshots, p.publishedAt!, end);
    const pay = creatorPostPay({ views, late: (p.lateMinutes ?? 0) > 0 }, rates.creator);

    if (p.status === "VERIFIED" && now >= end) {
      if (await freezeAndPay(env, db, p, views, pay.viewBonus, brandPostCharge(planKind(p.account.order.plan), views, rates.brand) - rates.brand.post, now)) frozen++;
      continue;
    }
    if (!estimateDue(p.estimatedAt, p.publishedAt!, now, end)) continue;
    await db.brandPost.updateMany({
      where: { id: p.id, status: p.status },
      data: { views, estimatedEarning: pay.total, estimatedAt: now, countsUntil: p.countsUntil ?? end },
    });
    estimated++;
  }
  return { estimated, frozen };
}

async function freezeAndPay(
  env: Env,
  db: Db,
  p: { id: string; accountId: string; creatorId: string | null; account: { handle: string | null; order: { id: string } } },
  views: number,
  viewBonus: number,
  viewsCharge: number,
  now: Date,
) {
  const credit =
    p.creatorId && viewBonus > 0
      ? await creatorCredit(
          env,
          db,
          { creatorId: p.creatorId, amount: viewBonus, payKey: `brand:views:${p.id}`, postId: p.id, accountId: p.accountId, orderId: p.account.order.id, note: `Bonus vues @${p.account.handle ?? ""} · ${views.toLocaleString("fr-FR")} vues` },
          now,
          { postStatus: "FROZEN" },
        )
      : null;
  // One batch: VERIFIED → FROZEN, the money (only while FROZEN), FROZEN → PAID.
  // A second run finds the post PAID and does nothing.
  const results = await env.DB.batch([
    ...moveStatements(env, { machine: "BrandPost", id: p.id, from: "VERIFIED", to: "FROZEN", actor: null, set: { views, estimatedEarning: null, estimatedAt: now } }, now),
    ...(credit ? [credit.statement] : []),
    env.DB.prepare(`UPDATE "BrandPost" SET "earned" = "earned" + ? WHERE "id" = ? AND "status" = 'FROZEN'`).bind(credit?.amount ?? 0, p.id),
    ...chargeStatements(env, p.account.order.id, p.id, viewsCharge, `"status" = 'FROZEN'`),
    ...moveStatements(env, { machine: "BrandPost", id: p.id, from: "FROZEN", to: "PAID", actor: null }, now),
  ]);
  return results[0].meta.changes === 1;
}

/**
 * Monthly regularity bonus: a share of the post pay of the month, for
 * creators whose brand posts of the month were all published on time and
 * accepted. Paid once the team has decided every one of them (so from the
 * 1st of the next month, later if a post still waits).
 */
export async function payRegularity(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const month = from.toISOString().slice(0, 7);
  // Every post due in the month, published or not (a missed one counts against).
  const posts = await db.brandPost.findMany({
    where: { creatorId: { not: null }, OR: [{ publishedAt: { gte: from, lt: to } }, { publishedAt: null, windowStart: { gte: from, lt: to } }] },
    select: { id: true, creatorId: true, lateMinutes: true, status: true, publishedAt: true, accountId: true, account: { select: { country: true, orderId: true } } },
  });
  const byCreator = new Map<string, typeof posts>();
  for (const p of posts) byCreator.set(p.creatorId!, [...(byCreator.get(p.creatorId!) ?? []), p]);
  let paid = 0;
  for (const [creatorId, list] of byCreator) {
    if (list.some((p) => p.status === "PUBLISHED")) continue; // the team has not decided yet
    const onTime = list.every((p) => p.publishedAt && ["VERIFIED", "FROZEN", "PAID"].includes(p.status) && (p.lateMinutes ?? 0) === 0);
    if (!onTime) continue;
    const key = `brand:regularity:${creatorId}:${month}`;
    if (await db.transaction.findFirst({ where: { payKey: key }, select: { id: true } })) continue;
    const s = await brandSettingsFor(db, list[0].account.country);
    // The post pay really credited (not the view bonus).
    const base = await db.transaction.aggregate({
      where: { userId: creatorId, type: "EARNING", brandPostId: { in: list.map((p) => p.id) }, payKey: { startsWith: "brand:post:" } },
      _sum: { amount: true },
    });
    const bonus = Math.floor(((base._sum.amount ?? 0) * s.regularityBonusPct) / 100);
    if (bonus <= 0) continue;
    const credit = await creatorCredit(
      env,
      db,
      { creatorId, amount: bonus, payKey: key, postId: list[0].id, accountId: list[0].accountId, orderId: list[0].account.orderId, note: `Bonus régularité ${month}` },
      now,
    );
    if (credit) {
      const r = await credit.statement.run();
      if (r.meta.changes) paid++;
    }
  }
  return paid;
}

// ---- Steps 76, 78 · judging posts at 48 h, breakouts, pauses, guarantees ------

export async function judgePosts(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const due = await db.brandPost.findMany({
    where: {
      judgedAt: null,
      publishedAt: { lte: new Date(now.getTime() - JUDGED_AFTER_HOURS * HOUR) },
      status: { in: ["PUBLISHED", "VERIFIED", "FROZEN", "PAID", "REJECTED"] },
    },
    include: { snapshots: { select: { views: true, takenAt: true, source: true } } },
    take: 300,
  });
  const accounts = new Set<string>();
  for (const p of due) {
    const views = p.status === "REJECTED" ? 0 : countedViews(p.snapshots, p.publishedAt!, new Date(p.publishedAt!.getTime() + JUDGED_AFTER_HOURS * HOUR));
    const r = await db.brandPost.updateMany({ where: { id: p.id, judgedAt: null }, data: { judgedAt: now, judgedViews: views } });
    if (r.count) accounts.add(p.accountId);
  }
  const verdicts: Record<string, string> = {};
  for (const accountId of accounts) verdicts[accountId] = await applyVerdict(env, db, accountId, now);
  return { judged: due.length, verdicts };
}

/** Breakouts: any post still earning whose views are far above its account's median. */
export async function detectBreakouts(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const posts = await db.brandPost.findMany({
    where: { breakoutAt: null, status: { in: ["PUBLISHED", "VERIFIED"] }, views: { gte: 1_000 } },
    include: { account: { include: { order: { select: { advertiserId: true, brandName: true } } } } },
    take: 200,
  });
  let found = 0;
  for (const p of posts) {
    const previous = await db.brandPost.findMany({
      where: { accountId: p.accountId, id: { not: p.id }, judgedViews: { not: null }, publishedAt: { lt: p.publishedAt ?? now } },
      orderBy: { publishedAt: "desc" },
      take: 10,
      select: { judgedViews: true },
    });
    const b = detectBreakout(p.views, previous.map((x) => x.judgedViews!).reverse());
    if (!b) continue;
    const r = await db.brandPost.updateMany({ where: { id: p.id, breakoutAt: null }, data: { breakoutAt: now } });
    if (!r.count) continue;
    found++;
    await env.DB.batch([
      auditStatement(env, { actor: null, action: "brandpost.breakout", entity: "BrandPost", entityId: p.id, after: b }, {}, now),
    ]);
    await notify(env, p.account.order.advertiserId, {
      type: "BRAND_UPDATE",
      title: `Percée sur @${p.account.handle ?? ""}`,
      body: `${b.message}. Une vidéo à amplifier.`,
      link: `/comptes-marque/${p.account.orderId}/rapport`,
    });
  }
  return found;
}

async function applyVerdict(env: Env, db: Db, accountId: string, now: Date) {
  const account = await db.brandAccount.findUnique({ where: { id: accountId }, include: { order: true } });
  if (!account || !["ACTIVE", "WARMUP"].includes(account.status)) return "SKIPPED";
  const s = await brandSettingsFor(db, account.country);
  const posts = await db.brandPost.findMany({
    where: { accountId, judgedAt: { not: null }, ...(account.countFrom ? { publishedAt: { gte: account.countFrom } } : {}) },
    orderBy: { publishedAt: "asc" },
    select: { id: true, judgedViews: true, lateMinutes: true, status: true, checkResult: true, cost: true },
  });
  const judged: JudgedPost[] = posts.map((p) => ({ id: p.id, views: p.judgedViews ?? 0, creatorFault: creatorFault(p), charge: p.cost }));
  const verdict = accountVerdict(judged, {
    pause: { posts: s.pauseAfterLowPosts, below: s.pauseBelowViews },
    guarantee: { posts: s.guaranteeAfterLowPosts, below: s.guaranteeBelowViews },
  });
  if (verdict.action === "NONE") return "NONE";
  const from = account.status as "ACTIVE" | "WARMUP";

  if (verdict.action === "GUARANTEE") {
    const open = await db.guarantee.findFirst({ where: { accountId, status: "REQUESTED" } });
    if (open) return "GUARANTEE_OPEN";
    const guaranteeId = randomUUID();
    await env.DB.batch([
      ...moveStatements(env, { machine: "BrandAccount", id: accountId, from, to: from === "ACTIVE" ? "FRAGILE" : "PAUSED", actor: null, reason: verdict.reason, set: { statusReason: verdict.reason, pausedAt: now, pauseReason: verdict.reason } }, now),
      env.DB.prepare(
        `INSERT INTO "Guarantee" ("id","accountId","reason","status","postIds","refunded","createdAt")
         SELECT ?,?,'LOW_VIEWS','REQUESTED',?,0,? WHERE NOT EXISTS (SELECT 1 FROM "Guarantee" WHERE "accountId" = ? AND "status" = 'REQUESTED')`,
      ).bind(guaranteeId, accountId, JSON.stringify(verdict.postIds), dbDate(now), accountId),
      auditStatement(env, { actor: null, action: "guarantee.requested", entity: "Guarantee", entityId: guaranteeId, after: { postIds: verdict.postIds }, reason: verdict.reason }, {}, now),
    ]);
    await notify(env, account.order.advertiserId, {
      type: "BRAND_UPDATE",
      title: `Garantie demandée pour @${account.handle ?? ""}`,
      body: `${verdict.reason}. L’équipe décide sous 24 h.`,
      link: `/comptes-marque/${account.orderId}`,
    });
    return "GUARANTEE";
  }
  // Pause, or the creator replaced: the account stops until the team acts.
  await env.DB.batch(
    moveStatements(env, { machine: "BrandAccount", id: accountId, from, to: "PAUSED", actor: null, reason: verdict.reason, set: { statusReason: verdict.reason, pausedAt: now, pauseReason: verdict.reason } }, now),
  );
  if (account.creatorId) {
    await notify(env, account.creatorId, {
      type: "BRAND_UPDATE",
      title: `@${account.handle ?? ""} en pause`,
      body: verdict.reason,
      link: "/comptes-marque/missions",
    });
  }
  return verdict.action;
}

/** The team takes an account out of pause: posts before now stop counting. */
export async function resumeAccount(env: Env, accountId: string, actor: Parameters<typeof moveStatements>[1]["actor"], reason: string, now = new Date()) {
  const db = prismaFor(env);
  const account = await db.brandAccount.findUnique({ where: { id: accountId } });
  if (!account || (account.status !== "PAUSED" && account.status !== "FRAGILE")) return false;
  const open = await db.guarantee.findFirst({ where: { accountId, status: "REQUESTED" } });
  if (open) return false;
  const [r] = await env.DB.batch(
    moveStatements(env, { machine: "BrandAccount", id: accountId, from: account.status, to: "ACTIVE", actor, reason, set: { pausedAt: null, pauseReason: null, countFrom: now } }, now),
  );
  return r.meta.changes === 1;
}

/**
 * The team decides a guarantee. Accepted: the brand gets back what the weak
 * posts cost (to its wallet, once), the account is replaced by a new place
 * offered to creators. Refused: the account goes back to work.
 */
export async function decideGuarantee(
  env: Env,
  input: { guaranteeId: string; accept: boolean; reason: string; actor: Parameters<typeof moveStatements>[1]["actor"] & { userId: string } },
  helpers: { newAccount: (account: { orderId: string; network: string; country: string; city: string | null }) => Promise<{ loginEmail: string; verificationCode: string }> },
  now = new Date(),
) {
  const db = prismaFor(env);
  const g = await db.guarantee.findUnique({ where: { id: input.guaranteeId }, include: { account: { include: { order: true } } } });
  if (!g || g.status !== "REQUESTED") return { ok: false as const, error: "Garantie déjà décidée ou introuvable" };
  const account = g.account;
  const order = account.order;
  const decided = { decisionReason: input.reason, deciderId: input.actor.userId, decidedAt: now };

  if (!input.accept) {
    const [refused] = await env.DB.batch([
      ...moveStatements(env, { machine: "Guarantee", id: g.id, from: "REQUESTED", to: "REFUSED", actor: input.actor, reason: input.reason, set: decided }, now),
      ...(account.status === "PAUSED" || account.status === "FRAGILE"
        ? moveStatements(env, { machine: "BrandAccount", id: account.id, from: account.status, to: "ACTIVE", actor: input.actor, reason: input.reason, set: { pausedAt: null, pauseReason: null, countFrom: now } }, now)
        : []),
    ]);
    if (refused.meta.changes !== 1) return { ok: false as const, error: "Garantie déjà décidée ou introuvable" };
    await notify(env, order.advertiserId, { type: "BRAND_UPDATE", title: `Garantie refusée pour @${account.handle ?? ""}`, body: input.reason, link: `/comptes-marque/${order.id}` });
    return { ok: true as const, status: "REFUSED", refunded: 0 };
  }

  const postIds: string[] = JSON.parse(g.postIds ?? "[]");
  const posts = postIds.length ? await db.brandPost.findMany({ where: { id: { in: postIds }, accountId: account.id }, select: { cost: true } }) : [];
  // Never more than what the order spent and was not given back yet.
  const refund = Math.min(posts.reduce((t, p) => t + p.cost, 0), Math.max(0, order.spent - order.refunded));
  const replacementId = randomUUID();
  const fresh = await helpers.newAccount({ orderId: order.id, network: account.network, country: account.country, city: account.city });
  const at = dbDate(now);
  const payKey = `brand:guarantee:${g.id}`;
  const statements: D1PreparedStatement[] = [
    ...moveStatements(env, { machine: "Guarantee", id: g.id, from: "REQUESTED", to: "ACCEPTED", actor: input.actor, reason: input.reason, set: { ...decided, refunded: refund, replacementId, fault: "ACCOUNT" } }, now),
    env.DB.prepare(
      `INSERT INTO "BrandAccount" ("id","orderId","network","formula","mode","country","city","loginEmail","verificationCode","status","statusReason","createdAt","updatedAt")
       SELECT ?,?,?,?,?,?,?,?,?,'REQUESTED',?,?,? WHERE EXISTS (SELECT 1 FROM "Guarantee" WHERE "id" = ? AND "replacementId" = ?)`,
    ).bind(replacementId, order.id, account.network, account.formula, account.mode, account.country, account.city, fresh.loginEmail, fresh.verificationCode, `Remplace @${account.handle ?? ""} (garantie)`, at, at, g.id, replacementId),
    ...moveStatements(
      env,
      {
        machine: "BrandAccount",
        id: account.id,
        from: account.status,
        to: "REPLACED",
        actor: input.actor,
        reason: input.reason,
        set: { replacedById: replacementId },
        guard: { sql: `EXISTS (SELECT 1 FROM "Guarantee" WHERE "id" = ? AND "replacementId" = ?)`, params: [g.id, replacementId] },
      },
      now,
    ),
  ];
  // Blocked by the network, nobody's fault (contract, article 12): the posts
  // it still had to publish are cancelled, so their price stays in the escrow
  // as the brand's credit (used by the new account, or given back at the end).
  // The creator keeps what was paid for the creation and the posts made.
  const stranded =
    g.reason === "BLOCKED"
      ? await db.brandPost.findMany({ where: { accountId: account.id, status: { in: ["DRAFT", "TO_VALIDATE", "QUEUED", "RELEASED", "LATE"] } }, select: { id: true, status: true } })
      : [];
  for (const p of stranded) {
    statements.push(
      ...moveStatements(
        env,
        {
          machine: "BrandPost",
          id: p.id,
          from: p.status,
          to: "CANCELLED",
          actor: input.actor,
          reason: "Compte bloqué par le réseau, sans faute",
          set: { dedupeKey: null },
          // Only if this decision won: a refusal at the same time keeps the posts.
          guard: { sql: `EXISTS (SELECT 1 FROM "Guarantee" WHERE "id" = ? AND "replacementId" = ?)`, params: [g.id, replacementId] },
        },
        now,
      ),
    );
  }
  if (refund > 0) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO "Transaction" ("id","userId","type","amount","currency","status","availableAt","frozen","brandOrderId","brandAccountId","payKey","note","createdAt","updatedAt")
         SELECT ?,?,'REFUND',?,'XOF','COMPLETED',?,0,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM "Transaction" WHERE "payKey" = ?)
           AND EXISTS (SELECT 1 FROM "Guarantee" WHERE "id" = ? AND "replacementId" = ?)`,
      ).bind(randomUUID(), order.advertiserId, refund, at, order.id, account.id, payKey, `Garantie @${account.handle ?? ""}`, at, at, payKey, g.id, replacementId),
      // Given back, not returned to the escrow: what is left stays budget − spent − refunded.
      env.DB.prepare(`UPDATE "BrandAccountOrder" SET "refunded" = "refunded" + ?, "updatedAt" = ? WHERE "id" = ? AND changes() = 1`).bind(refund, at, order.id),
    );
  }
  const [accepted] = await env.DB.batch(statements);
  if (accepted.meta.changes !== 1) return { ok: false as const, error: "Garantie déjà décidée ou introuvable" };
  await notify(env, order.advertiserId, {
    type: "BRAND_UPDATE",
    title: `Garantie accordée pour @${account.handle ?? ""}`,
    body: `${input.reason}${refund ? ` · ${refund} FCFA rendus dans ton wallet` : ""}${stranded.length ? ` · ${stranded.length} publication(s) prévue(s) gardée(s) en crédit` : ""}. Un nouveau compte est en préparation.`,
    link: `/comptes-marque/${order.id}`,
  });
  return { ok: true as const, status: "ACCEPTED", refunded: refund, replacementId };
}

// ---- Step 77 · health, once a day per account ----------------------------------

export async function computeHealth(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const accounts = await db.brandAccount.findMany({
    where: { status: { in: ["ACTIVE", "PAUSED", "FRAGILE"] } },
    include: { healthReadings: { orderBy: { computedAt: "desc" }, take: 1 } },
  });
  let computed = 0;
  for (const a of accounts) {
    const last = a.healthReadings[0];
    if (last && now.getTime() - last.computedAt.getTime() < 20 * HOUR) continue;
    await scoreAccount(env, db, a, !!last?.blocked, now);
    computed++;
  }
  return computed;
}

/** Scores one account now and keeps the reading; `blocked` carries the team's mark forward. */
async function scoreAccount(env: Env, db: Db, a: { id: string; country: string }, blocked: boolean, now: Date) {
  const since = new Date(now.getTime() - 14 * DAY);
  {
    const posts = await db.brandPost.findMany({
      where: { accountId: a.id, publishedAt: { gte: since } },
      select: { judgedViews: true, lateMinutes: true, checkResult: true, checkReasons: true, status: true },
    });
    const judged = posts.filter((p) => p.judgedViews !== null).map((p) => p.judgedViews!);
    const alerts = posts.filter((p) => p.checkResult === "RED" || riskOf(p.checkReasons) >= RISK_ALERT).length;
    const late = posts.filter((p) => (p.lateMinutes ?? 0) > 0).length;
    const h = healthScore({
      medianViews: median(judged),
      targetViews: (await brandSettingsFor(db, a.country)).healthTargetViews,
      posts: posts.length,
      latePosts: late,
      fraudAlerts: alerts,
      networkWarnings: 0,
      networkBlocks: blocked ? 1 : 0,
    });
    let lowStreak = 0;
    for (let i = judged.length - 1; i >= 0 && judged[i] < 100; i--) lowStreak++;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "AccountHealth" ("id","accountId","medianViews","latePosts","alerts","lowStreak","blocked","score","computedAt") VALUES (?,?,?,?,?,?,?,?,?)`,
      ).bind(randomUUID(), a.id, median(judged), late, alerts, lowStreak, blocked ? 1 : 0, h.score, dbDate(now)),
      env.DB.prepare(`UPDATE "BrandAccount" SET "health" = ? WHERE "id" = ?`).bind(h.score, a.id),
    ]);
  }
}

function riskOf(reasons: string | null) {
  try {
    return Number(JSON.parse(reasons ?? "{}").risk) || 0;
  } catch {
    return 0;
  }
}

/** The team records that the network blocked the account (or lifts it): counts in the next health score. */
export async function markBlocked(env: Env, accountId: string, blocked: boolean, now = new Date()) {
  const db = prismaFor(env);
  const account = await db.brandAccount.findUnique({ where: { id: accountId }, select: { id: true, country: true } });
  if (!account) return false;
  // Scored again at once: the newest reading carries the mark, and the daily score keeps it.
  await scoreAccount(env, db, account, blocked, now);
  return true;
}

// ---- All the module's jobs, every 10 minutes, nothing while it is off -----------

export async function runBrandJobs(env: Env, now = new Date()) {
  if (!(await isModuleEnabled(prismaFor(env), "COMPTES_MARQUE"))) return "module off";
  return {
    earnings: await refreshEarnings(env, now),
    judged: await judgePosts(env, now),
    breakouts: await detectBreakouts(env, now),
    health: await computeHealth(env, now),
    regularity: await payRegularity(env, now),
    // Contract, articles 10 and 15: orders end at their date, the rest of the escrow goes back.
    ended: await completeEndedOrders(env, now),
    settled: await settleOrders(env, now),
  };
}
