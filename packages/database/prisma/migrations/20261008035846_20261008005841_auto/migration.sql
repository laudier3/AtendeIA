-- CreateTable
CREATE TABLE "SupportFaqItem" (
    "id" UUID NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportFaqItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SupportFaqItem_active_sortOrder_idx" ON "SupportFaqItem"("active", "sortOrder");
