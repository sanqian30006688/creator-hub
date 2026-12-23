-- CreateTable
CREATE TABLE "SecurityCount" (
    "day" DATE NOT NULL,
    "code" TEXT NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "SecurityCount_pkey" PRIMARY KEY ("day","code")
);
