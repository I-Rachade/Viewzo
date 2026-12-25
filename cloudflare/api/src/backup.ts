import { report } from "./alerts";
import type { Env } from "./env";

// Daily copies in a second, private R2 bucket (BACKUPS), made by the Worker
// itself, so no data goes through GitHub:
//
//   db/2026-12-25.sql.gz   the whole database as SQL, ready for an empty D1
//   db/2026-12-25.json     what it holds: number of rows per table, SHA-256
//   files/<key>            a copy of every file of the FILES bucket
//   gone/2026-12-25/<key>  since when a copied file is missing in FILES
//   state/files.json       last day on which every file was compared
//
// How to restore: cloudflare/SAUVEGARDES.md. The bucket itself keeps db/ for
// 30 days whatever the Worker does (lock rule) and deletes it after 35 days
// (lifecycle rule), see scripts/backup-bucket.sh.

const DAY = 24 * 3600 * 1000;
// From 2:00 UTC, when Viewzo is quiet in West Africa (2:00 to 3:00 there).
const FROM_HOUR = 2;
// A deleted file stays in the copies this long, then goes there too.
export const KEEP_GONE_DAYS = 30;
// The dump is built in memory (128 MB per Worker): far enough below it to
// move to Cloudflare's own export in time.
const LARGE_DATABASE = 15 * 1024 * 1024;
// One run copies at most this many files; the next one (10 minutes later)
// goes on. Each file costs a read and a write of the Worker's budget.
const FILES_PER_RUN = 300;
const TIME_PER_RUN_MS = 4 * 60 * 1000;

export const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const name = (s: string) => `"${s.replaceAll('"', '""')}"`;
const text = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** a || b || c, nested as a balanced tree: SQLite limits the depth of an expression. */
function concat(parts: string[]): string {
  if (parts.length === 1) return parts[0];
  const half = parts.length >> 1;
  return `(${concat(parts.slice(0, half))} || ${concat(parts.slice(half))})`;
}

export interface Dump {
  sql: string;
  tables: Record<string, number>;
  databaseSize: number;
}

/**
 * The whole database as SQL: tables, rows, then indexes and triggers (the
 * wallet guards must not judge rows that are only being put back). All rows
 * are read in one batch, which D1 runs as one transaction: money and
 * campaigns are from the same instant.
 */
export async function dumpDatabase(db: D1Database): Promise<Dump> {
  const { results: objects } = await db
    .prepare(
      `SELECT "type", "name", "sql" FROM sqlite_master
       WHERE "sql" IS NOT NULL AND "name" NOT GLOB 'sqlite_*' AND "name" NOT GLOB '_cf_*' ORDER BY rowid`,
    )
    .all<{ type: string; name: string; sql: string }>();
  const tables = objects.filter((o) => o.type === "table");
  const details = await db.batch<Record<string, string>>(
    tables.flatMap((t) => [
      db.prepare(`PRAGMA table_info(${name(t.name)})`),
      db.prepare(`PRAGMA foreign_key_list(${name(t.name)})`),
    ]),
  );
  const columns = new Map(tables.map((t, i) => [t.name, details[2 * i].results.map((c) => c.name)]));
  const parents = new Map(tables.map((t, i) => [t.name, details[2 * i + 1].results.map((f) => f.table)]));

  // D1 checks foreign keys during an import: the tables a row points to
  // come first.
  const order: string[] = [];
  const visit = (table: string, path: string[]) => {
    if (order.includes(table) || path.includes(table)) return;
    for (const p of parents.get(table) ?? []) visit(p, [...path, table]);
    order.push(table);
  };
  for (const t of tables) visit(t.name, []);

  const rows = await db.batch<{ line: string }>(
    order.map((t) => {
      const cols = columns.get(t)!;
      const head = `INSERT INTO ${name(t)} (${cols.map(name).join(",")}) VALUES (`;
      const values = cols.flatMap((c, i) => [text(i ? "," : head), `quote(${name(c)})`]);
      return db.prepare(`SELECT ${concat([...values, text(");")])} AS line FROM ${name(t)} ORDER BY rowid`);
    }),
  );
  const parts = ["PRAGMA defer_foreign_keys = on;"];
  const create = new Map(tables.map((t) => [t.name, t.sql]));
  for (const t of order) parts.push(`${create.get(t)};`);
  for (const r of rows) for (const { line } of r.results) parts.push(line);
  for (const o of objects) if (o.type !== "table") parts.push(`${o.sql};`);
  return {
    sql: parts.join("\n") + "\n",
    tables: Object.fromEntries(order.map((t, i) => [t, rows[i].results.length])),
    databaseSize: rows[0]?.meta.size_after ?? 0,
  };
}

