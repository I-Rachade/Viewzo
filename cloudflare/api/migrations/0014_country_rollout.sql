-- AlterTable
ALTER TABLE "AllowedCountry" ADD COLUMN "openedAt" DATETIME;

-- CreateTable
CREATE TABLE "CountryWaitlist" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "country" TEXT NOT NULL,
    "contact" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notifiedAt" DATETIME
);

-- CreateIndex
CREATE INDEX "CountryWaitlist_country_notifiedAt_idx" ON "CountryWaitlist"("country", "notifiedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CountryWaitlist_country_contact_key" ON "CountryWaitlist"("country", "contact");

-- Countries open today count as opened when they were added.
UPDATE "AllowedCountry" SET "openedAt" = "createdAt" WHERE "enabled" = 1;
