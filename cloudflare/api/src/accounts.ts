import type { Env } from "./env";
import type { Prisma } from "./generated/comptes/client";
import type { Prisma as Common } from "./generated/commune/client";
import { accountD1, accountDb, accountDbOf, allAccountD1s, byAccountBase, commonDb, shardsOn } from "./shards";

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

// --- Reading an account from the common base --------------------------------
//
// The money, the campaigns and the back-office read people through the card
// of the common base. The e-mail and phone are not on the card: with SHARDS
// on, these fill them in from the base of each account. While SHARDS is off
// the card is the whole row, already read, and nothing more is asked.

export type Contacts = {
  email: string | null;
  phone: string | null;
  emailVerifiedAt: Date | null;
  phoneVerifiedAt: Date | null;
};

/** E-mail and phone of these accounts, from the base of each (90 at a time). */
export async function contactsOf(env: Bases, userIds: (string | null | undefined)[]) {
  const out = new Map<string, Contacts>();
  const ids = [...new Set(userIds.filter((x): x is string => !!x))];
  for (const [d1, group] of byAccountBase(env, ids)) {
    for (let i = 0; i < group.length; i += 90) {
      const rows = await accountDbOf(d1).user.findMany({
        where: { id: { in: group.slice(i, i + 90) } },
        select: { id: true, email: true, phone: true, emailVerifiedAt: true, phoneVerifiedAt: true },
      });
      for (const { id, ...c } of rows) out.set(id, c);
    }
  }
  return out;
}

type Person = { id?: string | null } & Partial<Contacts>;

/**
 * Puts the e-mail and phone into people read from the common base, in place,
 * for the fields they already have (the shape of the answer stays the same).
 * `idOf` gives the account of an object that has no `id` of its own.
 */
export async function fillContacts<T extends Person>(
  env: Bases,
  people: (T | null | undefined)[],
  idOf: (p: T) => string | null | undefined = (p) => p.id,
) {
  if (!shardsOn(env)) return;
  const present = people.filter((p): p is T => !!p && !!idOf(p));
  if (!present.length) return;
  const contacts = await contactsOf(env, present.map(idOf));
  for (const p of present) {
    const c = contacts.get(idOf(p)!);
    for (const k of ["email", "phone", "emailVerifiedAt", "phoneVerifiedAt"] as const) {
      if (k in p) (p as Partial<Contacts>)[k] = (c?.[k] ?? null) as never;
    }
  }
}

/**
 * Accounts whose e-mail, phone or verified name contains the text, in every
 * account base (for the back-office search). Empty while SHARDS is off: the
 * search reads those fields on the common base then.
 */
export async function searchAccounts(env: Bases, q: string, digits: string) {
  if (!shardsOn(env)) return [];
  const found = await Promise.all(
    allAccountD1s(env).map((d1) =>
      accountDbOf(d1).user.findMany({
        where: {
          OR: [
            { email: { contains: q } },
            { identityChecks: { some: { status: "APPROVED", fullName: { contains: q } } } },
            ...(digits.length >= 4 ? [{ phone: { contains: digits } }] : []),
          ],
        },
        take: 200,
        select: { id: true },
      }),
    ),
  );
  return found.flat().map((u) => u.id);
}
