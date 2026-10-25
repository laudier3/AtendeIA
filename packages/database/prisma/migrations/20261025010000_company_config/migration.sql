-- CreateEnum
CREATE TYPE "CompanyConfigStatus" AS ENUM ('NOT_CONFIGURED', 'INCOMPLETE', 'COMPLETE');

-- CreateTable
CREATE TABLE "CompanyConfig" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "status" "CompanyConfigStatus" NOT NULL DEFAULT 'NOT_CONFIGURED',
    "segment" TEXT,
    "description" TEXT,
    "website" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "address" TEXT,
    "city" TEXT,
    "state" TEXT,
    "country" TEXT,
    "aiGreeting" TEXT,
    "aiPresentation" TEXT,
    "humanTransferRules" TEXT,
    "completedAt" TIMESTAMP(3),
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanyConfig_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompanyConfig_tenantId_key" ON "CompanyConfig"("tenantId");

-- CreateIndex
CREATE INDEX "CompanyConfig_status_idx" ON "CompanyConfig"("status");

-- AddForeignKey
ALTER TABLE "CompanyConfig" ADD CONSTRAINT "CompanyConfig_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyConfig" ADD CONSTRAINT "CompanyConfig_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
