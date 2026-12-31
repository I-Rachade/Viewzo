import { report } from "./alerts";
import type { Env } from "./env";
import { ACCOUNT_BASES, accountBinding, shardsOn } from "./shards";

// Daily copies in a second, private R2 bucket (BACKUPS), made by the Worker
// itself, so no data goes through GitHub:
//
//   db/2026-12-25.sql.gz   the whole database as SQL, ready for an empty D1
//   db/2026-12-25.json     what it holds: number of rows per table, SHA-256
//   files/<key>            a copy of every file of the FILES bucket
//   gone/2026-12-25/<key>  since when a copied file is missing in FILES
//   state/files.json       last day on which every file was compared
//   state/export.json      an export of D1 still being prepared (see below)
//
// Two ways to make db/<day>.sql.gz:
// - with D1_EXPORT_TOKEN, CLOUDFLARE_ACCOUNT_ID and D1_DATABASE_ID set, the
//   Worker asks Cloudflare's own export (REST API) and streams the result into
//   the bucket: no size limit from the Worker's memory. The export locks the
//   database while it runs, hence the quiet hours below. It can take longer
//   than one run: the next run (10 minutes later) asks again with the bookmark
//   kept in state/export.json.
// - without them, dumpDatabase() below, in the Worker's memory (128 MB), which
//   only suits a small database.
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
  // A base not yet migrated: an empty copy, as D1 refuses an empty batch.
  if (!tables.length) return { sql: "PRAGMA defer_foreign_keys = on;\n", tables: {}, databaseSize: 0 };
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
  if (env.D1_EXPORT_TOKEN && env.CLOUDFLARE_ACCOUNT_ID && env.D1_DATABASE_ID) return exportDatabase(env, now);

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
    await report(
      env,
      "backup.size",
      "La base devient grande : pose D1_EXPORT_TOKEN et D1_DATABASE_ID pour passer à l’export de Cloudflare (cloudflare/SAUVEGARDES.md).",
    );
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

/**
 * With SHARDS on (src/shards.ts), the copies of the other bases, next to the
 * common one and with the same rules: db/<day>.accounts-<n>.sql.gz and .json
 * for each account base, db/<day>.flux.sql.gz and .json for the feed. Built in
 * the Worker's memory: an account base holds an eighth of the accounts. One
 * base per run at most beside the common copy; the next runs do the rest.
 */
export async function backupBases(env: Env, now = new Date()) {
  if (!shardsOn(env) || now.getUTCHours() < FROM_HOUR) return "later";
  const today = dayOf(now);
  const bases: [string, D1Database | undefined][] = [
    ...Array.from({ length: ACCOUNT_BASES }, (_, n) => [`accounts-${n}`, env[accountBinding(n)]] as [string, D1Database | undefined]),
    ["flux", env.FEED],
  ];
  for (const [name, d1] of bases) {
    if (!d1) throw new Error(`SHARDS=on but the base ${name} is not bound`);
    if (await env.BACKUPS.head(`db/${today}.${name}.json`)) continue;
    const { sql, tables, databaseSize } = await dumpDatabase(d1);
    const bytes = new TextEncoder().encode(sql);
    const packed = await gzip(bytes);
    const sha256 = hex(await crypto.subtle.digest("SHA-256", bytes));
    const base = `db/${today}.${name}`;
    const key = (await env.BACKUPS.head(`${base}.sql.gz`)) ? `${base}-${now.getTime()}.sql.gz` : `${base}.sql.gz`;
    await env.BACKUPS.put(key, packed, { httpMetadata: { contentType: "application/gzip" } });
    await env.BACKUPS.put(`${base}.json`, JSON.stringify({ key, at: now.toISOString(), sha256, bytes: bytes.length, tables, base: name }), {
      httpMetadata: { contentType: "application/json" },
    });
    if (databaseSize > LARGE_DATABASE) {
      await report(env, `backup.size.${name}`, `La base ${name} devient grande pour une copie faite en mémoire (cloudflare/SAUVEGARDES.md).`);
    }
    return name;
  }
  return "done";
}

interface ExportAnswer {
  success?: boolean;
  errors?: { message?: string }[];
  result?: { at_bookmark?: string; status?: string; signed_url?: string; error?: string };
}

const EXPORT_STATE = "state/export.json";
// R2 wants every part but the last at least 5 MiB.
const PART_BYTES = 10 * 1024 * 1024;

