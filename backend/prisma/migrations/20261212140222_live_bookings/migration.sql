-- AlterEnum
ALTER TYPE "LiveMode" ADD VALUE 'BOOKING';

-- AlterTable
ALTER TABLE "LiveRate" ADD COLUMN     "bookingCommission" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN     "bookingMaxRate" INTEGER NOT NULL DEFAULT 100000,
ADD COLUMN     "bookingMinRate" INTEGER NOT NULL DEFAULT 2000;

-- AlterTable
ALTER TABLE "LiveSale" ADD COLUMN     "commissionPct" INTEGER,
ADD COLUMN     "hourlyRate" INTEGER,
ADD COLUMN     "respondBy" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "LiveSession" ADD COLUMN     "lastSeenAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "LiveAvailability" (
    "userId" TEXT NOT NULL,
    "hourlyRate" INTEGER NOT NULL,
    "windows" JSONB NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LiveAvailability_pkey" PRIMARY KEY ("userId")
);

-- AddForeignKey
ALTER TABLE "LiveAvailability" ADD CONSTRAINT "LiveAvailability_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
