-- CreateTable
CREATE TABLE "StripeRecipient" (
    "creatorId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "account" TEXT,
    "ready" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StripeRecipient_pkey" PRIMARY KEY ("creatorId")
);

-- CreateTable
CREATE TABLE "StripeCheckout" (
    "campaignId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "grossUsd" INTEGER NOT NULL,
    "session" TEXT,
    "intent" TEXT,
    "charge" TEXT,
    "grossGbp" INTEGER,
    "feeGbp" INTEGER,
    "blocked" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StripeCheckout_pkey" PRIMARY KEY ("campaignId")
);

-- CreateTable
CREATE TABLE "StripeMove" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "usd" INTEGER NOT NULL,
    "amount" INTEGER NOT NULL,
    "destination" TEXT NOT NULL,
    "reference" TEXT,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StripeMove_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StripeReceipt" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StripeReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StripeRecipient_account_key" ON "StripeRecipient"("account");

-- CreateIndex
CREATE UNIQUE INDEX "StripeCheckout_id_key" ON "StripeCheckout"("id");

-- CreateIndex
CREATE UNIQUE INDEX "StripeCheckout_session_key" ON "StripeCheckout"("session");

-- CreateIndex
CREATE UNIQUE INDEX "StripeCheckout_intent_key" ON "StripeCheckout"("intent");

-- CreateIndex
CREATE UNIQUE INDEX "StripeCheckout_charge_key" ON "StripeCheckout"("charge");

-- CreateIndex
CREATE UNIQUE INDEX "StripeMove_reference_key" ON "StripeMove"("reference");

-- CreateIndex
CREATE INDEX "StripeMove_campaignId_state_idx" ON "StripeMove"("campaignId", "state");

-- AddForeignKey
ALTER TABLE "StripeCheckout" ADD CONSTRAINT "StripeCheckout_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "CampaignOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StripeMove" ADD CONSTRAINT "StripeMove_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "StripeCheckout"("campaignId") ON DELETE RESTRICT ON UPDATE CASCADE;

