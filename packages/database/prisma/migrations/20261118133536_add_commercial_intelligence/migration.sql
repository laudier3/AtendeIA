-- CreateEnum
CREATE TYPE "CommercialTemperature" AS ENUM ('HOT', 'WARM', 'COLD');

-- CreateEnum
CREATE TYPE "ContactStage" AS ENUM ('NEW', 'QUALIFYING', 'INTERESTED', 'NEGOTIATING', 'CLIENT', 'INACTIVE', 'RECOVERABLE', 'LOST');

-- CreateEnum
CREATE TYPE "FollowUpStatus" AS ENUM ('DRAFT', 'APPROVED', 'SENDING', 'SENT', 'REPLIED', 'CLOSED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "FollowUpKind" AS ENUM ('REENGAGEMENT', 'RECOVERY', 'POST_SALE');

-- CreateEnum
CREATE TYPE "FollowUpOrigin" AS ENUM ('AI', 'MANUAL');

-- CreateEnum
CREATE TYPE "AiDecisionStatus" AS ENUM ('PROPOSED', 'APPROVED', 'REJECTED', 'EXECUTED', 'FAILED', 'EXPIRED');

-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE 'FOLLOWUP_PENDING_APPROVAL';

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "commercialStage" "ContactStage" NOT NULL DEFAULT 'NEW',
ADD COLUMN     "conversionScore" INTEGER,
ADD COLUMN     "lastQualifiedAt" TIMESTAMP(3),
ADD COLUMN     "temperature" "CommercialTemperature";

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "refId" UUID;

-- CreateTable
CREATE TABLE "ContactQualification" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "contactId" UUID NOT NULL,
    "temperature" "CommercialTemperature" NOT NULL,
    "score" INTEGER NOT NULL,
    "probability" DOUBLE PRECISION,
    "signals" JSONB NOT NULL,
    "evidence" JSONB NOT NULL,
    "justification" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "model" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContactQualification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContactStageEvent" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "contactId" UUID NOT NULL,
    "fromStage" "ContactStage",
    "toStage" "ContactStage" NOT NULL,
    "reason" TEXT NOT NULL,
    "actor" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContactStageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowUp" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "contactId" UUID NOT NULL,
    "kind" "FollowUpKind" NOT NULL DEFAULT 'REENGAGEMENT',
    "origin" "FollowUpOrigin" NOT NULL DEFAULT 'AI',
    "strategy" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "templateName" TEXT,
    "templateLanguage" TEXT,
    "status" "FollowUpStatus" NOT NULL DEFAULT 'DRAFT',
    "statusError" TEXT,
    "scheduledFor" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "messageId" TEXT,
    "repliedAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "decisionId" UUID,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FollowUp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiDecision" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "agent" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "status" "AiDecisionStatus" NOT NULL DEFAULT 'PROPOSED',
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "rejectReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiDecision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ContactQualification_tenantId_contactId_createdAt_idx" ON "ContactQualification"("tenantId", "contactId", "createdAt");

-- CreateIndex
CREATE INDEX "ContactQualification_tenantId_createdAt_idx" ON "ContactQualification"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "ContactStageEvent_tenantId_contactId_createdAt_idx" ON "ContactStageEvent"("tenantId", "contactId", "createdAt");

-- CreateIndex
CREATE INDEX "ContactStageEvent_tenantId_createdAt_idx" ON "ContactStageEvent"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "FollowUp_messageId_key" ON "FollowUp"("messageId");

-- CreateIndex
CREATE INDEX "FollowUp_tenantId_status_idx" ON "FollowUp"("tenantId", "status");

-- CreateIndex
CREATE INDEX "FollowUp_contactId_status_idx" ON "FollowUp"("contactId", "status");

-- CreateIndex
CREATE INDEX "FollowUp_tenantId_createdAt_idx" ON "FollowUp"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "AiDecision_tenantId_status_idx" ON "AiDecision"("tenantId", "status");

-- CreateIndex
CREATE INDEX "AiDecision_tenantId_createdAt_idx" ON "AiDecision"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "Contact_tenantId_commercialStage_idx" ON "Contact"("tenantId", "commercialStage");

-- CreateIndex
CREATE INDEX "Contact_tenantId_temperature_idx" ON "Contact"("tenantId", "temperature");

-- CreateIndex
CREATE INDEX "Notification_tenantId_kind_refId_idx" ON "Notification"("tenantId", "kind", "refId");

-- AddForeignKey
ALTER TABLE "ContactQualification" ADD CONSTRAINT "ContactQualification_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContactQualification" ADD CONSTRAINT "ContactQualification_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContactStageEvent" ADD CONSTRAINT "ContactStageEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContactStageEvent" ADD CONSTRAINT "ContactStageEvent_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUp" ADD CONSTRAINT "FollowUp_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUp" ADD CONSTRAINT "FollowUp_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUp" ADD CONSTRAINT "FollowUp_decisionId_fkey" FOREIGN KEY ("decisionId") REFERENCES "AiDecision"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUp" ADD CONSTRAINT "FollowUp_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiDecision" ADD CONSTRAINT "AiDecision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiDecision" ADD CONSTRAINT "AiDecision_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
