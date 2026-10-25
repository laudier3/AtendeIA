-- CreateEnum
CREATE TYPE "PreChartStatus" AS ENUM ('DRAFT', 'PENDING_REVIEW', 'REVIEWED');

-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE 'PRECHART_ERROR';

-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN     "clientObservations" TEXT,
ADD COLUMN     "clientReason" TEXT;

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "birthDate" TIMESTAMP(3),
ADD COLUMN     "document" TEXT;

-- AlterTable
ALTER TABLE "Service" ADD COLUMN     "requiresDocument" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "PreChart" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "appointmentId" UUID NOT NULL,
    "contactId" UUID,
    "serviceId" UUID,
    "professionalId" UUID,
    "clientName" TEXT NOT NULL,
    "status" "PreChartStatus" NOT NULL DEFAULT 'DRAFT',
    "missingFields" JSONB,
    "reviewedById" UUID,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PreChart_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PreChart_appointmentId_key" ON "PreChart"("appointmentId");

-- CreateIndex
CREATE INDEX "PreChart_tenantId_status_idx" ON "PreChart"("tenantId", "status");

-- CreateIndex
CREATE INDEX "PreChart_contactId_idx" ON "PreChart"("contactId");

-- AddForeignKey
ALTER TABLE "PreChart" ADD CONSTRAINT "PreChart_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreChart" ADD CONSTRAINT "PreChart_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "Appointment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreChart" ADD CONSTRAINT "PreChart_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreChart" ADD CONSTRAINT "PreChart_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreChart" ADD CONSTRAINT "PreChart_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreChart" ADD CONSTRAINT "PreChart_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── Convenções do projeto (out/2026, pré-prontuário) ──────────────────
-- Backfill: pré-prontuário dos agendamentos DA IA já confirmados na base
-- (1:1 por chave natural — idempotente; só linhas confirmadas de verdade:
-- PENDING/CANCELLED/manuais ficam de fora, exatamente como o núcleo decide).
INSERT INTO "PreChart" ("id", "tenantId", "appointmentId", "contactId", "serviceId", "professionalId", "clientName", "status", "missingFields", "createdAt", "updatedAt")
SELECT gen_random_uuid(),
       a."tenantId",
       a."id",
       a."contactId",
       a."serviceId",
       a."professionalId",
       COALESCE(NULLIF(TRIM(c."name"), ''), NULLIF(TRIM(a."notes"), ''), 'Cliente'),
       CASE
         WHEN c."id" IS NULL THEN 'DRAFT'::"PreChartStatus"
         WHEN s."id" IS NOT NULL AND s."requiresDocument" AND c."document" IS NULL THEN 'DRAFT'::"PreChartStatus"
         ELSE 'PENDING_REVIEW'::"PreChartStatus"
       END,
       CASE
         WHEN c."id" IS NULL AND s."id" IS NOT NULL AND s."requiresDocument"
           THEN '["contato","cpf"]'::jsonb
         WHEN c."id" IS NULL
           THEN '["contato"]'::jsonb
         WHEN s."id" IS NOT NULL AND s."requiresDocument" AND c."document" IS NULL
           THEN '["cpf"]'::jsonb
         ELSE '[]'::jsonb
       END,
       NOW(),
       NOW()
FROM "Appointment" a
LEFT JOIN "Contact" c ON c."id" = a."contactId"
LEFT JOIN "Service" s ON s."id" = a."serviceId"
WHERE a."origin" = 'AI'
  AND a."status" IN ('CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW')
ON CONFLICT ("appointmentId") DO NOTHING;

-- LGPD: unicidade do documento do contato POR TENANT, só quando preenchido
-- (contatos sem CPF não conflitam). A coluna nasceu vazia nesta migração,
-- então não há duplicata possível no momento da criação.
CREATE UNIQUE INDEX "Contact_tenantId_document_key" ON "Contact"("tenantId", "document") WHERE "document" IS NOT NULL;
