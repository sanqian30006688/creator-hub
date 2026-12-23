-- CreateTable
CREATE TABLE "FinanceEvent" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "orderVersion" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "externalKey" TEXT,
    "documentNumber" TEXT,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FinanceEvent_externalKey_key" ON "FinanceEvent"("externalKey");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceEvent_documentNumber_key" ON "FinanceEvent"("documentNumber");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceEvent_campaignId_orderVersion_key" ON "FinanceEvent"("campaignId", "orderVersion");

-- AddForeignKey
ALTER TABLE "FinanceEvent" ADD CONSTRAINT "FinanceEvent_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "CampaignOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
