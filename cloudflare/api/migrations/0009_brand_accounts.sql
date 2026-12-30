-- AlterTable
ALTER TABLE "CreatorSkills" ADD COLUMN "ageRange" TEXT;
ALTER TABLE "CreatorSkills" ADD COLUMN "gender" TEXT;

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN "brandOrderId" TEXT;

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN "brandAccountId" TEXT;
ALTER TABLE "Transaction" ADD COLUMN "brandOrderId" TEXT;
ALTER TABLE "Transaction" ADD COLUMN "brandPostId" TEXT;
ALTER TABLE "Transaction" ADD COLUMN "payKey" TEXT;

-- CreateTable
CREATE TABLE "BrandAccountOrder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "months" INTEGER NOT NULL DEFAULT 1,
    "monthlyBudget" INTEGER,
    "advertiserId" TEXT NOT NULL,
    "brandName" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "formula" TEXT NOT NULL DEFAULT 'PARTNER',
    "plan" TEXT NOT NULL DEFAULT 'TRIAL',
    "payMode" TEXT NOT NULL DEFAULT 'PER_POST',
    "country" TEXT NOT NULL,
    "cities" TEXT NOT NULL DEFAULT '[]',
    "quantity" INTEGER NOT NULL,
    "niche" TEXT,
    "keywords" TEXT NOT NULL DEFAULT '[]',
    "language" TEXT NOT NULL DEFAULT 'fr',
    "targeting" TEXT,
    "whatsapp" TEXT,
    "budget" INTEGER NOT NULL DEFAULT 0,
    "fundedAt" DATETIME,
    "spent" INTEGER NOT NULL DEFAULT 0,
    "refunded" INTEGER NOT NULL DEFAULT 0,
    "contractVersion" TEXT,
    "contractAcceptedAt" DATETIME,
    "contractIp" TEXT,
    "salesGoal" INTEGER,
    "brandVoice" TEXT,
    "eveningWindow" BOOLEAN NOT NULL DEFAULT false,
    "postsPerDay" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "statusReason" TEXT,
    "startsAt" DATETIME,
    "endsAt" DATETIME,
    "completedAt" DATETIME,
    "reportSentAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BrandAccountOrder_advertiserId_fkey" FOREIGN KEY ("advertiserId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BrandAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orderId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "formula" TEXT NOT NULL DEFAULT 'PARTNER',
    "mode" TEXT NOT NULL DEFAULT 'CREATE',
    "country" TEXT NOT NULL,
    "city" TEXT,
    "creatorId" TEXT,
    "handle" TEXT,
    "handleKey" TEXT,
    "displayName" TEXT,
    "bio" TEXT,
    "photoKey" TEXT,
    "link" TEXT,
    "loginEmail" TEXT NOT NULL,
    "verificationCode" TEXT NOT NULL,
    "socialAccountId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "statusReason" TEXT,
    "health" INTEGER,
    "pausedAt" DATETIME,
    "pauseReason" TEXT,
    "countFrom" DATETIME,
    "inviteUrl" TEXT,
    "replacedById" TEXT,
    "warmupStartedAt" DATETIME,
    "activatedAt" DATETIME,
    "closedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BrandAccount_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "BrandAccountOrder" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BrandAccountOperator" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "creationPay" INTEGER NOT NULL DEFAULT 0,
    "warmupDayPay" INTEGER NOT NULL DEFAULT 0,
    "postPay" INTEGER NOT NULL DEFAULT 0,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" DATETIME,
    "endReason" TEXT,
    "endNote" TEXT,
    CONSTRAINT "BrandAccountOperator_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "BrandAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BrandAccountOperator_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "WarmupSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "day" INTEGER NOT NULL,
    "localDate" TEXT NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" DATETIME,
    "minutes" INTEGER,
    "videoKey" TEXT,
    "feedKey" TEXT,
    "status" TEXT NOT NULL DEFAULT 'STARTED',
    "reviewerId" TEXT,
    "reason" TEXT,
    "decidedAt" DATETIME,
    CONSTRAINT "WarmupSession_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "BrandAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BrandContent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orderId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "fileKeys" TEXT NOT NULL DEFAULT '[]',
    "caption" TEXT,
    "sound" TEXT,
    "aiGenerated" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "statusReason" TEXT,
    "approvedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BrandContent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "BrandAccountOrder" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ContentVariant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "contentId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "language" TEXT,
    "hook" TEXT,
    "subtitles" TEXT,
    "caption" TEXT,
    "fileKeys" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    CONSTRAINT "ContentVariant_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "BrandContent" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BrandPost" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "contentId" TEXT,
    "variantId" TEXT,
    "dedupeKey" TEXT,
    "city" TEXT,
    "localDay" TEXT,
    "creatorId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "statusReason" TEXT,
    "windowStart" DATETIME,
    "windowEnd" DATETIME,
    "releasedAt" DATETIME,
    "publishedAt" DATETIME,
    "lateAt" DATETIME,
    "lateMinutes" INTEGER,
    "remindedAt" DATETIME,
    "remindedWaAt" DATETIME,
    "url" TEXT,
    "brandedFlag" BOOLEAN NOT NULL DEFAULT false,
    "aiLabelFlag" BOOLEAN NOT NULL DEFAULT false,
    "checkResult" TEXT,
    "checkReasons" TEXT,
    "repliesUntil" DATETIME,
    "replies" INTEGER NOT NULL DEFAULT 0,
    "countsUntil" DATETIME,
    "estimatedEarning" INTEGER,
    "estimatedAt" DATETIME,
    "judgedAt" DATETIME,
    "judgedViews" INTEGER,
    "breakoutAt" DATETIME,
    "views" INTEGER NOT NULL DEFAULT 0,
    "earned" INTEGER NOT NULL DEFAULT 0,
    "cost" INTEGER NOT NULL DEFAULT 0,
    "replacedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BrandPost_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "BrandAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BrandPost_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ContentVariant" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ProfileChange" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "reason" TEXT,
    "requestedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" DATETIME,
    CONSTRAINT "ProfileChange_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "BrandAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AccountHealth" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "medianViews" INTEGER NOT NULL DEFAULT 0,
    "latePosts" INTEGER NOT NULL DEFAULT 0,
    "alerts" INTEGER NOT NULL DEFAULT 0,
    "lowStreak" INTEGER NOT NULL DEFAULT 0,
    "blocked" BOOLEAN NOT NULL DEFAULT false,
    "score" INTEGER NOT NULL,
    "computedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AccountHealth_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "BrandAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Guarantee" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "requestedBy" TEXT,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "fault" TEXT,
    "decisionReason" TEXT,
    "deciderId" TEXT,
    "decidedAt" DATETIME,
    "refunded" INTEGER NOT NULL DEFAULT 0,
    "replacementId" TEXT,
    "postIds" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Guarantee_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "BrandAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BrandAccountSettings" (
    "country" TEXT NOT NULL PRIMARY KEY,
    "values" TEXT NOT NULL DEFAULT '{}',
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Invoice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "number" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL,
    "advertiserId" TEXT NOT NULL,
    "brandOrderId" TEXT,
    "paymentId" TEXT,
    "transactionId" TEXT,
    "amount" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'XOF',
    "lines" TEXT NOT NULL DEFAULT '[]',
    "method" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Invoice_brandOrderId_fkey" FOREIGN KEY ("brandOrderId") REFERENCES "BrandAccountOrder" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_PostProof" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "assignmentId" TEXT,
    "brandPostId" TEXT,
    "kind" TEXT NOT NULL,
    "url" TEXT,
    "fileKey" TEXT,
    "mimeType" TEXT,
    "sizeBytes" INTEGER,
    "sha256" TEXT,
    "fileErasedAt" DATETIME,
    "capturedAt" DATETIME,
    "declaredViews" INTEGER,
    "deviceId" TEXT,
    "ip" TEXT,
    "uploadedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PostProof_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "TaskAssignment" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PostProof_brandPostId_fkey" FOREIGN KEY ("brandPostId") REFERENCES "BrandPost" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_PostProof" ("assignmentId", "capturedAt", "declaredViews", "deviceId", "fileErasedAt", "fileKey", "id", "ip", "kind", "mimeType", "sha256", "sizeBytes", "uploadedAt", "url") SELECT "assignmentId", "capturedAt", "declaredViews", "deviceId", "fileErasedAt", "fileKey", "id", "ip", "kind", "mimeType", "sha256", "sizeBytes", "uploadedAt", "url" FROM "PostProof";
DROP TABLE "PostProof";
ALTER TABLE "new_PostProof" RENAME TO "PostProof";
CREATE INDEX "PostProof_assignmentId_uploadedAt_idx" ON "PostProof"("assignmentId", "uploadedAt");
CREATE INDEX "PostProof_brandPostId_uploadedAt_idx" ON "PostProof"("brandPostId", "uploadedAt");
CREATE INDEX "PostProof_sha256_idx" ON "PostProof"("sha256");
CREATE INDEX "PostProof_deviceId_idx" ON "PostProof"("deviceId");
CREATE TABLE "new_ViewSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "assignmentId" TEXT,
    "brandPostId" TEXT,
    "views" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "proofId" TEXT,
    "recordedById" TEXT,
    "takenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ViewSnapshot_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "TaskAssignment" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ViewSnapshot_brandPostId_fkey" FOREIGN KEY ("brandPostId") REFERENCES "BrandPost" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_ViewSnapshot" ("assignmentId", "id", "proofId", "recordedById", "source", "takenAt", "views") SELECT "assignmentId", "id", "proofId", "recordedById", "source", "takenAt", "views" FROM "ViewSnapshot";
DROP TABLE "ViewSnapshot";
ALTER TABLE "new_ViewSnapshot" RENAME TO "ViewSnapshot";
CREATE INDEX "ViewSnapshot_assignmentId_takenAt_idx" ON "ViewSnapshot"("assignmentId", "takenAt");
CREATE INDEX "ViewSnapshot_brandPostId_takenAt_idx" ON "ViewSnapshot"("brandPostId", "takenAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "BrandAccountOrder_code_key" ON "BrandAccountOrder"("code");

-- CreateIndex
CREATE INDEX "BrandAccountOrder_advertiserId_createdAt_idx" ON "BrandAccountOrder"("advertiserId", "createdAt");

-- CreateIndex
CREATE INDEX "BrandAccountOrder_status_createdAt_idx" ON "BrandAccountOrder"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BrandAccount_loginEmail_key" ON "BrandAccount"("loginEmail");

-- CreateIndex
CREATE UNIQUE INDEX "BrandAccount_verificationCode_key" ON "BrandAccount"("verificationCode");

-- CreateIndex
CREATE INDEX "BrandAccount_orderId_status_idx" ON "BrandAccount"("orderId", "status");

-- CreateIndex
CREATE INDEX "BrandAccount_status_updatedAt_idx" ON "BrandAccount"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "BrandAccount_country_city_idx" ON "BrandAccount"("country", "city");

-- CreateIndex
CREATE INDEX "BrandAccount_creatorId_status_idx" ON "BrandAccount"("creatorId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "BrandAccount_network_handleKey_key" ON "BrandAccount"("network", "handleKey");

-- CreateIndex
CREATE INDEX "BrandAccountOperator_accountId_endedAt_idx" ON "BrandAccountOperator"("accountId", "endedAt");

-- CreateIndex
CREATE INDEX "BrandAccountOperator_creatorId_endedAt_idx" ON "BrandAccountOperator"("creatorId", "endedAt");

-- CreateIndex
CREATE INDEX "WarmupSession_accountId_day_idx" ON "WarmupSession"("accountId", "day");

-- CreateIndex
CREATE INDEX "WarmupSession_status_startedAt_idx" ON "WarmupSession"("status", "startedAt");

-- CreateIndex
CREATE INDEX "BrandContent_orderId_status_idx" ON "BrandContent"("orderId", "status");

-- CreateIndex
CREATE INDEX "ContentVariant_contentId_idx" ON "ContentVariant"("contentId");

-- CreateIndex
CREATE UNIQUE INDEX "BrandPost_dedupeKey_key" ON "BrandPost"("dedupeKey");

-- CreateIndex
CREATE INDEX "BrandPost_accountId_windowStart_idx" ON "BrandPost"("accountId", "windowStart");

-- CreateIndex
CREATE INDEX "BrandPost_status_windowEnd_idx" ON "BrandPost"("status", "windowEnd");

-- CreateIndex
CREATE INDEX "BrandPost_creatorId_status_idx" ON "BrandPost"("creatorId", "status");

-- CreateIndex
CREATE INDEX "ProfileChange_accountId_requestedAt_idx" ON "ProfileChange"("accountId", "requestedAt");

-- CreateIndex
CREATE INDEX "AccountHealth_accountId_computedAt_idx" ON "AccountHealth"("accountId", "computedAt");

-- CreateIndex
CREATE INDEX "Guarantee_accountId_createdAt_idx" ON "Guarantee"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "Guarantee_status_createdAt_idx" ON "Guarantee"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_number_key" ON "Invoice"("number");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_paymentId_key" ON "Invoice"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_transactionId_key" ON "Invoice"("transactionId");

-- CreateIndex
CREATE INDEX "Invoice_advertiserId_createdAt_idx" ON "Invoice"("advertiserId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_year_seq_key" ON "Invoice"("year", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "Transaction_payKey_key" ON "Transaction"("payKey");

-- CreateIndex
CREATE INDEX "Transaction_brandOrderId_idx" ON "Transaction"("brandOrderId");

-- CreateIndex
CREATE INDEX "Transaction_brandAccountId_idx" ON "Transaction"("brandAccountId");

-- CreateIndex
CREATE INDEX "Transaction_brandPostId_idx" ON "Transaction"("brandPostId");
