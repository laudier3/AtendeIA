-- CreateTable
CREATE TABLE "Professional" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "role" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Professional_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProfessionalBlock" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "professionalId" UUID NOT NULL,
    "date" TEXT NOT NULL,
    "startMinutes" INTEGER,
    "endMinutes" INTEGER,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProfessionalBlock_pkey" PRIMARY KEY ("id")
);

-- CreateTable (m2m implícito Professional <-> Service)
CREATE TABLE "_ProfessionalToService" (
    "A" UUID NOT NULL,
    "B" UUID NOT NULL,

    CONSTRAINT "_ProfessionalToService_AB_pkey" PRIMARY KEY ("A","B")
);

-- AlterTable
ALTER TABLE "AvailabilityWindow" ADD COLUMN     "professionalId" UUID;

-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN     "professionalId" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "Professional_tenantId_name_key" ON "Professional"("tenantId", "name");

-- CreateIndex
CREATE INDEX "Professional_tenantId_active_idx" ON "Professional"("tenantId", "active");

-- CreateIndex
CREATE INDEX "ProfessionalBlock_professionalId_date_idx" ON "ProfessionalBlock"("professionalId", "date");

-- CreateIndex
CREATE INDEX "ProfessionalBlock_tenantId_date_idx" ON "ProfessionalBlock"("tenantId", "date");

-- CreateIndex
CREATE INDEX "AvailabilityWindow_tenantId_professionalId_idx" ON "AvailabilityWindow"("tenantId", "professionalId");

-- CreateIndex
CREATE INDEX "_ProfessionalToService_B_index" ON "_ProfessionalToService"("B");

-- CreateIndex
CREATE INDEX "Appointment_tenantId_date_professionalId_idx" ON "Appointment"("tenantId", "date", "professionalId");

-- O unique geral por slot é substituído pelo unique COM profissional:
-- profissionais DIFERENTES podem ocupar o mesmo horário; o mesmo
-- profissional não. (Prisma não gera índice parcial; o caso geral com
-- professionalId NULL é coberto pelo índice parcial abaixo — Postgres
-- trata NULLs como distintos em unique.)
DROP INDEX IF EXISTS "Appointment_tenantId_date_startMinutes_key";

-- CreateIndex
CREATE UNIQUE INDEX "Appointment_tenantId_date_startMinutes_professionalId_key" ON "Appointment"("tenantId", "date", "startMinutes", "professionalId");

-- Índice parcial (raw SQL): proteção contra double-booking do slot GERAL
-- (professionalId NULL) — o unique acima não cobre NULLs.
CREATE UNIQUE INDEX "Appointment_general_slot_key" ON "Appointment"("tenantId", "date", "startMinutes") WHERE "professionalId" IS NULL;

-- AddForeignKey
ALTER TABLE "Professional" ADD CONSTRAINT "Professional_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProfessionalBlock" ADD CONSTRAINT "ProfessionalBlock_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProfessionalBlock" ADD CONSTRAINT "ProfessionalBlock_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AvailabilityWindow" ADD CONSTRAINT "AvailabilityWindow_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_ProfessionalToService" ADD CONSTRAINT "_ProfessionalToService_A_fkey" FOREIGN KEY ("A") REFERENCES "Professional"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_ProfessionalToService" ADD CONSTRAINT "_ProfessionalToService_B_fkey" FOREIGN KEY ("B") REFERENCES "Service"("id") ON DELETE CASCADE ON UPDATE CASCADE;
