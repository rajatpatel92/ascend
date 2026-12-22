-- AlterTable
ALTER TABLE "AccountType" ADD COLUMN "taxStatus" TEXT NOT NULL DEFAULT 'TAXABLE';

-- Backfill known tax-sheltered account types so existing portfolios preserve behavior
UPDATE "AccountType"
SET "taxStatus" = 'TAX_FREE'
WHERE UPPER("name") IN ('TFSA', 'ROTH IRA', 'FHSA', 'PPF', 'NRE');

UPDATE "AccountType"
SET "taxStatus" = 'TAX_DEFERRED'
WHERE UPPER("name") IN ('RRSP', 'LIRA', 'RESP', '401(K)', 'TRADITIONAL IRA', 'EPF', 'NPS');

-- CreateTable
CREATE TABLE "AccountTypeContributionLimit" (
    "id" TEXT NOT NULL,
    "accountTypeId" TEXT NOT NULL,
    "taxYear" INTEGER NOT NULL,
    "limitAmount" DOUBLE PRECISION NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountTypeContributionLimit_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AccountTypeContributionLimit_limitAmount_non_negative" CHECK ("limitAmount" >= 0),
    CONSTRAINT "AccountTypeContributionLimit_window_order" CHECK ("windowStart" <= "windowEnd")
);

-- CreateIndex
CREATE INDEX "AccountTypeContributionLimit_accountTypeId_idx" ON "AccountTypeContributionLimit"("accountTypeId");

-- CreateIndex
CREATE UNIQUE INDEX "AccountTypeContributionLimit_accountTypeId_taxYear_key" ON "AccountTypeContributionLimit"("accountTypeId", "taxYear");

-- AddForeignKey
ALTER TABLE "AccountTypeContributionLimit" ADD CONSTRAINT "AccountTypeContributionLimit_accountTypeId_fkey" FOREIGN KEY ("accountTypeId") REFERENCES "AccountType"("id") ON DELETE CASCADE ON UPDATE CASCADE;
