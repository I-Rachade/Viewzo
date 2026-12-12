-- CreateEnum
CREATE TYPE "DeliveryStatus" AS ENUM ('PENDING', 'ACCEPTED', 'PICKED_UP', 'DELIVERED', 'CANCELLED', 'RELEASED');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'MARKET_DELIVERY';

-- AlterTable
ALTER TABLE "MarketInquiry" ADD COLUMN     "buyerName" TEXT,
ADD COLUMN     "buyerPhone" TEXT,
ADD COLUMN     "deliveryAddress" TEXT,
ADD COLUMN     "deliveryLatitude" DOUBLE PRECISION,
ADD COLUMN     "deliveryLongitude" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "Shop" ADD COLUMN     "pickupAddress" TEXT,
ADD COLUMN     "pickupLatitude" DOUBLE PRECISION,
ADD COLUMN     "pickupLongitude" DOUBLE PRECISION,
ADD COLUMN     "zedeka" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "MarketDelivery" (
    "id" TEXT NOT NULL,
    "inquiryId" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "status" "DeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "zedekaCode" TEXT,
    "fee" INTEGER NOT NULL DEFAULT 0,
    "codAmount" INTEGER NOT NULL,
    "cashToCollect" INTEGER NOT NULL DEFAULT 0,
    "courierName" TEXT,
    "reason" TEXT,
    "acceptBy" TIMESTAMP(3),
    "pickedUpAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "creditedAt" TIMESTAMP(3),
    "remittedAt" TIMESTAMP(3),
    "remittedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketDelivery_ref_key" ON "MarketDelivery"("ref");

-- CreateIndex
CREATE INDEX "MarketDelivery_inquiryId_createdAt_idx" ON "MarketDelivery"("inquiryId", "createdAt");

-- CreateIndex
CREATE INDEX "MarketDelivery_status_updatedAt_idx" ON "MarketDelivery"("status", "updatedAt");

-- AddForeignKey
ALTER TABLE "MarketDelivery" ADD CONSTRAINT "MarketDelivery_inquiryId_fkey" FOREIGN KEY ("inquiryId") REFERENCES "MarketInquiry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

