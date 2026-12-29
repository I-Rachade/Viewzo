-- DropIndex
DROP INDEX "CampaignFile_key_key";

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN "copiedFromId" TEXT;

-- CreateIndex
CREATE INDEX "Campaign_copiedFromId_idx" ON "Campaign"("copiedFromId");

-- CreateIndex
CREATE INDEX "CampaignFile_key_idx" ON "CampaignFile"("key");
