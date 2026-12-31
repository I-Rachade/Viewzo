import { PrismaD1 } from "@prisma/adapter-d1";
import { PrismaClient } from "./generated/prisma/client";
import type { Env } from "./env";

// D1 takes at most 100 values per query. Prisma splits long lists of ids, but
// refuses to when the rows are sorted or grouped, which most lists here are.
// So a long `IN (?,?,…)` is sent as one JSON value instead, and Prisma has
// nothing to split any more. (Only INSERTs stay limited: see createMany in
// notifications.ts.)
const D1_VALUES = 100;

type Query = { sql: string; args: unknown[]; argTypes: { scalarType: string; arity: string }[] };

/** The same query with its lists of values given as JSON, if it has too many. */
export function withJsonLists<Q extends Query>(query: Q): Q {
  if (query.args.length <= D1_VALUES) return query;
  const args: unknown[] = [];
  const argTypes: Query["argTypes"] = [];
  let at = 0;
  const sql = query.sql.replace(/IN \((\?(?:\s*,\s*\?)+)\)|\?/g, (found, list?: string) => {
    const from = at;
    at += list ? list.split(",").length : 1;
    const values = query.args.slice(from, at);
    if (!list || !values.every((v) => typeof v === "string" || typeof v === "number")) {
      args.push(...values);
      argTypes.push(...query.argTypes.slice(from, at));
      return found;
    }
    args.push(JSON.stringify(values));
    argTypes.push({ ...query.argTypes[from], scalarType: "string" });
    return "IN (SELECT value FROM json_each(?))";
  });
  return { ...query, sql, args, argTypes };
}

function d1Adapter(db: D1Database) {
  const factory = new PrismaD1(db);
  const connect = factory.connect;
  factory.connect = async () => {
    const adapter = await connect();
    const queryRaw = adapter.queryRaw.bind(adapter);
    const executeRaw = adapter.executeRaw.bind(adapter);
    adapter.queryRaw = (q) => queryRaw(withJsonLists(q));
    adapter.executeRaw = (q) => executeRaw(withJsonLists(q));
    adapter.getConnectionInfo = () => ({ maxBindValues: 100_000, supportsRelationJoins: false });
    return adapter;
  };
  return factory;
}

// The PostgreSQL trial (src/pg-trial.ts, step 5 of the audit) swaps in its own
// client; the API on D1 never sets it.
let otherClient: ((env: Pick<Env, "DB">) => PrismaClient) | undefined;
export function usePrismaClient(make: (env: Pick<Env, "DB">) => PrismaClient) {
  otherClient = make;
}

/** Prisma on D1, for one request. Creating it is cheap: no connection pool. */
export function prismaFor(env: Pick<Env, "DB">) {
  if (otherClient) return otherClient(env);
  return new PrismaClient({ adapter: d1Adapter(env.DB) });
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
