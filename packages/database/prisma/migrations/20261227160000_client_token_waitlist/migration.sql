-- AlterTable: token do cliente para remarcar/cancelar sozinho
ALTER TABLE "Appointment" ADD COLUMN     "clientToken" TEXT;

-- CreateTable: lista de espera
CREATE TYPE "WaitlistStatus" AS ENUM ('WAITING', 'NOTIFIED', 'EXPIRED');

CREATE TABLE "WaitlistEntry" (
    "id" TEXT NOT NULL,
    "tenantId" UUID NOT NULL,
    "date" TEXT NOT NULL,
    "serviceId" UUID,
    "professionalId" UUID,
    "contactId" UUID,
    "status" "WaitlistStatus" NOT NULL DEFAULT 'WAITING',
    "notifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WaitlistEntry_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Appointment_clientToken_key" ON "Appointment"("clientToken");
CREATE UNIQUE INDEX "WaitlistEntry_contactId_date_serviceId_key" ON "WaitlistEntry"("contactId", "date", "serviceId");
CREATE INDEX "WaitlistEntry_tenantId_date_status_idx" ON "WaitlistEntry"("tenantId", "date", "status");

ALTER TABLE "WaitlistEntry" ADD CONSTRAINT "WaitlistEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WaitlistEntry" ADD CONSTRAINT "WaitlistEntry_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "WaitlistEntry" ADD CONSTRAINT "WaitlistEntry_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "WaitlistEntry" ADD CONSTRAINT "WaitlistEntry_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
