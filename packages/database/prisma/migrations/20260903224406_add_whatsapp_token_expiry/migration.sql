/*
  Warnings:

  - A unique constraint covering the columns `[phoneNumberId]` on the table `WhatsAppConnection` will be added. If there are existing duplicate values, this will fail.

*/
-- DropIndex
DROP INDEX "WhatsAppConnection_tenantId_phoneNumberId_key";

-- AlterTable
ALTER TABLE "WhatsAppConnection" ADD COLUMN     "tokenExpiresAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppConnection_phoneNumberId_key" ON "WhatsAppConnection"("phoneNumberId");
