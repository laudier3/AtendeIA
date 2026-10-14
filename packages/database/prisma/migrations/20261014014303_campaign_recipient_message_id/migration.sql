-- AlterTable
ALTER TABLE "CampaignRecipient" ADD COLUMN     "messageId" TEXT;

-- CreateIndex
CREATE INDEX "CampaignRecipient_messageId_idx" ON "CampaignRecipient"("messageId");
