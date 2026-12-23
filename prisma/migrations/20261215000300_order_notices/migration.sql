-- CreateTable
CREATE TABLE "SmallNotice" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "task" BOOLEAN NOT NULL,
    "availableAt" TIMESTAMP(3) NOT NULL,
    "readAt" TIMESTAMP(3),

    CONSTRAINT "SmallNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SmallNotice_role_readAt_availableAt_idx" ON "SmallNotice"("role", "readAt", "availableAt");

-- CreateIndex
CREATE INDEX "SmallNotice_availableAt_id_idx" ON "SmallNotice"("availableAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SmallNotice_orderId_version_role_kind_key" ON "SmallNotice"("orderId", "version", "role", "kind");

-- AddForeignKey
ALTER TABLE "SmallNotice" ADD CONSTRAINT "SmallNotice_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SmallOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SmallNotice" ADD CHECK ("role" IN ('brand', 'creator', 'operator'));
