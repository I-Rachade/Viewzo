import { randomUUID } from "node:crypto";
import { Buffer } from "node:buffer";
import { Hono } from "hono";
import { fillContacts } from "./accounts";
import { requireAuth, requirePhone, type AuthVars } from "./auth";
import { requireBrandPermission } from "./brand-accounts";
import {
  autoValidates,
  guidedSteps,
  ineligibleReasons,
  ineligibleText,
  localDate,
  missionPay,
  missionRules,
  owedEarnings,
  partnerBio,
  sessionMinutes,
  validatedDays,
  warmupProgress,
  type CreatorFacts,
  type MissionRules,
} from "./brand-missions-rules";
import { auditStatement } from "./audit";
import { brandSettingsFor } from "./brand-settings";
import { moveStatements } from "./brand-states";
import { dbDate, insertStatement, prismaFor, type Db } from "./db";
import { availableAt } from "./earnings";
import type { Env } from "./env";
import { fail } from "./errors";
import { sniffFile } from "./file-types";
import { parseHandle, profileUrl } from "./handle";
import { requireModule } from "./modules";
import { notify, notifyMany } from "./notifications";
import { accountDb } from "./shards";
import { assertCountry, assertNotSelf, countryScope, type StaffVars } from "./staff";
import { body, isString, maxLength, oneOf, uuidParam } from "./validate";

// Comptes Marque, creator side (phase 6, steps 51 to 60): the missions, the
// guided creation, the warm-up with its timer and proofs, the team's checks
// and the pay. Rules: brand-missions-rules.ts. Tables and lifecycles: phase 4
// (brand-accounts.ts, brand-states.ts).

const MODULE = "COMPTES_MARQUE" as const;
const CURRENCY = "XOF";
const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_BYTES = 40 * 1024 * 1024;
/** Screen videos of the warm-up are erased after this many days. */
export const WARMUP_VIDEO_KEEP_DAYS = 90;

// States in which the creator holds the account and it counts in their caps.
const HELD = ["ASSIGNED", "CREATING", "PROFILE_REVIEW", "WARMUP", "ACTIVE", "PAUSED", "FRAGILE"] as const;

const ACCOUNT_SELECT = {
  id: true,
  orderId: true,
  network: true,
  mode: true,
  country: true,
  city: true,
  creatorId: true,
  handle: true,
  displayName: true,
  bio: true,
  photoKey: true,
  link: true,
  loginEmail: true,
  brandEmail: true,
  brandPhone: true,
  verificationCode: true,
  inviteUrl: true,
  status: true,
  statusReason: true,
  warmupStartedAt: true,
  warmupResumedAt: true,
  order: { select: { brandName: true, advertiserId: true, status: true, loginChoice: true, loginEmail: true, loginPhone: true } },
} as const;

/** From this local hour: evening reminders, and a validated profile starts tomorrow. */
const EVENING_HOUR = 18;

const localHour = (at: Date, timeZone: string) =>
  Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(at),
  );

async function rulesFor(db: Db, country: string) {
  const settings = await brandSettingsFor(db, country);
  return { rules: missionRules(settings), timeZone: settings.timeZone };
}

// --- What the server knows about a creator --------------------------------

export async function creatorFacts(env: Env, userId: string): Promise<CreatorFacts> {
  const db = prismaFor(env);
  const [user, judged, skills, held, whatsapp] = await Promise.all([
    db.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        country: true,
        phoneVerifiedAt: true,
        profiles: { select: { type: true, level: true } },
      },
    }),
    db.taskAssignment.groupBy({
      by: ["reviewStatus"],
      where: {
        creatorId: userId,
        status: "SUBMITTED",
        reviewStatus: { in: ["VALIDATED", "REJECTED"] },
      },
      _count: true,
    }),
    db.creatorSkills.findUnique({
      where: { userId },
      select: { taskTypes: true, cities: true },
    }),
    db.brandAccount.findMany({
      where: { creatorId: userId, status: { in: [...HELD] } },
      select: { network: true, orderId: true },
    }),
    db.socialAccount.findFirst({
      where: { userId, network: "WHATSAPP_STATUS", status: "ELIGIBLE" },
      select: { followers: true, avgStatusViews: true },
    }),
  ]);
  // The phone is checked in the base of the account (src/accounts.ts).
  await fillContacts(env, [user], () => userId);
  const list = (json: string | null | undefined) => {
    try {
      const v = JSON.parse(json ?? "[]");
      return Array.isArray(v) ? v.map(String) : [];
    } catch {
      return [];
    }
  };
  const byNetwork: Record<string, number> = {};
  for (const a of held) byNetwork[a.network] = (byNetwork[a.network] ?? 0) + 1;
  const count = (s: string) => judged.find((j) => j.reviewStatus === s)?._count ?? 0;
  return {
    userId,
    level: user.profiles.find((p) => p.type === "CREATOR")?.level ?? 1,
    phoneVerified: !!user.phoneVerifiedAt,
    validatedPosts: count("VALIDATED"),
    rejectedPosts: count("REJECTED"),
    hasSkill: list(skills?.taskTypes).includes("BRAND_ACCOUNT"),
    country: user.country,
    cities: list(skills?.cities),
    accountsByNetwork: byNetwork,
    orderIds: held.map((a) => a.orderId),
    whatsappContacts: whatsapp ? (whatsapp.followers ?? whatsapp.avgStatusViews ?? null) : null,
  };
}

// --- Views ---------------------------------------------------------------

type AccountRow = Awaited<ReturnType<typeof loadAccount>>;

async function loadAccount(db: Db, id: string) {
  return db.brandAccount.findUnique({ where: { id }, select: ACCOUNT_SELECT });
}

/** The operator row of the creator holding the account: the pay frozen at acceptance. */
async function operatorOf(db: Db, accountId: string, creatorId: string) {
  return db.brandAccountOperator.findFirst({
    where: { accountId, creatorId, endedAt: null },
    select: {
      id: true,
      creationPay: true,
      warmupDayPay: true,
      startedAt: true,
    },
  });
}

