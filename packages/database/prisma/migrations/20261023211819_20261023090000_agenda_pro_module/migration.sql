-- CreateEnum
CREATE TYPE "AppointmentStatus" AS ENUM ('PENDING', 'CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_SHOW');

-- CreateEnum
CREATE TYPE "AppointmentOrigin" AS ENUM ('AI', 'PANEL', 'INTEGRATION');

-- CreateEnum
CREATE TYPE "AppointmentHistoryKind" AS ENUM ('CREATED', 'EDITED', 'RESCHEDULED', 'STATUS_CHANGED', 'CANCELLED');

-- DropIndex
DROP INDEX "Appointment_tenantId_date_startMinutes_professionalId_key";

-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN     "canceledAt" TIMESTAMP(3),
ADD COLUMN     "canceledById" UUID,
ADD COLUMN     "clientPhone" TEXT,
ADD COLUMN     "createdById" UUID,
ADD COLUMN     "durationMinutes" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "internalNotes" TEXT,
ADD COLUMN     "origin" "AppointmentOrigin" NOT NULL DEFAULT 'PANEL',
ADD COLUMN     "status" "AppointmentStatus" NOT NULL DEFAULT 'CONFIRMED';

-- AlterTable
ALTER TABLE "Professional" ADD COLUMN     "avatarUrl" TEXT,
ADD COLUMN     "defaultDurationMinutes" INTEGER,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "email" TEXT,
ADD COLUMN     "gapMinutes" INTEGER,
ADD COLUMN     "internalNotes" TEXT,
ADD COLUMN     "phone" TEXT;

-- CreateTable
CREATE TABLE "TenantBlock" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "date" TEXT NOT NULL,
    "startMinutes" INTEGER,
    "endMinutes" INTEGER,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantBlock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppointmentHistory" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "appointmentId" UUID NOT NULL,
    "kind" "AppointmentHistoryKind" NOT NULL,
    "fromValue" TEXT,
    "toValue" TEXT,
    "note" TEXT,
    "actorSource" TEXT,
    "actorUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppointmentHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgendaSettings" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
    "defaultDurationMinutes" INTEGER NOT NULL DEFAULT 30,
    "defaultGapMinutes" INTEGER NOT NULL DEFAULT 0,
    "minLeadMinutes" INTEGER NOT NULL DEFAULT 0,
    "maxDaysAhead" INTEGER NOT NULL DEFAULT 0,
    "requireClientConfirmation" BOOLEAN NOT NULL DEFAULT false,
    "aiCanCancel" BOOLEAN NOT NULL DEFAULT true,
    "aiCanReschedule" BOOLEAN NOT NULL DEFAULT true,
    "aiAutoAssignProfessional" BOOLEAN NOT NULL DEFAULT true,
    "cancellationPolicy" TEXT,
    "confirmationMessage" TEXT,
    "cancellationMessage" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" UUID,

    CONSTRAINT "AgendaSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TenantBlock_tenantId_date_idx" ON "TenantBlock"("tenantId", "date");

-- CreateIndex
CREATE INDEX "AppointmentHistory_appointmentId_createdAt_idx" ON "AppointmentHistory"("appointmentId", "createdAt");

-- CreateIndex
CREATE INDEX "AppointmentHistory_tenantId_createdAt_idx" ON "AppointmentHistory"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AgendaSettings_tenantId_key" ON "AgendaSettings"("tenantId");

-- CreateIndex (suporte a consultas por slot)
CREATE INDEX "Appointment_tenantId_date_startMinutes_professionalId_idx" ON "Appointment"("tenantId", "date", "startMinutes", "professionalId");

-- Índices únicos PARCIAIS (raw SQL — Prisma não gera índice parcial):
-- a proteção estrutural contra double-booking. CANCELLED fica FORA dos
-- índices: o slot cancelado pode ser re-agendado sem conflito com a
-- linha histórica. O índice geral antigo (sem filtro de status) é
-- recriado com o filtro.
CREATE UNIQUE INDEX "Appointment_professional_slot_key" ON "Appointment"("tenantId", "date", "startMinutes", "professionalId") WHERE "status" <> 'CANCELLED';
DROP INDEX IF EXISTS "Appointment_general_slot_key";
CREATE UNIQUE INDEX "Appointment_general_slot_key" ON "Appointment"("tenantId", "date", "startMinutes") WHERE "professionalId" IS NULL AND "status" <> 'CANCELLED';

-- CreateIndex
CREATE INDEX "Appointment_tenantId_status_date_idx" ON "Appointment"("tenantId", "status", "date");

-- AddForeignKey
ALTER TABLE "TenantBlock" ADD CONSTRAINT "TenantBlock_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppointmentHistory" ADD CONSTRAINT "AppointmentHistory_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppointmentHistory" ADD CONSTRAINT "AppointmentHistory_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "Appointment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppointmentHistory" ADD CONSTRAINT "AppointmentHistory_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgendaSettings" ADD CONSTRAINT "AgendaSettings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgendaSettings" ADD CONSTRAINT "AgendaSettings_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_canceledById_fkey" FOREIGN KEY ("canceledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
