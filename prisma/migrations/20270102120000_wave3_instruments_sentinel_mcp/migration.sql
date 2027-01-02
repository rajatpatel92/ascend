-- Wave 3: Additive schema for Employer Equity Comp, Fixed-Income Ladder, Options Wheel, Scoped ApiKey, and Proactive Sentinel

-- 1. EquityGrant (RSU, ESPP, ISO, NSO)
CREATE TABLE IF NOT EXISTS "EquityGrant" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "accountId" TEXT,
    "symbol" TEXT NOT NULL,
    "grantType" TEXT NOT NULL,
    "grantName" TEXT NOT NULL,
    "grantDate" TIMESTAMP(3) NOT NULL,
    "totalShares" DOUBLE PRECISION NOT NULL,
    "vestedShares" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "strikePrice" DOUBLE PRECISION,
    "esppDiscountPct" DOUBLE PRECISION,
    "offeringStartPrice" DOUBLE PRECISION,
    "withholdingTaxPct" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "vestSchedule" JSONB NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EquityGrant_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EquityGrant_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Owner"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "EquityGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "EquityGrant_grantType_check" CHECK ("grantType" IN ('RSU', 'ESPP', 'ISO', 'NSO')),
    CONSTRAINT "EquityGrant_totalShares_check" CHECK ("totalShares" >= 0),
    CONSTRAINT "EquityGrant_vestedShares_check" CHECK ("vestedShares" >= 0),
    CONSTRAINT "EquityGrant_withholdingTaxPct_check" CHECK ("withholdingTaxPct" >= 0 AND "withholdingTaxPct" <= 100),
    CONSTRAINT "EquityGrant_esppDiscountPct_check" CHECK ("esppDiscountPct" IS NULL OR ("esppDiscountPct" >= 0 AND "esppDiscountPct" <= 100))
);

CREATE INDEX IF NOT EXISTS "EquityGrant_ownerId_idx" ON "EquityGrant"("ownerId");
CREATE INDEX IF NOT EXISTS "EquityGrant_accountId_idx" ON "EquityGrant"("accountId");
CREATE INDEX IF NOT EXISTS "EquityGrant_symbol_idx" ON "EquityGrant"("symbol");

-- 2. FixedIncomeInstrument (GIC, FD, TBILL, BOND, PPF, EPF, SGB)
CREATE TABLE IF NOT EXISTS "FixedIncomeInstrument" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "accountId" TEXT,
    "name" TEXT NOT NULL,
    "instrumentType" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CAD',
    "principal" DOUBLE PRECISION NOT NULL,
    "faceValue" DOUBLE PRECISION,
    "couponRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "compounding" TEXT NOT NULL DEFAULT 'ANNUAL',
    "issueDate" TIMESTAMP(3) NOT NULL,
    "maturityDate" TIMESTAMP(3) NOT NULL,
    "taxTag" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FixedIncomeInstrument_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FixedIncomeInstrument_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Owner"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "FixedIncomeInstrument_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "FixedIncomeInstrument_instrumentType_check" CHECK ("instrumentType" IN ('GIC', 'FD', 'TBILL', 'BOND', 'PPF', 'EPF', 'SGB')),
    CONSTRAINT "FixedIncomeInstrument_compounding_check" CHECK ("compounding" IN ('ANNUAL', 'SEMI_ANNUAL', 'QUARTERLY', 'MONTHLY', 'SIMPLE', 'AT_MATURITY')),
    CONSTRAINT "FixedIncomeInstrument_principal_check" CHECK ("principal" >= 0)
);

CREATE INDEX IF NOT EXISTS "FixedIncomeInstrument_ownerId_idx" ON "FixedIncomeInstrument"("ownerId");
CREATE INDEX IF NOT EXISTS "FixedIncomeInstrument_accountId_idx" ON "FixedIncomeInstrument"("accountId");
CREATE INDEX IF NOT EXISTS "FixedIncomeInstrument_maturityDate_idx" ON "FixedIncomeInstrument"("maturityDate");

