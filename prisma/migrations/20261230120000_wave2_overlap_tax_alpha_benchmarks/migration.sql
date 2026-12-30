-- Wave 2: Additive schema for Owner tax rates, MarketDataCache MER/domicile, Blended Benchmarks, and TaxProxyPair

-- 1. Owner configurable tax rates (nullable so existing rows inherit jurisdiction defaults)
ALTER TABLE "Owner"
    ADD COLUMN IF NOT EXISTS "marginalTaxRate" DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS "capitalGainsInclusion" DOUBLE PRECISION;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Owner_marginalTaxRate_check') THEN
        ALTER TABLE "Owner"
            ADD CONSTRAINT "Owner_marginalTaxRate_check"
            CHECK ("marginalTaxRate" IS NULL OR ("marginalTaxRate" >= 0 AND "marginalTaxRate" <= 100));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Owner_capitalGainsInclusion_check') THEN
        ALTER TABLE "Owner"
            ADD CONSTRAINT "Owner_capitalGainsInclusion_check"
            CHECK ("capitalGainsInclusion" IS NULL OR ("capitalGainsInclusion" >= 0 AND "capitalGainsInclusion" <= 100));
    END IF;
END $$;

-- 2. MarketDataCache fund expense ratio & domicile
ALTER TABLE "MarketDataCache"
    ADD COLUMN IF NOT EXISTS "expenseRatio" DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS "fundDomicile" TEXT;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'MarketDataCache_expenseRatio_check') THEN
        ALTER TABLE "MarketDataCache"
            ADD CONSTRAINT "MarketDataCache_expenseRatio_check"
            CHECK ("expenseRatio" IS NULL OR ("expenseRatio" >= 0 AND "expenseRatio" <= 0.25));
    END IF;
END $$;

-- 3. Benchmark optional blended components JSON
ALTER TABLE "Benchmark"
    ADD COLUMN IF NOT EXISTS "components" JSONB;

-- 4. Customizable Tax-Loss Harvesting Proxy ETF Pairs
CREATE TABLE IF NOT EXISTS "TaxProxyPair" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT,
    "sourceSymbol" TEXT NOT NULL,
    "proxySymbol" TEXT NOT NULL,
    "jurisdiction" TEXT NOT NULL DEFAULT 'CA',
    "reason" TEXT,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaxProxyPair_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TaxProxyPair_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Owner"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TaxProxyPair_jurisdiction_check" CHECK ("jurisdiction" IN ('CA', 'US', 'IN'))
);

CREATE INDEX IF NOT EXISTS "TaxProxyPair_ownerId_idx" ON "TaxProxyPair"("ownerId");
CREATE INDEX IF NOT EXISTS "TaxProxyPair_sourceSymbol_idx" ON "TaxProxyPair"("sourceSymbol");
CREATE UNIQUE INDEX IF NOT EXISTS "TaxProxyPair_unique_pair_idx"
    ON "TaxProxyPair"(COALESCE("ownerId", ''), "sourceSymbol", "proxySymbol");

