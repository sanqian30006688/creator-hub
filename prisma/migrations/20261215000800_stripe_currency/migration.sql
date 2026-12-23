ALTER TABLE "StripeCheckout" ADD COLUMN "settlementCurrency" TEXT NOT NULL DEFAULT 'gbp',
  ADD COLUMN "settledMinor" INTEGER, ADD COLUMN "feeMinor" INTEGER,
  ADD CONSTRAINT "stripe_settlement_units" CHECK (
    "settlementCurrency" IN ('gbp','usd','eur','hkd') AND
    (NOT live OR charge IS NULL OR ("settledMinor" IS NOT NULL AND "settledMinor">0
      AND "feeMinor" IS NOT NULL AND "feeMinor" BETWEEN 0 AND "settledMinor")));
