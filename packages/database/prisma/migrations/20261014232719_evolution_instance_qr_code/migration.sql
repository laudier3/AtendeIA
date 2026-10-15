-- CreateEnum
CREATE TYPE "EvolutionConnectionState" AS ENUM ('DISCONNECTED', 'CONNECTING', 'CONNECTED', 'ERROR');

-- AlterEnum
ALTER TYPE "WebhookSource" ADD VALUE 'EVOLUTION';

-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN     "evolutionInstanceId" UUID;

-- CreateTable
CREATE TABLE "EvolutionInstance" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "instanceName" TEXT NOT NULL,
    "tokenEncrypted" TEXT,
    "webhookSecretHash" TEXT NOT NULL,
    "qrEncrypted" TEXT,
    "qrGeneratedAt" TIMESTAMP(3),
    "qrCount" INTEGER NOT NULL DEFAULT 0,
    "state" "EvolutionConnectionState" NOT NULL DEFAULT 'DISCONNECTED',
    "remoteJid" TEXT,
    "phone" TEXT,
    "name" TEXT,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EvolutionInstance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EvolutionInstance_tenantId_key" ON "EvolutionInstance"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "EvolutionInstance_instanceName_key" ON "EvolutionInstance"("instanceName");

-- CreateIndex
CREATE INDEX "EvolutionInstance_tenantId_idx" ON "EvolutionInstance"("tenantId");

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_evolutionInstanceId_fkey" FOREIGN KEY ("evolutionInstanceId") REFERENCES "EvolutionInstance"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvolutionInstance" ADD CONSTRAINT "EvolutionInstance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