async function accountView(env: Env, db: Db, a: NonNullable<AccountRow>, creatorId: string, now = new Date()) {
  const { rules, timeZone } = await rulesFor(db, a.country);
  const operator = await operatorOf(db, a.id, creatorId);
  const pay = missionPay({
    creationPay: operator?.creationPay ?? rules.creationPay,
    warmupDayPay: operator?.warmupDayPay ?? rules.warmupDayPay,
    warmupDays: rules.warmupDays,
  });
  const [credits, sessions] = await Promise.all([
    db.transaction.findMany({
      where: {
        userId: creatorId,
        brandAccountId: a.id,
        type: "EARNING",
        status: "COMPLETED",
      },
      select: { amount: true, payKey: true },
    }),
    a.warmupStartedAt
      ? db.warmupSession.findMany({
          where: { accountId: a.id, creatorId },
          orderBy: { startedAt: "asc" },
          select: {
            id: true,
            day: true,
            localDate: true,
            startedAt: true,
            endedAt: true,
            minutes: true,
            status: true,
            feedKey: true,
            videoKey: true,
            reason: true,
            reviewerId: true,
            decidedAt: true,
          },
        })
      : Promise.resolve([]),
  ]);
  const brandName = a.order.brandName;
  const signIn = signInOf(a);
  const toCreate = a.status === "ASSIGNED" || a.status === "CREATING";
  const running = sessions.find((s) => s.status === "STARTED");
  let warmup: Record<string, unknown> | null = null;
  if (a.warmupStartedAt && (a.status === "WARMUP" || a.status === "ACTIVE")) {
    const p = warmupProgress(
      {
        startDate: localDate(a.warmupStartedAt, timeZone),
        today: localDate(now, timeZone),
        resumedOn: a.warmupResumedAt ? localDate(a.warmupResumedAt, timeZone) : null,
        sessions: sessions.map((s) => ({
          date: s.localDate,
          minutes: s.minutes,
          status: s.status,
          day: s.day,
          hasFeed: !!s.feedKey,
          hasVideo: !!s.videoKey,
        })),
      },
      rules,
    );
    // A refusal by the team in the last two days, so the creator knows what to redo.
    const lastRefused = [...sessions]
      .reverse()
      .find((s) => s.status === "REJECTED" && s.reviewerId && s.decidedAt && now.getTime() - s.decidedAt.getTime() < 2 * 86_400_000);
    warmup = {
      ...p,
      totalDays: rules.warmupDays,
      sessionsPerDay: rules.sessionsPerDay,
      sessionMinutes: rules.sessionMinutes,
      videoMaxSeconds: rules.videoMaxSeconds,
      screenshotSent: p.feedSent,
      running: running ? { id: running.id, startedAt: running.startedAt } : null,
      lastRefusal: lastRefused?.reason ?? null,
    };
  }
  return {
    id: a.id,
    brandName,
    network: a.network,
    city: a.city,
    mode: a.mode,
    status: a.status,
    statusReason: a.statusReason,
    profileUrl: a.handle ? (a.link ?? safeProfileUrl(a.network, a.handle)) : null,
    photoUrl: a.photoKey ? `/me/brand-accounts/${a.id}/photo` : null,
    inviteUrl: a.mode === "INVITE" ? a.inviteUrl : null,
    // The brand's own sign-in when it gave one; otherwise the address Viewzo created for it.
    loginEmail: signIn.email,
    loginPhone: signIn.phone,
    backupEmail: signIn.byBrand ? a.loginEmail : null,
    verificationCode: a.verificationCode,
    steps:
      toCreate && a.mode === "CREATE"
        ? guidedSteps({
            brandName,
            username: a.handle,
            displayName: a.displayName,
            bio: partnerBio(a.network, a.bio, brandName, a.verificationCode),
            loginEmail: signIn.email,
            loginPhone: signIn.phone,
          })
        : [],
    pay,
    // The creation and warm-up pay, compared with pay.total; the posts and
    // bonuses that follow are in earnedTotal.
    earned: credits.filter((t) => t.payKey?.startsWith("brand:creation:") || t.payKey?.startsWith("brand:warmup:")).reduce((n, t) => n + t.amount, 0),
    earnedTotal: credits.reduce((n, t) => n + t.amount, 0),
    warmup,
  };
}

/**
 * Contract, article 2: the account opens with an e-mail and a phone the brand
 * controls. Orders from before the choice existed keep the Viewzo address.
 */
function signInOf(a: { loginEmail: string; brandEmail: string | null; brandPhone: string | null; order: { loginChoice: string } }) {
  // A replacement account has no pair of the brand yet: the Viewzo address then.
  const byBrand = a.order.loginChoice === "BRAND" && !!a.brandEmail;
  return { byBrand, email: byBrand ? a.brandEmail! : a.loginEmail, phone: byBrand ? a.brandPhone : null };
}

function safeProfileUrl(network: string, handle: string) {
  try {
    return profileUrl(network as never, handle);
  } catch {
    return null;
  }
}

