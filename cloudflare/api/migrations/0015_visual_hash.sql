-- AlterTable
ALTER TABLE "PostProof" ADD COLUMN "visualHash" TEXT;

-- CreateTable
CREATE TABLE "VisualHashBand" (
    "value" TEXT NOT NULL,
    "proofId" TEXT NOT NULL,

    PRIMARY KEY ("value", "proofId"),
    CONSTRAINT "VisualHashBand_proofId_fkey" FOREIGN KEY ("proofId") REFERENCES "PostProof" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "VisualHashBand_proofId_idx" ON "VisualHashBand"("proofId");
