import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { checkDatabaseSize, databaseSize } from "../src/db-health";
import type { Env } from "../src/env";
import { prismaFor } from "../src/db";

const at = (time: string) => new Date(`2026-12-31T${time}:00Z`);

/** A D1 that says it holds this many bytes, and forwards the rest. */
function sized(bytes: number) {
  const db = {
    prepare: (sql: string) => {
      const real = env.DB.prepare(sql);
      return {
        ...real,
        bind: (...v: unknown[]) => real.bind(...v),
        run: async () => {
          const r = await real.run();
          return sql === "SELECT 1" ? { ...r, meta: { ...r.meta, size_after: bytes } } : r;
        },
      };
    },
    batch: (s: D1PreparedStatement[]) => env.DB.batch(s),
  };
  return { ...env, DB: db } as unknown as Env;
}

describe("size of the database", () => {
  it("reads the size D1 reports", async () => {
    expect(await databaseSize(env.DB)).toBeGreaterThan(0);
  });

  it("checks once a day, at 6:00 UTC", async () => {
    expect(await checkDatabaseSize(env, at("05:50"))).toBe("later");
    expect(await checkDatabaseSize(env, at("06:10"))).toBe("later");
    expect(await checkDatabaseSize(env, at("06:00"))).toMatchObject({ gb: expect.any(Number) });
  });

  it("tells the team past 3, 5 and 8 GB, and stays quiet below", async () => {
    const db = prismaFor(env);
    await checkDatabaseSize(sized(2.9 * 1024 ** 3), at("06:00"));
    expect(await db.opsAlert.count({ where: { key: { startsWith: "db.size" } } })).toBe(0);
    await checkDatabaseSize(sized(5.2 * 1024 ** 3), at("06:05"));
    const alert = await db.opsAlert.findUniqueOrThrow({ where: { key: "db.size.5" } });
    expect(alert.message).toContain("5.2 Go");
  });
});
