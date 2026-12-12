-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "firstName" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "phoneVerifiedAt" DATETIME,
    "emailVerifiedAt" DATETIME,
    "passwordHash" TEXT,
    "tokenVersion" INTEGER NOT NULL DEFAULT 0,
    "failedLogins" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" DATETIME,
    "country" TEXT NOT NULL,
    "priorityRank" INTEGER NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'fr',
    "role" TEXT NOT NULL DEFAULT 'USER',
    "staffRole" TEXT,
    "staffCountries" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "previousTokenHash" TEXT,
    "rotatedAt" DATETIME,
    "expiresAt" DATETIME NOT NULL,
    "revokedAt" DATETIME,
    "lastUsedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userAgent" TEXT,
    "ip" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "actorId" TEXT,
    "actorRole" TEXT,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "reason" TEXT,
    "ip" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "UserProfile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "level" INTEGER NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "IdentityCheck" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "sessionId" TEXT,
    "url" TEXT,
    "status" TEXT NOT NULL DEFAULT 'STARTED',
    "providerStatus" TEXT,
    "fullName" TEXT,
    "dateOfBirth" TEXT,
    "documentType" TEXT,
    "documentCountry" TEXT,
    "documentNumberLast4" TEXT,
    "documentNumberHash" TEXT,
    "livenessScore" REAL,
    "faceMatchScore" REAL,
    "reason" TEXT,
    "reviewerId" TEXT,
    "reviewedAt" DATETIME,
    "checkedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "IdentityCheck_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AllowedCountry" (
    "code" TEXT NOT NULL PRIMARY KEY,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "CountryCounter" (
    "country" TEXT NOT NULL PRIMARY KEY,
    "lastRank" INTEGER NOT NULL DEFAULT 0
);

