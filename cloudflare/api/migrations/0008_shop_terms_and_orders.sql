-- AlterTable
ALTER TABLE "MarketInquiry" ADD COLUMN "cancelledAt" DATETIME;
ALTER TABLE "MarketInquiry" ADD COLUMN "handedOverAt" DATETIME;

-- AlterTable
ALTER TABLE "Shop" ADD COLUMN "deliveryDelay" TEXT;
ALTER TABLE "Shop" ADD COLUMN "deliveryInfo" TEXT;
ALTER TABLE "Shop" ADD COLUMN "exchangePolicy" TEXT;
ALTER TABLE "Shop" ADD COLUMN "hours" TEXT;
