-- CreateEnum
CREATE TYPE "AutonomyLevel" AS ENUM ('ASSISTED', 'SEMI', 'AUTONOMOUS');

-- AlterTable
ALTER TABLE "AiDecision" ADD COLUMN     "actor" TEXT;

-- CreateTable
CREATE TABLE "AutonomySettings" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "level" "AutonomyLevel" NOT NULL DEFAULT 'ASSISTED',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "maxMessagesPerDay" INTEGER NOT NULL DEFAULT 10,
    "allowedHours" JSONB,
    "killSwitchAt" TIMESTAMP(3),
    "killSwitchReason" TEXT,
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutonomySettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AutonomySettings_tenantId_key" ON "AutonomySettings"("tenantId");

-- AddForeignKey
ALTER TABLE "AutonomySettings" ADD CONSTRAINT "AutonomySettings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutonomySettings" ADD CONSTRAINT "AutonomySettings_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
