-- CreateTable
CREATE TABLE "StoreRequest" (
    "campaignId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "storeVersion" INTEGER NOT NULL,
    "format" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "net" INTEGER NOT NULL,
    "gross" INTEGER NOT NULL,
    "terms" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoreRequest_pkey" PRIMARY KEY ("campaignId")
);

-- CreateIndex
CREATE INDEX "StoreRequest_storeId_createdAt_idx" ON "StoreRequest"("storeId", "createdAt");

-- AddForeignKey
ALTER TABLE "StoreRequest" ADD CONSTRAINT "StoreRequest_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "CampaignOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreRequest" ADD CONSTRAINT "StoreRequest_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "CreatorStore"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
