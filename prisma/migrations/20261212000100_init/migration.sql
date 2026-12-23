-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Source" AS ENUM ('DEMO', 'DIRECT', 'X_API');

-- CreateEnum
CREATE TYPE "Niche" AS ENUM ('AI_CODING', 'OPEN_SOURCE_RESEARCH', 'AI_MEDIA', 'AI_AGENTS', 'AI_NEWS_TOOLS', 'INDIE_HACKER', 'PRODUCTIVITY');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING', 'QUOTING', 'PAID', 'LIVE', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ItemStatus" AS ENUM ('SELECTED', 'CONTACTED', 'CONFIRMED', 'PUBLISHED', 'VERIFIED', 'DROPPED');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('QUEUED', 'RUNNING', 'PAUSED', 'PARTIAL', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "Creator" (
    "id" TEXT NOT NULL,
    "publicId" TEXT NOT NULL,
    "source" "Source" NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "rights" JSONB NOT NULL,
    "rightsUntil" TIMESTAMP(3),
    "xUserId" TEXT,
    "username" TEXT,
    "name" TEXT,
    "avatarUrl" TEXT,
    "bio" TEXT,
    "followersCount" BIGINT,
    "verifiedType" TEXT,
    "pinnedPostId" TEXT,
    "pinKnown" BOOLEAN NOT NULL DEFAULT false,
    "primaryLanguage" TEXT NOT NULL DEFAULT 'other',
    "niches" "Niche"[] DEFAULT ARRAY[]::"Niche"[],
    "contentStyle" TEXT,
    "bestForProducts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "audienceSummary" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "contactEmail" TEXT,
    "contactTelegram" TEXT,
    "verifiedPriceUsd" INTEGER,
    "publicPriceUsd" INTEGER,
    "priceValidUntil" TIMESTAMP(3),
    "estimatedMinUsd" INTEGER,
    "estimatedMaxUsd" INTEGER,
    "trueMedianViews" BIGINT,
    "bookmarkRate" DOUBLE PRECISION,
    "engagementRate" DOUBLE PRECISION,
    "adDensityRatio" DOUBLE PRECISION,
    "baitTweetRatio" DOUBLE PRECISION,
    "realEngagementScore" INTEGER,
    "audit" JSONB,
    "lastTweetId" TEXT,
    "lastSyncedAt" TIMESTAMP(3),
    "lastAnalyzedAt" TIMESTAMP(3),
    "lastSampledAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Creator_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Tweet" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "text" TEXT,
    "conversationId" TEXT,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "isOriginal" BOOLEAN,
    "isVisible" BOOLEAN NOT NULL DEFAULT true,
    "impressionCount" BIGINT,
    "likeCount" BIGINT,
    "replyCount" BIGINT,
    "retweetCount" BIGINT,
    "quoteCount" BIGINT,
    "bookmarkCount" BIGINT,
    "metricsAt" TIMESTAMP(3),
    "paidPartnership" BOOLEAN,
    "isBaitTweet" BOOLEAN,
    "isSponsoredAd" BOOLEAN,
    "classifiedAt" TIMESTAMP(3),
    "sampledAt" TIMESTAMP(3),
    "evidence" JSONB,

    CONSTRAINT "Tweet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TweetReply" (
    "id" TEXT NOT NULL,
    "tweetId" TEXT NOT NULL,
    "text" TEXT,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "sampleId" TEXT NOT NULL,
    "quality" TEXT,
    "evidence" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TweetReply_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchRun" (
    "id" TEXT NOT NULL,
    "sessionHash" TEXT NOT NULL,
    "productHash" TEXT NOT NULL,
    "product" JSONB NOT NULL,
    "ranked" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MatchRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignOrder" (
    "id" TEXT NOT NULL,
    "orderNo" TEXT NOT NULL,
    "idempotencyKey" UUID NOT NULL,
    "requestHash" TEXT NOT NULL,
    "brandName" TEXT NOT NULL,
    "productUrl" TEXT,
    "productSummary" TEXT,
    "contactEmail" TEXT NOT NULL,
    "contactTwitter" TEXT,
    "targetBudgetUsd" INTEGER NOT NULL,
    "launchDate" DATE,
    "acceptManualQuote" BOOLEAN NOT NULL DEFAULT false,
    "status" "OrderStatus" NOT NULL DEFAULT 'PENDING',
    "quotedTotalUsd" INTEGER,
    "quoteApprovalRef" TEXT,
    "stripePaymentLink" TEXT,
    "paymentRef" TEXT,
    "paidAmountUsd" INTEGER,
    "paidAt" TIMESTAMP(3),
    "confirmedBy" TEXT,
    "holdReason" TEXT,
    "adminNotes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "CampaignOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignItem" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "selectionSnapshot" JSONB NOT NULL,
    "aiMatchReason" TEXT,
    "collaborationForm" TEXT,
    "offerMinUsd" INTEGER,
    "offerMaxUsd" INTEGER,
    "agreedPriceUsd" INTEGER,
    "generatedDm" TEXT,
    "generatedBrief" JSONB,
    "editedAt" TIMESTAMP(3),
    "publishedTweetUrl" TEXT,
    "deliveryStatus" "ItemStatus" NOT NULL DEFAULT 'SELECTED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "parentId" TEXT,
    "targetId" TEXT,
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "checkpoint" JSONB,
    "maxCostMicros" BIGINT NOT NULL,
    "spentMicros" BIGINT NOT NULL DEFAULT 0,
    "lastErrorCode" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BudgetDay" (
    "day" DATE NOT NULL,
    "provider" TEXT NOT NULL,
    "capMicros" BIGINT NOT NULL,
    "reservedMicros" BIGINT NOT NULL DEFAULT 0,
    "spentMicros" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "BudgetDay_pkey" PRIMARY KEY ("day","provider")
);

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdminSession" (
    "tokenHash" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminSession_pkey" PRIMARY KEY ("tokenHash")
);

