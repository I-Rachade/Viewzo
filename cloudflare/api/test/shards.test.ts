import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import {
  ACCOUNT_BASES,
  BUCKETS,
  accountD1,
  accountBinding,
  accountDb,
  allAccountD1s,
  baseOfBucket,
  bucketOf,
  commonDb,
  feedD1,
} from "../src/shards";
import { makeUser } from "./helpers";

// Several D1 bases (src/shards.ts): which base an account uses, and that
// nothing changes while SHARDS is off.

const on = { ...env, SHARDS: "on" };

beforeAll(async () => {
  for (let n = 0; n < ACCOUNT_BASES; n++) await applyD1Migrations(env[accountBinding(n)]!, env.TEST_ACCOUNT_MIGRATIONS);
  await applyD1Migrations(env.FEED!, env.TEST_FEED_MIGRATIONS);
});

describe("which base an account uses", () => {
  it("gives an account always the same bucket, among 64", () => {
    const id = crypto.randomUUID();
    expect(bucketOf(id)).toBe(bucketOf(id));
    for (let i = 0; i < 500; i++) {
      const b = bucketOf(crypto.randomUUID());
      expect(Number.isInteger(b) && b >= 0 && b < BUCKETS).toBe(true);
    }
  });

  it("spreads accounts evenly over the 8 bases", () => {
    const counts = new Array(ACCOUNT_BASES).fill(0);
    for (let i = 0; i < 16_000; i++) counts[baseOfBucket({}, bucketOf(crypto.randomUUID()))]++;
    // 2 000 each on average; ±15 % is far beyond chance.
    for (const c of counts) expect(Math.abs(c - 2000)).toBeLessThan(300);
  });

  it("follows SHARD_MAP when it lists 64 valid bases, and ignores it otherwise", () => {
    const map = Array.from({ length: BUCKETS }, (_, b) => (b < 32 ? 0 : 1)).join(",");
    expect(baseOfBucket({ SHARD_MAP: map }, 5)).toBe(0);
    expect(baseOfBucket({ SHARD_MAP: map }, 40)).toBe(1);
    expect(baseOfBucket({ SHARD_MAP: "1,2,3" }, 13)).toBe(13 % 8);
    expect(baseOfBucket({ SHARD_MAP: map.replace(/^0/, "9") }, 0)).toBe(0);
  });
});

describe("SHARDS off (production today)", () => {
  it("keeps every base on DB", () => {
    expect(accountD1(env, crypto.randomUUID())).toBe(env.DB);
    expect(allAccountD1s(env)).toEqual([env.DB]);
    expect(feedD1(env)).toBe(env.DB);
  });

  it("reads one account the same way through the account client, the common card and the old client", async () => {
    const { user, email } = await makeUser({ level: 2 });
    const account = await accountDb(env, user.id).user.findUniqueOrThrow({ where: { id: user.id }, include: { profiles: true } });
    expect(account.email).toBe(email);
    expect(account.profiles[0].level).toBe(2);
    const card = await commonDb(env).user.findUniqueOrThrow({ where: { id: user.id }, include: { profiles: true } });
    expect(card).toMatchObject({ id: user.id, country: "TG", firstName: user.firstName, priorityRank: user.priorityRank });
    // The card carries no private field.
    expect(card).not.toHaveProperty("email");
    expect(card).not.toHaveProperty("passwordHash");
    expect(card.profiles[0].level).toBe(2);
    await accountDb(env, user.id).user.update({ where: { id: user.id }, data: { firstName: "Ama" } });
    expect((await prismaFor(env).user.findUniqueOrThrow({ where: { id: user.id } })).firstName).toBe("Ama");
  });
});

describe("SHARDS on", () => {
  it("sends each account to the base of its bucket, and nowhere else", async () => {
    const bases = allAccountD1s(on);
    expect(new Set(bases).size).toBe(ACCOUNT_BASES);
    const id = crypto.randomUUID();
    const n = baseOfBucket(on, bucketOf(id));
    expect(accountD1(on, id)).toBe(env[accountBinding(n)]);
    await accountDb(on, id).user.create({ data: { id, country: "TG", priorityRank: 1, email: `${id}@viewzo.test` } });
    for (const [i, d1] of bases.entries()) {
      const row = await d1.prepare(`SELECT "id" FROM "User" WHERE "id" = ?`).bind(id).first();
      expect(!!row).toBe(i === n);
    }
    expect(await env.DB.prepare(`SELECT "id" FROM "User" WHERE "id" = ?`).bind(id).first()).toBeNull();
  });

  it("puts live comments and alerts in FEED", () => {
    expect(feedD1(on)).toBe(env.FEED);
  });

  it("refuses to run with a missing account base rather than write to the wrong one", () => {
    const missing = { ...on, ACCOUNTS_3: undefined };
    const id = Array.from({ length: 200 }, () => crypto.randomUUID()).find((x) => baseOfBucket(on, bucketOf(x)) === 3)!;
    expect(() => accountD1(missing, id)).toThrow("ACCOUNTS_3");
  });
});
