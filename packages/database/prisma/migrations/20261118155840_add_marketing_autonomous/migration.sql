-- CreateEnum
CREATE TYPE "CampaignPlanStatus" AS ENUM ('PROPOSED', 'APPROVED', 'REJECTED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "PlannedCampaignStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AudienceSegmentOrigin" AS ENUM ('MANUAL', 'AI');

-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE 'PLAN_PENDING_APPROVAL';

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "aiDecisionId" UUID,
ADD COLUMN     "aiGeneratedAt" TIMESTAMP(3),
ADD COLUMN     "objective" TEXT,
ADD COLUMN     "segmentId" UUID,
ADD COLUMN     "strategy" TEXT;

-- CreateTable
CREATE TABLE "AudienceSegment" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "criteria" JSONB NOT NULL,
    "origin" "AudienceSegmentOrigin" NOT NULL DEFAULT 'MANUAL',
    "size" INTEGER NOT NULL DEFAULT 0,
    "lastComputedAt" TIMESTAMP(3),
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AudienceSegment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AudienceSegmentContact" (
    "id" UUID NOT NULL,
    "segmentId" UUID NOT NULL,
    "contactId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AudienceSegmentContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignPlan" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "strategy" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "status" "CampaignPlanStatus" NOT NULL DEFAULT 'PROPOSED',
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "rejectReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlannedCampaign" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "strategy" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "offerServiceId" UUID,
    "segmentId" UUID,
    "proposedFor" TIMESTAMP(3),
    "status" "PlannedCampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "statusError" TEXT,
    "campaignId" UUID,
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlannedCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AudienceSegment_tenantId_createdAt_idx" ON "AudienceSegment"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "AudienceSegmentContact_segmentId_idx" ON "AudienceSegmentContact"("segmentId");

-- CreateIndex
CREATE UNIQUE INDEX "AudienceSegmentContact_segmentId_contactId_key" ON "AudienceSegmentContact"("segmentId", "contactId");

-- CreateIndex
CREATE INDEX "CampaignPlan_tenantId_status_idx" ON "CampaignPlan"("tenantId", "status");

-- CreateIndex
CREATE INDEX "CampaignPlan_tenantId_createdAt_idx" ON "CampaignPlan"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "PlannedCampaign_tenantId_status_idx" ON "PlannedCampaign"("tenantId", "status");

-- CreateIndex
CREATE INDEX "PlannedCampaign_planId_idx" ON "PlannedCampaign"("planId");

-- CreateIndex
CREATE INDEX "PlannedCampaign_tenantId_createdAt_idx" ON "PlannedCampaign"("tenantId", "createdAt");

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_segmentId_fkey" FOREIGN KEY ("segmentId") REFERENCES "AudienceSegment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_aiDecisionId_fkey" FOREIGN KEY ("aiDecisionId") REFERENCES "AiDecision"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceSegment" ADD CONSTRAINT "AudienceSegment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceSegment" ADD CONSTRAINT "AudienceSegment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceSegmentContact" ADD CONSTRAINT "AudienceSegmentContact_segmentId_fkey" FOREIGN KEY ("segmentId") REFERENCES "AudienceSegment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceSegmentContact" ADD CONSTRAINT "AudienceSegmentContact_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignPlan" ADD CONSTRAINT "CampaignPlan_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignPlan" ADD CONSTRAINT "CampaignPlan_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlannedCampaign" ADD CONSTRAINT "PlannedCampaign_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlannedCampaign" ADD CONSTRAINT "PlannedCampaign_planId_fkey" FOREIGN KEY ("planId") REFERENCES "CampaignPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlannedCampaign" ADD CONSTRAINT "PlannedCampaign_offerServiceId_fkey" FOREIGN KEY ("offerServiceId") REFERENCES "Service"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlannedCampaign" ADD CONSTRAINT "PlannedCampaign_segmentId_fkey" FOREIGN KEY ("segmentId") REFERENCES "AudienceSegment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlannedCampaign" ADD CONSTRAINT "PlannedCampaign_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlannedCampaign" ADD CONSTRAINT "PlannedCampaign_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
