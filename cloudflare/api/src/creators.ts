import { Hono } from "hono";
import { randomInt, randomUUID } from "node:crypto";
import { fillContacts } from "./accounts";
import { auditStatement } from "./audit";
import { requireAuth, requirePhone, type AuthVars } from "./auth";
import { dbDate, prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { AccountStatus, AutoRejection, Prisma, SocialAccount, SocialNetwork } from "./generated/prisma/client";
import { parseHandle, profileUrl } from "./handle";
import { isModuleEnabled } from "./modules";
import { ConfigService } from "./nest-shim";
import { notify } from "./notifications";
import { judge, profileCheckers } from "./profile-checks";
import { assertCountry, assertNotSelf, countryScope, MODERATION, requireStaff, type StaffActor, type StaffVars } from "./staff";
import { assertCountriesAllowed, isUniqueViolation, jsonList } from "./users";
import {
  arrayMaxSize,
  arrayMinSize,
  body,
  each,
  equals,
  isArray,
  isBoolean,
  isEnum,
  isInt,
  isString,
  isUrl,
  matches,
  max,
  maxLength,
  min,
  minLength,
  uuidParam,
  withMessage,
} from "./validate";
import { parseVerificationNumbers, whatsappInstructions } from "./whatsapp";

// Creator accounts and skills, as backend/src/creators.

const NETWORKS: SocialNetwork[] = [
  "TIKTOK",
  "INSTAGRAM",
  "FACEBOOK",
  "YOUTUBE",
  "SNAPCHAT",
  "X",
  "LINKEDIN",
  "THREADS",
  "TELEGRAM",
  "WHATSAPP_STATUS",
];
const TASK_TYPES = ["POST_PROVIDED_VISUAL", "POST_PROVIDED_VIDEO", "CREATE_ORIGINAL_VIDEO", "LIVE_SELLING", "BRAND_ACCOUNT"];
const SPECIALTIES = [
  "FACECAM",
  "VLOG",
  "PRODUCT_DEMO",
  "UNBOXING",
  "TUTORIAL",
  "DANCE_CHALLENGE",
  "HUMOR_SKETCH",
  "STREET_INTERVIEW",
  "FULL_EDITING",
  "MOTION_DESIGN",
  "VOICE_OVER",
  "PRODUCT_PHOTO",
];
const ACCOUNT_STATUSES: AccountStatus[] = ["PENDING", "ELIGIBLE", "NEEDS_FIX", "NOT_ELIGIBLE", "SUSPENDED"];
const REVIEW_DECISIONS: AccountStatus[] = ["ELIGIBLE", "NEEDS_FIX", "NOT_ELIGIBLE", "SUSPENDED"];

const STAFF_INCLUDE = {
  user: { include: { accounts: { select: { id: true, network: true, handle: true, status: true } } } },
} satisfies Prisma.SocialAccountInclude;
type StaffAccount = Prisma.SocialAccountGetPayload<{ include: typeof STAFF_INCLUDE }>;

const REVIEW_DELAY_MS = 48 * 60 * 60 * 1000;
const RETRY_DELAY_MS = 30 * 24 * 60 * 60 * 1000;
// Audience needed for an account to become eligible, whatever the creator level.
const MIN_FOLLOWERS = 1000;
const MIN_AVG_STATUS_VIEWS = 300;

// Shown to the creator when the system refuses an account on its own.
const AUTO_REJECTION_TEXT: Record<AutoRejection, string> = {
  NOT_FOUND: "Compte introuvable : vérifie le nom du compte, puis retire-le et ajoute-le à nouveau.",
  ANONYMOUS: "Compte anonyme : un compte sans nom ni photo de profil ne peut pas être utilisé sur Viewzo.",
};

const ACCOUNT_STATUS_TEXT: Partial<Record<AccountStatus, string>> = {
  ELIGIBLE: "éligible",
  NEEDS_FIX: "à corriger",
  NOT_ELIGIBLE: "non éligible",
  SUSPENDED: "suspendu",
};

const newCode = () => `VZ-${randomInt(0, 1_000_000).toString().padStart(6, "0")}`;

function whatsappNumber(env: Env, country: string) {
  const number = parseVerificationNumbers(env.WHATSAPP_VERIFICATION_NUMBERS).get(country);
  if (!number) fail(503, "WhatsApp Statut n'est pas encore disponible dans ton pays");
  return number;
}

function instructions(env: Env, account: SocialAccount, country: string) {
  if (account.network !== "WHATSAPP_STATUS") return { kind: "BIO_CODE" as const, code: account.verificationCode };
  return whatsappInstructions(whatsappNumber(env, country), account.verificationCode);
}

function toView(env: Env, account: SocialAccount, country: string) {
  return {
    id: account.id,
    network: account.network,
    handle: account.handle,
    status: account.status,
    statusReason: account.statusReason,
    retryAfter: account.retryAfter,
    reviewDueAt:
      account.status === "PENDING" ? new Date(account.submittedAt.getTime() + REVIEW_DELAY_MS) : null,
    followers: account.followers,
    avgStatusViews: account.avgStatusViews,
    declaredFollowers: account.declaredFollowers,
    autoRejection: account.autoRejection,
    // Only needed while the creator still has to prove the account is theirs.
    verification:
      account.status === "PENDING" || account.status === "NEEDS_FIX" ? instructions(env, account, country) : null,
    createdAt: account.createdAt,
  };
}

function toStaffView(account: StaffAccount) {
  const name = parseHandle(account.network, account.handle)?.name;
  return {
    id: account.id,
    network: account.network,
    handle: account.handle,
    profileUrl: name ? profileUrl(account.network, name) : null,
    verificationCode: account.verificationCode,
    status: account.status,
    statusReason: account.statusReason,
    followers: account.followers,
    avgStatusViews: account.avgStatusViews,
    declaredFollowers: account.declaredFollowers,
    followersSource: account.followersSource,
    notAnonymousConfirmed: !!account.notAnonymousConfirmedAt,
    autoRejection: account.autoRejection,
    autoCheckedAt: account.autoCheckedAt,
    submittedAt: account.submittedAt,
    user: { id: account.user.id, firstName: account.user.firstName, phone: account.user.phone, email: account.user.email, country: account.user.country },
    // The creator's accounts on other networks, so the team sees the whole picture.
    otherAccounts: account.user.accounts
      .filter((a) => a.id !== account.id)
      .map((a) => ({ network: a.network, handle: a.handle, status: a.status })),
  };
}

const mustWait = (a: SocialAccount) => a.status === "NOT_ELIGIBLE" && !!a.retryAfter && a.retryAfter > new Date();

export function accountReviewStatement(
  env: Env,
  r: { accountId: string; userId: string; network: string; reviewerId: string | null; status: string; reason: string | null },
  now: string,
) {
  return env.DB.prepare(
    `INSERT INTO "AccountReview" ("id","accountId","userId","network","reviewerId","status","reason","createdAt")
     VALUES (?,?,?,?,?,?,?,?)`,
  ).bind(randomUUID(), r.accountId, r.userId, r.network, r.reviewerId, r.status, r.reason, now);
}

/**
 * Asks the platform about the account where it can: refuses it when it does
 * not exist or is anonymous, and fills in the follower count it finds.
 * Everything else stays with the team.
 */
async function precheck(env: Env, account: SocialAccount): Promise<SocialAccount> {
  const db = prismaFor(env);
  const checker = profileCheckers(new ConfigService(env)).find((c) => c.network === account.network && c.enabled);
  if (!checker) return account;
  let verdict: ReturnType<typeof judge>;
  try {
    verdict = judge(await checker.check(parseHandle(account.network, account.handle)!.name));
  } catch (e) {
    console.warn(`Profile check ${account.network}: ${String(e)}`);
    return account;
  }
  const followers = verdict.followers;
  const now = dbDate(new Date());
  if (!verdict.rejection) {
    return db.socialAccount.update({
      where: { id: account.id },
      data: {
        autoCheckedAt: new Date(),
        ...(followers !== undefined ? { followers, followersSource: "SYSTEM" } : {}),
      },
    });
  }
  const reason = AUTO_REJECTION_TEXT[verdict.rejection];
  await env.DB.batch([
    // No waiting time: the creator can remove it and add the right one.
    env.DB.prepare(
      `UPDATE "SocialAccount" SET "status" = 'NOT_ELIGIBLE', "statusReason" = ?, "retryAfter" = NULL,
         "autoRejection" = ?, "autoCheckedAt" = ?, "updatedAt" = ?
         ${followers !== undefined ? `, "followers" = ${Number(followers)}, "followersSource" = 'SYSTEM'` : ""}
       WHERE "id" = ?`,
    ).bind(reason, verdict.rejection, now, now, account.id),
    accountReviewStatement(
      env,
      {
        accountId: account.id,
        userId: account.userId,
        network: account.network,
        reviewerId: null,
        status: "NOT_ELIGIBLE",
        reason,
      },
      now,
    ),
    auditStatement(env, {
      actor: null,
      action: "ACCOUNT_AUTO_REJECTED",
      entity: "SocialAccount",
      entityId: account.id,
      before: { status: account.status },
      after: { status: "NOT_ELIGIBLE", rejection: verdict.rejection },
      reason,
    }),
  ]);
  await notify(env, account.userId, {
    type: "ACCOUNT_REVIEWED",
    title: `Compte ${account.handle} : non éligible`,
    body: reason,
    link: "/comptes",
  });
  return db.socialAccount.findUniqueOrThrow({ where: { id: account.id } });
}

async function getOwned(db: Db, userId: string, id: string) {
  const account = await db.socialAccount.findUnique({ where: { id } });
  if (!account || account.userId !== userId) fail(404, "Not Found");
  return account;
}

// ---- Creator routes (mounted on /me) ----------------------------------------

export const creator = new Hono<{ Bindings: Env; Variables: AuthVars }>();
const guards = [requireAuth, requirePhone] as const;

creator.get("/accounts", ...guards, async (c) => {
  const db = prismaFor(c.env);
  const [user, accounts] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: c.var.userId } }),
    db.socialAccount.findMany({ where: { userId: c.var.userId }, orderBy: { createdAt: "asc" } }),
  ]);
  return c.json(accounts.map((a) => toView(c.env, a, user.country)));
});

