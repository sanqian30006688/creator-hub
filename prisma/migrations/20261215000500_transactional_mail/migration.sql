-- CreateTable
CREATE TABLE "MailSubscription" (
    "id" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "cipher" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailDispatch" (
    "key" TEXT NOT NULL,
    "subscriptionId" TEXT,
    "noticeId" TEXT,
    "kind" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'waiting',
    "availableAt" TIMESTAMP(3) NOT NULL,
    "attemptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailDispatch_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "MailSubscription_memberId_key" ON "MailSubscription"("memberId");

-- CreateIndex
CREATE UNIQUE INDEX "MailDispatch_noticeId_key" ON "MailDispatch"("noticeId");

-- CreateIndex
CREATE INDEX "MailDispatch_state_availableAt_idx" ON "MailDispatch"("state", "availableAt");

-- CreateIndex
CREATE INDEX "MailDispatch_attemptedAt_idx" ON "MailDispatch"("attemptedAt");

-- CreateIndex
CREATE INDEX "MailDispatch_subscriptionId_attemptedAt_idx" ON "MailDispatch"("subscriptionId", "attemptedAt");

-- AddForeignKey
ALTER TABLE "MailSubscription" ADD CONSTRAINT "MailSubscription_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailDispatch" ADD CONSTRAINT "MailDispatch_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "MailSubscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailDispatch" ADD CONSTRAINT "MailDispatch_noticeId_fkey" FOREIGN KEY ("noticeId") REFERENCES "SmallNotice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "MailSubscription" ADD CHECK (("verifiedAt" IS NULL) <> ("expiresAt" IS NULL));
ALTER TABLE "MailSubscription" ADD CHECK ("attempts" BETWEEN 0 AND 5);
ALTER TABLE "MailDispatch" ADD CHECK ("kind" IN ('verify','storeApproved','storeReturned','order'));
ALTER TABLE "MailDispatch" ADD CHECK ("state" IN ('waiting','sending','accepted','delivered','failed','unknown','skipped','limited','bounced','suppressed'));
