// PostgreSQL trial (step 5 of the audit, src/pg-trial.ts): writes
// prisma/schema.pg.prisma, the same tables with PostgreSQL as provider.
// The workflow then generates the Prisma client from it (in place of the D1
// one, for the trial build only) and the SQL that creates the tables.
//
//   node scripts/pg-trial-schema.mjs
import { readFileSync, writeFileSync } from "node:fs";

const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
const pg = schema.replace(/datasource db \{\s*provider = "sqlite"\s*\}/, 'datasource db {\n  provider = "postgresql"\n}');
if (pg === schema) throw new Error("datasource block not found in prisma/schema.prisma");
writeFileSync(new URL("../prisma/schema.pg.prisma", import.meta.url), pg);