creator.post("/accounts", ...guards, async (c) => {
  const dto = await body<{ network: SocialNetwork; handle: string; followers?: number; notAnonymous: boolean }>(c, {
    network: { rules: [isEnum(NETWORKS)] },
    // Account name (@name) or profile link; for WhatsApp Statut the phone number used.
    handle: { rules: [isString, minLength(2), maxLength(200)] },
    // Followers the creator says they have; viewers per status for WhatsApp Statut.
    followers: { optional: true, rules: [isInt, min(0), max(2_000_000_000)] },
    // Anonymous accounts are not allowed: the creator confirms it is theirs.
    notAnonymous: { rules: [equals(true, "Confirme que le compte est à toi et n’est pas anonyme")] },
  });
  const env = c.env;
  const db = prismaFor(env);
  const userId = c.var.userId;
  const { network } = dto;
  const user = await db.user.findUniqueOrThrow({ where: { id: userId }, include: { profiles: true } });
  if (!user.profiles.some((p) => p.type === "CREATOR")) fail(403, "Active d'abord le profil Créateur");
  const parsed = parseHandle(network, dto.handle);
  if (!parsed) {
    fail(
      400,
      network === "WHATSAPP_STATUS"
        ? "Numéro WhatsApp invalide"
        : "Nom de compte invalide : écris le nom (@nom) ou colle le lien du profil",
    );
  }
  // Fail before creating anything the creator could not complete.
  if (network === "WHATSAPP_STATUS") whatsappNumber(env, user.country);

  let account: SocialAccount | undefined;
  for (let attempt = 0; !account; attempt++) {
    try {
      account = await db.socialAccount.create({
        data: {
          userId,
          network,
          handle: parsed.name,
          handleKey: parsed.key,
          verificationCode: newCode(),
          declaredFollowers: dto.followers ?? null,
          notAnonymousConfirmedAt: new Date(),
        },
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      // Which unique rule failed, read back from the table (D1 errors do
      // not always name the columns).
      const taken = await db.socialAccount.findUnique({
        where: { network_handleKey: { network, handleKey: parsed.key } },
        select: { id: true },
      });
      if (taken) fail(409, "Ce compte est déjà inscrit sur Viewzo. Si c’est le tien, contacte le support.");
      const mine = await db.socialAccount.findUnique({
        where: { userId_network: { userId, network } },
        select: { id: true },
      });
      if (mine || attempt >= 5) fail(409, "Tu as déjà un compte sur ce réseau dans Mes comptes");
      // Otherwise the verification code was taken: draw another one.
    }
  }
  return c.json(toView(env, await precheck(env, account), user.country), 201);
});

creator.delete("/accounts/:id", ...guards, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const db = prismaFor(c.env);
  const account = await getOwned(db, c.var.userId, id);
  // Removing and re-adding must not erase a suspension or the 30-day wait.
  if (account.status === "SUSPENDED" || mustWait(account)) fail(403, "Ce compte ne peut pas être retiré");
  await db.socialAccount.delete({ where: { id } });
  return c.body(null, 204);
});

// Sends an account back to verification once the creator fixed the issue.
creator.post("/accounts/:id/resubmit", ...guards, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const db = prismaFor(c.env);
  const account = await getOwned(db, c.var.userId, id);
  if (account.status === "SUSPENDED") fail(403, "Compte suspendu : contacte le support");
  if (account.status !== "NEEDS_FIX" && account.status !== "NOT_ELIGIBLE") {
    fail(400, "Ce compte est déjà en vérification");
  }
  if (mustWait(account)) {
    fail(400, "Nouvel essai possible à partir du " + account.retryAfter!.toLocaleDateString("fr-FR"));
  }
  const [resubmitted, user] = await Promise.all([
    db.socialAccount.update({
      where: { id },
      data: { status: "PENDING", statusReason: null, retryAfter: null, autoRejection: null, submittedAt: new Date() },
    }),
    db.user.findUniqueOrThrow({ where: { id: c.var.userId } }),
  ]);
  // The creator may have fixed the profile: ask the platform again.
  return c.json(toView(c.env, await precheck(c.env, resubmitted), user.country));
});

