-- AlterTable
ALTER TABLE "MarketReport" ADD COLUMN "answer" TEXT;
ALTER TABLE "MarketReport" ADD COLUMN "answeredAt" DATETIME;
ALTER TABLE "MarketReport" ADD COLUMN "askedAt" DATETIME;
ALTER TABLE "MarketReport" ADD COLUMN "question" TEXT;

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN "heldAt" DATETIME;
ALTER TABLE "Payment" ADD COLUMN "holdReason" TEXT;

-- CreateTable
CREATE TABLE "StaffNote" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "authorId" TEXT,
    "body" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StaffNote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "StaffNote_userId_createdAt_idx" ON "StaffNote"("userId", "createdAt");
