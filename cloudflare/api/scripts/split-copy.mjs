// Several D1 bases (step 5 of the audit): splits a copy of the common base
// (the SQL of `wrangler d1 export`, or db/<day>.sql.gz of src/backup.ts once
// unzipped) into one SQL file per base, for the switch to SHARDS=on:
//
//   node scripts/split-copy.mjs [--only-new] <copy.sql> <out-dir> [SHARD_MAP]
//
// writes <out-dir>/accounts-0.sql … accounts-7.sql (User, Session, codes…
// of the accounts of each base, prisma/bases.json "comptes"), flux.sql
// (comments, buyers and alerts of the lives, "flux") and counts.json: the
// number of rows per base and table, nothing personal. Every line is an
// upsert: the files can run twice, and a second copy made later brings a base
// up to date.
//
// Rows go where src/shards.ts looks for them: by bucketOf(userId), of the
// account id for User, of the target (phone or e-mail) for OtpChallenge.
// Only the columns the base has are copied (migrations-comptes, migrations-flux).
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ACCOUNT_BASES, baseOfBucket, bucketOf } from "./buckets.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
// --only-new: rows the bases already have are left as they are (once they are on).
const onlyNew = args[0] === "--only-new";
const [copyFile, outDir, shardMap] = onlyNew ? args.slice(1) : args;
if (!copyFile || !outDir) {
  console.error("usage: node scripts/split-copy.mjs [--only-new] <copy.sql> <out-dir> [SHARD_MAP]");
  process.exit(2);
}
const bases = JSON.parse(readFileSync(`${root}prisma/bases.json`, "utf8"));

/** An empty base with the tables of a migrations folder, to read their columns. */
function schemaOf(folder) {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(`${root}${folder}`).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(`${root}${folder}/${f}`, "utf8"));
  }
  return (table) => db.prepare(`PRAGMA table_info("${table}")`).all();
}

const source = new DatabaseSync(":memory:");
source.exec("PRAGMA foreign_keys = OFF");
source.exec(readFileSync(copyFile, "utf8").replace(/^PRAGMA defer_foreign_keys\s*=\s*\w+;$/gim, ""));
const sourceColumns = (table) => source.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
const q = (n) => `"${n.replaceAll('"', '""')}"`;

/** The INSERT lines of a table, each with the key that picks its base. */
function* lines(table, targetColumns, keyColumn) {
  const have = new Set(sourceColumns(table));
  if (!have.size) return;
  const target = targetColumns(table).filter((c) => have.has(c.name));
  const cols = target.map((c) => c.name);
  // The key is left alone: changing it, even to itself, checks the rows that point to it.
  const rest = target.filter((c) => !c.pk).map((c) => c.name);
  const head = `INSERT INTO ${q(table)} (${cols.map(q).join(",")}) VALUES (`;
  // An upsert, not INSERT OR REPLACE: a replaced User would take its sessions
  // with it (ON DELETE CASCADE).
  // The key is named: a clash on another unique column (an e-mail…) stops the
  // import instead of overwriting another row.
  const key = target.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => q(c.name));
  const tail = onlyNew
    ? `) ON CONFLICT DO NOTHING;`
    : `) ON CONFLICT (${key.join(",")}) DO UPDATE SET ${rest.map((c) => `${q(c)} = excluded.${q(c)}`).join(", ")};`;
  const values = cols.map((c) => `quote(${q(c)})`).join(` || ',' || `);
  const sql = `SELECT ${values} AS v${keyColumn ? `, ${q(keyColumn)} AS k` : ""} FROM ${q(table)} ORDER BY rowid`;
  for (const row of source.prepare(sql).iterate()) yield { line: `${head}${row.v}${tail}`, key: row.k };
}

mkdirSync(outDir, { recursive: true });
const counts = {};
const out = Array.from({ length: ACCOUNT_BASES }, () => ["PRAGMA defer_foreign_keys = on;"]);
const comptes = schemaOf("migrations-comptes");
const keyOf = { User: "id", OtpChallenge: "target" };
// User first: the other tables point to it.
for (const table of ["User", ...bases.comptes.filter((t) => t !== "User")]) {
  for (const { line, key } of lines(table, comptes, keyOf[table] ?? "userId")) {
    const n = baseOfBucket(shardMap, bucketOf(String(key)));
    out[n].push(line);
    const c = (counts[`accounts-${n}`] ??= {});
    c[table] = (c[table] ?? 0) + 1;
  }
}
out.forEach((l, n) => writeFileSync(`${outDir}/accounts-${n}.sql`, l.join("\n") + "\n", { mode: 0o600 }));

const flux = schemaOf("migrations-flux");
const feed = ["PRAGMA defer_foreign_keys = on;"];
// Buyers before the comments that point to them.
for (const table of ["LiveLead", ...bases.flux.filter((t) => t !== "LiveLead")]) {
  for (const { line } of lines(table, flux)) {
    feed.push(line);
    const c = (counts.flux ??= {});
    c[table] = (c[table] ?? 0) + 1;
  }
}
writeFileSync(`${outDir}/flux.sql`, feed.join("\n") + "\n", { mode: 0o600 });
writeFileSync(`${outDir}/counts.json`, JSON.stringify(counts, null, 2) + "\n");
console.log(
  Object.entries(counts)
    .map(([base, t]) => `${base}: ${Object.values(t).reduce((a, b) => a + b, 0)} rows`)
    .join(", "),
);
