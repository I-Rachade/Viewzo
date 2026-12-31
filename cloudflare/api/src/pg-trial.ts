// Trial of step 5 (audit): the same API, its routes and middleware unchanged,
// on PostgreSQL through Cloudflare Hyperdrive instead of D1. Deployed only as
// the separate Worker viewzo-api-pgtrial (wrangler.pgtrial.jsonc) by
// .github/workflows/pg-trial.yml, with a Prisma client generated for
// PostgreSQL (scripts/pg-trial-schema.mjs). Never part of the API on D1.
//
// Prisma goes through @prisma/adapter-pg. The few statements written for D1
// by hand (env.DB.prepare) go through pgAsD1 below, which takes their ?N
// placeholders and runs a D1 batch as one PostgreSQL transaction. Statements
// using SQLite-only functions fail here: the trial covers the routes of the
// load test, not the whole API.
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import api from "./index";
import { usePrismaClient } from "./db";
import type { Env } from "./env";
import { PrismaClient } from "./generated/prisma/client";

type TrialEnv = Env & { HYPERDRIVE: Hyperdrive };

/** One request's PostgreSQL: one Prisma client and one plain client, closed after the response. */
interface Conn {
  prisma?: PrismaClient;
  client?: Promise<pg.Client>;
}
// Keyed by the D1 stand-in, which every copy of env made by a handler keeps.
const conns = new WeakMap<object, Conn>();

/** D1's ?1 and ? placeholders as PostgreSQL's $1. */
export function toPg(sql: string) {
  let next = 0;
  return sql.replace(/\?(\d+)?/g, (_, n?: string) => `$${n ? Number(n) : ++next}`);
}

class Statement {
  constructor(
    private readonly db: PgAsD1,
    readonly sql: string,
    readonly params: unknown[] = [],
  ) {}
  bind(...params: unknown[]) {
    return new Statement(this.db, this.sql, params);
  }
  async exec(client?: pg.Client) {
    const c = client ?? (await this.db.client());
    return c.query(toPg(this.sql), this.params);
  }
  async first<T>(column?: string): Promise<T | null> {
    const row = (await this.exec()).rows[0];
    if (!row) return null;
    return (column ? row[column] : row) as T;
  }
  async all<T>() {
    const r = await this.exec();
    return { results: r.rows as T[], success: true, meta: { changes: r.rowCount ?? 0 } };
  }
  async run() {
    const r = await this.exec();
    return { results: [], success: true, meta: { changes: r.rowCount ?? 0 } };
  }
  async raw<T>() {
    const r = await this.exec();
    return r.rows.map((row) => Object.values(row)) as T[];
  }
}

class PgAsD1 {
  constructor(readonly client: () => Promise<pg.Client>) {}
  prepare(sql: string) {
    return new Statement(this, sql);
  }
  async batch(statements: Statement[]) {
    const c = await this.client();
    await c.query("BEGIN");
    try {
      const out = [];
      for (const s of statements) {
        const r = await s.exec(c);
        out.push({ results: r.rows, success: true, meta: { changes: r.rowCount ?? 0 } });
      }
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    }
  }
  async exec(sql: string) {
    await (await this.client()).query(sql);
    return { count: 1, duration: 0 };
  }
}

usePrismaClient((env) => {
  const conn = conns.get(env.DB);
  if (!conn) throw new Error("PostgreSQL trial: request without a connection");
  conn.prisma ??= new PrismaClient({
    adapter: new PrismaPg({ connectionString: (env as TrialEnv).HYPERDRIVE.connectionString, max: 1 }),
  });
  return conn.prisma as never;
});

export default {
  async fetch(request, env, ctx) {
    const conn: Conn = {};
    const client = () =>
      (conn.client ??= (async () => {
        const c = new pg.Client({ connectionString: env.HYPERDRIVE.connectionString });
        await c.connect();
        return c;
      })());
    const db = new PgAsD1(client);
    conns.set(db, conn);
    const trialEnv = { ...env, DB: db as unknown as D1Database };
    try {
      return await api.fetch(request, trialEnv, ctx);
    } finally {
      ctx.waitUntil(
        Promise.all([
          conn.prisma?.$disconnect(),
          conn.client?.then((c) => c.end()).catch(() => {}),
        ]),
      );
    }
  },
} satisfies ExportedHandler<TrialEnv>;
