import { Hono } from "hono";
import { Buffer } from "node:buffer";
import { createHmac } from "node:crypto";
import { auditStatement } from "./audit";
import { requireAuth, requirePhone, type AuthVars } from "./auth";
import { dbDate } from "./db";
import { DiditIdentityProvider } from "./didit-identity.provider";
import type { Env } from "./env";
import { fail } from "./errors";
import { sniffFile } from "./file-types";
import type { IdentityCheck, IdentityCheckStatus, Prisma, ProfileType } from "./generated/comptes/client";
import type { IdentityDecision, IdentityImage, IdentityImages, IdentityProvider } from "./identity-provider";
import { ConfigService } from "./nest-shim";
import { notify } from "./notifications";
import { accountD1, accountDb, accountDbOf, allAccountD1s, byAccountBase, shardsOn, type AccountDb } from "./shards";
import { assertCountry, assertNotSelf, countryScope, MODERATION, requireStaff, type StaffActor, type StaffVars } from "./staff";
import { cleanFirstName } from "./users";
import { body, isEnum, isString, maxLength, uuidParam } from "./validate";

// Identity verification that opens level 2 (all tasks, withdrawals), as
// backend/src/identity.

const DAY = 24 * 3600 * 1000;
// Tries per person and per day, whatever their outcome.
const MAX_TRIES_PER_DAY = 5;
// Declined checks allowed per 30 days before the person has to wait.
const MAX_DECLINED = 3;
const DECLINED_WINDOW_MS = 30 * DAY;
const MAX_IDENTITY_IMAGE_BYTES = 10 * 1024 * 1024;
// Profiles whose level 2 depends on the identity (specification, "Niveaux").
export const IDENTITY_PROFILES: ProfileType[] = ["CREATOR", "ADVERTISER"];
const IDENTITY_PROFILES_SQL = IDENTITY_PROFILES.map((p) => `'${p}'`).join(",");
const CHECK_STATUSES: IdentityCheckStatus[] = ["STARTED", "IN_REVIEW", "APPROVED", "DECLINED", "ABANDONED"];

const GENERIC_DECLINE = "Pièce ou selfie non reconnus. Reprends la vérification avec une pièce valide, bien éclairée.";
const DUPLICATE_DOCUMENT = "Cette pièce est déjà utilisée par un autre compte";

/**
 * Developer machines and the beta only: no document is read, every check
 * goes to the team with sample data so the back-office can be tried.
 */
class LocalIdentityProvider implements IdentityProvider {
  readonly name = "local";
  constructor(private readonly env: Env) {}
  get enabled() {
    return this.env.ENVIRONMENT !== "production";
  }
  verify(): Promise<IdentityDecision> {
    return Promise.resolve({
      providerStatus: "In Review",
      outcome: "IN_REVIEW",
      fullName: "Démo Viewzo",
      dateOfBirth: "1995-01-01",
      documentType: "Identity Card",
      documentCountry: "TGO",
      livenessScore: 90,
      faceMatchScore: 90,
      warnings: ["Mode démo : aucune pièce lue"],
    });
  }
}

// didit in production; local (team review with sample data) elsewhere.
export function identityProvider(env: Env): IdentityProvider {
  return env.IDENTITY_PROVIDER === "didit"
    ? new DiditIdentityProvider(new ConfigService(env))
    : new LocalIdentityProvider(env);
}

const toView = (c: IdentityCheck) => ({
  id: c.id,
  status: c.status,
  fullName: c.fullName,
  documentType: c.documentType,
  reason: c.reason,
  createdAt: c.createdAt,
  reviewedAt: c.reviewedAt,
});

const latest = (db: AccountDb, userId: string) =>
  db.identityCheck.findFirst({ where: { userId }, orderBy: { createdAt: "desc" } });

async function retryAfter(db: AccountDb, userId: string) {
  const declined = await db.identityCheck.findMany({
    where: { userId, status: "DECLINED", updatedAt: { gte: new Date(Date.now() - DECLINED_WINDOW_MS) } },
    orderBy: { updatedAt: "asc" },
    select: { updatedAt: true },
  });
  if (declined.length < MAX_DECLINED) return null;
  return new Date(declined[declined.length - MAX_DECLINED].updatedAt.getTime() + DECLINED_WINDOW_MS);
}

