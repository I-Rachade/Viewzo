import { dayOf } from "./backup";
import { dbDate } from "./db";
import type { Env } from "./env";

// The audit journal (AuditLog) grows with every decision and never shrinks.
// Its old months leave D1 for the private copies bucket (BACKUPS, EU), where
// the rule set by scripts/backup-bucket.sh keeps them 10 years and lets
// nobody change or delete them, not even this Worker:
//
//   audit/2026-06/<first createdAt>_<first id>.jsonl.gz
//
// one file per batch of up to ROWS_PER_FILE rows, oldest first, each line one
// row exactly as D1 stored it (dates as text, before/after as JSON text).
// GET /staff/audit/archives/:month sends the files of a month as one .jsonl.gz.
//
// A row leaves D1 only once its file is written, read back and checked. A run
// cut short between the two finds the same rows again, sees their file is
// already there, checks it and then deletes them: nothing twice, nothing lost.

// Rows younger than this stay in D1, where the Journal page reads them.
export const KEEP_AUDIT_MONTHS = 6;
const ROWS_PER_FILE = 2000;
// A run of the 10-minute cron does at most this many files.
const FILES_PER_RUN = 5;
// From 2:00 UTC, as the daily copy, and only once that copy exists.
const FROM_HOUR = 2;
// D1 takes at most 100 bound values per statement.
const IDS_PER_DELETE = 90;

export const PREFIX = "audit/";

interface Row {
  id: string;
  createdAt: string;
  [column: string]: unknown;
}

/** First day (UTC) of the oldest month still kept in D1. */
export function auditCutoff(now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - KEEP_AUDIT_MONTHS, 1));
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (bytes: Uint8Array) => hex(await crypto.subtle.digest("SHA-256", bytes));

async function gzip(bytes: Uint8Array) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
}
async function gunzip(body: ReadableStream) {
  return new Uint8Array(await new Response(body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}

const fileKey = (first: Row) => `${PREFIX}${first.createdAt.slice(0, 7)}/${first.createdAt.replaceAll(":", "-")}_${first.id}.jsonl.gz`;

/** True when the file holds exactly these rows, byte for byte. */
async function holds(env: Pick<Env, "BACKUPS">, key: string, text: Uint8Array) {
  const object = await env.BACKUPS.get(key);
  if (!object) return false;
  const back = await gunzip(object.body);
  return back.length === text.length && (await sha256(back)) === (await sha256(text));
}

/**
 * Moves the journal rows older than KEEP_AUDIT_MONTHS to R2, a batch at a
 * time. Called every 10 minutes; does nothing before the day's copy of the
 * database, so every row sits in at least one copy before it is deleted.
 */
export async function archiveAuditLog(env: Env, now = new Date()) {
  if (now.getUTCHours() < FROM_HOUR) return "later";
  if (!(await env.BACKUPS.head(`db/${dayOf(now)}.json`))) return "after backup";
  const cutoff = dbDate(auditCutoff(now));
  let rows = 0;
  let files = 0;
  for (; files < FILES_PER_RUN; files++) {
    // Whole rows, as stored: the month is over, nobody writes there again.
    const { results } = await env.DB.prepare(
      `SELECT * FROM "AuditLog" WHERE "createdAt" < ? ORDER BY "createdAt", "id" LIMIT ?`,
    )
      .bind(cutoff, ROWS_PER_FILE)
      .all<Row>();
    if (!results.length) break;
    // One file never spans two months.
    const month = results[0].createdAt.slice(0, 7);
    const batch = results.filter((r) => r.createdAt.slice(0, 7) === month);
    const text = new TextEncoder().encode(batch.map((r) => JSON.stringify(r)).join("\n") + "\n");
    const key = fileKey(batch[0]);
    if (!(await env.BACKUPS.head(key))) {
      await env.BACKUPS.put(key, await gzip(text), {
        httpMetadata: { contentType: "application/gzip" },
        customMetadata: { rows: String(batch.length), sha256: await sha256(text) },
      });
    }
    // Written now or by a run cut short: deleted only if it holds these rows.
    if (!(await holds(env, key, text))) {
      throw new Error(`audit archive ${key} does not match the rows it should hold`);
    }
    const ids = batch.map((r) => r.id);
    const deletes = [];
    for (let i = 0; i < ids.length; i += IDS_PER_DELETE) {
      const part = ids.slice(i, i + IDS_PER_DELETE);
      deletes.push(env.DB.prepare(`DELETE FROM "AuditLog" WHERE "id" IN (${part.map(() => "?").join(",")})`).bind(...part));
    }
    await env.DB.batch(deletes);
    rows += batch.length;
  }
  return files ? { rows, files } : "nothing to archive";
}

/** The archived months, newest first, with their number of rows. */
export async function archivedMonths(env: Pick<Env, "BACKUPS">) {
  const months = new Map<string, { rows: number; bytes: number }>();
  let cursor: string | undefined;
  do {
    // R2 sends customMetadata in a list when asked (missing from these types).
    const page = await env.BACKUPS.list({ prefix: PREFIX, cursor, include: ["customMetadata"] } as R2ListOptions);
    for (const o of page.objects) {
      const month = o.key.slice(PREFIX.length, PREFIX.length + 7);
      const m = months.get(month) ?? { rows: 0, bytes: 0 };
      m.rows += Number(o.customMetadata?.rows ?? 0);
      m.bytes += o.size;
      months.set(month, m);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return [...months.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([month, m]) => ({ month, ...m }));
}

/** The files of one month joined into one .jsonl.gz stream, oldest first; null when there are none. */
export async function monthArchive(env: Pick<Env, "BACKUPS">, month: string) {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.BACKUPS.list({ prefix: `${PREFIX}${month}/`, cursor });
    keys.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  if (!keys.length) return null;
  keys.sort();
  // Each file unpacked, all packed again as one gzip: some readers (the
  // browser's DecompressionStream) stop at the end of the first member.
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  (async () => {
    try {
      for (const key of keys) {
        const object = await env.BACKUPS.get(key);
        if (object) await object.body.pipeThrough(new DecompressionStream("gzip")).pipeTo(writable, { preventClose: true });
      }
      await writable.close();
    } catch (e) {
      await writable.abort(e);
    }
  })();
  return readable.pipeThrough(new CompressionStream("gzip"));
}
