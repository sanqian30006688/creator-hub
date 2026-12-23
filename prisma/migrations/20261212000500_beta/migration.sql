-- AlterTable
ALTER TABLE "CampaignOrder" ADD COLUMN     "memberId" TEXT;

-- CreateTable
CREATE TABLE "BetaInvite" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "BetaInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Member" (
    "id" TEXT NOT NULL,
    "identityHash" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "inviteId" TEXT,
    "seedCipher" TEXT NOT NULL,
    "lastStep" INTEGER NOT NULL,
    "backups" TEXT[],
    "disabledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Member_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoginFlow" (
    "tokenHash" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "stateHash" TEXT,
    "identityHash" TEXT,
    "inviteHash" TEXT,
    "sealed" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoginFlow_pkey" PRIMARY KEY ("tokenHash")
);

-- CreateTable
CREATE TABLE "BetaSession" (
    "tokenHash" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BetaSession_pkey" PRIMARY KEY ("tokenHash")
);

-- CreateTable
CREATE TABLE "Feedback" (
    "id" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "response" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Feedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Protection" (
    "id" TEXT NOT NULL DEFAULT 'site',
    "inviteOnly" BOOLEAN NOT NULL DEFAULT false,
    "freeze" BOOLEAN NOT NULL DEFAULT false,
    "pauseBilling" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "Protection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceCall" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "jobId" TEXT,
    "creatorId" TEXT,
    "status" TEXT NOT NULL,
    "costMicros" BIGINT NOT NULL,
    "elapsedMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServiceCall_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Exposure" (
    "memberId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "publicId" TEXT NOT NULL,

    CONSTRAINT "Exposure_pkey" PRIMARY KEY ("memberId","day","publicId")
);

-- CreateIndex
CREATE UNIQUE INDEX "BetaInvite_tokenHash_key" ON "BetaInvite"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "Member_identityHash_key" ON "Member"("identityHash");

-- CreateIndex
CREATE UNIQUE INDEX "Member_inviteId_key" ON "Member"("inviteId");

-- CreateIndex
CREATE INDEX "LoginFlow_expiresAt_idx" ON "LoginFlow"("expiresAt");

-- CreateIndex
CREATE INDEX "BetaSession_expiresAt_idx" ON "BetaSession"("expiresAt");

-- CreateIndex
CREATE INDEX "Feedback_memberId_createdAt_idx" ON "Feedback"("memberId", "createdAt");

-- CreateIndex
CREATE INDEX "ServiceCall_createdAt_idx" ON "ServiceCall"("createdAt");

-- CreateIndex
CREATE INDEX "ServiceCall_creatorId_idx" ON "ServiceCall"("creatorId");

-- CreateIndex
CREATE INDEX "Exposure_day_idx" ON "Exposure"("day");

-- AddForeignKey
ALTER TABLE "Member" ADD CONSTRAINT "Member_inviteId_fkey" FOREIGN KEY ("inviteId") REFERENCES "BetaInvite"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BetaSession" ADD CONSTRAINT "BetaSession_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