/** Counts the INSERT lines of each table and the bytes, as they stream by. */
function counter() {
  const tables: Record<string, number> = {};
  let bytes = 0;
  let rest = "";
  const decoder = new TextDecoder();
  const count = (line: string) => {
    const m = /^INSERT INTO (?:"((?:[^"]|"")+)"|([A-Za-z_][\w]*))/.exec(line);
    if (m) {
      const t = m[1]?.replaceAll('""', '"') ?? m[2];
      tables[t] = (tables[t] ?? 0) + 1;
    }
  };
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop() ?? "";
      lines.forEach(count);
      controller.enqueue(chunk);
    },
    flush() {
      count(rest + decoder.decode());
    },
  });
  return { stream, tables, bytes: () => bytes };
}

/** Streams a body into the bucket, gzipped, in parts: never whole in memory. */
async function putGzipped(bucket: R2Bucket, key: string, body: ReadableStream<Uint8Array>) {
  const upload = await bucket.createMultipartUpload(key, { httpMetadata: { contentType: "application/gzip" } });
  try {
    const parts: R2UploadedPart[] = [];
    const reader = body.pipeThrough(new CompressionStream("gzip")).getReader();
    let chunks: Uint8Array[] = [];
    let size = 0;
    const send = async () => {
      const part = new Uint8Array(size);
      let at = 0;
      for (const c of chunks) {
        part.set(c, at);
        at += c.byteLength;
      }
      parts.push(await upload.uploadPart(parts.length + 1, part));
      chunks = [];
      size = 0;
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
      if (size >= PART_BYTES) await send();
    }
    if (size || !parts.length) await send();
    await upload.complete(parts);
    return parts.length;
  } catch (e) {
    await upload.abort().catch(() => undefined);
    throw e;
  }
}

/**
 * Today's copy through Cloudflare's export of D1. Answers "exporting" while
 * Cloudflare prepares the file; the next run picks it up.
 */
export async function exportDatabase(env: Env, now = new Date()) {
  const today = dayOf(now);
  const saved = await env.BACKUPS.get(EXPORT_STATE);
  const state = saved ? await saved.json<{ day: string; bookmark: string }>() : undefined;
  const bookmark = state?.day === today ? state.bookmark : undefined;

  const url = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/d1/database/${env.D1_DATABASE_ID}/export`;
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${env.D1_EXPORT_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(bookmark ? { output_format: "polling", current_bookmark: bookmark } : { output_format: "polling" }),
  });
  const answer = (await res.json().catch(() => ({}))) as ExportAnswer;
  const result = answer.result;
  if (!res.ok || answer.success === false || !result || result.status === "error") {
    await env.BACKUPS.delete(EXPORT_STATE);
    throw new Error(`D1 export ${res.status}: ${result?.error ?? answer.errors?.[0]?.message ?? "no answer"}`);
  }
  if (!result.signed_url) {
    const next = result.at_bookmark ?? bookmark;
    if (!next) throw new Error("D1 export: no bookmark to follow");
    await env.BACKUPS.put(EXPORT_STATE, JSON.stringify({ day: today, bookmark: next }));
    return "exporting";
  }

  const dump = await fetch(result.signed_url);
  if (!dump.ok || !dump.body) throw new Error(`D1 export download ${dump.status}`);
  const counted = counter();
  const [toHash, toStore] = dump.body.pipeThrough(counted.stream).tee();
  const digest = new crypto.DigestStream("SHA-256");
  const hashing = toHash.pipeTo(digest);
  // Not replaced when a run cut short already wrote it: the bucket's lock
  // refuses that. This one then takes another name, given in the description.
  const key = (await env.BACKUPS.head(`db/${today}.sql.gz`)) ? `db/${today}-${now.getTime()}.sql.gz` : `db/${today}.sql.gz`;
  const parts = await putGzipped(env.BACKUPS, key, toStore);
  await hashing;
  const sha256 = hex(await digest.digest);
  const first = (await env.BACKUPS.list({ prefix: "db/", limit: 10 })).objects.every((o) => !o.key.endsWith(".json"));
  await env.BACKUPS.put(
    `db/${today}.json`,
    JSON.stringify({ key, at: now.toISOString(), sha256, bytes: counted.bytes(), tables: counted.tables, source: "d1-export" }),
    { httpMetadata: { contentType: "application/json" } },
  );
  await env.BACKUPS.delete(EXPORT_STATE);
  if (first) {
    await report(
      env,
      "backup.first",
      "Première sauvegarde réussie. Ce message montre aussi que les alertes arrivent bien : le prochain ne viendra qu’en cas de problème.",
    );
  }
  return { rows: Object.values(counted.tables).reduce((a, b) => a + b, 0), parts };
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
