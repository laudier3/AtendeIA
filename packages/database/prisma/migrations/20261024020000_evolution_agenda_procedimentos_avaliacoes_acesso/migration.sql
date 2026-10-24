-- CreateEnum
CREATE TYPE "ServiceKind" AS ENUM ('SERVICE', 'PRODUCT', 'BOTH');

-- CreateEnum
CREATE TYPE "ServiceModality" AS ENUM ('IN_PERSON', 'ONLINE', 'HOME_VISIT', 'OTHER');

-- CreateEnum
CREATE TYPE "ProfessionalServiceStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "EvaluationType" AS ENUM ('AI_SERVICE', 'BOOKING', 'SERVICE');

-- CreateEnum
CREATE TYPE "EvaluationChannel" AS ENUM ('WHATSAPP', 'PANEL');

-- CreateEnum
CREATE TYPE "EvaluationInviteStatus" AS ENUM ('PENDING', 'ANSWERED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ProfessionalAccessStatus" AS ENUM ('INVITED', 'ACTIVE', 'DISABLED');

-- AlterEnum
ALTER TYPE "UserRole" ADD VALUE 'PROFESSIONAL';

-- AlterEnum
ALTER TYPE "EmailTemplate" ADD VALUE 'PROFESSIONAL_INVITE';

-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE 'PROFESSIONAL_REQUEST';

-- AlterTable (catálogo centralizado de serviços)
ALTER TABLE "Service" ADD COLUMN     "category" TEXT,
ADD COLUMN     "segment" TEXT,
ADD COLUMN     "kind" "ServiceKind" NOT NULL DEFAULT 'SERVICE',
ADD COLUMN     "modality" "ServiceModality" NOT NULL DEFAULT 'IN_PERSON',
ADD COLUMN     "gapMinutes" INTEGER,
ADD COLUMN     "requirements" TEXT,
ADD COLUMN     "internalNotes" TEXT;

-- CreateTable (associação profissional↔serviço com overrides)
CREATE TABLE "ProfessionalService" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "professionalId" UUID NOT NULL,
    "serviceId" UUID NOT NULL,
    "durationMinutes" INTEGER,
    "gapMinutes" INTEGER,
    "priceCents" INTEGER,
    "available" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "status" "ProfessionalServiceStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProfessionalService_pkey" PRIMARY KEY ("id")
);

-- Backfill: preserva TODOS os vínculos legados do m2m implícito
-- (A = professionalId, B = serviceId; tenantId vem do serviço).
INSERT INTO "ProfessionalService" ("id", "tenantId", "professionalId", "serviceId", "updatedAt")
SELECT gen_random_uuid(), s."tenantId", j."A", j."B", CURRENT_TIMESTAMP
FROM "_ProfessionalToService" j
JOIN "Service" s ON s."id" = j."B";

-- DropTable (o m2m implícito vira a tabela explícita acima)
DROP TABLE "_ProfessionalToService";

-- CreateTable
CREATE TABLE "ProfessionalAccess" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "professionalId" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "userId" UUID,
    "status" "ProfessionalAccessStatus" NOT NULL DEFAULT 'INVITED',
    "inviteTokenHash" TEXT,
    "inviteExpiresAt" TIMESTAMP(3),
    "canUpdateStatus" BOOLEAN NOT NULL DEFAULT false,
    "canAddNotes" BOOLEAN NOT NULL DEFAULT false,
    "canRequestChanges" BOOLEAN NOT NULL DEFAULT true,
    "invitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activatedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProfessionalAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Evaluation" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "type" "EvaluationType" NOT NULL,
    "channel" "EvaluationChannel" NOT NULL DEFAULT 'WHATSAPP',
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "conversationId" UUID,
    "appointmentId" UUID,
    "contactId" UUID,
    "professionalId" UUID,
    "serviceId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Evaluation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvaluationInvite" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "type" "EvaluationType" NOT NULL,
    "channel" "EvaluationChannel" NOT NULL DEFAULT 'WHATSAPP',
    "conversationId" UUID,
    "appointmentId" UUID,
    "contactId" UUID,
    "professionalId" UUID,
    "serviceId" UUID,
    "status" "EvaluationInviteStatus" NOT NULL DEFAULT 'PENDING',
    "evaluationId" UUID,
    "invitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "respondedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EvaluationInvite_pkey" PRIMARY KEY ("id")
);

-- Backfill: notas legadas de Conversation.rating viram avaliações reais
-- (uma por conversa, tipo atendimento da IA, canal WhatsApp — único canal
-- de cliente existente). rating NULL = nunca avaliado, não vira linha.
INSERT INTO "Evaluation" ("id", "tenantId", "dedupeKey", "type", "channel", "rating", "conversationId", "contactId")
SELECT gen_random_uuid(), "tenantId", 'conv:' || "id" || ':ai', 'AI_SERVICE', 'WHATSAPP', "rating", "id", "contactId"
FROM "Conversation"
WHERE "rating" IS NOT NULL;