export const SKILL_LISTS = ["taskTypes", "specialties", "exampleLinks", "languages", "countries", "cities", "themes"] as const;

/** The skills with their lists as lists (JSON text in D1). */
async function getSkills(db: Db, userId: string) {
  const row = await db.creatorSkills.findUnique({ where: { userId }, omit: { userId: true } });
  if (!row) return null;
  const out: Record<string, unknown> = { ...row };
  for (const key of SKILL_LISTS) out[key] = jsonList(row[key]);
  return out;
}

creator.get("/skills", ...guards, async (c) => {
  const skills = await getSkills(prismaFor(c.env), c.var.userId);
  // Nest sends an empty body for null.
  return skills ? c.json(skills) : c.body(null, 200);
});

interface SkillsDto {
  taskTypes: string[];
  specialties?: string[];
  showsFace: boolean;
  phoneModel?: string;
  microphone?: string;
  lighting?: string;
  editingSoftware?: string;
  exampleLinks?: string[];
  languages: string[];
  countries: string[];
  cities?: string[];
  themes?: string[];
  tasksPerWeek: number;
}

const optionalText = { optional: true, rules: [isString, maxLength(100)] };

creator.put("/skills", ...guards, async (c) => {
  const dto = await body<SkillsDto>(c, {
    taskTypes: { rules: [isArray, arrayMinSize(1), each(isEnum(TASK_TYPES))] },
    // Required for creators who make original videos (checked below).
    specialties: { optional: true, rules: [isArray, each(isEnum(SPECIALTIES))] },
    showsFace: { rules: [isBoolean] },
    phoneModel: optionalText,
    microphone: optionalText,
    lighting: optionalText,
    editingSoftware: optionalText,
    // 3 to 5 own videos for creators who make originals (checked below).
    exampleLinks: { optional: true, rules: [isArray, arrayMaxSize(5, "Ajoute 3 à 5 liens de vidéos"), each(isUrl)] },
    languages: { rules: [isArray, arrayMinSize(1), arrayMaxSize(10), each(isString), each(maxLength(40))] },
    countries: {
      rules: [isArray, arrayMinSize(1), arrayMaxSize(30), withMessage(each(matches(/^[A-Z]{2}$/)), "Code pays invalide")],
    },
    cities: { optional: true, rules: [isArray, arrayMaxSize(30), each(isString), each(maxLength(80))] },
    themes: { optional: true, rules: [isArray, arrayMaxSize(20), each(isString), each(maxLength(40))] },
    tasksPerWeek: { rules: [isInt, min(1), max(100)] },
  });
  const db = prismaFor(c.env);
  const userId = c.var.userId;
  const profile = await db.userProfile.findUnique({ where: { userId_type: { userId, type: "CREATOR" } } });
  if (!profile) fail(403, "Active d'abord le profil Créateur");
  await assertCountriesAllowed(db, dto.countries);
  // Holding brand accounts only while the module is open: otherwise the
  // choice is left out (older apps do not know it either).
  if (dto.taskTypes.includes("BRAND_ACCOUNT") && !(await isModuleEnabled(db, "COMPTES_MARQUE"))) {
    dto.taskTypes = dto.taskTypes.filter((t) => t !== "BRAND_ACCOUNT");
    if (!dto.taskTypes.length) fail(400, "Choisis au moins une chose que tu veux faire");
  }

  const lists = {
    taskTypes: [...new Set(dto.taskTypes)],
    specialties: [...new Set(dto.specialties ?? [])],
    exampleLinks: dto.exampleLinks ?? [],
    languages: dto.languages,
    countries: dto.countries,
    cities: dto.cities ?? [],
    themes: dto.themes ?? [],
  };
  if (lists.taskTypes.includes("CREATE_ORIGINAL_VIDEO")) {
    if (lists.specialties.length === 0) fail(400, "Choisis au moins une spécialité");
    if (lists.exampleLinks.length < 3) fail(400, "Ajoute 3 à 5 liens de vidéos");
  }
  const data = {
    showsFace: dto.showsFace,
    phoneModel: dto.phoneModel ?? null,
    microphone: dto.microphone ?? null,
    lighting: dto.lighting ?? null,
    editingSoftware: dto.editingSoftware ?? null,
    tasksPerWeek: dto.tasksPerWeek,
    ...Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, JSON.stringify(v)])),
  } as Omit<Prisma.CreatorSkillsUncheckedCreateInput, "userId">;
  await db.creatorSkills.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return c.json(await getSkills(db, userId));
});

