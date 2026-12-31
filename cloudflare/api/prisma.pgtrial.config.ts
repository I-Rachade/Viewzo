import { defineConfig } from "prisma/config";

// PostgreSQL trial only (scripts/pg-trial-schema.mjs, src/pg-trial.ts).
export default defineConfig({
  schema: "prisma/schema.pg.prisma",
  datasource: { url: process.env.PG_TRIAL_URL ?? "postgresql://localhost/trial" },
});
