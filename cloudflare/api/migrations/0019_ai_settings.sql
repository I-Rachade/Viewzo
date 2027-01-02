-- Back-office switches for each use of the AI (src/ai-settings.ts).
-- No row means on: only what a super admin switched off is written.
-- CreateTable
CREATE TABLE "AiSetting" (
    "feature" TEXT NOT NULL PRIMARY KEY,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updatedBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
