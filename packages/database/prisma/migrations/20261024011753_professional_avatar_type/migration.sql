-- CreateEnum
CREATE TYPE "AvatarType" AS ENUM ('URL', 'UPLOAD');

-- AlterTable
ALTER TABLE "Professional" ADD COLUMN     "avatarType" "AvatarType";

-- Backfill legado: foto já salva por link vira URL explícita (o painel
-- lê linhas com avatarType NULL como URL, mas o dado fica normalizado).
UPDATE "Professional" SET "avatarType" = 'URL' WHERE "avatarUrl" IS NOT NULL AND "avatarUrl" <> '';