-- AlterTable
ALTER TABLE "AgendaSettings" ADD COLUMN     "evalAfterAiService" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "evalAfterBooking" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "evalAfterService" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "evalAllowEdit" BOOLEAN NOT NULL DEFAULT true;

-- CreateIndex
CREATE UNIQUE INDEX "ProfessionalService_professionalId_serviceId_key" ON "ProfessionalService"("professionalId", "serviceId");

-- CreateIndex
CREATE INDEX "ProfessionalService_tenantId_professionalId_status_idx" ON "ProfessionalService"("tenantId", "professionalId", "status");

-- CreateIndex
CREATE INDEX "ProfessionalService_tenantId_serviceId_idx" ON "ProfessionalService"("tenantId", "serviceId");

-- CreateIndex
CREATE UNIQUE INDEX "ProfessionalAccess_professionalId_key" ON "ProfessionalAccess"("professionalId");

-- CreateIndex
CREATE UNIQUE INDEX "ProfessionalAccess_inviteTokenHash_key" ON "ProfessionalAccess"("inviteTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "ProfessionalAccess_tenantId_userId_key" ON "ProfessionalAccess"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "ProfessionalAccess_tenantId_email_idx" ON "ProfessionalAccess"("tenantId", "email");

-- CreateIndex
CREATE INDEX "ProfessionalAccess_tenantId_status_idx" ON "ProfessionalAccess"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Evaluation_tenantId_dedupeKey_key" ON "Evaluation"("tenantId", "dedupeKey");

-- CreateIndex
CREATE INDEX "Evaluation_tenantId_type_createdAt_idx" ON "Evaluation"("tenantId", "type", "createdAt");

-- CreateIndex
CREATE INDEX "Evaluation_tenantId_rating_idx" ON "Evaluation"("tenantId", "rating");

-- CreateIndex
CREATE INDEX "Evaluation_tenantId_professionalId_createdAt_idx" ON "Evaluation"("tenantId", "professionalId", "createdAt");

-- CreateIndex
CREATE INDEX "Evaluation_tenantId_serviceId_createdAt_idx" ON "Evaluation"("tenantId", "serviceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EvaluationInvite_tenantId_dedupeKey_key" ON "EvaluationInvite"("tenantId", "dedupeKey");

-- CreateIndex
CREATE UNIQUE INDEX "EvaluationInvite_evaluationId_key" ON "EvaluationInvite"("evaluationId");

-- CreateIndex
CREATE INDEX "EvaluationInvite_tenantId_status_invitedAt_idx" ON "EvaluationInvite"("tenantId", "status", "invitedAt");

-- CreateIndex
CREATE INDEX "EvaluationInvite_tenantId_conversationId_status_idx" ON "EvaluationInvite"("tenantId", "conversationId", "status");

-- CreateIndex
CREATE INDEX "Service_tenantId_category_idx" ON "Service"("tenantId", "category");

-- CreateIndex
CREATE INDEX "Service_tenantId_active_kind_idx" ON "Service"("tenantId", "active", "kind");

-- AddForeignKey
ALTER TABLE "ProfessionalService" ADD CONSTRAINT "ProfessionalService_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProfessionalService" ADD CONSTRAINT "ProfessionalService_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProfessionalService" ADD CONSTRAINT "ProfessionalService_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProfessionalAccess" ADD CONSTRAINT "ProfessionalAccess_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProfessionalAccess" ADD CONSTRAINT "ProfessionalAccess_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProfessionalAccess" ADD CONSTRAINT "ProfessionalAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Evaluation" ADD CONSTRAINT "Evaluation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Evaluation" ADD CONSTRAINT "Evaluation_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Evaluation" ADD CONSTRAINT "Evaluation_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "Appointment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Evaluation" ADD CONSTRAINT "Evaluation_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Evaluation" ADD CONSTRAINT "Evaluation_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Evaluation" ADD CONSTRAINT "Evaluation_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvaluationInvite" ADD CONSTRAINT "EvaluationInvite_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvaluationInvite" ADD CONSTRAINT "EvaluationInvite_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvaluationInvite" ADD CONSTRAINT "EvaluationInvite_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "Appointment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvaluationInvite" ADD CONSTRAINT "EvaluationInvite_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvaluationInvite" ADD CONSTRAINT "EvaluationInvite_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvaluationInvite" ADD CONSTRAINT "EvaluationInvite_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvaluationInvite" ADD CONSTRAINT "EvaluationInvite_evaluationId_fkey" FOREIGN KEY ("evaluationId") REFERENCES "Evaluation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