function facts(env: Env, d: IdentityDecision) {
  const number = d.documentNumber?.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  return {
    providerStatus: d.providerStatus,
    fullName: d.fullName ?? null,
    dateOfBirth: d.dateOfBirth ?? null,
    documentType: d.documentType ?? null,
    documentCountry: d.documentCountry ?? null,
    documentNumberLast4: number ? number.slice(-4) : null,
    documentNumberHash: number
      ? createHmac("sha256", env.OTP_SECRET).update(`identity-document:${number}`).digest("hex")
      : null,
    livenessScore: d.livenessScore ?? null,
    faceMatchScore: d.faceMatchScore ?? null,
  };
}

async function notifyDecision(env: Env, check: IdentityCheck) {
  const texts: Partial<Record<IdentityCheckStatus, [string, string]>> = {
    APPROVED: ["Identité vérifiée", "Tu passes au niveau 2 : toutes les tâches et les retraits sont ouverts."],
    DECLINED: ["Vérification d’identité refusée", check.reason ?? GENERIC_DECLINE],
    // Only when the team asks for it: a check left by the person says nothing.
    ABANDONED: ["Refais ton selfie", `${check.reason} Reprends la vérification quand tu veux, cela ne compte pas comme un refus.`],
    IN_REVIEW: ["Vérification d’identité en examen", "L’équipe Viewzo vérifie ton dossier, en général sous 48 h."],
  };
  const text = texts[check.status];
  if (!text) return;
  await notify(env, check.userId, { type: "IDENTITY_REVIEWED", title: text[0], body: text[1], link: "/identite" });
}

const ADULT_AGE = 18;
const MINOR = "Viewzo est réservé aux personnes de 18 ans ou plus";

/** Under 18 by the birth date on the ID ("2009-04-30"); unknown is not a no. */
export function isMinor(dateOfBirth: string | null, now = new Date()) {
  const born = dateOfBirth && /^\d{4}-\d{2}-\d{2}/.test(dateOfBirth) ? dateOfBirth.slice(0, 10) : null;
  if (!born) return false;
  const [year, rest] = [Number(born.slice(0, 4)), born.slice(4)];
  // As text, so the 29 February needs no special case.
  return `${year + ADULT_AGE}${rest}` > now.toISOString().slice(0, 10);
}

/**
 * Records a decision on a check: the claim (first of `forAccount`, a
 * compare-and-set) and what follows it in the base of the account, the
 * journal row in the common base. While SHARDS is off it is one batch, the
 * journal row right after the claim, as before. With SHARDS on, the journal
 * row and `mirror` (the same changes on the card and the profiles kept in the
 * common base, src/accounts.ts) are written only if the claim went through.
 */
async function decide(
  env: Env,
  userId: string,
  forAccount: (d1: D1Database) => D1PreparedStatement[],
  audit: (onlyIfChanged: boolean) => D1PreparedStatement,
  mirror: D1PreparedStatement[],
) {
  if (!shardsOn(env)) {
    const [claim, ...rest] = forAccount(env.DB);
    const [claimed] = await env.DB.batch([claim, audit(true), ...rest]);
    return claimed.meta.changes === 1;
  }
  const d1 = accountD1(env, userId);
  const [claimed] = await d1.batch(forAccount(d1));
  if (claimed.meta.changes !== 1) return false;
  await env.DB.batch([audit(false), ...mirror]);
  return true;
}

/** The same level and first name, on the profiles and the card of the common base. */
function approvedMirror(env: Env, userId: string, firstName: string | null, now: string) {
  return [
    env.DB.prepare(
      `UPDATE "UserProfile" SET "level" = 2 WHERE "userId" = ? AND "type" IN (${IDENTITY_PROFILES_SQL}) AND "level" < 2`,
    ).bind(userId),
    ...(firstName
      ? [
          env.DB.prepare(`UPDATE "User" SET "firstName" = ?, "updatedAt" = ? WHERE "id" = ? AND "firstName" IS NULL`).bind(
            firstName,
            now,
            userId,
          ),
        ]
      : []),
  ];
}

