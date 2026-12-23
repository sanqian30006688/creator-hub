-- Retain the username returned by X only for the login challenge and its verified session.
ALTER TABLE "LoginFlow" ADD COLUMN "xHandle" TEXT;
ALTER TABLE "BetaSession" ADD COLUMN "xHandle" TEXT;
-- Legacy listings must also be reviewed before they can be booked.
ALTER TABLE "CreatorStore"
    ADD COLUMN "reviewStatus" TEXT NOT NULL DEFAULT 'pending',
    ADD COLUMN "reviewNote" TEXT,
    ADD COLUMN "sampleUrl" TEXT,
    ADD COLUMN "reviewedAt" TIMESTAMP(3),
    ALTER COLUMN "listed" SET DEFAULT false;
UPDATE "CreatorStore" SET "listed" = false WHERE "listed";
ALTER TABLE "CreatorStore" ADD CONSTRAINT "CreatorStore_review_check"
    CHECK ("reviewStatus" IN ('pending','approved','returned') AND
        (NOT "listed" OR ("reviewStatus" = 'approved' AND "sampleUrl" IS NOT NULL)));
CREATE INDEX "CreatorStore_reviewStatus_updatedAt_idx" ON "CreatorStore" ("reviewStatus","updatedAt");
