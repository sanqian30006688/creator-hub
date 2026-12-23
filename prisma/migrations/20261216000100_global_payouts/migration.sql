-- Existing recipients and movements keep using Connect.
ALTER TABLE "StripeRecipient"
  ADD COLUMN "prebound" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "globalCountry" TEXT,
  ADD COLUMN "payoutMethod" TEXT;
ALTER TABLE "StripeMove"
  ADD COLUMN "globalCountry" TEXT,
  ADD COLUMN "globalMethod" TEXT,
  ADD COLUMN "globalSource" TEXT,
  ADD COLUMN "globalConfirmation" TEXT,
  ADD COLUMN "globalGbp" INTEGER,
  ADD CONSTRAINT "StripeMove_global_route" CHECK (
    ("globalCountry" IS NULL AND "globalMethod" IS NULL AND "globalSource" IS NULL AND "globalConfirmation" IS NULL AND "globalGbp" IS NULL)
    OR ("globalCountry" IS NOT NULL AND "globalMethod" IS NOT NULL AND "globalSource" IS NOT NULL AND "kind" = 'payout' AND "globalGbp" IS NOT NULL AND "globalGbp" > 0)
  );