/** Checks with this document number held by other accounts, in every base. */
async function sameDocumentElsewhere(env: Env, hash: string, userId: string) {
  for (const d1 of allAccountD1s(env)) {
    const found = await accountDbOf(d1).identityCheck.findFirst({
      where: { documentNumberHash: hash, userId: { not: userId }, status: { in: ["APPROVED", "IN_REVIEW"] } },
      select: { id: true },
    });
    if (found) return true;
  }
  return false;
}

/** Applies the provider's answer to a check just sent. */
async function apply(env: Env, check: IdentityCheck, decision: IdentityDecision): Promise<IdentityCheck> {
  const db = accountDb(env, check.userId);
  const data = facts(env, decision);
  let status: IdentityCheckStatus;
  let reason: string | null;
  switch (decision.outcome) {
    case "DECLINED":
      status = "DECLINED";
      reason = decision.warnings.join(" · ") || GENERIC_DECLINE;
      break;
    case "IN_REVIEW":
      status = "IN_REVIEW";
      reason = decision.warnings.join(" · ") || null;
      break;
    case "APPROVED": {
      const duplicate = data.documentNumberHash && (await sameDocumentElsewhere(env, data.documentNumberHash, check.userId));
      if (duplicate) {
        status = "IN_REVIEW";
        reason = DUPLICATE_DOCUMENT;
      } else if (!data.fullName) {
        status = "IN_REVIEW";
        reason = "Nom non lu sur la pièce";
      } else {
        status = "APPROVED";
        reason = null;
      }
      break;
    }
  }
  // Whatever the provider says of the document itself.
  if (isMinor(data.dateOfBirth)) {
    status = "DECLINED";
    reason = MINOR;
  }
  const now = dbDate(new Date());
  const firstName = status === "APPROVED" ? cleanFirstName(decision.firstName) : null;
  const forAccount = (d1: D1Database) => [
    d1.prepare(
      `UPDATE "IdentityCheck" SET "providerStatus" = ?, "fullName" = ?, "dateOfBirth" = ?, "documentType" = ?,
         "documentCountry" = ?, "documentNumberLast4" = ?, "documentNumberHash" = ?, "livenessScore" = ?,
         "faceMatchScore" = ?, "status" = ?, "reason" = ?, "checkedAt" = ?, "updatedAt" = ?
         ${status === "APPROVED" ? `, "reviewedAt" = '${now}'` : ""}
       WHERE "id" = ? AND "status" = 'STARTED' AND "reviewerId" IS NULL`,
    ).bind(
      data.providerStatus,
      data.fullName,
      data.dateOfBirth,
      data.documentType,
      data.documentCountry,
      data.documentNumberLast4,
      data.documentNumberHash,
      data.livenessScore,
      data.faceMatchScore,
      status,
      reason,
      now,
      now,
      check.id,
    ),
    // Both run only if the claim went through.
    ...(status === "APPROVED"
      ? [
          d1.prepare(
            `UPDATE "UserProfile" SET "level" = 2
             WHERE "userId" = ? AND "type" IN (${IDENTITY_PROFILES_SQL}) AND "level" < 2
               AND EXISTS (SELECT 1 FROM "IdentityCheck" WHERE "id" = ? AND "status" = 'APPROVED' AND "checkedAt" = ?)`,
          ).bind(check.userId, check.id, now),
        ]
      : []),
    // Greets the person by the first name on the ID, unless they gave one.
    ...(firstName
      ? [
          d1.prepare(
            `UPDATE "User" SET "firstName" = ?, "updatedAt" = ? WHERE "id" = ? AND "firstName" IS NULL
               AND EXISTS (SELECT 1 FROM "IdentityCheck" WHERE "id" = ? AND "status" = 'APPROVED' AND "checkedAt" = ?)`,
          ).bind(firstName, now, check.userId, check.id, now),
        ]
      : []),
  ];
  const audit = (onlyIfChanged: boolean) =>
    auditStatement(
      env,
      {
        actor: null,
        action: `identity.${status.toLowerCase()}`,
        entity: "IdentityCheck",
        entityId: check.id,
        before: { status: check.status },
        after: { status, providerStatus: decision.providerStatus },
        reason,
      },
      { onlyIfChanged },
    );
  const mirror = status === "APPROVED" ? approvedMirror(env, check.userId, firstName, now) : [];
  const claimed = await decide(env, check.userId, forAccount, audit, mirror);
  const updated = await db.identityCheck.findUniqueOrThrow({ where: { id: check.id } });
  if (claimed && updated.status !== check.status) await notifyDecision(env, updated);
  return updated;
}

