-- CreateTable
CREATE TABLE "OrderAccess" (
    "campaignId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,

    CONSTRAINT "OrderAccess_pkey" PRIMARY KEY ("campaignId")
);

-- CreateTable
CREATE TABLE "OrderGrant" (
    "sessionHash" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderGrant_pkey" PRIMARY KEY ("sessionHash","campaignId")
);

-- CreateTable
CREATE TABLE "DeliveryReport" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "itemVersion" INTEGER NOT NULL,
    "measuredOn" DATE NOT NULL,
    "impressions" BIGINT NOT NULL,
    "likes" BIGINT,
    "replies" BIGINT,
    "reposts" BIGINT,
    "bookmarks" BIGINT,
    "shareLink" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OrderGrant_expiresAt_idx" ON "OrderGrant"("expiresAt");

-- CreateIndex
CREATE INDEX "OrderGrant_campaignId_idx" ON "OrderGrant"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryReport_itemId_itemVersion_key" ON "DeliveryReport"("itemId", "itemVersion");

-- AddForeignKey
ALTER TABLE "OrderAccess" ADD CONSTRAINT "OrderAccess_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "CampaignOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderGrant" ADD CONSTRAINT "OrderGrant_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "OrderAccess"("campaignId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryReport" ADD CONSTRAINT "DeliveryReport_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "CampaignItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
