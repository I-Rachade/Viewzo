-- Apprentissage (src/learning): trained models, where each task stands, the decision journal,
-- and an index for the nightly read of the comments the AI read.
-- CreateTable
CREATE TABLE "LearnedModel" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "task" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "weights" TEXT NOT NULL,
    "trained" INTEGER NOT NULL,
    "tested" INTEGER NOT NULL,
    "accuracy" REAL NOT NULL,
    "threshold" REAL NOT NULL,
    "coverage" REAL NOT NULL,
    "surePrecision" REAL NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "LearningState" (
    "task" TEXT NOT NULL PRIMARY KEY,
    "tier" INTEGER NOT NULL DEFAULT 0,
    "ceiling" INTEGER NOT NULL DEFAULT 2,
    "tierSince" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activeVersion" INTEGER,
    "trainedAt" DATETIME,
    "lastNote" TEXT,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "LearnedDecision" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "task" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "modelVersion" INTEGER,
    "modelAnswer" TEXT,
    "confidence" REAL,
    "aiAnswer" TEXT,
    "chosen" TEXT NOT NULL,
    "audit" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "LearnedModel_task_status_idx" ON "LearnedModel"("task", "status");

-- CreateIndex
CREATE UNIQUE INDEX "LearnedModel_task_version_key" ON "LearnedModel"("task", "version");

-- CreateIndex
CREATE INDEX "LearnedDecision_task_createdAt_idx" ON "LearnedDecision"("task", "createdAt");

-- CreateIndex
CREATE INDEX "LiveComment_by_at_idx" ON "LiveComment"("by", "at");