/** A photo whose type is read from its bytes, never from the client. */
async function photo(file: unknown, what: string): Promise<IdentityImage> {
  if (!(file instanceof File) || file.size === 0) fail(400, `Ajoute ${what}`);
  if (file.size > MAX_IDENTITY_IMAGE_BYTES) fail(413, "File too large");
  const buffer = Buffer.from(await file.arrayBuffer());
  const type = sniffFile(buffer);
  if (type?.kind !== "IMAGE") fail(400, `Photo non reconnue pour ${what} : envoie une image JPEG ou PNG`);
  return { buffer, mimeType: type.mime };
}

// ---- Routes -----------------------------------------------------------------

export const identity = new Hono<{ Bindings: Env; Variables: AuthVars }>();
identity.use("*", requireAuth);

/** What the identity screen shows. */
identity.get("/", async (c) => {
  const userId = c.var.userId;
  const db = accountDb(c.env, userId);
  const [user, last] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: userId }, include: { profiles: true } }),
    latest(db, userId),
  ]);
  return c.json({
    // Verification is closed until the provider is set up.
    available: identityProvider(c.env).enabled,
    verified: last?.status === "APPROVED",
    needsProfile: !user.profiles.some((p) => IDENTITY_PROFILES.includes(p.type)),
    check: last ? toView(last) : null,
    retryAfter: await retryAfter(db, userId),
  });
});

// The document's front (and back) and a selfie, as JPEG, PNG or WebP. The
// photos stay in memory: they go to the provider and are never stored.
identity.post("/", requirePhone, async (c) => {
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const files = Object.values(form).filter((v) => v instanceof File);
  if (files.length > 3) fail(413, "Too many files");
  const front = await photo(form.front, "le recto de ta pièce");
  const selfie = await photo(form.selfie, "ton selfie");
  const back = form.back instanceof File && form.back.size ? await photo(form.back, "le verso de ta pièce") : undefined;
  const images: IdentityImages = { front, back, selfie };

  const env = c.env;
  const provider = identityProvider(env);
  if (!provider.enabled) fail(503, "La vérification d’identité ouvre bientôt", { code: "IDENTITY_CLOSED" });
  const userId = c.var.userId;
  const db = accountDb(env, userId);
  const user = await db.user.findUniqueOrThrow({ where: { id: userId }, include: { profiles: true } });
  if (!user.profiles.some((p) => IDENTITY_PROFILES.includes(p.type))) {
    fail(400, "Active d’abord ton profil créateur ou annonceur");
  }
  const last = await latest(db, userId);
  if (last?.status === "APPROVED") fail(409, "Ton identité est déjà vérifiée");
  if (last?.status === "IN_REVIEW") fail(409, "Ta vérification est en cours d’examen par l’équipe");
  const wait = await retryAfter(db, userId);
  if (wait) {
    fail(403, `Trop d’essais refusés : réessaie à partir du ${wait.toLocaleDateString("fr-FR")}`, {
      code: "IDENTITY_RETRY_LATER",
    });
  }
  // Each try costs provider calls: a few per day, whatever their outcome.
  const today = await db.identityCheck.count({ where: { userId, createdAt: { gte: new Date(Date.now() - DAY) } } });
  if (today >= MAX_TRIES_PER_DAY) {
    fail(403, "Trop d’essais aujourd’hui : réessaie demain", { code: "IDENTITY_RETRY_LATER" });
  }
  const check = await db.identityCheck.create({ data: { userId, provider: provider.name } });
  let decision: IdentityDecision;
  try {
    decision = await provider.verify(check.id, images);
  } catch (e) {
    await db.identityCheck.update({ where: { id: check.id }, data: { status: "ABANDONED" } });
    throw e;
  }
  // Where the provider keeps the photos, to erase them with the account.
  if (decision.providerRefs?.length) {
    await db.identityCheck.update({ where: { id: check.id }, data: { sessionId: decision.providerRefs.join(" ") } });
  }
  return c.json(toView(await apply(env, check, decision)));
});

