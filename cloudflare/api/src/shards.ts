import { d1Adapter } from "./db";
import type { Env } from "./env";
import { PrismaClient as ComptesClient } from "./generated/comptes/client";
import { PrismaClient as CommuneClient } from "./generated/commune/client";
import { PrismaClient as FluxClient } from "./generated/flux/client";

// Several D1 bases (step 5 of the audit, plan « dépasser la limite d'une base
// D1 »). Each account lives in one of up to 8 account bases (ACCOUNTS_0 …
// ACCOUNTS_7), with its session, notifications, profiles and private data.
// Money, campaigns, brands and the market stay in the common base (DB, the
// database of today), with a short card of each account. Live comments and
// alerts go to FEED. prisma/bases.json says which table lives where.
//
// SHARDS=on turns this on. Off (unset or anything else), every base is DB,
// as before: the account tables still sit there, so the same code works on
// one database, and the switch back is a setting.

/** Buckets an account id falls into; config maps buckets to bases. */
export const BUCKETS = 64;
export const ACCOUNT_BASES = 8;

/** FNV-1a: stable, fast, the same in every Worker and script. */
export function bucketOf(userId: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < userId.length; i++) {
    h ^= userId.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % BUCKETS;
}

/**
 * Bucket → base number. SHARD_MAP may list 64 numbers separated by commas
 * (to move buckets to new bases later); by default bucket b goes to b % 8.
 */
export function baseOfBucket(env: Pick<Env, "SHARD_MAP">, bucket: number) {
  const map = env.SHARD_MAP?.split(",").map((n) => Number(n.trim()));
  if (map && map.length === BUCKETS && map.every((n) => Number.isInteger(n) && n >= 0 && n < ACCOUNT_BASES)) {
    return map[bucket];
  }
  return bucket % ACCOUNT_BASES;
}

export const shardsOn = (env: Pick<Env, "SHARDS">) => env.SHARDS === "on";

export type AccountBinding = `ACCOUNTS_${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7}`;
export const accountBinding = (n: number) => `ACCOUNTS_${n}` as AccountBinding;
type Bases = Pick<Env, "DB" | "SHARDS" | "SHARD_MAP" | "FEED" | AccountBinding>;

/** The D1 of an account's base (DB while SHARDS is off). */
export function accountD1(env: Bases, userId: string): D1Database {
  if (!shardsOn(env)) return env.DB;
  const n = baseOfBucket(env, bucketOf(userId));
  const db = env[accountBinding(n)];
  if (!db) throw new Error(`SHARDS=on but ACCOUNTS_${n} is not bound`);
  return db;
}

/** Every account base, once each: for the back-office and the jobs that look at all accounts. */
export function allAccountD1s(env: Bases): D1Database[] {
  if (!shardsOn(env)) return [env.DB];
  return Array.from({ length: ACCOUNT_BASES }, (_, n) => {
    const db = env[accountBinding(n)];
    if (!db) throw new Error(`SHARDS=on but ACCOUNTS_${n} is not bound`);
    return db;
  });
}

export const feedD1 = (env: Bases): D1Database => (shardsOn(env) && env.FEED ? env.FEED : env.DB);

/** Prisma on an account's base. */
export const accountDb = (env: Bases, userId: string) =>
  new ComptesClient({ adapter: d1Adapter(accountD1(env, userId)) });

/** Prisma on one account base, for code that walks all of them. */
export const accountDbOf = (d1: D1Database) => new ComptesClient({ adapter: d1Adapter(d1) });

/** Prisma on the common base: money, campaigns, brands, market, short cards. */
export const commonDb = (env: Pick<Env, "DB">) => new CommuneClient({ adapter: d1Adapter(env.DB) });

/** Prisma on the feed base: live comments and leads, alerts. */
export const feedDb = (env: Bases) => new FluxClient({ adapter: d1Adapter(feedD1(env)) });

export type AccountDb = ReturnType<typeof accountDb>;
export type CommonDb = ReturnType<typeof commonDb>;
export type FeedDb = ReturnType<typeof feedDb>;

/** Accounts grouped by the base that holds them (one group while SHARDS is off). */
export function byAccountBase(env: Bases, userIds: string[]) {
  const groups = new Map<D1Database, string[]>();
  for (const id of userIds) {
    const d1 = accountD1(env, id);
    const list = groups.get(d1);
    if (list) list.push(id);
    else groups.set(d1, [id]);
  }
  return groups;
}
