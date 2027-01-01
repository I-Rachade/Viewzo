-- CreateTable
CREATE TABLE "BrandAppeal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "creatorId" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" DATETIME NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "deciderId" TEXT,
    "decisionReason" TEXT,
    "closedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- AlterTable: added columns only. Never a table rebuild here: D1 keeps the
-- foreign keys on, and dropping BrandAccountOrder would cascade to its accounts.
ALTER TABLE "BrandAccountOrder" ADD COLUMN "vat" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "BrandAccountOrder" ADD COLUMN "sector" TEXT;
ALTER TABLE "BrandAccountOrder" ADD COLUMN "licenseNumber" TEXT;
ALTER TABLE "BrandAccountOrder" ADD COLUMN "loginChoice" TEXT NOT NULL DEFAULT 'BRAND';
ALTER TABLE "BrandAccountOrder" ADD COLUMN "loginEmail" TEXT;
ALTER TABLE "BrandAccountOrder" ADD COLUMN "loginPhone" TEXT;
ALTER TABLE "BrandAccountOrder" ADD COLUMN "endRequestedAt" DATETIME;
ALTER TABLE "BrandAccountOrder" ADD COLUMN "settledAt" DATETIME;
ALTER TABLE "BrandAccount" ADD COLUMN "brandEmail" TEXT;
ALTER TABLE "BrandAccount" ADD COLUMN "brandPhone" TEXT;

-- CreateIndex
CREATE INDEX "BrandAppeal_status_createdAt_idx" ON "BrandAppeal"("status", "createdAt");

-- CreateIndex
CREATE INDEX "BrandAppeal_creatorId_createdAt_idx" ON "BrandAppeal"("creatorId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BrandAppeal_entity_entityId_key" ON "BrandAppeal"("entity", "entityId");
