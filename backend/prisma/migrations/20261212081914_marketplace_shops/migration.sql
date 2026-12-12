-- CreateEnum
CREATE TYPE "ProductCondition" AS ENUM ('NEW', 'LIKE_NEW', 'GOOD', 'FAIR');

-- AlterTable
ALTER TABLE "LiveProduct" ADD COLUMN     "categoryId" TEXT,
ADD COLUMN     "condition" "ProductCondition",
ADD COLUMN     "description" TEXT,
ADD COLUMN     "hiddenAt" TIMESTAMP(3),
ADD COLUMN     "hiddenReason" TEXT,
ADD COLUMN     "images" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "orders" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "published" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "variants" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "views" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Shop" (
    "id" TEXT NOT NULL,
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
    "suspendedAt" TIMESTAMP(3),
    "suspendReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Shop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopImage" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShopImage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketCategory" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "emoji" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketInquiry" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "productId" TEXT,
    "name" TEXT NOT NULL,
    "variant" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unitPrice" INTEGER NOT NULL,
    "buyerId" TEXT,
    "ipHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketInquiry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketReport" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "productId" TEXT,
    "reason" TEXT NOT NULL,
    "reporterId" TEXT,
    "ipHash" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketReport_pkey" PRIMARY KEY ("id")
);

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
CREATE INDEX "MarketInquiry_ipHash_createdAt_idx" ON "MarketInquiry"("ipHash", "createdAt");

-- CreateIndex
CREATE INDEX "MarketReport_resolvedAt_createdAt_idx" ON "MarketReport"("resolvedAt", "createdAt");

-- CreateIndex
CREATE INDEX "LiveProduct_published_createdAt_idx" ON "LiveProduct"("published", "createdAt");

-- CreateIndex
CREATE INDEX "LiveProduct_categoryId_idx" ON "LiveProduct"("categoryId");

-- AddForeignKey
ALTER TABLE "LiveProduct" ADD CONSTRAINT "LiveProduct_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "MarketCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shop" ADD CONSTRAINT "Shop_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopImage" ADD CONSTRAINT "ShopImage_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketInquiry" ADD CONSTRAINT "MarketInquiry_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketInquiry" ADD CONSTRAINT "MarketInquiry_productId_fkey" FOREIGN KEY ("productId") REFERENCES "LiveProduct"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketReport" ADD CONSTRAINT "MarketReport_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketReport" ADD CONSTRAINT "MarketReport_productId_fkey" FOREIGN KEY ("productId") REFERENCES "LiveProduct"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Starting categories; the team edits them in the back-office.
INSERT INTO "MarketCategory" ("id", "name", "emoji", "position", "updatedAt") VALUES
  ('mode', 'Mode', '👗', 1, CURRENT_TIMESTAMP),
  ('beaute', 'Beauté et soins', '💄', 2, CURRENT_TIMESTAMP),
  ('electronique', 'Électronique', '📱', 3, CURRENT_TIMESTAMP),
  ('maison', 'Maison', '🛋️', 4, CURRENT_TIMESTAMP),
  ('alimentation', 'Alimentation', '🍲', 5, CURRENT_TIMESTAMP),
  ('enfants', 'Bébé et enfants', '🧸', 6, CURRENT_TIMESTAMP),
  ('sante', 'Santé et bien-être', '🩺', 7, CURRENT_TIMESTAMP),
  ('sport', 'Sport et loisirs', '⚽', 8, CURRENT_TIMESTAMP),
  ('numerique', 'Produits numériques', '💻', 9, CURRENT_TIMESTAMP),
  ('gros', 'Vente en gros', '🏭', 10, CURRENT_TIMESTAMP),
  ('autres', 'Autres', '📦', 11, CURRENT_TIMESTAMP);
