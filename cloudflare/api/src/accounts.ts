import type { Env } from "./env";
import type { Prisma } from "./generated/comptes/client";
import type { Prisma as Common } from "./generated/commune/client";
import { accountD1, accountDb, commonDb, shardsOn } from "./shards";

// The account itself (User and UserProfile) once accounts are spread over
// several D1 bases (src/shards.ts, prisma/bases.json).
//
// The whole User row lives in the base of the account. The common base keeps
// a short card of it (CARD_FIELDS: name, country, rank, role, lock, deletion)
// and a copy of its profiles, which the money, campaigns and back-office read
// and join on. Every write to the account goes through here, so that the card
// follows: account base first, then the card.
//
// While SHARDS is off both are the same row of DB, and these functions make
// exactly the one write they replace.

type Bases = Parameters<typeof accountDb>[0];

/** Fields of User also kept in the common base (prisma/bases.json). */
export const CARD_FIELDS = [
  "id",
  "firstName",
  "country",
  "priorityRank",
  "locale",
  "role",
  "staffRole",
  "staffCountries",
  "lockedUntil",
  "deletedAt",
  "createdAt",
  "updatedAt",
] as const;

type CardField = (typeof CARD_FIELDS)[number];

/** The card fields among the data of a write, or null if it touches none. */
export function cardOf<T extends object>(data: T): Common.UserUpdateManyMutationInput | null {
  const card: Partial<Record<CardField, unknown>> = {};
  let any = false;
  for (const f of CARD_FIELDS) {
    if (f in data && f !== "id") {
      card[f] = (data as Record<string, unknown>)[f];
      any = true;
    }
  }
  return any ? (card as Common.UserUpdateManyMutationInput) : null;
}

/** Changes an account, and its card when a card field moves. */
export async function updateAccount(env: Bases, userId: string, data: Prisma.UserUpdateManyMutationInput) {
  const db = accountDb(env, userId);
  const now = new Date();
  const { count } = await db.user.updateMany({ where: { id: userId }, data: { ...data, updatedAt: now } });
  const card = shardsOn(env) ? cardOf(data) : null;
  if (count && card) {
    await commonDb(env).user.updateMany({ where: { id: userId }, data: { ...card, updatedAt: now } });
  }
  return count;
}

/** Same as updateAccount, returning the account with its profiles (throws if missing). */
export async function updateAccountAndRead(env: Bases, userId: string, data: Prisma.UserUpdateInput) {
  const now = new Date();
  const user = await accountDb(env, userId).user.update({
    where: { id: userId },
    data: { ...data, updatedAt: now },
    include: { profiles: true },
  });
  const card = shardsOn(env) ? cardOf(data) : null;
  if (card) await commonDb(env).user.updateMany({ where: { id: userId }, data: { ...card, updatedAt: now } });
  return user;
}

/**
 * Creates an account with its first profile: the whole row in its base,
 * then its card and profile in the common base.
 */
export async function createAccount(
  env: Bases,
  data: Omit<Prisma.UserCreateInput, "profiles"> & { id: string },
  profile: Prisma.UserProfileCreateWithoutUserInput,
) {
  const user = await accountDb(env, data.id).user.create({
    data: { ...data, profiles: { create: profile } },
    include: { profiles: true },
  });
  if (shardsOn(env)) {
    const card = Object.fromEntries(CARD_FIELDS.map((f) => [f, user[f]])) as unknown as Common.UserCreateInput;
    const common = commonDb(env);
    try {
      await common.user.create({ data: { ...card, profiles: { create: user.profiles.map(({ userId: _, ...p }) => p) } } });
    } catch (e) {
      // No account without its card: the money and campaigns would not see it.
      await accountDb(env, data.id).user.delete({ where: { id: data.id } });
      throw e;
    }
  }
  return user;
}

/** Adds a profile to an account (no-op if it has it), in its base and in the common base. */
export async function addProfile(env: Bases, userId: string, profile: { type: Prisma.UserProfileCreateManyInput["type"]; level: number }) {
  const upsert = { where: { userId_type: { userId, type: profile.type } }, create: { userId, ...profile }, update: {} };
  await accountDb(env, userId).userProfile.upsert(upsert);
  if (shardsOn(env)) await commonDb(env).userProfile.upsert(upsert);
}

/** The whole account with its profiles, read in its base; null if missing. */
export const readAccount = (env: Bases, userId: string) =>
  accountDb(env, userId).user.findUnique({ where: { id: userId }, include: { profiles: true } });

/**
 * After a write made on the card in the common base (a batch with its audit
 * row, src/team.ts): copies the card fields to the account in its base.
 */
export async function cardToAccount(env: Bases, userId: string) {
  if (!shardsOn(env)) return;
  const card = await commonDb(env).user.findUnique({ where: { id: userId } });
  if (!card) return;
  const { id: _, createdAt: __, ...fields } = card;
  await accountDb(env, userId).user.updateMany({ where: { id: userId }, data: fields });
}

/**
 * Statements for the base of an account, then for the common base (its
 * journal row). While SHARDS is off they are one batch of DB, all or nothing,
 * as before. With SHARDS on, two batches: the account's first, then the
 * common one; the account's change is not undone if the journal row fails.
 */
export async function accountThenCommon(
  env: Bases,
  userId: string,
  forAccount: (d1: { DB: D1Database }) => D1PreparedStatement[],
  forCommon: D1PreparedStatement[],
) {
  if (!shardsOn(env)) return env.DB.batch([...forAccount(env), ...forCommon]);
  const d1 = accountD1(env, userId);
  const first = await d1.batch(forAccount({ DB: d1 }));
  const second = forCommon.length ? await env.DB.batch(forCommon) : [];
  return [...first, ...second];
}