-- CreateTable
CREATE TABLE "OtpChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "target" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "SocialAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "handleKey" TEXT NOT NULL,
    "verificationCode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "statusReason" TEXT,
    "retryAfter" DATETIME,
    "submittedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "followers" INTEGER,
    "avgStatusViews" INTEGER,
    "declaredFollowers" INTEGER,
    "followersSource" TEXT,
    "notAnonymousConfirmedAt" DATETIME,
    "autoRejection" TEXT,
    "autoCheckedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SocialAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AccountReview" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT,
    "userId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "reviewerId" TEXT,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AccountReview_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "SocialAccount" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CreatorSkills" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "taskTypes" TEXT NOT NULL DEFAULT '[]',
    "specialties" TEXT NOT NULL DEFAULT '[]',
    "showsFace" BOOLEAN NOT NULL,
    "phoneModel" TEXT,
    "microphone" TEXT,
    "lighting" TEXT,
    "editingSoftware" TEXT,
    "exampleLinks" TEXT NOT NULL DEFAULT '[]',
    "languages" TEXT NOT NULL DEFAULT '[]',
    "countries" TEXT NOT NULL DEFAULT '[]',
    "cities" TEXT NOT NULL DEFAULT '[]',
    "themes" TEXT NOT NULL DEFAULT '[]',
    "tasksPerWeek" INTEGER NOT NULL,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CreatorSkills_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CampaignFile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerId" TEXT NOT NULL,
    "campaignId" TEXT,
    "purpose" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CampaignFile_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CampaignFile_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Campaign" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "advertiserId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "countries" TEXT NOT NULL DEFAULT '[]',
    "cities" TEXT NOT NULL DEFAULT '[]',
    "startsAt" DATETIME NOT NULL,
    "endsAt" DATETIME NOT NULL,
    "package" TEXT NOT NULL,
    "budget" INTEGER NOT NULL,
    "contentCase" TEXT NOT NULL,
    "assetUrls" TEXT NOT NULL DEFAULT '[]',
    "noAssetsChoice" TEXT,
    "keyMessage" TEXT,
    "callToAction" TEXT,
    "caption" TEXT,
    "sound" TEXT,
    "productDetails" TEXT,
    "shipsProduct" BOOLEAN NOT NULL DEFAULT false,
    "productPickup" TEXT,
    "faceRequired" BOOLEAN NOT NULL DEFAULT false,
    "language" TEXT NOT NULL,
    "minDurationSec" INTEGER,
    "maxDurationSec" INTEGER,
    "tone" TEXT,
    "mandatoryElements" TEXT NOT NULL DEFAULT '[]',
    "forbiddenElements" TEXT NOT NULL DEFAULT '[]',
    "examples" TEXT NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
    "statusReason" TEXT,
    "fundedAt" DATETIME,
    "spent" INTEGER NOT NULL DEFAULT 0,
    "completedAt" DATETIME,
    "refunded" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Campaign_advertiserId_fkey" FOREIGN KEY ("advertiserId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CampaignTask" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "campaignId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "budget" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "creatorRatePer1000" INTEGER NOT NULL,
    CONSTRAINT "CampaignTask_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TaskAssignment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "taskId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACCEPTED',
    "postUrl" TEXT,
    "acceptedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" DATETIME,
    "validViews" INTEGER NOT NULL DEFAULT 0,
    "earned" INTEGER NOT NULL DEFAULT 0,
    "reviewStatus" TEXT NOT NULL DEFAULT 'TO_REVIEW',
    "reviewReason" TEXT,
    "reviewedAt" DATETIME,
    "riskScore" INTEGER NOT NULL DEFAULT 0,
    "remindersSent" INTEGER NOT NULL DEFAULT 0,
    "viewsFetchedAt" DATETIME,
    "captureRemindersSent" INTEGER NOT NULL DEFAULT 0,
    "onlineCheckedAt" DATETIME,
    "stillOnline" BOOLEAN,
    CONSTRAINT "TaskAssignment_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "CampaignTask" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TaskAssignment_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PostProof" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "assignmentId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "url" TEXT,
    "fileKey" TEXT,
    "mimeType" TEXT,
    "sizeBytes" INTEGER,
    "sha256" TEXT,
    "capturedAt" DATETIME,
    "declaredViews" INTEGER,
    "deviceId" TEXT,
    "ip" TEXT,
    "uploadedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PostProof_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "TaskAssignment" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ViewSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "assignmentId" TEXT NOT NULL,
    "views" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "proofId" TEXT,
    "recordedById" TEXT,
    "takenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ViewSnapshot_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "TaskAssignment" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PostReview" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "assignmentId" TEXT NOT NULL,
    "reviewerId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "views" INTEGER,
    "reason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PostReview_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "TaskAssignment" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Dispute" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "assignmentId" TEXT NOT NULL,
    "openedById" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "outcome" TEXT,
    "decisionReason" TEXT,
    "decidedById" TEXT,
    "decidedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Dispute_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "TaskAssignment" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CampaignReview" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "campaignId" TEXT NOT NULL,
    "reviewerId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CampaignReview_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Transaction" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'XOF',
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "availableAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "frozen" BOOLEAN NOT NULL DEFAULT false,
    "campaignId" TEXT,
    "assignmentId" TEXT,
    "liveId" TEXT,
    "liveSessionId" TEXT,
    "paymentId" TEXT,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Transaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Transaction_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "providerRef" TEXT,
    "amount" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'XOF',
    "phone" TEXT NOT NULL,
    "beneficiaryName" TEXT,
    "operator" TEXT,
    "campaignId" TEXT,
    "checkoutUrl" TEXT,
    "status" TEXT NOT NULL,
    "failureReason" TEXT,
    "reviewedById" TEXT,
    "firstApprovedById" TEXT,
    "firstApprovedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "completedAt" DATETIME,
    CONSTRAINT "Payment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "link" TEXT,
    "readAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SocialConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "externalId" TEXT,
    "handle" TEXT,
    "accessToken" TEXT NOT NULL,
    "refreshToken" TEXT,
    "expiresAt" DATETIME,
    "refreshExpiresAt" DATETIME,
    "extra" TEXT,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SocialConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PlatformModule" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "LiveProduct" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sellerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "stock" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "description" TEXT,
    "categoryId" TEXT,
    "condition" TEXT,
    "images" JSONB NOT NULL DEFAULT [],
    "variants" JSONB NOT NULL DEFAULT [],
    "published" BOOLEAN NOT NULL DEFAULT false,
    "hiddenAt" DATETIME,
    "hiddenReason" TEXT,
    "views" INTEGER NOT NULL DEFAULT 0,
    "orders" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "LiveProduct_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "LiveProduct_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "MarketCategory" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Shop" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tagline" TEXT,
    "description" TEXT,
    "logoId" TEXT,
    "coverId" TEXT,
    "country" TEXT NOT NULL,
    "city" TEXT,
    "address" TEXT,
    "whatsapp" TEXT NOT NULL,
    "tiktok" TEXT,
    "zedeka" BOOLEAN NOT NULL DEFAULT false,
    "pickupAddress" TEXT,
    "pickupLatitude" REAL,
    "pickupLongitude" REAL,
    "suspendedAt" DATETIME,
    "suspendReason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Shop_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ShopImage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ShopImage_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MarketCategory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "emoji" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "MarketInquiry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "productId" TEXT,
    "name" TEXT NOT NULL,
    "variant" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unitPrice" INTEGER NOT NULL,
    "buyerId" TEXT,
    "ipHash" TEXT,
    "sessionId" TEXT,
    "buyerName" TEXT,
    "buyerPhone" TEXT,
    "deliveryAddress" TEXT,
    "deliveryLatitude" REAL,
    "deliveryLongitude" REAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MarketInquiry_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MarketInquiry_productId_fkey" FOREIGN KEY ("productId") REFERENCES "LiveProduct" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "MarketInquiry_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "LiveSession" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MarketDelivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "inquiryId" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "zedekaCode" TEXT,
    "fee" INTEGER NOT NULL DEFAULT 0,
    "codAmount" INTEGER NOT NULL,
    "cashToCollect" INTEGER NOT NULL DEFAULT 0,
    "courierName" TEXT,
    "reason" TEXT,
    "acceptBy" DATETIME,
    "pickedUpAt" DATETIME,
    "deliveredAt" DATETIME,
    "cancelledAt" DATETIME,
    "creditedAt" DATETIME,
    "remittedAt" DATETIME,
    "remittedBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MarketDelivery_inquiryId_fkey" FOREIGN KEY ("inquiryId") REFERENCES "MarketInquiry" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MarketReport" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shopId" TEXT NOT NULL,
    "productId" TEXT,
    "reason" TEXT NOT NULL,
    "reporterId" TEXT,
    "ipHash" TEXT,
    "resolvedAt" DATETIME,
    "resolvedBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MarketReport_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MarketReport_productId_fkey" FOREIGN KEY ("productId") REFERENCES "LiveProduct" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LiveSale" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sellerId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'CREATORS',
    "whatsapp" TEXT,
    "startsAt" DATETIME NOT NULL,
    "endsAt" DATETIME,
    "slots" INTEGER NOT NULL DEFAULT 1,
    "countries" TEXT NOT NULL DEFAULT '[]',
    "demo" BOOLEAN NOT NULL DEFAULT false,
    "productIds" TEXT NOT NULL DEFAULT '[]',
    "budget" INTEGER NOT NULL DEFAULT 0,
    "fundedAt" DATETIME,
    "spent" INTEGER NOT NULL DEFAULT 0,
    "refunded" INTEGER NOT NULL DEFAULT 0,
    "serviceFee" INTEGER,
    "hourlyRate" INTEGER,
    "commissionPct" INTEGER,
    "respondBy" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
    "statusReason" TEXT,
    "public" BOOLEAN NOT NULL DEFAULT true,
    "hiddenAt" DATETIME,
    "hiddenReason" TEXT,
    "completedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "LiveSale_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LiveSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "liveId" TEXT NOT NULL,
    "creatorId" TEXT,
    "tiktokUsername" TEXT NOT NULL,
    "followers" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'ACCEPTED',
    "scheduledAt" DATETIME,
    "invitedAt" DATETIME,
    "acceptedAt" DATETIME,
    "startedAt" DATETIME,
    "endedAt" DATETIME,
    "viewers" INTEGER,
    "lastSeenAt" DATETIME,
    "peakViewers" INTEGER NOT NULL DEFAULT 0,
    "sourceState" TEXT,
    "sourceMessage" TEXT,
    "flag" TEXT,
    "payout" TEXT NOT NULL DEFAULT 'NONE',
    "earned" INTEGER NOT NULL DEFAULT 0,
    "cost" INTEGER NOT NULL DEFAULT 0,
    "payoutReason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "LiveSession_liveId_fkey" FOREIGN KEY ("liveId") REFERENCES "LiveSale" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "LiveSession_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LiveRate" (
    "country" TEXT NOT NULL PRIMARY KEY,
    "advertiserPer100" INTEGER NOT NULL,
    "creatorPer100" INTEGER NOT NULL,
    "selfFee" INTEGER NOT NULL,
    "bookingMinRate" INTEGER NOT NULL DEFAULT 2000,
    "bookingMaxRate" INTEGER NOT NULL DEFAULT 100000,
    "bookingCommission" INTEGER NOT NULL DEFAULT 10,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "LiveAvailability" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "hourlyRate" INTEGER NOT NULL,
    "windows" JSONB NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "LiveAvailability_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LiveCreatorStanding" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "withdrawStreak" INTEGER NOT NULL DEFAULT 0,
    "blockedUntil" DATETIME,
    "bannedAt" DATETIME,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "LiveCreatorStanding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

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
    "lastAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LiveLead_liveId_fkey" FOREIGN KEY ("liveId") REFERENCES "LiveSale" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "LiveLead_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "LiveSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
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
    CONSTRAINT "LiveComment_liveId_fkey" FOREIGN KEY ("liveId") REFERENCES "LiveSale" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "LiveComment_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "LiveSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "LiveComment_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "LiveLead" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LiveReminder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sentAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LiveReminder_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "LiveSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "LiveReminder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "User_phone_key" ON "User"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_country_priorityRank_key" ON "User"("country", "priorityRank");