/** Back-office (mounted on /staff/identity). */
export const staffIdentity = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffIdentity.use("*", requireAuth);

staffIdentity.get("/", requireStaff(), async (c) => {
  const raw = c.req.query("status");
  if (raw !== undefined && !CHECK_STATUSES.includes(raw as IdentityCheckStatus)) {
    fail(400, "Validation failed (enum string is expected)");
  }
  const status = (raw as IdentityCheckStatus | undefined) ?? "IN_REVIEW";
  const scope = countryScope(c.var.staff);
  const order = status === "IN_REVIEW" ? 1 : -1;
  // Checks are in the base of each account (src/shards.ts): the first 100 of
  // each base, then the first 100 of all.
  const checks = (
    await Promise.all(
      allAccountD1s(c.env).map((d1) =>
        accountDbOf(d1).identityCheck.findMany({
          where: { status, ...(scope ? { user: { country: { in: scope } } } : {}) },
          orderBy: { updatedAt: status === "IN_REVIEW" ? "asc" : "desc" },
          take: 100,
          include: {
            user: {
              select: { firstName: true, phone: true, email: true, country: true, profiles: { select: { type: true, level: true } } },
            },
          },
        }),
      ),
    )
  )
    .flat()
    .sort((a, b) => order * (a.updatedAt.getTime() - b.updatedAt.getTime()))
    .slice(0, 100);
  const hashes = checks.map((ch) => ch.documentNumberHash).filter((h): h is string => Boolean(h));
  const sameDocument = hashes.length
    ? (
        await Promise.all(
          allAccountD1s(c.env).map((d1) =>
            accountDbOf(d1).identityCheck.findMany({
              where: { documentNumberHash: { in: hashes } },
              select: { userId: true, documentNumberHash: true },
            }),
          ),
        )
      ).flat()
    : [];
  return c.json(
    checks.map((ch) => ({
      ...toView(ch),
      userId: ch.userId,
      user: ch.user,
      dateOfBirth: ch.dateOfBirth,
      documentCountry: ch.documentCountry,
      documentNumberLast4: ch.documentNumberLast4,
      livenessScore: ch.livenessScore,
      faceMatchScore: ch.faceMatchScore,
      providerStatus: ch.providerStatus,
      // Other accounts that showed the same document.
      sameDocumentUsers: [
        ...new Set(
          sameDocument
            .filter((s) => s.documentNumberHash === ch.documentNumberHash && s.userId !== ch.userId)
            .map((s) => s.userId),
        ),
      ],
    })),
  );
});

staffIdentity.post("/:id/review", requireStaff(MODERATION), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ decision: Decision; reason?: string }>(c, {
    // RETRY: a new selfie, without counting as a refusal.
    decision: { rules: [isEnum(["APPROVE", "DECLINE", "RETRY"])] },
    // Shown to the person when the check is declined.
    reason: { optional: true, rules: [isString, maxLength(500)] },
  });
  return c.json(await review(c.env, c.var.staff, id, dto.decision, dto.reason));
});

type Decision = "APPROVE" | "DECLINE" | "RETRY";

/** A check by its id, in whichever base holds it, with that base. */
async function findCheck(env: Env, id: string) {
  for (const d1 of allAccountD1s(env)) {
    const db = accountDbOf(d1);
    const check = await db.identityCheck.findUnique({ where: { id }, include: { user: { select: { country: true } } } });
    if (check) return { db, check };
  }
  fail(404, "Not Found");
}

