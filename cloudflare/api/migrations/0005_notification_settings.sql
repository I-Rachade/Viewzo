-- What each person wants to hear about, and where.
ALTER TABLE "User" ADD COLUMN "notificationSettings" TEXT;

-- Notifications that also go out by e-mail. Added in place: the table is not rebuilt.
ALTER TABLE "Notification" ADD COLUMN "emailDue" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "Notification_emailDue_createdAt_idx" ON "Notification"("emailDue", "createdAt");
