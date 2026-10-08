-- AlterEnum
ALTER TYPE "ConversationStatus" ADD VALUE 'HUMAN_ACTIVE';

-- AlterTable
ALTER TABLE "AIAgent" ADD COLUMN     "responseLength" TEXT NOT NULL DEFAULT 'medio',
ADD COLUMN     "useEmojis" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN     "lastHumanMessageAt" TIMESTAMP(3);
