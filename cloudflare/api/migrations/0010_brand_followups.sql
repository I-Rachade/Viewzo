-- AlterTable
ALTER TABLE "BrandAccount" ADD COLUMN "warmupResumedAt" DATETIME;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN "buyerCountry" TEXT;
ALTER TABLE "Invoice" ADD COLUMN "buyerEmail" TEXT;
ALTER TABLE "Invoice" ADD COLUMN "buyerName" TEXT;

-- One open post per account and window. Prisma cannot describe a partial
-- index, so it lives only here: two schedulers racing on the same window
-- now fail in the database, not just in the code.
CREATE UNIQUE INDEX "BrandPost_open_window_key" ON "BrandPost"("accountId", "windowStart") WHERE "status" IN ('QUEUED', 'RELEASED', 'LATE') AND "windowStart" IS NOT NULL;