async function gzip(bytes: Uint8Array) {
  return new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/**
 * The copy of today's database, if it is not there yet. Called every 10
 * minutes: a failed one is simply made by the next run.
 */
export async function backupDatabase(env: Env, now = new Date()) {
  if (now.getUTCHours() < FROM_HOUR) return "later";
  const today = dayOf(now);
  // The description is written last: with it, the copy is complete.
  if (await env.BACKUPS.head(`db/${today}.json`)) return "done";

  const { sql, tables, databaseSize } = await dumpDatabase(env.DB);
  const bytes = new TextEncoder().encode(sql);
  const packed = await gzip(bytes);
  const sha256 = hex(await crypto.subtle.digest("SHA-256", bytes));
  // Not replaced when a run cut short already wrote it: the bucket's lock
  // refuses that. This one then takes another name, given in the description.
  const key = (await env.BACKUPS.head(`db/${today}.sql.gz`)) ? `db/${today}-${now.getTime()}.sql.gz` : `db/${today}.sql.gz`;
  await env.BACKUPS.put(key, packed, { httpMetadata: { contentType: "application/gzip" } });
  const first = (await env.BACKUPS.list({ prefix: "db/", limit: 10 })).objects.every((o) => !o.key.endsWith(".json"));
  await env.BACKUPS.put(
    `db/${today}.json`,
    JSON.stringify({ key, at: now.toISOString(), sha256, bytes: bytes.length, tables }),
    { httpMetadata: { contentType: "application/json" } },
  );
  if (databaseSize > LARGE_DATABASE) {
    await report(env, "backup.size", "La base devient grande : la sauvegarde doit passer à l’export de Cloudflare.");
  }
  if (first) {
    await report(
      env,
      "backup.first",
      "Première sauvegarde réussie. Ce message montre aussi que les alertes arrivent bien : le prochain ne viendra qu’en cas de problème.",
    );
  }
  return { rows: Object.values(tables).reduce((a, b) => a + b, 0), packed: packed.byteLength };
}

/** Every object under a prefix, in the order of the keys, page by page. */
async function* objects(bucket: R2Bucket, prefix = "") {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    yield* page.objects;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

/**
 * Once a day, compares FILES with its copies: copies what is new, and drops
 * copies whose file has been gone for KEEP_GONE_DAYS. Both lists come sorted,
 * so they are read side by side without holding them in memory.
 */
export async function backupFiles(env: Env, now = new Date(), perRun = FILES_PER_RUN) {
  if (now.getUTCHours() < FROM_HOUR) return "later";
  const today = dayOf(now);
  const state = await env.BACKUPS.get("state/files.json");
  if (state && (await state.json<{ day: string }>()).day === today) return "done";

  const deadline = Date.now() + TIME_PER_RUN_MS;
  // gone/<day>/<key>
  const gone = new Map<string, string>();
  for await (const o of objects(env.BACKUPS, "gone/")) gone.set(o.key.slice("gone/2026-12-25/".length), o.key);
  const limit = dayOf(new Date(now.getTime() - KEEP_GONE_DAYS * DAY));

  const source = objects(env.FILES);
  const copies = objects(env.BACKUPS, "files/");
  let file = (await source.next()).value;
  let copy = (await copies.next()).value;
  const out = { copied: 0, missing: 0, removed: 0, kept: 0 };
  while (file || copy) {
    if (out.copied + out.missing + out.removed >= perRun || Date.now() > deadline) return { ...out, unfinished: true };
    const copyKey = copy?.key.slice("files/".length);
    // R2 sorts keys by their UTF-8 bytes; the keys of Viewzo are plain ASCII.
    if (file && (!copyKey || file.key <= copyKey)) {
      const same = copyKey === file.key;
      if (!same || copy!.size !== file.size) {
        const object = await env.FILES.get(file.key);
        // Deleted since it was listed: nothing to copy.
        if (object) {
          await env.BACKUPS.put(`files/${file.key}`, object.body, { httpMetadata: object.httpMetadata });
          out.copied++;
        }
      } else out.kept++;
      const marker = gone.get(file.key);
      if (marker) await env.BACKUPS.delete(marker);
      file = (await source.next()).value;
      if (same) copy = (await copies.next()).value;
    } else {
      const marker = gone.get(copyKey!);
      if (!marker) {
        await env.BACKUPS.put(`gone/${today}/${copyKey}`, "");
        out.missing++;
      } else if (marker.slice("gone/".length, "gone/2026-12-25".length) < limit) {
        await env.BACKUPS.delete([copy!.key, marker]);
        out.removed++;
      }
      copy = (await copies.next()).value;
    }
  }
  await env.BACKUPS.put("state/files.json", JSON.stringify({ day: today, ...out }));
  // A few files leave every day (drafts nobody used). Many at once is a
  // mistake: someone has KEEP_GONE_DAYS to bring them back.
  const vanished = out.missing + [...gone.values()].filter((k) => k.startsWith(`gone/${today}/`)).length;
  if (vanished > 20 && vanished > out.kept / 4) {
    await report(
      env,
      "backup.vanished",
      `${vanished} fichiers ont disparu depuis hier. Leurs copies restent ${KEEP_GONE_DAYS} jours : voir cloudflare/SAUVEGARDES.md.`,
    );
  }
  return out;
}
