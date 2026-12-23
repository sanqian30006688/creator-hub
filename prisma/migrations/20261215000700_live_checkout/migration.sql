ALTER TABLE "CampaignOrder" ADD COLUMN "stripeLive" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "StripeRecipient" ADD COLUMN "memberId" TEXT, ADD COLUMN "handle" TEXT, ADD COLUMN "startedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "StripeRecipient_memberId_key" ON "StripeRecipient"("memberId");
ALTER TABLE "StripeCheckout" ADD COLUMN "live" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "taxUsd" INTEGER, ADD COLUMN "reviewedBy" TEXT, ADD COLUMN "reviewRef" TEXT,
  ADD COLUMN "startedAt" TIMESTAMP(3), ADD COLUMN "quoteHash" TEXT,
  ADD CONSTRAINT "reviewed_live_checkout" CHECK (NOT live OR
    ("taxUsd" IS NOT NULL AND "taxUsd" BETWEEN 0 AND "grossUsd" AND "reviewedBy" IS NOT NULL AND "reviewRef" IS NOT NULL AND "quoteHash" IS NOT NULL));
