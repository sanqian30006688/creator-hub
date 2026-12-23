-- CreateTable
CREATE TABLE "CreatorStore" (
    "id" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "intro" TEXT NOT NULL,
    "topics" TEXT NOT NULL,
    "offers" JSONB NOT NULL,
    "availableOn" DATE NOT NULL,
    "through" DATE NOT NULL,
    "listed" BOOLEAN NOT NULL DEFAULT true,
    "consentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreatorStore_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SmallOrder" (
    "id" TEXT NOT NULL,
    "orderNo" TEXT NOT NULL,
    "requestKey" UUID NOT NULL,
    "requestHash" TEXT NOT NULL,
    "buyerId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "brief" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "scheduled" DATE NOT NULL,
    "currency" TEXT NOT NULL,
    "gross" INTEGER NOT NULL,
    "fee" INTEGER NOT NULL,
    "paid" INTEGER NOT NULL DEFAULT 0,
    "refunded" INTEGER NOT NULL DEFAULT 0,
    "stage" TEXT NOT NULL DEFAULT 'pending',
    "draft" TEXT,
    "link" TEXT,
    "publishedAt" TIMESTAMP(3),
    "caseBy" TEXT,
    "openedAt" TIMESTAMP(3),
    "reply" TEXT,
    "rate" INTEGER,
    "challenged" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SmallOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SmallEvent" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "paidDelta" INTEGER NOT NULL DEFAULT 0,
    "refund" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SmallEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CreatorStore_memberId_key" ON "CreatorStore"("memberId");

-- CreateIndex
CREATE UNIQUE INDEX "CreatorStore_handle_key" ON "CreatorStore"("handle");

-- CreateIndex
CREATE INDEX "CreatorStore_listed_through_idx" ON "CreatorStore"("listed", "through");

-- CreateIndex
CREATE UNIQUE INDEX "SmallOrder_orderNo_key" ON "SmallOrder"("orderNo");

-- CreateIndex
CREATE UNIQUE INDEX "SmallOrder_link_key" ON "SmallOrder"("link");

-- CreateIndex
CREATE INDEX "SmallOrder_buyerId_updatedAt_idx" ON "SmallOrder"("buyerId", "updatedAt");

-- CreateIndex
CREATE INDEX "SmallOrder_storeId_scheduled_idx" ON "SmallOrder"("storeId", "scheduled");

-- CreateIndex
CREATE INDEX "SmallOrder_stage_updatedAt_idx" ON "SmallOrder"("stage", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "SmallOrder_buyerId_requestKey_key" ON "SmallOrder"("buyerId", "requestKey");

-- CreateIndex
CREATE UNIQUE INDEX "SmallEvent_orderId_version_key" ON "SmallEvent"("orderId", "version");

-- AddForeignKey
ALTER TABLE "CreatorStore" ADD CONSTRAINT "CreatorStore_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SmallOrder" ADD CONSTRAINT "SmallOrder_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "Member"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SmallOrder" ADD CONSTRAINT "SmallOrder_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "CreatorStore"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SmallEvent" ADD CONSTRAINT "SmallEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SmallOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A confirmed date is exclusive. Pending invitations do not block other brands.
CREATE UNIQUE INDEX "SmallOrder_reserved_day" ON "SmallOrder"("storeId", "scheduled")
  WHERE stage NOT IN ('pending','declined','cancelled','expired');

ALTER TABLE "SmallOrder"
  ADD CHECK ("currency" IN ('CNY','USD')),
  ADD CHECK ("format" IN ('POST','THREAD','VIDEO')),
  ADD CHECK ("stage" IN ('pending','accepted','draft','approved','published','retained','reported','completed','disputed','resolved','declined','cancelled','expired')),
  ADD CHECK ("rate" IN (0,30,80,100)),
  ADD CHECK (gross > fee AND fee > 0 AND paid BETWEEN 0 AND gross - fee AND refunded BETWEEN 0 AND gross AND paid + refunded <= gross);