-- 3. OptionContract (Covered Calls / Cash-Secured Puts Wheel)
CREATE TABLE IF NOT EXISTS "OptionContract" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "accountId" TEXT,
    "underlyingSymbol" TEXT NOT NULL,
    "optionType" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "strikePrice" DOUBLE PRECISION NOT NULL,
    "expiryDate" TIMESTAMP(3) NOT NULL,
    "contracts" INTEGER NOT NULL,
    "multiplier" INTEGER NOT NULL DEFAULT 100,
    "openPremium" DOUBLE PRECISION NOT NULL,
    "openFees" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "closePremium" DOUBLE PRECISION,
    "closeFees" DOUBLE PRECISION DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "openedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "linkedActivityId" TEXT,
    "rolledToId" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OptionContract_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OptionContract_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Owner"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "OptionContract_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "OptionContract_optionType_check" CHECK ("optionType" IN ('CALL', 'PUT')),
    CONSTRAINT "OptionContract_side_check" CHECK ("side" IN ('SHORT', 'LONG')),
    CONSTRAINT "OptionContract_status_check" CHECK ("status" IN ('OPEN', 'CLOSED', 'EXPIRED', 'ROLLED', 'ASSIGNED')),
    CONSTRAINT "OptionContract_contracts_check" CHECK ("contracts" > 0),
    CONSTRAINT "OptionContract_multiplier_check" CHECK ("multiplier" > 0)
);

CREATE INDEX IF NOT EXISTS "OptionContract_ownerId_idx" ON "OptionContract"("ownerId");
CREATE INDEX IF NOT EXISTS "OptionContract_accountId_idx" ON "OptionContract"("accountId");
CREATE INDEX IF NOT EXISTS "OptionContract_underlyingSymbol_idx" ON "OptionContract"("underlyingSymbol");
CREATE INDEX IF NOT EXISTS "OptionContract_status_expiryDate_idx" ON "OptionContract"("status", "expiryDate");

-- 4. ApiKey (Scoped SHA-256 Hashed MCP/API Keys)
CREATE TABLE IF NOT EXISTS "ApiKey" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenPrefix" TEXT NOT NULL,
    "tokenLastFour" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'READ',
    "allowedOwnerIds" JSONB,
    "createdByUserId" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ApiKey_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ApiKey_scope_check" CHECK ("scope" IN ('READ', 'WRITE'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "ApiKey_tokenHash_key" ON "ApiKey"("tokenHash");
CREATE INDEX IF NOT EXISTS "ApiKey_createdByUserId_idx" ON "ApiKey"("createdByUserId");
CREATE INDEX IF NOT EXISTS "ApiKey_revokedAt_idx" ON "ApiKey"("revokedAt");

-- 5. SentinelChannel (Encrypted Notification Webhooks / SMTP)
CREATE TABLE IF NOT EXISTS "SentinelChannel" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "channelType" TEXT NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "encryptedConfig" TEXT NOT NULL,
    "configIv" TEXT NOT NULL,
    "configAuthTag" TEXT NOT NULL,
    "lastTestAt" TIMESTAMP(3),
    "lastTestStatus" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SentinelChannel_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SentinelChannel_channelType_check" CHECK ("channelType" IN ('NTFY', 'TELEGRAM', 'DISCORD', 'SLACK', 'SMTP'))
);

-- 6. SentinelRule (Alert Rule Configurations)
CREATE TABLE IF NOT EXISTS "SentinelRule" (
    "id" TEXT NOT NULL,
    "ruleType" TEXT NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "ownerId" TEXT,
    "paramsJson" JSONB NOT NULL,
    "lastEvaluatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SentinelRule_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SentinelRule_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Owner"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SentinelRule_ruleType_check" CHECK ("ruleType" IN ('DRIFT_BREACH', 'WASH_CLEARED', 'CONTRIBUTION_DEADLINE', 'EX_DIVIDEND', 'MATURITY', 'OPTION_EXPIRY', 'RSU_VEST', 'WEEKLY_DIGEST'))
);

CREATE INDEX IF NOT EXISTS "SentinelRule_ownerId_idx" ON "SentinelRule"("ownerId");
CREATE INDEX IF NOT EXISTS "SentinelRule_ruleType_idx" ON "SentinelRule"("ruleType");

-- 7. SentinelEventLog (Deduplicated Dispatch Audit Log)
CREATE TABLE IF NOT EXISTS "SentinelEventLog" (
    "id" TEXT NOT NULL,
    "ruleType" TEXT NOT NULL,
    "channelId" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SentinelEventLog_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SentinelEventLog_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "SentinelChannel"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SentinelEventLog_status_check" CHECK ("status" IN ('SENT', 'FAILED', 'SKIPPED_DEMO'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "SentinelEventLog_dedupeKey_key" ON "SentinelEventLog"("dedupeKey");
CREATE INDEX IF NOT EXISTS "SentinelEventLog_ruleType_createdAt_idx" ON "SentinelEventLog"("ruleType", "createdAt");
CREATE INDEX IF NOT EXISTS "SentinelEventLog_channelId_idx" ON "SentinelEventLog"("channelId");
