import type { Env } from "./env";
import { Prisma } from "./generated/commune/client";
import { commonDb } from "./shards";

// Directory of the e-mails and phones (table AccountKey, in the common base).
// Accounts will be spread over several D1 bases (src/shards.ts), so a sign-in
// that only knows an e-mail or a phone finds the account here, and the
// primary key keeps each one to a single account across all bases.
//
// The rule for writers: claim the key first, then write the account; if the
// account write fails, release the key. A key whose account does not hold the
// value (a write that died in between) is ignored by findByContact, and taken
// over by the next claim once it is a minute old (claimOrRepair).

export type Contact = { kind: "email" | "phone"; value: string };

export const keyOf = (c: Contact) => `${c.kind}:${c.value}`;

const isTaken = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** The account holding this e-mail or phone, if any. */
export async function ownerOf(env: Pick<Env, "DB">, contact: Contact): Promise<string | null> {
  const row = await commonDb(env).accountKey.findUnique({ where: { key: keyOf(contact) }, select: { userId: true } });
  return row?.userId ?? null;
}

/** Reserves the key for this account: true if it is (now or already) theirs, false if another account holds it. */
export async function claim(env: Pick<Env, "DB">, userId: string, contact: Contact): Promise<boolean> {
  try {
    await commonDb(env).accountKey.create({ data: { key: keyOf(contact), userId } });
    return true;
  } catch (e) {
    if (!isTaken(e)) throw e;
    return (await ownerOf(env, contact)) === userId;
  }
}

// A sign-up claims its keys a few milliseconds before it writes the account:
// a younger key may still be on its way, so it is left alone.
const STALE_MS = 60_000;

/**
 * claim, and when another account holds the key without holding the value
 * any more (checked by `holds`), takes the key over from it.
 */
export async function claimOrRepair(
  env: Pick<Env, "DB">,
  userId: string,
  contact: Contact,
  holds: (holder: string) => Promise<boolean>,
  now = new Date(),
): Promise<boolean> {
  if (await claim(env, userId, contact)) return true;
  const row = await commonDb(env).accountKey.findUnique({ where: { key: keyOf(contact) } });
  if (!row) return claim(env, userId, contact);
  if (row.userId === userId) return true;
  if (now.getTime() - row.createdAt.getTime() < STALE_MS || (await holds(row.userId))) return false;
  return handOver(env, contact, row.userId, userId);
}

/** Frees the key, only if this account holds it. */
export async function release(env: Pick<Env, "DB">, userId: string, contact: Contact) {
  await commonDb(env).accountKey.deleteMany({ where: { key: keyOf(contact), userId } });
}

/** Moves a key to another account, only from the one expected to hold it. */
export async function handOver(env: Pick<Env, "DB">, contact: Contact, from: string, to: string) {
  const { count } = await commonDb(env).accountKey.updateMany({
    where: { key: keyOf(contact), userId: from },
    data: { userId: to, createdAt: new Date() },
  });
  return count === 1;
}

/** Statement that frees every key of an account, for the batch of an account deletion. */
export const releaseAllStatement = (env: Pick<Env, "DB">, userId: string) =>
  env.DB.prepare(`DELETE FROM "AccountKey" WHERE "userId" = ?`).bind(userId);