/** The open places near the creator, one card per brand and city. */
async function missionsFor(db: Db, facts: CreatorFacts) {
  const free = await db.brandAccount.findMany({
    where: {
      creatorId: null,
      status: "REQUESTED",
      country: facts.country,
      order: { status: "ACTIVE", fundedAt: { not: null } },
    },
    select: {
      id: true,
      orderId: true,
      network: true,
      mode: true,
      city: true,
      order: { select: { brandName: true, advertiserId: true, endsAt: true } },
    },
    orderBy: { createdAt: "asc" },
    take: 500,
  });
  const { rules } = await rulesFor(db, facts.country);
  const groups = new Map<string, typeof free>();
  for (const a of free) {
    const key = `${a.orderId}|${a.city ?? ""}|${a.mode}`;
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  const cards = [...groups.values()].map((places) => {
    const a = places[0];
    const reasons = ineligibleReasons(
      facts,
      {
        orderId: a.orderId,
        advertiserId: a.order.advertiserId,
        network: a.network,
        country: facts.country,
        city: a.city,
      },
      rules,
    );
    return {
      id: a.id,
      brandName: a.order.brandName,
      network: a.network,
      city: a.city,
      mode: a.mode,
      pay: missionPay(rules),
      durationDays: rules.warmupDays,
      placesLeft: places.length,
      reasons: reasons.map((r) => ineligibleText(r, rules)),
    };
  });
  // The ones the creator can take first.
  return cards.sort((x, y) => x.reasons.length - y.reasons.length);
}

// --- Pay (step 59) -------------------------------------------------------

/**
 * Credits what is owed on an account to the creator holding it, taken from
 * the order's escrow. Each credit has its payKey: a second run pays nothing.
 */
export async function payOwed(env: Env, accountId: string, now = new Date()) {
  const db = prismaFor(env);
  const a = await db.brandAccount.findUnique({
    where: { id: accountId },
    select: {
      id: true,
      orderId: true,
      creatorId: true,
      status: true,
      country: true,
      order: { select: { brandName: true } },
    },
  });
  if (!a?.creatorId) return [];
  const operator = await operatorOf(db, a.id, a.creatorId);
  if (!operator) return [];
  const { rules } = await rulesFor(db, a.country);
  const [sessions, paid, profile] = await Promise.all([
    db.warmupSession.findMany({
      where: { accountId: a.id, creatorId: a.creatorId },
      select: { day: true, status: true, minutes: true },
    }),
    db.transaction.findMany({
      where: { brandAccountId: a.id, payKey: { not: null } },
      select: { payKey: true },
    }),
    db.userProfile.findUnique({
      where: { userId_type: { userId: a.creatorId, type: "CREATOR" } },
      select: { level: true },
    }),
  ]);
  const owed = owedEarnings(
    {
      accountId: a.id,
      brandName: a.order.brandName,
      profileValidated: ["WARMUP", "ACTIVE", "PAUSED", "FRAGILE", "RETURNED"].includes(a.status),
      validatedDays: validatedDays(sessions, rules),
      paidKeys: paid.map((p) => p.payKey!),
    },
    {
      creationPay: operator.creationPay,
      warmupDayPay: operator.warmupDayPay,
      warmupDays: rules.warmupDays,
    },
  );
  const stamp = dbDate(now);
  const paidNow: typeof owed = [];
  for (const e of owed) {
    // Escrow first: only if the order still holds the amount and the key is new.
    const [debit, credit] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE "BrandAccountOrder" SET "spent" = "spent" + ?, "updatedAt" = ?
         WHERE "id" = ? AND "budget" - "spent" - "refunded" >= ?
           AND NOT EXISTS (SELECT 1 FROM "Transaction" WHERE "payKey" = ?)`,
      ).bind(e.amount, stamp, a.orderId, e.amount, e.key),
      insertStatement(
        env,
        "Transaction",
        {
          id: randomUUID(),
          userId: a.creatorId,
          type: "EARNING",
          amount: e.amount,
          currency: CURRENCY,
          status: "COMPLETED",
          availableAt: dbDate(availableAt(profile?.level ?? 1, now)),
          frozen: false,
          brandOrderId: a.orderId,
          brandAccountId: a.id,
          payKey: e.key,
          note: e.note,
          createdAt: stamp,
          updatedAt: stamp,
        },
        "changes() = 1",
      ),
    ]);
    if (debit.meta.changes === 1 && credit.meta.changes === 1) paidNow.push(e);
    else if (debit.meta.changes === 0) {
      const dup = await db.transaction.findUnique({
        where: { payKey: e.key },
        select: { id: true },
      });
      // Not a duplicate: the escrow is short. The team sees it in the journal.
      if (!dup) console.error(`Brand escrow short for ${e.key}`);
    }
  }
  if (paidNow.length) {
    const total = paidNow.reduce((t, e) => t + e.amount, 0);
    await notify(env, a.creatorId, {
      type: "BRAND_UPDATE",
      title: `+${total.toLocaleString("fr-FR")} FCFA crédités`,
      body: paidNow.map((e) => e.note).join(" · "),
      link: `/comptes-marque/${a.id}`,
    });
  }
  return paidNow;
}

// --- Creator routes ------------------------------------------------------

export const creatorBrand = new Hono<{ Bindings: Env; Variables: AuthVars }>();
// Mounted on /me: the gate covers only these paths, never the rest of /me.
for (const path of ["/brand-missions", "/brand-missions/*", "/brand-accounts/*"]) {
  creatorBrand.use(path, requireAuth, requireModule(MODULE));
}

/** The accounts the creator holds, then the missions open near them (step 51). */
creatorBrand.get("/brand-missions", async (c) => {
  const db = prismaFor(c.env);
  const userId = c.var.userId;
  const facts = await creatorFacts(c.env, userId);
  const [missions, mine] = await Promise.all([
    missionsFor(db, facts),
    db.brandAccount.findMany({
      where: { creatorId: userId, status: { notIn: ["REQUESTED"] } },
      select: ACCOUNT_SELECT,
      orderBy: { updatedAt: "desc" },
      take: 50,
    }),
  ]);
  return c.json({
    missions,
    mine: await Promise.all(mine.map((a) => accountView(c.env, db, a, userId))),
  });
});

/**
 * Accept in one tap (step 54): the pay shown is frozen in the operator row.
 * A place taken by someone else a second earlier gives the next free one of
 * the same brand and city.
 */
creatorBrand.post("/brand-missions/:id/accept", requirePhone, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const env = c.env;
  const db = prismaFor(env);
  const userId = c.var.userId;
  const first = await db.brandAccount.findUnique({
    where: { id },
    select: {
      orderId: true,
      city: true,
      mode: true,
      network: true,
      country: true,
      order: { select: { advertiserId: true, status: true, fundedAt: true } },
    },
  });
  if (!first || first.order.status !== "ACTIVE" || !first.order.fundedAt) fail(404, "Mission introuvable");
  const facts = await creatorFacts(c.env, userId);
  const { rules } = await rulesFor(db, first.country);
  const reasons = ineligibleReasons(
    facts,
    {
      orderId: first.orderId,
      advertiserId: first.order.advertiserId,
      network: first.network,
      country: first.country,
      city: first.city,
    },
    rules,
  );
  if (reasons.length)
    fail(403, ineligibleText(reasons[0], rules), {
      code: "NOT_ELIGIBLE",
      reasons,
    });
  const candidates = await db.brandAccount.findMany({
    where: {
      orderId: first.orderId,
      city: first.city,
      mode: first.mode,
      creatorId: null,
      status: "REQUESTED",
    },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: 5,
  });
  const ids = [id, ...candidates.map((x) => x.id).filter((x) => x !== id)];
  const now = new Date();
  const held = HELD.map(() => "?").join(",");
  for (const accountId of ids) {
    // The checks of the same-brand and per-network rules run again inside the
    // write, so two taps at once can't give one creator two places.
    const [update] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE "BrandAccount" SET "status" = 'ASSIGNED', "creatorId" = ?, "statusReason" = NULL, "updatedAt" = ?
         WHERE "id" = ? AND "status" = 'REQUESTED' AND "creatorId" IS NULL
           AND NOT EXISTS (SELECT 1 FROM "BrandAccount" WHERE "creatorId" = ? AND "orderId" = ? AND "status" IN (${held}))
           AND (SELECT COUNT(*) FROM "BrandAccount" WHERE "creatorId" = ? AND "network" = ? AND "status" IN (${held})) < ?`,
      ).bind(userId, dbDate(now), accountId, userId, first.orderId, ...HELD, userId, first.network, ...HELD, rules.maxAccountsPerNetwork),
      auditStatement(
        env,
        {
          actor: { userId },
          action: "brandaccount.accepted",
          entity: "BrandAccount",
          entityId: accountId,
          before: { status: "REQUESTED" },
          after: { status: "ASSIGNED", creatorId: userId },
        },
        { onlyIfChanged: true },
        now,
      ),
      insertStatement(
        env,
        "BrandAccountOperator",
        {
          id: randomUUID(),
          accountId,
          creatorId: userId,
          creationPay: rules.creationPay,
          warmupDayPay: rules.warmupDayPay,
          postPay: 0,
          startedAt: dbDate(now),
        },
        `EXISTS (SELECT 1 FROM "BrandAccount" WHERE "id" = ? AND "creatorId" = ? AND "status" = 'ASSIGNED')
         AND NOT EXISTS (SELECT 1 FROM "BrandAccountOperator" WHERE "accountId" = ? AND "endedAt" IS NULL)`,
        [accountId, userId, accountId],
      ),
    ]);
    if (update.meta.changes === 1) {
      const a = await loadAccount(db, accountId);
      return c.json(await accountView(env, db, a!, userId, now), 201);
    }
  }
  fail(409, "Toutes les places de cette mission viennent d’être prises", {
    code: "MISSION_FULL",
  });
});

