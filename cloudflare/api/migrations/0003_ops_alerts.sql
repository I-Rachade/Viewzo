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
