// Writes the SQL that adds simulated accounts to the beta, for the load test
// of step 1 (k6, see README.md). Every account has the same password and an
// address under loadtest.invalid, a domain that cannot receive mail;
// cleanup.sql removes them all.
//
//   node seed.mjs 100000 > /tmp/seed.sql
import { randomBytes, randomUUID, scryptSync } from "node:crypto";

const count = Number(process.argv[2] ?? 100000);
const password = process.env.LOADTEST_PASSWORD ?? "charge-viewzo-2026";
// Same format and cost as cloudflare/api/src/password.ts.
const salt = randomBytes(16);
const key = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const hash = `scrypt$16384$8$1$${salt.toString("base64")}$${key.toString("base64")}`;
const now = new Date().toISOString().replace("Z", "+00:00");
const q = (s) => `'${String(s).replaceAll("'", "''")}'`;

const out = [];
// D1 refuses a statement over 100 000 bytes: about 500 bytes a row.
const BATCH = 80;
for (let start = 0; start < count; start += BATCH) {
  const users = [];
  const profiles = [];
  for (let i = start; i < Math.min(count, start + BATCH); i++) {
    const id = randomUUID();
    // Ranks far after every real account of the beta.
    users.push(
      `(${q(id)}, ${q(`charge-${i}@loadtest.invalid`)}, ${q(now)}, ${q(hash)}, 'TG', ${1_000_000 + i}, '2026-12-28', ${q(now)}, ${q(now)}, ${q(now)}, ${q(`Charge ${i}`)})`,
    );
    profiles.push(`(${q(randomUUID())}, ${q(id)}, 'CREATOR', 1, ${q(now)})`);
  }
  out.push(
    `INSERT INTO "User" ("id","email","emailVerifiedAt","passwordHash","country","priorityRank","termsVersion","termsAcceptedAt","createdAt","updatedAt","firstName") VALUES ${users.join(",")};`,
    `INSERT INTO "UserProfile" ("id","userId","type","level","createdAt") VALUES ${profiles.join(",")};`,
  );
}
process.stdout.write(out.join("\n") + "\n");