async function ownAccount(db: Db, id: string, userId: string) {
  const a = await loadAccount(db, id);
  if (!a || a.creatorId !== userId) fail(404, "Compte introuvable");
  return a;
}

creatorBrand.get("/brand-accounts/:id", async (c) => {
  const db = prismaFor(c.env);
  const a = await ownAccount(db, uuidParam(c.req.param("id")), c.var.userId);
  return c.json(await accountView(c.env, db, a, c.var.userId));
});

/** The profile photo the brand gave, to put on the account. */
creatorBrand.get("/brand-accounts/:id/photo", async (c) => {
  const db = prismaFor(c.env);
  const a = await ownAccount(db, uuidParam(c.req.param("id")), c.var.userId);
  if (!a.photoKey) fail(404, "Pas de photo");
  const obj = await c.env.FILES.get(a.photoKey);
  if (!obj) fail(404, "Pas de photo");
  return new Response(obj.body, {
    headers: {
      "content-type": obj.httpMetadata?.contentType ?? "image/jpeg",
      "cache-control": "private, max-age=300",
    },
  });
});

/** Reads the handle from the link the creator pastes; WhatsApp relays give their channel. */
function handleFrom(network: string, raw: string) {
  if (network === "WHATSAPP_STATUS") {
    const m = /whatsapp\.com\/channel\/([A-Za-z0-9]{10,64})/.exec(raw);
    return m
      ? {
          name: m[1],
          key: m[1].toLowerCase(),
          link: `https://whatsapp.com/channel/${m[1]}`,
        }
      : null;
  }
  const h = parseHandle(network as never, raw);
  return h ? { ...h, link: null } : null;
}

/** "Envoyer pour vérification": the created (or joined) account goes to the team (step 57). */
creatorBrand.post("/brand-accounts/:id/profile", requirePhone, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ url: string }>(c, {
    url: { rules: [isString, maxLength(500)] },
  });
  const env = c.env;
  const db = prismaFor(env);
  const userId = c.var.userId;
  const a = await ownAccount(db, id, userId);
  if (a.status !== "ASSIGNED" && a.status !== "CREATING") fail(409, "Ce compte n’attend pas de lien");
  const h = handleFrom(a.network, dto.url);
  if (!h) fail(400, "Colle le lien du profil, par exemple https://www.tiktok.com/@kiosque.lome");
  const taken = await db.brandAccount.findFirst({
    where: { network: a.network, handleKey: h.key, id: { not: id } },
    select: { id: true },
  });
  const mine = await db.socialAccount.findFirst({
    where: { network: a.network, handleKey: h.key },
    select: { id: true },
  });
  if (taken || mine) fail(409, "Ce compte est déjà enregistré sur Viewzo : crée un compte neuf pour la marque");
  const now = new Date();
  const set = {
    handle: h.name,
    handleKey: h.key,
    link: h.link,
    statusReason: null,
  };
  const steps =
    a.status === "ASSIGNED"
      ? [
          ...moveStatements(
            env,
            {
              machine: "BrandAccount",
              id,
              from: "ASSIGNED",
              to: "CREATING",
              actor: { userId },
            },
            now,
          ),
          ...moveStatements(
            env,
            {
              machine: "BrandAccount",
              id,
              from: "CREATING",
              to: "PROFILE_REVIEW",
              actor: { userId },
              set,
            },
            now,
          ),
        ]
      : moveStatements(
          env,
          {
            machine: "BrandAccount",
            id,
            from: "CREATING",
            to: "PROFILE_REVIEW",
            actor: { userId },
            set,
          },
          now,
        );
  try {
    await env.DB.batch(steps);
  } catch (e) {
    // The same profile sent for another account at the same moment.
    if (String(e).includes("UNIQUE")) fail(409, "Ce compte est déjà enregistré sur Viewzo : crée un compte neuf pour la marque");
    throw e;
  }
  const fresh = await loadAccount(db, id);
  if (fresh?.status !== "PROFILE_REVIEW") fail(409, "Le compte a changé entre-temps, recharge la page");
  return c.json(await accountView(env, db, fresh, userId, now));
});

async function warmingAccount(db: Db, id: string, userId: string) {
  const a = await ownAccount(db, id, userId);
  if (a.status !== "WARMUP" || !a.warmupStartedAt) fail(409, "L’échauffement n’a pas commencé");
  return a;
}

async function progressOf(db: Db, a: NonNullable<AccountRow>, rules: MissionRules, timeZone: string, now: Date) {
  const sessions = await db.warmupSession.findMany({
    where: { accountId: a.id, creatorId: a.creatorId! },
    select: {
      id: true,
      day: true,
      localDate: true,
      minutes: true,
      status: true,
      feedKey: true,
      videoKey: true,
      startedAt: true,
    },
    orderBy: { startedAt: "asc" },
  });
  const p = warmupProgress(
    {
      startDate: localDate(a.warmupStartedAt!, timeZone),
      today: localDate(now, timeZone),
      resumedOn: a.warmupResumedAt ? localDate(a.warmupResumedAt, timeZone) : null,
      sessions: sessions.map((s) => ({
        date: s.localDate,
        minutes: s.minutes,
        status: s.status,
        day: s.day,
        hasFeed: !!s.feedKey,
        hasVideo: !!s.videoKey,
      })),
    },
    rules,
  );
  return { sessions, p };
}

