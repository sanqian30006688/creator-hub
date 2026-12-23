-- CreateTable
CREATE TABLE "XSubscription" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT,
    "creatorId" TEXT,
    "owner" TEXT NOT NULL,
    "codeHash" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" TIMESTAMP(3),
    "checkRequested" BOOLEAN NOT NULL DEFAULT false,
    "checkedAt" TIMESTAMP(3),
    "recipient" TEXT NOT NULL,
    "recipientHash" TEXT NOT NULL,
    "xIdHash" TEXT,
    "automatic" BOOLEAN NOT NULL,

    CONSTRAINT "XSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "XNotice" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "orderVersion" INTEGER NOT NULL,
    "event" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "XNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "XSubscription_campaignId_key" ON "XSubscription"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "XSubscription_creatorId_key" ON "XSubscription"("creatorId");

-- CreateIndex
CREATE UNIQUE INDEX "XSubscription_codeHash_key" ON "XSubscription"("codeHash");

-- CreateIndex
CREATE INDEX "XSubscription_recipientHash_idx" ON "XSubscription"("recipientHash");

-- CreateIndex
CREATE INDEX "XSubscription_xIdHash_idx" ON "XSubscription"("xIdHash");

-- CreateIndex
CREATE INDEX "XNotice_state_createdAt_idx" ON "XNotice"("state", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "XNotice_subscriptionId_campaignId_orderVersion_key" ON "XNotice"("subscriptionId", "campaignId", "orderVersion");

-- AddForeignKey
ALTER TABLE "XSubscription" ADD CONSTRAINT "XSubscription_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "CampaignOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "XSubscription" ADD CONSTRAINT "XSubscription_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "Creator"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "XNotice" ADD CONSTRAINT "XNotice_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "XSubscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "XNotice" ADD CONSTRAINT "XNotice_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "CampaignOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "XSubscription" ADD CONSTRAINT "XSubscription_one_subject"
  CHECK (num_nonnulls("creatorId","campaignId") = 1);
ALTER TABLE "XSubscription" ADD CONSTRAINT "XSubscription_consent"
  CHECK (("codeHash" IS NULL) = ("confirmedAt" IS NOT NULL));
