-- Quality checks of the AI models, beta only (src/ai-eval.ts).
CREATE TABLE "AiEval" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "models" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "result" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" DATETIME
);