/** A timer left running this long was forgotten: the session can't be trusted. */
const MAX_SESSION_FACTOR = 3;
const LEFT_OPEN = "Le minuteur est resté ouvert trop longtemps : relance une session et arrête-la à la fin.";

function refusalOf(minutes: number, rules: MissionRules) {
  if (minutes < rules.sessionMinutes) return `Session de ${minutes} min : il faut ${rules.sessionMinutes} min pour qu’elle compte.`;
  if (minutes > rules.sessionMinutes * MAX_SESSION_FACTOR) return LEFT_OPEN;
  return null;
}

/** Starts the timer of a session (step 56). One at a time. */
creatorBrand.post("/brand-accounts/:id/sessions", requirePhone, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const env = c.env;
  const db = prismaFor(env);
  const userId = c.var.userId;
  const a = await warmingAccount(db, id, userId);
  const { rules, timeZone } = await rulesFor(db, a.country);
  const now = new Date();
  const { sessions, p } = await progressOf(db, a, rules, timeZone, now);
  const today = localDate(now, timeZone);
  if (today < localDate(a.warmupStartedAt!, timeZone)) fail(409, "L’échauffement commence demain");
  if (p.finished) fail(409, "L’échauffement est terminé");
  if (sessions.some((s) => s.status === "STARTED")) fail(409, "Une session est déjà en cours");
  // A proof day still with the team keeps the next days in order.
  const waiting = sessions.find((s) => s.status === "SUBMITTED" && s.localDate !== today);
  if (waiting)
    fail(409, `L’équipe vérifie encore tes preuves du jour ${waiting.day} : tu pourras continuer dès sa réponse`, { code: "WAITING_REVIEW" });
  if (p.sessionsToday >= rules.sessionsPerDay) fail(409, "Les sessions du jour sont faites : reviens demain");
  const sessionId = randomUUID();
  const [inserted] = await env.DB.batch([
    insertStatement(
      env,
      "WarmupSession",
      {
        id: sessionId,
        accountId: id,
        creatorId: userId,
        day: p.currentDay,
        localDate: today,
        startedAt: dbDate(now),
        status: "STARTED",
      },
      `NOT EXISTS (SELECT 1 FROM "WarmupSession" WHERE "accountId" = ? AND "status" = 'STARTED')`,
      [id],
    ),
  ]);
  if (inserted.meta.changes !== 1) fail(409, "Une session est déjà en cours");
  return c.json(await accountView(env, db, a, userId, now), 201);
});

/**
 * Stops the timer. A full session on a day without proofs is validated by
 * the system; on a proof day it waits for the team; a short one is refused.
 */
creatorBrand.post("/brand-accounts/:id/sessions/:sessionId/stop", requirePhone, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const sessionId = uuidParam(c.req.param("sessionId"));
  const env = c.env;
  const db = prismaFor(env);
  const userId = c.var.userId;
  const a = await warmingAccount(db, id, userId);
  const s = await db.warmupSession.findUnique({
    where: { id: sessionId },
    select: {
      accountId: true,
      creatorId: true,
      status: true,
      startedAt: true,
      day: true,
    },
  });
  if (!s || s.accountId !== id || s.creatorId !== userId) fail(404, "Session introuvable");
  if (s.status !== "STARTED") fail(409, "Cette session est déjà terminée");
  const { rules } = await rulesFor(db, a.country);
  const now = new Date();
  const minutes = sessionMinutes(s.startedAt, now);
  const set = { endedAt: now, minutes };
  const refusal = refusalOf(minutes, rules);
  const statements = refusal
    ? moveStatements(
        env,
        {
          machine: "WarmupSession",
          id: sessionId,
          from: "STARTED",
          to: "REJECTED",
          actor: null,
          set: { ...set, reason: refusal, decidedAt: now },
          action: minutes < rules.sessionMinutes ? "warmupsession.too_short" : "warmupsession.left_open",
        },
        now,
      )
    : [
        ...moveStatements(
          env,
          {
            machine: "WarmupSession",
            id: sessionId,
            from: "STARTED",
            to: "SUBMITTED",
            actor: { userId },
            set,
          },
          now,
        ),
        ...(autoValidates(s.day, minutes, rules)
          ? moveStatements(
              env,
              {
                machine: "WarmupSession",
                id: sessionId,
                from: "SUBMITTED",
                to: "VALIDATED",
                actor: null,
                set: { decidedAt: now },
                action: "warmupsession.auto_validated",
              },
              now,
            )
          : []),
      ];
  await env.DB.batch(statements);
  await afterWarmupChange(env, id, now);
  return c.json(await accountView(env, db, (await loadAccount(db, id))!, userId, now));
});

/** The feed screenshot or the short screen video of a proof day (multipart "file", "kind"). */
creatorBrand.post("/brand-accounts/:id/warmup-proofs", requirePhone, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const env = c.env;
  const length = Number(c.req.header("content-length") ?? 0);
  if (length > MAX_VIDEO_BYTES + 64 * 1024) fail(413, "Fichier trop lourd : 40 Mo au plus");
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const kind = form.kind === "VIDEO" ? "VIDEO" : form.kind === "SCREENSHOT" ? "SCREENSHOT" : null;
  if (!kind) fail(400, "kind doit être SCREENSHOT ou VIDEO");
  const file = form.file;
  if (!(file instanceof File) || file.size === 0) fail(400, "Ajoute le fichier");
  if (file.size > (kind === "VIDEO" ? MAX_VIDEO_BYTES : MAX_SCREENSHOT_BYTES)) fail(413, "Fichier trop lourd");
  const db = prismaFor(env);
  const userId = c.var.userId;
  const a = await warmingAccount(db, id, userId);
  const { rules, timeZone } = await rulesFor(db, a.country);
  const now = new Date();
  const { sessions, p } = await progressOf(db, a, rules, timeZone, now);
  if (!p.proofNeededToday) fail(409, "Aucune preuve n’est demandée aujourd’hui");
  const today = localDate(now, timeZone);
  // The proof goes on today's last session still open to the team.
  const target = [...sessions].reverse().find((s) => s.localDate === today && (s.status === "STARTED" || s.status === "SUBMITTED"));
  if (!target) fail(409, "Commence d’abord une session");
  const bytes = Buffer.from(await file.arrayBuffer());
  const type = sniffFile(bytes);
  if (!type || (kind === "VIDEO" ? type.kind !== "VIDEO" : type.kind !== "IMAGE")) {
    fail(400, kind === "VIDEO" ? "Envoie une vidéo MP4, MOV ou WebM" : "Envoie une image JPEG, PNG ou WebP");
  }
  const key = `brand-warmups/${randomUUID()}.${type.ext}`;
  await env.FILES.put(key, bytes, {
    httpMetadata: { contentType: type.mime },
  });
  const column = kind === "VIDEO" ? "videoKey" : "feedKey";
  const old = kind === "VIDEO" ? target.videoKey : target.feedKey;
  const saved = await env.DB.prepare(`UPDATE "WarmupSession" SET "${column}" = ? WHERE "id" = ? AND "status" IN ('STARTED','SUBMITTED')`)
    .bind(key, target.id)
    .run();
  if (saved.meta.changes !== 1) {
    await env.FILES.delete(key).catch(() => undefined);
    fail(409, "La session vient d’être décidée, recharge la page");
  }
  if (old) await env.FILES.delete(old).catch(() => undefined);
  return c.json(await accountView(env, db, a, userId, now), 201);
});