-- CreateTable
CREATE TABLE "RateCounter" (
    "id" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RateCounter_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Creator_publicId_key" ON "Creator"("publicId");

-- CreateIndex
CREATE UNIQUE INDEX "Creator_xUserId_key" ON "Creator"("xUserId");

-- CreateIndex
CREATE INDEX "Creator_isActive_realEngagementScore_idx" ON "Creator"("isActive", "realEngagementScore");

-- CreateIndex
CREATE INDEX "Creator_isActive_trueMedianViews_idx" ON "Creator"("isActive", "trueMedianViews");

-- CreateIndex
CREATE INDEX "Creator_source_isActive_lastSyncedAt_idx" ON "Creator"("source", "isActive", "lastSyncedAt");

-- CreateIndex
CREATE INDEX "Creator_niches_idx" ON "Creator" USING GIN ("niches");

-- CreateIndex
CREATE UNIQUE INDEX "Creator_source_sourceRef_key" ON "Creator"("source", "sourceRef");

-- CreateIndex
CREATE INDEX "Tweet_creatorId_publishedAt_idx" ON "Tweet"("creatorId", "publishedAt" DESC);

-- CreateIndex
CREATE INDEX "TweetReply_tweetId_sampleId_idx" ON "TweetReply"("tweetId", "sampleId");

-- CreateIndex
CREATE INDEX "MatchRun_expiresAt_idx" ON "MatchRun"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignOrder_orderNo_key" ON "CampaignOrder"("orderNo");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignOrder_idempotencyKey_key" ON "CampaignOrder"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignOrder_paymentRef_key" ON "CampaignOrder"("paymentRef");

-- CreateIndex
CREATE INDEX "CampaignOrder_status_createdAt_idx" ON "CampaignOrder"("status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "CampaignItem_creatorId_idx" ON "CampaignItem"("creatorId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignItem_campaignId_creatorId_key" ON "CampaignItem"("campaignId", "creatorId");

-- CreateIndex
CREATE UNIQUE INDEX "Job_idempotencyKey_key" ON "Job"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Job_status_nextRunAt_idx" ON "Job"("status", "nextRunAt");

-- CreateIndex
CREATE INDEX "Job_parentId_status_idx" ON "Job"("parentId", "status");

-- CreateIndex
CREATE INDEX "AuditEvent_entityType_entityId_createdAt_idx" ON "AuditEvent"("entityType", "entityId", "createdAt");

-- CreateIndex
CREATE INDEX "AdminSession_expiresAt_idx" ON "AdminSession"("expiresAt");

-- CreateIndex
CREATE INDEX "RateCounter_expiresAt_idx" ON "RateCounter"("expiresAt");

-- AddForeignKey
ALTER TABLE "Tweet" ADD CONSTRAINT "Tweet_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "Creator"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TweetReply" ADD CONSTRAINT "TweetReply_tweetId_fkey" FOREIGN KEY ("tweetId") REFERENCES "Tweet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignItem" ADD CONSTRAINT "CampaignItem_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "CampaignOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignItem" ADD CONSTRAINT "CampaignItem_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "Creator"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "Creator"
 ADD CHECK ("realEngagementScore" BETWEEN 0 AND 100),
 ADD CHECK ("adDensityRatio" BETWEEN 0 AND 1 AND "baitTweetRatio" BETWEEN 0 AND 1),
 ADD CHECK ("trueMedianViews" >= 0 AND "followersCount" >= 0),
 ADD CHECK ("primaryLanguage" IN ('zh','en','ja','other')),
 ADD CHECK ("verifiedPriceUsd" > 0 AND "publicPriceUsd" > 0),
 ADD CHECK (("estimatedMinUsd" IS NULL) = ("estimatedMaxUsd" IS NULL) AND "estimatedMinUsd" > 0 AND "estimatedMaxUsd" >= "estimatedMinUsd");
ALTER TABLE "Tweet" ADD CHECK ("impressionCount" >= 0 AND "likeCount" >= 0 AND "replyCount" >= 0 AND "retweetCount" >= 0 AND "quoteCount" >= 0 AND "bookmarkCount" >= 0);
ALTER TABLE "TweetReply" ADD CHECK ("quality" IN ('H','M','L'));
ALTER TABLE "CampaignOrder" ADD CHECK ("productUrl" IS NOT NULL OR "productSummary" IS NOT NULL), ADD CHECK ("targetBudgetUsd">0 AND "quotedTotalUsd">0 AND "paidAmountUsd">0);
ALTER TABLE "CampaignItem" ADD CHECK ("agreedPriceUsd">0 AND "offerMinUsd">0 AND "offerMaxUsd">="offerMinUsd" AND ("offerMinUsd" IS NULL)=("offerMaxUsd" IS NULL)),
 ADD CHECK ("collaborationForm" IN ('POST','THREAD','VIDEO'));
ALTER TABLE "BudgetDay" ADD CHECK ("reservedMicros" >= 0 AND "spentMicros" >= 0);
