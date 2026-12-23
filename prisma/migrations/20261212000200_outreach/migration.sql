-- CreateEnum
CREATE TYPE "ContactChannel" AS ENUM ('X_DM', 'EMAIL', 'TELEGRAM', 'OTHER');

-- CreateEnum
CREATE TYPE "OutreachKind" AS ENUM ('SENT', 'FOLLOW_UP', 'INTERESTED', 'NEGOTIATING', 'DECLINED');

-- AlterTable
ALTER TABLE "CampaignItem" ADD COLUMN     "scheduledFor" DATE;

-- CreateTable
CREATE TABLE "Outreach" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "itemVersion" INTEGER NOT NULL,
    "kind" "OutreachKind" NOT NULL,
    "channel" "ContactChannel" NOT NULL,
    "note" VARCHAR(500),
    "followUpDate" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Outreach_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Outreach_itemId_itemVersion_key" ON "Outreach"("itemId", "itemVersion");

-- AddForeignKey
ALTER TABLE "Outreach" ADD CONSTRAINT "Outreach_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "CampaignItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
