import { createHash, randomBytes } from "node:crypto";
import { sign } from "hono/jwt";
import type { Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";

// Same rules as backend/src/auth/sessions.service.ts.
const ACCESS_TOKEN_SECONDS = 15 * 60;
const USER_SESSION_MS = 30 * 24 * 3600 * 1000;
// Back-office sessions end after a working day.
const STAFF_SESSION_MS = 12 * 3600 * 1000;
// How long the token just replaced may still arrive from another tab.
const ROTATION_GRACE_MS = 30 * 1000;
const EXPIRED = "Session expirée, reconnecte-toi";

export interface ClientInfo {
  userAgent?: string;
  ip?: string;
}

export interface IssuedSession {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
}

const sha256 = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = (sessionId: string) => `${sessionId}.${randomBytes(32).toString("base64url")}`;

/** HS256 token, as @nestjs/jwt signs it: tokens of either API work on the other. */
export async function signJwt(env: Env, payload: Record<string, unknown>, seconds: number) {
  const now = Math.floor(Date.now() / 1000);
  return sign({ ...payload, iat: now, exp: now + seconds }, env.JWT_SECRET, "HS256");
}

function access(env: Env, user: { id: string; tokenVersion: number }, sid: string) {
  return signJwt(env, { sub: user.id, ver: user.tokenVersion, sid }, ACCESS_TOKEN_SECONDS);
}

export async function issueSession(
  db: Db,
  env: Env,
  user: { id: string; role: string; tokenVersion: number },
  client: ClientInfo,
): Promise<IssuedSession> {
  const id = randomBytes(16).toString("hex");
  const refreshToken = newToken(id);
  const expiresAt = new Date(Date.now() + (user.role === "STAFF" ? STAFF_SESSION_MS : USER_SESSION_MS));
  await db.session.create({
    data: {
      id,
      userId: user.id,
      tokenHash: sha256(refreshToken),
      expiresAt,
      userAgent: client.userAgent?.slice(0, 200),
      ip: client.ip,
    },
  });
  return { accessToken: await access(env, user, id), refreshToken, refreshExpiresAt: expiresAt };
}

/**
 * New tokens for a valid refresh token. The token is replaced on each use;
 * presenting an old one means it was copied, and ends the session.
 */
export async function refreshSession(db: Db, env: Env, refreshToken: string, client: ClientInfo) {
  const id = refreshToken.split(".")[0] ?? "";
  const session = await db.session.findUnique({ where: { id }, include: { user: true } });
  if (!session || session.revokedAt || session.expiresAt <= new Date()) fail(401, EXPIRED);
  const next = newToken(id);
  const presented = sha256(refreshToken);
  // Compare-and-set: only the current token may be swapped.
  const swapped = await db.session.updateMany({
    where: { id, tokenHash: presented, revokedAt: null },
    data: {
      tokenHash: sha256(next),
      previousTokenHash: presented,
      rotatedAt: new Date(),
      lastUsedAt: new Date(),
      ip: client.ip,
      // Sliding for users, fixed for the back-office.
      ...(session.user.role === "STAFF" ? {} : { expiresAt: new Date(Date.now() + USER_SESSION_MS) }),
    },
  });
  if (swapped.count === 0) {
    const now = await db.session.findUniqueOrThrow({ where: { id } });
    const raced =
      !now.revokedAt &&
      now.previousTokenHash === presented &&
      !!now.rotatedAt &&
      Date.now() - now.rotatedAt.getTime() < ROTATION_GRACE_MS;
    // Another tab just renewed it: the new cookie is on its way, no alarm.
    if (raced) fail(409, "Session déjà renouvelée");
    await revokeSession(db, id);
    fail(401, EXPIRED);
  }
  const fresh = await db.session.findUniqueOrThrow({ where: { id } });
  return {
    user: session.user,
    session: {
      accessToken: await access(env, session.user, id),
      refreshToken: next,
      refreshExpiresAt: fresh.expiresAt,
    } satisfies IssuedSession,
  };
}

/** Ends one session, by its id or by its refresh token. */
export async function revokeSession(db: Db, idOrToken: string) {
  open.clear();
  const id = idOrToken.split(".")[0] ?? "";
  await db.session.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } });
}

export async function revokeAllSessions(db: Db, userId: string) {
  open.clear();
  await db.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}

// A session found open is remembered for a few seconds by this Worker
// instance: the calls of one screen then cost D1 one check, not one each.
// Revoked elsewhere, it stays usable here at most that long; revoked by this
// instance, it is forgotten at once.
let rememberMs = 10_000;
const open = new Map<string, number>();

/** Tests revoke sessions straight in D1 and need it seen at once. */
export function setSessionMemoryMs(ms: number) {
  rememberMs = ms;
  open.clear();
}

/**
 * Whether an access token's session is still open (checked per request).
 * One statement: Prisma made two (the session, then its user), and this runs
 * before every signed-in call.
 */
export async function isSessionActive(d1: D1Database, sessionId: string, userId: string, tokenVersion: number) {
  const key = `${sessionId}:${userId}:${tokenVersion}`;
  const now = Date.now();
  const until = open.get(key);
  if (until && until > now) return true;
  const row = await d1
    .prepare(
      `SELECT s."expiresAt" AS "expiresAt" FROM "Session" s JOIN "User" u ON u."id" = s."userId"
       WHERE s."id" = ?1 AND s."userId" = ?2 AND s."revokedAt" IS NULL AND u."tokenVersion" = ?3`,
    )
    .bind(sessionId, userId, tokenVersion)
    .first<{ expiresAt: string | number }>();
  const expires = row ? new Date(row.expiresAt).getTime() : 0;
  if (expires <= now) {
    open.delete(key);
    return false;
  }
  if (rememberMs > 0) {
    if (open.size > 5000) open.clear();
    open.set(key, Math.min(now + rememberMs, expires));
  }
  return true;
}
