-- CreateTable
CREATE TABLE "AccountKey" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "AccountKey_userId_idx" ON "AccountKey"("userId");

-- The accounts of today: every e-mail and phone they hold.
INSERT INTO "AccountKey" ("key", "userId", "createdAt")
SELECT 'email:' || "email", "id", "createdAt" FROM "User" WHERE "email" IS NOT NULL;
INSERT INTO "AccountKey" ("key", "userId", "createdAt")
SELECT 'phone:' || "phone", "id", "createdAt" FROM "User" WHERE "phone" IS NOT NULL;
