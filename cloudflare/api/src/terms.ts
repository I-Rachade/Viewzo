import type { Env } from "./env";
import type { ClientInfo } from "./sessions";
import { accountDb } from "./shards";

/**
 * The version of the terms people agree to, the date shown on
 * viewzo.app/conditions (frontend/web/src/lib/legal.ts: change both
 * together). With a new one, everybody is asked once more.
 */
export const TERMS_VERSION = "2026-12-28";

/** What an agreement writes on the account; agreeing says "18 or older" too. */
export function acceptedTerms(client: ClientInfo, now = new Date()) {
  return {
    termsVersion: TERMS_VERSION,
    termsAcceptedAt: now,
    termsAcceptances: {
      create: { version: TERMS_VERSION, acceptedAt: now, ip: client.ip, userAgent: client.userAgent?.slice(0, 200) },
    },
  };
}

/** For accounts from before the terms, or after a new version. Safe to repeat. */
export async function acceptTerms(env: Env, userId: string, client: ClientInfo) {
  const now = new Date();
  const db = accountDb(env, userId);
  await db.termsAcceptance.upsert({
    where: { userId_version: { userId, version: TERMS_VERSION } },
    create: { userId, ...acceptedTerms(client, now).termsAcceptances.create },
    update: {},
  });
  await db.user.updateMany({
    where: { id: userId, OR: [{ termsVersion: null }, { termsVersion: { not: TERMS_VERSION } }] },
    data: { termsVersion: TERMS_VERSION, termsAcceptedAt: now },
  });
}
