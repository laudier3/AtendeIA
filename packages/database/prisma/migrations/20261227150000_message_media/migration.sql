-- AlterTable: tipo e URL de mídia das mensagens (áudio tocável no painel)
ALTER TABLE "Message" ADD COLUMN     "messageType" TEXT,
ADD COLUMN     "mediaUrl" TEXT;
