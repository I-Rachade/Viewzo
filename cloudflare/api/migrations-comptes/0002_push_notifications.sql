-- Step 6 of the audit, lot C: push notifications to the app (src/push.ts).
-- Added columns only: Notification is never rebuilt, whatever its size.
ALTER TABLE "Session" ADD COLUMN "pushToken" TEXT;
ALTER TABLE "Notification" ADD COLUMN "pushDue" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "Notification_pushDue_createdAt_idx" ON "Notification"("pushDue", "createdAt");
