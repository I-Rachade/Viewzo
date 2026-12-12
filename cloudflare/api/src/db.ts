import { PrismaD1 } from "@prisma/adapter-d1";
import { PrismaClient } from "./generated/prisma/client";
import type { Env } from "./env";

/** Prisma on D1, for one request. Creating it is cheap: no connection pool. */
export function prismaFor(env: Pick<Env, "DB">) {
  return new PrismaClient({ adapter: new PrismaD1(env.DB) });
}

export type Db = ReturnType<typeof prismaFor>;

// How Prisma writes DateTime into D1, so raw SQL writes the same text.
export const dbDate = (d: Date) => d.toISOString().replace("Z", "+00:00");

/** A value as D1 stores it for Prisma: dates as ISO text, booleans as 0/1, lists as JSON. */
export function sqlValue(v: unknown) {
  if (v === undefined) return null;
  if (v instanceof Date) return dbDate(v);
  if (typeof v === "boolean") return v ? 1 : 0;
  if (Array.isArray(v)) return JSON.stringify(v);
  return v;
}

/**
 * INSERT of one row for a D1 batch. Pass `where` to insert only when a
 * condition holds (for instance "changes() = 1" after a compare-and-set).
 */
export function insertStatement(
  env: { DB: D1Database },
  table: string,
  row: Record<string, unknown>,
  where?: string,
  whereParams: unknown[] = [],
) {
  const cols = Object.keys(row);
  return env.DB.prepare(
    `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(",")}) SELECT ${cols.map(() => "?").join(",")}${
      where ? ` WHERE ${where}` : ""
    }`,
  ).bind(...cols.map((c) => sqlValue(row[c])), ...whereParams.map(sqlValue));
}

/** UPDATE of the given columns for a D1 batch; `where` holds its own placeholders. */
export function updateStatement(
  env: { DB: D1Database },
  table: string,
  set: Record<string, unknown>,
  where: string,
  whereParams: unknown[] = [],
) {
  const cols = Object.keys(set);
  return env.DB.prepare(
    `UPDATE "${table}" SET ${cols.map((c) => `"${c}" = ?`).join(", ")} WHERE ${where}`,
  ).bind(...cols.map((c) => sqlValue(set[c])), ...whereParams.map(sqlValue));
}