// ---- Back-office (mounted on /staff/accounts) -------------------------------

export const staffAccounts = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffAccounts.use("*", requireAuth);

// Accounts waiting for a decision, oldest first. With auto=1, only the
// accounts the system refused, to catch its mistakes.
staffAccounts.get("/", requireStaff(), async (c) => {
  const raw = c.req.query("status");
  if (raw !== undefined && !ACCOUNT_STATUSES.includes(raw as AccountStatus)) {
    fail(400, "Validation failed (enum string is expected)");
  }
  const status = (raw as AccountStatus | undefined) ?? "PENDING";
  const auto = c.req.query("auto") === "1";
  const scope = countryScope(c.var.staff);
  const accounts = await prismaFor(c.env).socialAccount.findMany({
    where: { ...(auto ? { autoRejection: { not: null } } : { status }), ...(scope ? { user: { country: { in: scope } } } : {}) },
    orderBy: { submittedAt: "asc" },
    include: STAFF_INCLUDE,
    take: 100,
  });
  await fillContacts(c.env, accounts.map((a) => a.user));
  return c.json(accounts.map(toStaffView));
});

// Links a WhatsApp conversation to the creator by its code.
staffAccounts.get("/by-code/:code", requireStaff(), async (c) => {
  const account = await prismaFor(c.env).socialAccount.findUnique({
    where: { verificationCode: c.req.param("code").trim().toUpperCase() },
    include: STAFF_INCLUDE,
  });
  if (!account) fail(404, "Code inconnu");
  assertCountry(c.var.staff, account.user.country);
  await fillContacts(c.env, [account.user]);
  return c.json(toStaffView(account));
});

