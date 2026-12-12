-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'LIVE_REMINDER';

-- AlterTable
ALTER TABLE "LiveSale" ADD COLUMN     "hiddenAt" TIMESTAMP(3),
ADD COLUMN     "hiddenReason" TEXT,
ADD COLUMN     "public" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "MarketInquiry" ADD COLUMN     "sessionId" TEXT;

-- CreateTable
CREATE TABLE "LiveReminder" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LiveReminder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LiveReminder_sentAt_sessionId_idx" ON "LiveReminder"("sentAt", "sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "LiveReminder_sessionId_userId_key" ON "LiveReminder"("sessionId", "userId");

-- CreateIndex
CREATE INDEX "MarketInquiry_sessionId_idx" ON "MarketInquiry"("sessionId");

-- AddForeignKey
ALTER TABLE "MarketInquiry" ADD CONSTRAINT "MarketInquiry_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "LiveSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LiveReminder" ADD CONSTRAINT "LiveReminder_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "LiveSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LiveReminder" ADD CONSTRAINT "LiveReminder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