-- CreateIndex
CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session"("tokenHash");

-- CreateIndex
CREATE INDEX "Session_userId_revokedAt_idx" ON "Session"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "AuditLog_entity_entityId_createdAt_idx" ON "AuditLog"("entity", "entityId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_actorId_createdAt_idx" ON "AuditLog"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "UserProfile_userId_type_key" ON "UserProfile"("userId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityCheck_sessionId_key" ON "IdentityCheck"("sessionId");

-- CreateIndex
CREATE INDEX "IdentityCheck_userId_createdAt_idx" ON "IdentityCheck"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "IdentityCheck_status_createdAt_idx" ON "IdentityCheck"("status", "createdAt");

-- CreateIndex
CREATE INDEX "IdentityCheck_documentNumberHash_idx" ON "IdentityCheck"("documentNumberHash");

-- CreateIndex
CREATE INDEX "OtpChallenge_target_createdAt_idx" ON "OtpChallenge"("target", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SocialAccount_verificationCode_key" ON "SocialAccount"("verificationCode");

-- CreateIndex
CREATE UNIQUE INDEX "SocialAccount_userId_network_key" ON "SocialAccount"("userId", "network");

-- CreateIndex
CREATE UNIQUE INDEX "SocialAccount_network_handleKey_key" ON "SocialAccount"("network", "handleKey");

-- CreateIndex
CREATE INDEX "AccountReview_accountId_createdAt_idx" ON "AccountReview"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "AccountReview_userId_createdAt_idx" ON "AccountReview"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignFile_key_key" ON "CampaignFile"("key");

-- CreateIndex
CREATE INDEX "CampaignFile_ownerId_createdAt_idx" ON "CampaignFile"("ownerId", "createdAt");

-- CreateIndex
CREATE INDEX "CampaignFile_campaignId_idx" ON "CampaignFile"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "Campaign_code_key" ON "Campaign"("code");

-- CreateIndex
CREATE INDEX "Campaign_status_createdAt_idx" ON "Campaign"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Campaign_advertiserId_createdAt_idx" ON "Campaign"("advertiserId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignTask_campaignId_network_key" ON "CampaignTask"("campaignId", "network");

-- CreateIndex
CREATE INDEX "TaskAssignment_creatorId_acceptedAt_idx" ON "TaskAssignment"("creatorId", "acceptedAt");

-- CreateIndex
CREATE INDEX "TaskAssignment_status_reviewStatus_riskScore_idx" ON "TaskAssignment"("status", "reviewStatus", "riskScore");

-- CreateIndex
CREATE UNIQUE INDEX "TaskAssignment_taskId_creatorId_key" ON "TaskAssignment"("taskId", "creatorId");

-- CreateIndex
CREATE INDEX "PostProof_assignmentId_uploadedAt_idx" ON "PostProof"("assignmentId", "uploadedAt");

-- CreateIndex
CREATE INDEX "PostProof_sha256_idx" ON "PostProof"("sha256");

-- CreateIndex
CREATE INDEX "PostProof_deviceId_idx" ON "PostProof"("deviceId");

-- CreateIndex
CREATE INDEX "ViewSnapshot_assignmentId_takenAt_idx" ON "ViewSnapshot"("assignmentId", "takenAt");

-- CreateIndex
CREATE INDEX "PostReview_assignmentId_createdAt_idx" ON "PostReview"("assignmentId", "createdAt");

-- CreateIndex
CREATE INDEX "Dispute_status_createdAt_idx" ON "Dispute"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Dispute_assignmentId_createdAt_idx" ON "Dispute"("assignmentId", "createdAt");

-- CreateIndex
CREATE INDEX "CampaignReview_campaignId_createdAt_idx" ON "CampaignReview"("campaignId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Transaction_paymentId_key" ON "Transaction"("paymentId");

-- CreateIndex
CREATE INDEX "Transaction_userId_createdAt_idx" ON "Transaction"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Transaction_campaignId_idx" ON "Transaction"("campaignId");

-- CreateIndex
CREATE INDEX "Transaction_liveId_idx" ON "Transaction"("liveId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_reference_key" ON "Payment"("reference");

-- CreateIndex
CREATE INDEX "Payment_kind_status_createdAt_idx" ON "Payment"("kind", "status", "createdAt");

-- CreateIndex
CREATE INDEX "Payment_userId_createdAt_idx" ON "Payment"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_provider_providerRef_key" ON "Payment"("provider", "providerRef");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SocialConnection_userId_network_key" ON "SocialConnection"("userId", "network");

-- CreateIndex
CREATE INDEX "LiveProduct_sellerId_createdAt_idx" ON "LiveProduct"("sellerId", "createdAt");

-- CreateIndex
CREATE INDEX "LiveProduct_published_createdAt_idx" ON "LiveProduct"("published", "createdAt");

-- CreateIndex
CREATE INDEX "LiveProduct_categoryId_idx" ON "LiveProduct"("categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "Shop_ownerId_key" ON "Shop"("ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "Shop_slug_key" ON "Shop"("slug");

-- CreateIndex
CREATE INDEX "Shop_country_createdAt_idx" ON "Shop"("country", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShopImage_key_key" ON "ShopImage"("key");

-- CreateIndex
CREATE INDEX "ShopImage_ownerId_createdAt_idx" ON "ShopImage"("ownerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketInquiry_code_key" ON "MarketInquiry"("code");

-- CreateIndex
CREATE INDEX "MarketInquiry_shopId_createdAt_idx" ON "MarketInquiry"("shopId", "createdAt");

-- CreateIndex
CREATE INDEX "MarketInquiry_sessionId_idx" ON "MarketInquiry"("sessionId");

-- CreateIndex
CREATE INDEX "MarketInquiry_ipHash_createdAt_idx" ON "MarketInquiry"("ipHash", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketDelivery_ref_key" ON "MarketDelivery"("ref");

-- CreateIndex
CREATE INDEX "MarketDelivery_inquiryId_createdAt_idx" ON "MarketDelivery"("inquiryId", "createdAt");

-- CreateIndex
CREATE INDEX "MarketDelivery_status_updatedAt_idx" ON "MarketDelivery"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "MarketReport_resolvedAt_createdAt_idx" ON "MarketReport"("resolvedAt", "createdAt");

-- CreateIndex
CREATE INDEX "LiveSale_sellerId_startsAt_idx" ON "LiveSale"("sellerId", "startsAt");

-- CreateIndex
CREATE INDEX "LiveSale_status_startsAt_idx" ON "LiveSale"("status", "startsAt");

-- CreateIndex
CREATE INDEX "LiveSession_creatorId_status_idx" ON "LiveSession"("creatorId", "status");

-- CreateIndex
CREATE INDEX "LiveSession_status_scheduledAt_idx" ON "LiveSession"("status", "scheduledAt");

-- CreateIndex
CREATE UNIQUE INDEX "LiveSession_liveId_creatorId_key" ON "LiveSession"("liveId", "creatorId");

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

-- CreateIndex
CREATE INDEX "LiveReminder_sentAt_sessionId_idx" ON "LiveReminder"("sentAt", "sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "LiveReminder_sessionId_userId_key" ON "LiveReminder"("sessionId", "userId");
