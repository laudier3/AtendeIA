-- AlterTable: campos de produto (e-commerce) — todos aditivos e opcionais
ALTER TABLE "Service" ADD COLUMN     "sku" TEXT,
ADD COLUMN     "stockQuantity" INTEGER,
ADD COLUMN     "promoPriceCents" INTEGER,
ADD COLUMN     "imageUrl" TEXT,
ADD COLUMN     "variations" JSONB;
