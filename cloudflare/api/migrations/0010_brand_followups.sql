-- AlterTable
ALTER TABLE "BrandAccount" ADD COLUMN "warmupResumedAt" DATETIME;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN "buyerCountry" TEXT;
ALTER TABLE "Invoice" ADD COLUMN "buyerEmail" TEXT;
ALTER TABLE "Invoice" ADD COLUMN "buyerName" TEXT;
