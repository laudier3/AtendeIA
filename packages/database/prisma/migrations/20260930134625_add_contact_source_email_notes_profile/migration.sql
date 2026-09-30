-- CreateEnum
CREATE TYPE "ContactSource" AS ENUM ('WHATSAPP', 'MANUAL', 'IMPORT');

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "email" TEXT,
ADD COLUMN     "notes" TEXT,
ADD COLUMN     "profile" JSONB,
ADD COLUMN     "source" "ContactSource" NOT NULL DEFAULT 'WHATSAPP';