-- 5. Seed common non-identical proxy ETF pairs (idempotent)
INSERT INTO "TaxProxyPair" ("id", "ownerId", "sourceSymbol", "proxySymbol", "jurisdiction", "reason", "isSystem")
VALUES
    ('tp-ca-vun-xuu', NULL, 'VUN.TO', 'XUU.TO', 'CA', 'CRSP US Total Market → S&P Total Market (different index provider)', true),
    ('tp-ca-xuu-vun', NULL, 'XUU.TO', 'VUN.TO', 'CA', 'S&P Total Market → CRSP US Total Market (different index provider)', true),
    ('tp-ca-veqt-xeqt', NULL, 'VEQT.TO', 'XEQT.TO', 'CA', 'FTSE Global All Cap → S&P/MSCI All-Equity (different index family & weights)', true),
    ('tp-ca-xeqt-veqt', NULL, 'XEQT.TO', 'VEQT.TO', 'CA', 'S&P/MSCI All-Equity → FTSE Global All Cap (different index family & weights)', true),
    ('tp-ca-vfv-zsp', NULL, 'VFV.TO', 'ZSP.TO', 'CA', 'Alternative S&P 500 CAD wrapper (verify tax advisor comfort before use)', true),
    ('tp-ca-vfv-vun', NULL, 'VFV.TO', 'VUN.TO', 'CA', 'S&P 500 → CRSP US Total Market (distinct broad US index)', true),
    ('tp-ca-xic-vcn', NULL, 'XIC.TO', 'VCN.TO', 'CA', 'S&P/TSX Capped Composite → FTSE Canada All Cap', true),
    ('tp-ca-vcn-xic', NULL, 'VCN.TO', 'XIC.TO', 'CA', 'FTSE Canada All Cap → S&P/TSX Capped Composite', true),
    ('tp-ca-xef-viu', NULL, 'XEF.TO', 'VIU.TO', 'CA', 'MSCI EAFE IMI → FTSE Developed All Cap ex North America', true),
    ('tp-ca-viu-xef', NULL, 'VIU.TO', 'XEF.TO', 'CA', 'FTSE Developed All Cap ex NA → MSCI EAFE IMI', true),
    ('tp-ca-zag-xbb', NULL, 'ZAG.TO', 'XBB.TO', 'CA', 'BMO Aggregate Bond → iShares Core Canadian Universe Bond', true),
    ('tp-ca-xbb-vab', NULL, 'XBB.TO', 'VAB.TO', 'CA', 'iShares Core Universe Bond → Vanguard Canadian Aggregate Bond', true),
    ('tp-us-vti-schb', NULL, 'VTI', 'SCHB', 'US', 'CRSP US Total Market → Dow Jones U.S. Broad Stock Market', true),
    ('tp-us-schb-itot', NULL, 'SCHB', 'ITOT', 'US', 'Dow Jones U.S. Broad → S&P Total Market', true),
    ('tp-us-voo-itot', NULL, 'VOO', 'ITOT', 'US', 'S&P 500 → S&P Total Market (broader index exposure)', true),
    ('tp-us-voo-schb', NULL, 'VOO', 'SCHB', 'US', 'S&P 500 → Dow Jones U.S. Broad Stock Market', true),
    ('tp-us-vxus-ixus', NULL, 'VXUS', 'IXUS', 'US', 'FTSE Global All Cap ex US → MSCI ACWI ex USA IMI', true),
    ('tp-us-ixus-vxus', NULL, 'IXUS', 'VXUS', 'US', 'MSCI ACWI ex USA IMI → FTSE Global All Cap ex US', true),
    ('tp-us-qqq-schg', NULL, 'QQQ', 'SCHG', 'US', 'Nasdaq-100 → Dow Jones U.S. Large-Cap Growth', true),
    ('tp-us-bnd-agg', NULL, 'BND', 'AGG', 'US', 'Bloomberg US Aggregate Float-Adjusted → Core US Aggregate', true),
    ('tp-in-nifty-jr', NULL, 'NIFTYBEES.NS', 'JUNIORBEES.NS', 'IN', 'Nifty 50 → Nifty Next 50 (distinct Indian equity index)', true)
ON CONFLICT DO NOTHING;

-- 6. Seed built-in blended benchmarks (idempotent)
INSERT INTO "Benchmark" ("id", "symbol", "name", "components", "isSystem")
VALUES
    ('bm-blend-ccp', 'BLEND:CCP', 'Canadian Couch Potato (30/50/20)', '[{"symbol":"^GSPTSE","weight":30},{"symbol":"^GSPC","weight":50},{"symbol":"XBB.TO","weight":20}]'::jsonb, true),
    ('bm-blend-6040', 'BLEND:6040', '60/40 Global Blend', '[{"symbol":"^GSPC","weight":60},{"symbol":"AGG","weight":40}]'::jsonb, true),
    ('bm-blend-na-in', 'BLEND:NA_IN', 'NA + India Growth (55/25/20)', '[{"symbol":"^GSPC","weight":55},{"symbol":"^GSPTSE","weight":25},{"symbol":"^NSEI","weight":20}]'::jsonb, true)
ON CONFLICT ("symbol") DO NOTHING;
