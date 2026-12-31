-- CreateTable
CREATE TABLE "LiveLead" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "liveId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "tiktokUser" TEXT NOT NULL,
    "nickname" TEXT NOT NULL,
    "intent" TEXT NOT NULL,
    "items" JSONB NOT NULL DEFAULT [],
    "total" INTEGER,
    "reply" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "phoneSeen" BOOLEAN NOT NULL DEFAULT false,
    "firstAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "LiveComment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "liveId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "leadId" TEXT,
    "externalId" TEXT NOT NULL,
    "tiktokUser" TEXT NOT NULL,
    "nickname" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "intent" TEXT,
    "by" TEXT,
    "at" DATETIME NOT NULL,
    CONSTRAINT "LiveComment_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "LiveLead" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "OpsAlert" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "message" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "toldCount" INTEGER NOT NULL DEFAULT 0,
    "firstAt" DATETIME NOT NULL,
    "lastAt" DATETIME NOT NULL,
    "toldAt" DATETIME
);

-- CreateIndex
CREATE UNIQUE INDEX "LiveLead_code_key" ON "LiveLead"("code");

-- CreateIndex
CREATE INDEX "LiveLead_liveId_lastAt_idx" ON "LiveLead"("liveId", "lastAt");

-- CreateIndex
CREATE UNIQUE INDEX "LiveLead_sessionId_tiktokUser_key" ON "LiveLead"("sessionId", "tiktokUser");

-- CreateIndex
CREATE INDEX "LiveComment_liveId_at_idx" ON "LiveComment"("liveId", "at");

-- CreateIndex
CREATE INDEX "LiveComment_sessionId_at_idx" ON "LiveComment"("sessionId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "LiveComment_sessionId_externalId_key" ON "LiveComment"("sessionId", "externalId");