/**
 * After any warm-up change: pay what is owed, finish the warm-up once every
 * day is validated, send the account to the team after missed days.
 */
export async function afterWarmupChange(env: Env, accountId: string, now = new Date()) {
  await payOwed(env, accountId, now);
  const db = prismaFor(env);
  const a = await loadAccount(db, accountId);
  if (!a?.creatorId || a.status !== "WARMUP" || !a.warmupStartedAt) return;
  const { rules } = await rulesFor(db, a.country);
  const sessions = await db.warmupSession.findMany({
    where: { accountId, creatorId: a.creatorId },
    select: { day: true, status: true, minutes: true },
  });
  const done = validatedDays(sessions, rules).filter((d) => d <= rules.warmupDays);
  if (done.length >= rules.warmupDays) {
    const [moved] = await env.DB.batch(
      moveStatements(
        env,
        {
          machine: "BrandAccount",
          id: accountId,
          from: "WARMUP",
          to: "ACTIVE",
          actor: null,
          set: { activatedAt: now },
          action: "brandaccount.warmup_done",
        },
        now,
      ),
    );
    if (moved.meta.changes !== 1) return;
    await notify(env, a.creatorId, {
      type: "BRAND_UPDATE",
      title: `${a.order.brandName} : compte actif`,
      body: "L’échauffement est validé. Les premières publications arrivent bientôt.",
      link: `/comptes-marque/${accountId}`,
    });
  }
}

// --- Team routes (step 57) -----------------------------------------------

export const staffBrandReview = new Hono<{
  Bindings: Env;
  Variables: StaffVars;
}>();
staffBrandReview.use("*", requireAuth, requireModule(MODULE));

/** Profiles to check and proof days to validate, in the member's countries, oldest first. */
staffBrandReview.get("/", requireBrandPermission("read"), async (c) => {
  const db = prismaFor(c.env);
  const countries = countryScope(c.var.staff);
  const inScope = countries ? { country: { in: countries } } : {};
  const [profiles, warmups, paused] = await Promise.all([
    db.brandAccount.findMany({
      where: { status: "PROFILE_REVIEW", ...inScope },
      select: { ...ACCOUNT_SELECT, updatedAt: true },
      orderBy: { updatedAt: "asc" },
      take: 100,
    }),
    db.warmupSession.findMany({
      where: { status: "SUBMITTED", account: inScope },
      select: {
        id: true,
        day: true,
        localDate: true,
        minutes: true,
        startedAt: true,
        feedKey: true,
        videoKey: true,
        account: {
          select: {
            id: true,
            handle: true,
            network: true,
            city: true,
            country: true,
            verificationCode: true,
            order: { select: { brandName: true } },
          },
        },
      },
      orderBy: { startedAt: "asc" },
      take: 200,
    }),
    // Warm-ups paused after missed days, to take back once the creator is reached.
    db.brandAccount.findMany({
      where: { status: "PAUSED", activatedAt: null, warmupStartedAt: { not: null }, ...inScope },
      select: { ...ACCOUNT_SELECT, pausedAt: true, pauseReason: true },
      orderBy: { pausedAt: "asc" },
      take: 100,
    }),
  ]);
  const people = await db.user.findMany({
    where: {
      id: {
        in: [...profiles, ...paused].map((a) => a.creatorId).filter((x): x is string => !!x),
      },
    },
    select: { id: true, firstName: true, phone: true },
  });
  await fillContacts(c.env, people);
  return c.json({
    profiles: profiles.map((a) => ({
      id: a.id,
      brandName: a.order.brandName,
      network: a.network,
      country: a.country,
      city: a.city,
      handle: a.handle,
      profileUrl: a.handle ? (a.link ?? safeProfileUrl(a.network, a.handle)) : null,
      expectedBio: partnerBio(a.network, a.bio, a.order.brandName, a.verificationCode),
      verificationCode: a.verificationCode,
      displayName: a.displayName,
      mode: a.mode,
      creator: people.find((p) => p.id === a.creatorId) ?? null,
      sentAt: a.updatedAt,
    })),
    warmups: warmups.map((s) => ({
      id: s.id,
      day: s.day,
      date: s.localDate,
      minutes: s.minutes,
      startedAt: s.startedAt,
      feedUrl: s.feedKey ? `/staff/brand-review/warmups/${s.id}/feed` : null,
      videoUrl: s.videoKey ? `/staff/brand-review/warmups/${s.id}/video` : null,
      account: {
        id: s.account.id,
        brandName: s.account.order.brandName,
        handle: s.account.handle,
        network: s.account.network,
        city: s.account.city,
        profileUrl: s.account.handle ? safeProfileUrl(s.account.network, s.account.handle) : null,
      },
    })),
    paused: paused.map((a) => ({
      id: a.id,
      brandName: a.order.brandName,
      network: a.network,
      city: a.city,
      handle: a.handle,
      profileUrl: a.handle ? (a.link ?? safeProfileUrl(a.network, a.handle)) : null,
      pausedAt: a.pausedAt,
      pauseReason: a.pauseReason,
      creator: people.find((p) => p.id === a.creatorId) ?? null,
    })),
  });
});

