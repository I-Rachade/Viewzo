// Checks a D1 filled by scripts/import-beta.sh against the PostgreSQL copy it
// came from: same number of rows in every table, same money per transaction
// type and status, and the wallet guards back in place. Prints no row
// contents and no amounts (the CI logs of this repository are public).
//
//   node scripts/verify-beta.mjs build/import --local|--remote
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [dir, where] = process.argv.slice(2);
assert.ok(where === "--local" || where === "--remote", "pass --local or --remote");
const expected = JSON.parse(readFileSync(join(dir, "import.sql.counts.json"), "utf8"));
const money = JSON.parse(readFileSync(join(dir, "money.json"), "utf8")) ?? [];

function d1(sql) {
  const name = process.env.D1_NAME ?? "viewzo-beta";
  const args = ["wrangler", "d1", "execute", name, "--env", process.env.D1_ENV ?? "beta", where, "--json", "--command", sql];
  if (where === "--local") args.push("--persist-to", join(dir, "state"));
  const out = execFileSync("npx", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return JSON.parse(out)[0].results;
}

// 1. Every table, same row count (in groups: D1 limits the terms of a query).
const tables = Object.keys(expected);
const counted = {};
for (let i = 0; i < tables.length; i += 40) {
  const part = tables.slice(i, i + 40);
  Object.assign(counted, d1(`SELECT ${part.map((t) => `(SELECT COUNT(*) FROM "${t}") AS "${t}"`).join(", ")}`)[0]);
}
const wrong = tables.filter((t) => counted[t] !== expected[t]);
if (wrong.length) {
  console.error(`Row counts differ in: ${wrong.join(", ")}`);
  process.exit(1);
}
const total = Object.values(expected).reduce((a, b) => a + b, 0);

// Foreign keys: the local D1 does not enforce them while importing, the
// remote one does at the end of the import. Only table names are printed.
const broken = {};
for (const r of d1(`PRAGMA foreign_key_check`)) {
  const k = `${r.table} -> ${r.parent}`;
  broken[k] = (broken[k] ?? 0) + 1;
}
if (Object.keys(broken).length) {
  console.error("Rows pointing to missing rows:");
  for (const [k, n] of Object.entries(broken)) console.error(`  ${k}: ${n}`);
  process.exit(1);
}

// 2. Same money, per transaction type and status.
const d1Money = d1(
  `SELECT "type", "status", COUNT(*) AS n, COALESCE(SUM("amount"), 0) AS total FROM "Transaction" GROUP BY 1, 2 ORDER BY 1, 2`,
);
// The repository is public, so its CI logs are too: amounts are compared,
// never printed.
const key = (rows) => JSON.stringify(rows.map((r) => [r.type, r.status, r.n, Number(r.total)]));
if (key(d1Money) !== key(money)) {
  console.error("Transactions per type and status differ between PostgreSQL and D1");
  process.exit(1);
}

// 3. The wallet guards are back.
const triggers = d1(`SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name`).map((r) => r.name);
for (const name of ["Payment_final_status", "Transaction_no_overdraft"]) assert.ok(triggers.includes(name), `trigger ${name}`);

const where_ = where === "--local" ? "local D1" : `D1 ${process.env.D1_NAME ?? "viewzo-beta"}`;
console.log(`${where_}: ${total} rows in ${tables.length} tables match PostgreSQL; money per type and status matches; wallet guards in place`);