interface ReviewDto {
  status: AccountStatus;
  reason?: string;
  followers?: number;
  avgStatusViews?: number;
}

staffAccounts.post("/:id/review", requireStaff(MODERATION), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const raw = await c.req.raw.clone().json().catch(() => ({}) as Record<string, unknown>);
  const dto = await body<ReviewDto>(c, {
    status: { rules: [isEnum(REVIEW_DECISIONS)] },
    // Shown to the creator: required unless the account is made eligible.
    reason: { optional: (raw as ReviewDto).status === "ELIGIBLE", rules: (raw as ReviewDto).status === "ELIGIBLE" ? [] : [isString, maxLength(500)] },
    followers: { optional: true, rules: [isInt, min(0)] },
    avgStatusViews: { optional: true, rules: [isInt, min(0)] },
  });
  return c.json(await review(c.env, c.var.staff, id, dto));
});

async function review(env: Env, actor: StaffActor, id: string, dto: ReviewDto) {
  const db = prismaFor(env);
  const account = await db.socialAccount.findUnique({ where: { id }, include: { user: { select: { country: true } } } });
  if (!account) fail(404, "Not Found");
  assertCountry(actor, account.user.country);
  assertNotSelf(actor, account.userId);

  const followers = dto.followers ?? account.followers;
  const avgStatusViews = dto.avgStatusViews ?? account.avgStatusViews;
  if (dto.status === "ELIGIBLE") {
    if (account.network === "WHATSAPP_STATUS") {
      if ((avgStatusViews ?? 0) < MIN_AVG_STATUS_VIEWS) {
        fail(400, `Éligible seulement à partir de ${MIN_AVG_STATUS_VIEWS} vues moyennes par statut`);
      }
    } else if ((followers ?? 0) < MIN_FOLLOWERS) {
      fail(400, `Éligible seulement à partir de ${MIN_FOLLOWERS} abonnés`);
    }
  }
  // Who the saved count comes from: a figure the creator declared and the
  // team kept counts as theirs, any other figure as the team's.
  const given =
    account.network === "WHATSAPP_STATUS"
      ? { value: dto.avgStatusViews, saved: account.avgStatusViews }
      : { value: dto.followers, saved: account.followers };
  const followersSource =
    given.value === undefined || given.value === given.saved
      ? account.followersSource
      : given.value === account.declaredFollowers
        ? "CREATOR"
        : "ADMIN";
  const reason = typeof dto.reason === "string" ? dto.reason.trim() || null : null;
  const nowDate = new Date();
  const now = dbDate(nowDate);
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE "SocialAccount" SET "status" = ?, "statusReason" = ?, "retryAfter" = ?, "followers" = ?,
         "avgStatusViews" = ?, "followersSource" = ?, "autoRejection" = NULL, "updatedAt" = ?
       WHERE "id" = ?`,
    ).bind(
      dto.status,
      reason,
      dto.status === "NOT_ELIGIBLE" ? dbDate(new Date(nowDate.getTime() + RETRY_DELAY_MS)) : null,
      followers,
      avgStatusViews,
      followersSource,
      now,
      id,
    ),
    accountReviewStatement(
      env,
      { accountId: id, userId: account.userId, network: account.network, reviewerId: actor.userId, status: dto.status, reason },
      now,
    ),
    auditStatement(env, {
      actor,
      action: "ACCOUNT_REVIEW",
      entity: "SocialAccount",
      entityId: id,
      before: { status: account.status, followers: account.followers, avgStatusViews: account.avgStatusViews },
      after: { status: dto.status, followers, avgStatusViews },
      reason,
    }),
  ]);
  const label = ACCOUNT_STATUS_TEXT[dto.status];
  if (label) {
    await notify(env, account.userId, {
      type: "ACCOUNT_REVIEWED",
      title: `Compte ${account.handle} : ${label}`,
      body: reason ?? "Résultat de la vérification de ton compte.",
      link: "/comptes",
    });
  }
  const updated = await db.socialAccount.findUniqueOrThrow({ where: { id }, include: STAFF_INCLUDE });
  await fillContacts(env, [updated.user]);
  return toStaffView(updated);
}