/** Validate the profile (warm-up starts) or send it back with what to fix. */
staffBrandReview.post("/profiles/:id", requireBrandPermission("verifyProfile"), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ decision: "VALIDATE" | "FIX"; reason?: string }>(c, {
    decision: { rules: [oneOf(["VALIDATE", "FIX"])] },
    reason: { optional: true, rules: [isString, maxLength(500)] },
  });
  const env = c.env;
  const db = prismaFor(env);
  const a = await loadAccount(db, id);
  if (!a || a.status !== "PROFILE_REVIEW") fail(404, "Aucun profil à vérifier ici");
  assertCountry(c.var.staff, a.country);
  if (a.creatorId) assertNotSelf(c.var.staff, a.creatorId);
  if (a.order.advertiserId) assertNotSelf(c.var.staff, a.order.advertiserId);
  const reason = dto.reason?.trim() || (dto.decision === "VALIDATE" ? "Nom, bio, mention partenaire et code VZ conformes" : "");
  const now = new Date();
  // Validated in the evening: day 1 is tomorrow, so it can still be done in full.
  const { rules, timeZone } = await rulesFor(db, a.country);
  const evening = localHour(now, timeZone) >= EVENING_HOUR;
  const warmupStartedAt = evening ? new Date(now.getTime() + 12 * 3_600_000) : now;
  const ok =
    dto.decision === "VALIDATE"
      ? (
          await env.DB.batch(
            moveStatements(
              env,
              {
                machine: "BrandAccount",
                id,
                from: "PROFILE_REVIEW",
                to: "WARMUP",
                actor: c.var.staff,
                reason,
                set: { warmupStartedAt, statusReason: null },
              },
              now,
            ),
          )
        )[0].meta.changes === 1
      : (
          await env.DB.batch(
            moveStatements(
              env,
              {
                machine: "BrandAccount",
                id,
                from: "PROFILE_REVIEW",
                to: "CREATING",
                actor: c.var.staff,
                reason,
                set: { statusReason: reason },
                action: "brandaccount.needs_fix",
              },
              now,
            ),
          )
        )[0].meta.changes === 1;
  if (!ok) fail(409, "Quelqu’un a décidé avant toi, recharge la file");
  if (a.creatorId) {
    if (dto.decision === "VALIDATE") await payOwed(env, id, now);
    await notify(env, a.creatorId, {
      type: "BRAND_UPDATE",
      title: dto.decision === "VALIDATE" ? `${a.order.brandName} : compte validé` : `${a.order.brandName} : à corriger`,
      body:
        dto.decision === "VALIDATE"
          ? `L’échauffement commence ${evening ? "demain" : "aujourd’hui"} : ${rules.sessionsPerDay} sessions de ${rules.sessionMinutes} minutes par jour.`
          : reason,
      link: `/comptes-marque/${id}`,
    });
  }
  return c.json({ ok: true });
});

/** Validate or refuse a session of a proof day, after looking at its proofs. */
staffBrandReview.post("/warmups/:id", requireBrandPermission("validateWarmup"), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{
    decision: "VALIDATE" | "REJECT";
    reason?: string;
  }>(c, {
    decision: { rules: [oneOf(["VALIDATE", "REJECT"])] },
    reason: { optional: true, rules: [isString, maxLength(500)] },
  });
  const env = c.env;
  const db = prismaFor(env);
  const s = await db.warmupSession.findUnique({
    where: { id },
    select: {
      status: true,
      accountId: true,
      creatorId: true,
      day: true,
      account: {
        select: {
          country: true,
          order: { select: { brandName: true, advertiserId: true } },
        },
      },
    },
  });
  if (!s || s.status !== "SUBMITTED") fail(404, "Aucune session à valider ici");
  assertCountry(c.var.staff, s.account.country);
  assertNotSelf(c.var.staff, s.creatorId);
  if (s.account.order.advertiserId) assertNotSelf(c.var.staff, s.account.order.advertiserId);
  const reason = dto.reason?.trim() || (dto.decision === "VALIDATE" ? "Preuves conformes" : "");
  const now = new Date();
  const [res] = await env.DB.batch(
    moveStatements(
      env,
      {
        machine: "WarmupSession",
        id,
        from: "SUBMITTED",
        to: dto.decision === "VALIDATE" ? "VALIDATED" : "REJECTED",
        actor: c.var.staff,
        reason,
        set: { reviewerId: c.var.staff.userId, reason, decidedAt: now },
      },
      now,
    ),
  );
  if (res.meta.changes !== 1) fail(409, "Quelqu’un a décidé avant toi, recharge la file");
  if (dto.decision === "REJECT") {
    await notify(env, s.creatorId, {
      type: "BRAND_UPDATE",
      title: `${s.account.order.brandName} : jour ${s.day} à refaire`,
      body: reason,
      link: `/comptes-marque/${s.accountId}`,
    });
  }
  await afterWarmupChange(env, s.accountId, now);
  return c.json({ ok: true });
});

/** Take back a warm-up paused after missed days: it goes on where it stopped. */
staffBrandReview.post("/accounts/:id/resume", requireBrandPermission("validateWarmup"), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ reason: string }>(c, { reason: { rules: [isString, maxLength(500)] } });
  const env = c.env;
  const db = prismaFor(env);
  const a = await loadAccount(db, id);
  if (!a || a.status !== "PAUSED" || !a.warmupStartedAt || !a.creatorId) fail(404, "Aucun échauffement en pause ici");
  const activated = await db.brandAccount.findUnique({ where: { id }, select: { activatedAt: true } });
  if (activated?.activatedAt) fail(409, "Ce compte a fini son échauffement : la reprise se fait ailleurs");
  assertCountry(c.var.staff, a.country);
  assertNotSelf(c.var.staff, a.creatorId);
  if (a.order.advertiserId) assertNotSelf(c.var.staff, a.order.advertiserId);
  const now = new Date();
  const [moved] = await env.DB.batch(
    moveStatements(
      env,
      {
        machine: "BrandAccount",
        id,
        from: "PAUSED",
        to: "WARMUP",
        actor: c.var.staff,
        reason: dto.reason,
        set: { warmupResumedAt: now, pausedAt: null, pauseReason: null, statusReason: null },
        action: "brandaccount.warmup_resumed",
      },
      now,
    ),
  );
  if (moved.meta.changes !== 1) fail(409, "Quelqu’un a décidé avant toi, recharge la file");
  await notify(env, a.creatorId, {
    type: "BRAND_UPDATE",
    title: `${a.order.brandName} : échauffement repris`,
    body: "Tu reprends là où tu t’étais arrêté. Fais tes sessions dès aujourd’hui.",
    link: `/comptes-marque/${id}`,
  });
  return c.json({ ok: true });
});