async function review(env: Env, actor: StaffActor, id: string, decision: Decision, reason?: string) {
  const { db, check } = await findCheck(env, id);
  assertCountry(actor, check.user.country);
  assertNotSelf(actor, check.userId);
  const note = reason?.trim() || null;
  if (decision !== "APPROVE" && !note) fail(400, decision === "DECLINE" ? "Indique le motif du refus" : "Dis pourquoi il faut un nouveau selfie");
  if (decision === "APPROVE" && isMinor(check.dateOfBirth)) fail(400, MINOR);
  const status = { APPROVE: "APPROVED", DECLINE: "DECLINED", RETRY: "ABANDONED" }[decision];
  const now = dbDate(new Date());
  // Claim the check so two members can't decide on it twice.
  const forAccount = (d1: D1Database) => [
    d1
      .prepare(
        `UPDATE "IdentityCheck" SET "status" = ?, "reason" = ?, "reviewerId" = ?, "reviewedAt" = ?, "updatedAt" = ?
         WHERE "id" = ? AND "status" = 'IN_REVIEW'`,
      )
      .bind(status, note, actor.userId, now, now, id),
    ...(decision === "APPROVE"
      ? [
          d1
            .prepare(
              `UPDATE "UserProfile" SET "level" = 2
               WHERE "userId" = ? AND "type" IN (${IDENTITY_PROFILES_SQL}) AND "level" < 2
                 AND EXISTS (SELECT 1 FROM "IdentityCheck" WHERE "id" = ? AND "status" = 'APPROVED' AND "reviewerId" = ? AND "reviewedAt" = ?)`,
            )
            .bind(check.userId, id, actor.userId, now),
        ]
      : []),
  ];
  const audit = (onlyIfChanged: boolean) =>
    auditStatement(
      env,
      {
        actor,
        action: `identity.${decision.toLowerCase()}`,
        entity: "IdentityCheck",
        entityId: id,
        before: { status: check.status },
        after: { status },
        reason: note,
      },
      { onlyIfChanged },
    );
  const mirror = decision === "APPROVE" ? approvedMirror(env, check.userId, null, now) : [];
  if (!(await decide(env, check.userId, forAccount, audit, mirror))) fail(409, "Cette vérification n’attend plus de décision");
  const updated = await db.identityCheck.findUniqueOrThrow({ where: { id } });
  await notifyDecision(env, updated);
  return toView(updated);
}

/** Latest approved ID name per user, for the finance team's withdrawal checks. */
export async function verifiedNames(env: Env, userIds: string[]) {
  const names = new Map<string, string>();
  if (!userIds.length) return names;
  // In the base of each account (src/shards.ts).
  for (const [d1, ids] of byAccountBase(env, [...new Set(userIds)])) {
    const checks = await accountDbOf(d1).identityCheck.findMany({
      where: { userId: { in: ids }, status: "APPROVED", fullName: { not: null } },
      orderBy: { reviewedAt: "desc" },
      select: { userId: true, fullName: true },
    });
    for (const ch of checks) if (!names.has(ch.userId)) names.set(ch.userId, ch.fullName!);
  }
  return names;
}

/** Statuses of the checks of these accounts, oldest first, from the base of each. */
export async function checkStatuses(env: Env, userIds: string[], statuses: IdentityCheckStatus[]) {
  const rows: { userId: string; status: IdentityCheckStatus; createdAt: Date }[] = [];
  for (const [d1, ids] of byAccountBase(env, [...new Set(userIds)])) {
    rows.push(
      ...(await accountDbOf(d1).identityCheck.findMany({
        where: { userId: { in: ids }, status: { in: statuses } },
        orderBy: { createdAt: "asc" },
        select: { userId: true, status: true, createdAt: true },
      })),
    );
  }
  return rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/** Checks waiting for the team, in every account base: how many, and the oldest. */
export async function inReview(env: Env, user: Prisma.UserWhereInput | undefined) {
  const found = await Promise.all(
    allAccountD1s(env).map(async (d1) => {
      const db = accountDbOf(d1);
      const where = { status: "IN_REVIEW" as const, ...(user ? { user } : {}) };
      const [count, oldest] = await Promise.all([
        db.identityCheck.count({ where }),
        db.identityCheck.findFirst({
          where,
          orderBy: { updatedAt: "asc" },
          select: { updatedAt: true, livenessScore: true, faceMatchScore: true },
        }),
      ]);
      return { count, oldest };
    }),
  );
  const oldest = found
    .map((f) => f.oldest)
    .filter((o) => !!o)
    .sort((a, b) => a!.updatedAt.getTime() - b!.updatedAt.getTime())[0];
  return { count: found.reduce((n, f) => n + f.count, 0), oldest: oldest ?? null };
}
