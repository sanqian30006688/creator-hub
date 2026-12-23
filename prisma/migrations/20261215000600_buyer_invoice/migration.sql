CREATE TABLE "SmallInvoice" (
    "orderId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "cipher" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SmallInvoice_pkey" PRIMARY KEY ("orderId"),
    CONSTRAINT "SmallInvoice_sample_only" CHECK ("number" ~ '^SAMPLE-XS-S[A-F0-9]{12}$')
);
CREATE UNIQUE INDEX "SmallInvoice_number_key" ON "SmallInvoice"("number");
ALTER TABLE "SmallInvoice" ADD CONSTRAINT "SmallInvoice_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "SmallOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
