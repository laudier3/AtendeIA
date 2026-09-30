/*
  Warnings:

  - A unique constraint covering the columns `[tenantId,phoneHash]` on the table `MarketingOptOut` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateEnum
CREATE TYPE "SiteKind" AS ENUM ('ECOMMERCE', 'COMPANY');

-- CreateEnum
CREATE TYPE "SiteOfferKind" AS ENUM ('PRODUCT', 'PAGE');

-- CreateEnum
CREATE TYPE "CampaignChannel" AS ENUM ('EMAIL', 'WHATSAPP');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "CampaignStatus" ADD VALUE 'SCHEDULED';
ALTER TYPE "CampaignStatus" ADD VALUE 'SENDING';
ALTER TYPE "CampaignStatus" ADD VALUE 'CANCELLED';
ALTER TYPE "CampaignStatus" ADD VALUE 'FAILED';

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "channel" "CampaignChannel" NOT NULL DEFAULT 'EMAIL',
ADD COLUMN     "offerId" UUID,
ADD COLUMN     "offerImageUrl" TEXT,
ADD COLUMN     "offerKind" TEXT,
ADD COLUMN     "offerPriceLabel" TEXT,
ADD COLUMN     "offerTitle" TEXT,
ADD COLUMN     "offerUrl" TEXT,
ADD COLUMN     "scheduledAt" TIMESTAMP(3),
ADD COLUMN     "templateLanguage" TEXT,
ADD COLUMN     "templateName" TEXT,
ALTER COLUMN "subject" DROP NOT NULL;

-- AlterTable
ALTER TABLE "CampaignRecipient" ADD COLUMN     "contactId" UUID,
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "sentAt" TIMESTAMP(3),
ALTER COLUMN "email" DROP NOT NULL,
ALTER COLUMN "optOutTokenHash" DROP NOT NULL;

-- AlterTable
ALTER TABLE "MarketingOptOut" ADD COLUMN     "phoneHash" TEXT;

-- CreateTable
CREATE TABLE "Site" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "kind" "SiteKind" NOT NULL,
    "platform" TEXT,
    "title" TEXT,
    "description" TEXT,
    "imageUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Site_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SiteOffer" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "kind" "SiteOfferKind" NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "imageUrl" TEXT,
    "priceLabel" TEXT,
    "isChosen" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SiteOffer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Site_tenantId_createdAt_idx" ON "Site"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Site_tenantId_url_key" ON "Site"("tenantId", "url");

-- CreateIndex
CREATE INDEX "SiteOffer_siteId_idx" ON "SiteOffer"("siteId");

-- CreateIndex
CREATE INDEX "Campaign_tenantId_status_scheduledAt_idx" ON "Campaign"("tenantId", "status", "scheduledAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketingOptOut_tenantId_phoneHash_key" ON "MarketingOptOut"("tenantId", "phoneHash");

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "SiteOffer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignRecipient" ADD CONSTRAINT "CampaignRecipient_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Site" ADD CONSTRAINT "Site_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SiteOffer" ADD CONSTRAINT "SiteOffer_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE;
