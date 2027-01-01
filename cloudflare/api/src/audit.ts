import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { archivedMonths, monthArchive } from "./audit-archive";
import { requireAuth } from "./auth";
import { fail } from "./errors";
import { prismaFor } from "./db";
import type { Env } from "./env";
import { actionsOf, describe, JOURNAL_GROUPS, type JournalGroup } from "./journal";
import type { StaffActor, StaffVars } from "./staff";
import { requireStaff } from "./staff";
import { check, isDateString, isEnum, isString, isUuid, maxLength } from "./validate";
import { dbDate } from "./db";

export interface AuditEntry {
  // Null for actions taken by the system (webhooks, jobs).
  actor: StaffActor | { userId: string; ip?: string } | null;
  action: string;
  entity: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
}

// Dates and other values as plain JSON text; nothing stays NULL.
const toJson = (value: unknown) => (value === undefined || value === null ? null : JSON.stringify(value));

/**
 * The append-only journal row as a D1 statement. Put it in the same
 * env.DB.batch as the change it describes: D1 runs a batch as one
 * transaction, so both are saved or neither. (Prisma's $transaction([...])
 * on D1 is not atomic, and interactive transactions do not exist there.)
 */
export function auditStatement(
  env: Pick<Env, "DB">,
  entry: AuditEntry,
  // Right after a compare-and-set in the same batch: written only if that
  // statement changed its row (SQLite's changes()).
  opts: { onlyIfChanged?: boolean; when?: { sql: string; params: unknown[] } } = {},
  now = new Date(),
) {
  const actor = entry.actor;
  return env.DB.prepare(
    `INSERT INTO "AuditLog" ("id","actorId","actorRole","action","entity","entityId","before","after","reason","ip","createdAt")
     SELECT ?,?,?,?,?,?,?,?,?,?,?${opts.onlyIfChanged ? " WHERE changes() = 1" : opts.when ? ` WHERE ${opts.when.sql}` : ""}`,
  ).bind(
    randomUUID(),
    actor?.userId ?? null,
    actor && "role" in actor ? actor.role : null,
    entry.action,
    entry.entity,
    entry.entityId,
    toJson(entry.before),
    toJson(entry.after),
    entry.reason ?? null,
    actor?.ip ?? null,
    dbDate(now),
    // Or only when a condition of the same batch holds.
    ...(opts.when?.params ?? []),
  );
}

/** One journal row on its own, for actions that change nothing else in D1. */
export async function record(env: Pick<Env, "DB">, entry: AuditEntry) {
  await auditStatement(env, entry).run();
}

const JOURNAL_PAGE = 100;

// The journal spans every country, so only super admins read it.
export const audit = new Hono<{ Bindings: Env; Variables: StaffVars }>();
audit.use("*", requireAuth, requireStaff(["SUPER_ADMIN"]));

audit.get("/", async (c) => {
  const filter = check<{ entity?: string; entityId?: string; actorId?: string }>(c.req.query(), {
    entity: { optional: true, rules: [isString, maxLength(40)] },
    entityId: { optional: true, rules: [isString, maxLength(64)] },
    actorId: { optional: true, rules: [isUuid] },
  });
  const rows = await prismaFor(c.env).auditLog.findMany({
    where: {
      ...(filter.entity ? { entity: filter.entity } : {}),
      ...(filter.entityId ? { entityId: filter.entityId } : {}),
      ...(filter.actorId ? { actorId: filter.actorId } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return c.json(rows);
});

/** The journal in words, newest first; `before` is the date of the last row read. */
audit.get("/journal", async (c) => {
  const f = check<{ group?: JournalGroup; before?: string }>(c.req.query(), {
    group: { optional: true, rules: [isEnum([...JOURNAL_GROUPS])] },
    before: { optional: true, rules: [isDateString] },
  });
  const db = prismaFor(c.env);
  const rows = await db.auditLog.findMany({
    where: {
      ...(f.group ? { action: { in: actionsOf(f.group) } } : {}),
      ...(f.before ? { createdAt: { lt: new Date(f.before) } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: JOURNAL_PAGE + 1,
  });
  return c.json({ items: await describe(c.env, rows.slice(0, JOURNAL_PAGE)), more: rows.length > JOURNAL_PAGE });
});

/** Months moved out of D1 (src/audit-archive.ts), newest first. */
audit.get("/archives", async (c) => c.json(await archivedMonths(c.env)));

/** One archived month as one .jsonl.gz: a line per journal row, as stored. */
audit.get("/archives/:month", async (c) => {
  const month = c.req.param("month");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail(400, "Mois attendu sous la forme 2026-06");
  const stream = await monthArchive(c.env, month);
  if (!stream) fail(404, "Aucune archive pour ce mois");
  return new Response(stream, {
    headers: {
      "Content-Type": "application/gzip",
      "Content-Disposition": `attachment; filename="viewzo-journal-${month}.jsonl.gz"`,
      "Cache-Control": "no-store",
    },
  });
});
