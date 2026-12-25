// Writes the next D1 migration from prisma/schema.prisma:
//
//   npm run db:new -- referrals     -> migrations/0004_referrals.sql
//   npm run db:check                fails when the schema and the migrations differ
//
// The migrations are played into an empty local SQLite file and Prisma
// compares it with the schema. Nothing talks to Cloudflare. Read the SQL
// before committing it: Prisma knows neither the triggers (0002) nor how to
// fill a new column from old rows.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));
const [arg] = process.argv.slice(2);
const checkOnly = arg === "--check";
if (!checkOnly && !/^[a-z0-9_]+$/.test(arg ?? "")) {
  console.error("Give a short name: npm run db:new -- referrals");
  process.exit(1);
}

const files = readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort();
files.forEach((f, i) => {
  if (Number(f.slice(0, 4)) !== i + 1) throw new Error(`migrations/${f}: number ${i + 1} expected`);
});
// The file prisma.config.ts points to.
rmSync(".scratch.db", { force: true });
const db = new DatabaseSync(".scratch.db");
for (const f of files) db.exec(readFileSync(`migrations/${f}`, "utf8"));
db.close();

const diff = spawnSync(
  "npx",
  ["prisma", "migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--script", "--exit-code"],
  { encoding: "utf8" },
);
rmSync(".scratch.db", { force: true });
// 0: no difference, 2: there is one, anything else: Prisma failed.
if (diff.status !== 0 && diff.status !== 2) {
  console.error(diff.stderr || diff.stdout);
  process.exit(1);
}
if (checkOnly) {
  if (diff.status === 2) {
    console.error(`prisma/schema.prisma and migrations/ differ. Run: npm run db:new -- short_name\n\n${diff.stdout}`);
    process.exit(1);
  }
  console.log(`Schema and ${files.length} migrations agree`);
} else if (diff.status === 0) {
  console.log("Nothing to write: the schema and the migrations agree");
} else {
  const out = `migrations/${String(files.length + 1).padStart(4, "0")}_${arg}.sql`;
  writeFileSync(out, diff.stdout);
  console.log(`${out}\n\n${diff.stdout}`);
}