/** The proofs, for the team only. */
staffBrandReview.get("/warmups/:id/:kind", requireBrandPermission("read"), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const kind = c.req.param("kind");
  if (kind !== "feed" && kind !== "video") fail(404, "Preuve inconnue");
  const db = prismaFor(c.env);
  const s = await db.warmupSession.findUnique({
    where: { id },
    select: {
      feedKey: true,
      videoKey: true,
      account: { select: { country: true } },
    },
  });
  if (!s) fail(404, "Session introuvable");
  assertCountry(c.var.staff, s.account.country);
  const key = kind === "feed" ? s.feedKey : s.videoKey;
  const obj = key ? await c.env.FILES.get(key) : null;
  if (!obj) fail(404, "Preuve effacée ou absente");
  return new Response(obj.body, {
    headers: {
      "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream",
      "cache-control": "private, no-store",
    },
  });
});

// --- Notifications and clean-up (step 60) --------------------------------

/**
 * "Nouvelle mission" to the creators who can take it, when an order opens
 * (called by the order flow, phase 5).
 */
export async function announceMissions(env: Env, orderId: string) {
  const db = prismaFor(env);
  const order = await db.brandAccountOrder.findUnique({
    where: { id: orderId },
    select: {
      brandName: true,
      advertiserId: true,
      country: true,
      network: true,
      accounts: {
        where: { status: "REQUESTED", creatorId: null },
        select: { id: true, city: true, network: true },
      },
    },
  });
  if (!order?.accounts.length) return 0;
  const { rules } = await rulesFor(db, order.country);
  const skilled = await db.creatorSkills.findMany({
    where: {
      taskTypes: { contains: '"BRAND_ACCOUNT"' },
      user: { country: order.country },
    },
    select: { userId: true },
    take: 2000,
  });
  const ids: string[] = [];
  for (const { userId } of skilled) {
    const facts = await creatorFacts(env, userId);
    const fits = order.accounts.some(
      (a) =>
        ineligibleReasons(
          facts,
          {
            orderId,
            advertiserId: order.advertiserId,
            network: a.network,
            country: order.country,
            city: a.city,
          },
          rules,
        ).length === 0,
    );
    if (fits) ids.push(userId);
  }
  await notifyMany(env, ids, {
    type: "NEW_TASK",
    title: `Nouvelle mission : ${order.brandName}`,
    body: `Tiens un compte ${order.brandName} et gagne jusqu’à ${missionPay(rules).total.toLocaleString("fr-FR")} FCFA pour la création et l’échauffement.`,
    link: "/comptes-marque",
  });
  return ids.length;
}

/**
 * Hourly: an evening reminder to creators who have not done today's
 * sessions, once a day; accounts with too many missed days go to the team
 * (the account is paused with its reason). Then the old screen videos go.
 */
export async function warmupJobs(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const accounts = await db.brandAccount.findMany({
    where: {
      status: "WARMUP",
      creatorId: { not: null },
      warmupStartedAt: { not: null },
    },
    select: ACCOUNT_SELECT,
    take: 1000,
  });
  let reminded = 0;
  let closed = 0;
  for (const a of accounts) {
    const { rules, timeZone } = await rulesFor(db, a.country);
    // A timer forgotten for hours is closed and refused, so a new session can start.
    const limit = new Date(now.getTime() - rules.sessionMinutes * MAX_SESSION_FACTOR * 60_000);
    const stale = await db.warmupSession.findMany({
      where: { accountId: a.id, status: "STARTED", startedAt: { lt: limit } },
      select: { id: true, startedAt: true },
    });
    for (const s of stale) {
      const [res] = await env.DB.batch(
        moveStatements(
          env,
          {
            machine: "WarmupSession",
            id: s.id,
            from: "STARTED",
            to: "REJECTED",
            actor: null,
            set: {
              endedAt: now,
              minutes: sessionMinutes(s.startedAt, now),
              reason: LEFT_OPEN,
              decidedAt: now,
            },
            action: "warmupsession.left_open",
          },
          now,
        ),
      );
      closed += res.meta.changes;
    }
    // Credits the escrow could not cover earlier are tried again.
    await payOwed(env, a.id, now);
    const { sessions, p } = await progressOf(db, a, rules, timeZone, now);
    // Days waiting on the team's decision are not the creator's fault.
    const waitingTeam = sessions.some((s) => s.status === "SUBMITTED");
    if (p.needsReview && !waitingTeam) {
      const reason = `${p.consecutiveMissed} jours d’échauffement manqués de suite`;
      const [moved] = await env.DB.batch(
        moveStatements(
          env,
          {
            machine: "BrandAccount",
            id: a.id,
            from: "WARMUP",
            to: "PAUSED",
            actor: null,
            reason,
            set: { pausedAt: now, pauseReason: reason, statusReason: reason },
            action: "brandaccount.warmup_missed",
          },
          now,
        ),
      );
      if (moved.meta.changes === 1) {
        await notify(env, a.creatorId!, {
          type: "BRAND_UPDATE",
          title: `${a.order.brandName} : échauffement en pause`,
          body: `${reason}. L’équipe va te contacter.`,
          link: `/comptes-marque/${a.id}`,
        });
      }
      continue;
    }
    const today = localDate(now, timeZone);
    if (sessions.some((s) => s.status === "SUBMITTED" && s.localDate !== today)) continue;
    if (p.finished || localHour(now, timeZone) < EVENING_HOUR || p.sessionsToday >= rules.sessionsPerDay) continue;
    if (today < localDate(a.warmupStartedAt!, timeZone)) continue;
    // One reminder per local day: the day is in the link.
    const link = `/comptes-marque/${a.id}?jour=${today}`;
    const already = await accountDb(env, a.creatorId!).notification.findFirst({
      where: { userId: a.creatorId!, type: "PROOF_REMINDER", link },
      select: { id: true },
    });
    if (already) continue;
    const left = rules.sessionsPerDay - p.sessionsToday;
    await notify(env, a.creatorId!, {
      type: "PROOF_REMINDER",
      title: `Échauffement ${a.order.brandName}`,
      body: `Encore ${left} session${left > 1 ? "s" : ""} de ${rules.sessionMinutes} min aujourd’hui${p.proofNeededToday ? ", avec la capture et la vidéo d’écran" : ""}.`,
      link,
    });
    reminded++;
  }
  // Screen videos are kept 90 days, then erased; the decision stays in the journal.
  const old = await db.warmupSession.findMany({
    where: {
      videoKey: { not: null },
      startedAt: {
        lt: new Date(now.getTime() - WARMUP_VIDEO_KEEP_DAYS * 86_400_000),
      },
    },
    select: { id: true, videoKey: true },
    take: 200,
  });
  for (const s of old) {
    await env.FILES.delete(s.videoKey!).catch(() => undefined);
    await env.DB.prepare(`UPDATE "WarmupSession" SET "videoKey" = NULL WHERE "id" = ?`).bind(s.id).run();
  }
  return { reminded, closed, erased: old.length };
}
