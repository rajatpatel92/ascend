-- Wave 1 Migration: Multi-jurisdiction tax lots, trade-date FX, household owners,
-- opt-in cash ledger, scoped TargetAllocation, ImportTemplate, and IbkrFlexConfig.

-- 1. CreateTable: Owner
CREATE TABLE "Owner" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "taxJurisdiction" TEXT NOT NULL DEFAULT 'CA',
    "costBasisMethod" TEXT NOT NULL DEFAULT 'CRA_ACB',
    "color" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Owner_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Owner_taxJurisdiction_check" CHECK ("taxJurisdiction" IN ('CA', 'US', 'IN')),
    CONSTRAINT "Owner_costBasisMethod_check" CHECK ("costBasisMethod" IN ('CRA_ACB', 'FIFO', 'HIFO', 'LIFO', 'SPEC_ID', 'INDIA_FIFO'))
);

CREATE UNIQUE INDEX "Owner_slug_key" ON "Owner"("slug");

-- 2. CreateTable: AccountOwnership
CREATE TABLE "AccountOwnership" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "ownershipPercent" DOUBLE PRECISION NOT NULL DEFAULT 100,

    CONSTRAINT "AccountOwnership_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AccountOwnership_ownershipPercent_range" CHECK ("ownershipPercent" > 0 AND "ownershipPercent" <= 100)
);

CREATE INDEX "AccountOwnership_ownerId_idx" ON "AccountOwnership"("ownerId");
CREATE UNIQUE INDEX "AccountOwnership_accountId_ownerId_key" ON "AccountOwnership"("accountId", "ownerId");

-- 3. CreateTable: UserOwnerAccess
CREATE TABLE "UserOwnerAccess" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "accessLevel" TEXT NOT NULL DEFAULT 'VIEW',

    CONSTRAINT "UserOwnerAccess_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UserOwnerAccess_accessLevel_check" CHECK ("accessLevel" IN ('VIEW', 'MANAGE'))
);

CREATE INDEX "UserOwnerAccess_ownerId_idx" ON "UserOwnerAccess"("ownerId");
CREATE UNIQUE INDEX "UserOwnerAccess_userId_ownerId_key" ON "UserOwnerAccess"("userId", "ownerId");

-- 4. AlterTable: Account
ALTER TABLE "Account"
    ADD COLUMN "displayName" TEXT,
    ADD COLUMN "cashTrackingMode" TEXT NOT NULL DEFAULT 'HOLDINGS_ONLY',
    ADD COLUMN "cashAnchorDate" TIMESTAMP(3),
    ADD COLUMN "cashAnchorBalances" JSONB,
    ADD COLUMN "costBasisMethodOverride" TEXT;

ALTER TABLE "Account"
    ADD CONSTRAINT "Account_cashTrackingMode_check" CHECK ("cashTrackingMode" IN ('HOLDINGS_ONLY', 'CASH_TRACKED')),
    ADD CONSTRAINT "Account_costBasisMethodOverride_check" CHECK ("costBasisMethodOverride" IS NULL OR "costBasisMethodOverride" IN ('CRA_ACB', 'FIFO', 'HIFO', 'LIFO', 'SPEC_ID', 'INDIA_FIFO'));

-- 5. AlterTable: User (backfill existing household members as true, then fail-closed default false for future inserts)
ALTER TABLE "User"
    ADD COLUMN "hasUnrestrictedAccess" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "User"
    ALTER COLUMN "hasUnrestrictedAccess" SET DEFAULT false;

-- 6. AlterTable: Activity (nullable investmentId strictly for pure cash types + FX + lotSelection + idempotency)
ALTER TABLE "Activity" DROP CONSTRAINT IF EXISTS "Activity_investmentId_fkey";
ALTER TABLE "Activity"
    ALTER COLUMN "investmentId" DROP NOT NULL,
    ADD COLUMN "fxRateToUsd" DOUBLE PRECISION,
    ADD COLUMN "fxRateToAccount" DOUBLE PRECISION,
    ADD COLUMN "fxRateSource" TEXT,
    ADD COLUMN "lotSelection" JSONB,
    ADD COLUMN "importHash" TEXT,
    ADD COLUMN "externalRef" TEXT,
    ADD COLUMN "notes" TEXT,
    ADD COLUMN "meta" JSONB;

ALTER TABLE "Activity"
    ADD CONSTRAINT "Activity_fxRateSource_check" CHECK ("fxRateSource" IS NULL OR "fxRateSource" IN ('AUTO', 'MANUAL', 'BROKER')),
    ADD CONSTRAINT "Activity_investmentId_required_for_securities" CHECK ("investmentId" IS NOT NULL OR UPPER("type") IN ('DEPOSIT', 'WITHDRAWAL', 'INTEREST', 'ACCOUNT_FEE', 'TAX_WITHHELD', 'FX_CONVERSION'));

DROP INDEX IF EXISTS "Activity_accountId_idx";
CREATE UNIQUE INDEX "Activity_importHash_key" ON "Activity"("importHash");
CREATE INDEX "Activity_accountId_date_idx" ON "Activity"("accountId", "date");

ALTER TABLE "Activity"
    ADD CONSTRAINT "Activity_investmentId_fkey"
    FOREIGN KEY ("investmentId") REFERENCES "Investment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 7. AlterTable: TargetAllocation (scope by scopeKey instead of global unique symbol)
DROP INDEX IF EXISTS "TargetAllocation_symbol_key";
ALTER TABLE "TargetAllocation"
    ADD COLUMN "scopeKey" TEXT NOT NULL DEFAULT 'global';

CREATE UNIQUE INDEX "TargetAllocation_scopeKey_symbol_key" ON "TargetAllocation"("scopeKey", "symbol");

-- 8. CreateTable: ImportTemplate
CREATE TABLE "ImportTemplate" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "brokerSlug" TEXT,
    "mappingConfig" JSONB NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportTemplate_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ImportTemplate_name_key" ON "ImportTemplate"("name");

-- 9. CreateTable: IbkrFlexConfig
CREATE TABLE "IbkrFlexConfig" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "accountId" TEXT,
    "queryId" TEXT NOT NULL,
    "encryptedToken" TEXT NOT NULL,
    "tokenIv" TEXT NOT NULL,
    "tokenAuthTag" TEXT NOT NULL,
    "tokenLastFour" TEXT NOT NULL,
    "autoSyncEnabled" BOOLEAN NOT NULL DEFAULT false,
    "lastSyncAt" TIMESTAMP(3),
    "lastSyncStatus" TEXT,
    "lastSyncError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IbkrFlexConfig_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "IbkrFlexConfig_accountId_idx" ON "IbkrFlexConfig"("accountId");

-- 10. Foreign Keys
ALTER TABLE "AccountOwnership"
    ADD CONSTRAINT "AccountOwnership_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AccountOwnership"
    ADD CONSTRAINT "AccountOwnership_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "Owner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "UserOwnerAccess"
    ADD CONSTRAINT "UserOwnerAccess_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "UserOwnerAccess"
    ADD CONSTRAINT "UserOwnerAccess_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "Owner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ImportTemplate"
    ADD CONSTRAINT "ImportTemplate_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "IbkrFlexConfig"
    ADD CONSTRAINT "IbkrFlexConfig_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 11. Idempotent Backfill: collision-safe Owner slugs derived from distinct normalized Account.name
WITH distinct_names AS (
    SELECT DISTINCT LOWER(BTRIM("name")) AS "norm_name",
           MIN(BTRIM("name")) AS "raw_name"
    FROM "Account"
    WHERE NULLIF(BTRIM("name"), '') IS NOT NULL
    GROUP BY LOWER(BTRIM("name"))
),
slug_candidates AS (
    SELECT
        d."norm_name",
        d."raw_name",
        COALESCE(
            NULLIF(TRIM(BOTH '-' FROM REGEXP_REPLACE(d."norm_name", '[^a-z0-9]+', '-', 'g')), ''),
            'owner'
        ) AS "base_slug",
        COUNT(*) OVER (
            PARTITION BY COALESCE(
                NULLIF(TRIM(BOTH '-' FROM REGEXP_REPLACE(d."norm_name", '[^a-z0-9]+', '-', 'g')), ''),
                'owner'
            )
        ) AS "collision_count"
    FROM distinct_names d
),
resolved_owners AS (
    SELECT
        s."norm_name",
        s."raw_name",
        CASE
            WHEN s."collision_count" > 1 OR s."base_slug" = 'owner'
                THEN s."base_slug" || '-' || SUBSTRING(MD5(s."norm_name"), 1, 8)
            ELSE s."base_slug"
        END AS "slug"
    FROM slug_candidates s
),
dedup_users AS (
    SELECT DISTINCT ON (LOWER(BTRIM("username")))
        LOWER(BTRIM("username")) AS "norm_username",
        NULLIF(BTRIM("name"), '') AS "display_name"
    FROM "User"
    ORDER BY LOWER(BTRIM("username")), "createdAt" ASC, "id" ASC
)
INSERT INTO "Owner" ("id", "name", "slug", "taxJurisdiction", "costBasisMethod", "isDefault", "createdAt", "updatedAt")
SELECT
    gen_random_uuid()::text,
    COALESCE(u."display_name", r."raw_name"),
    r."slug",
    'CA',
    'CRA_ACB',
    false,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM resolved_owners r
LEFT JOIN dedup_users u ON u."norm_username" = r."norm_name"
ORDER BY r."slug" ASC
ON CONFLICT ("slug") DO NOTHING;

-- Backfill 100% ownership links using the exact same collision-safe slug expression
WITH distinct_names AS (
    SELECT DISTINCT LOWER(BTRIM("name")) AS "norm_name"
    FROM "Account"
    WHERE NULLIF(BTRIM("name"), '') IS NOT NULL
),
slug_candidates AS (
    SELECT
        d."norm_name",
        COALESCE(
            NULLIF(TRIM(BOTH '-' FROM REGEXP_REPLACE(d."norm_name", '[^a-z0-9]+', '-', 'g')), ''),
            'owner'
        ) AS "base_slug",
        COUNT(*) OVER (
            PARTITION BY COALESCE(
                NULLIF(TRIM(BOTH '-' FROM REGEXP_REPLACE(d."norm_name", '[^a-z0-9]+', '-', 'g')), ''),
                'owner'
            )
        ) AS "collision_count"
    FROM distinct_names d
),
resolved_slugs AS (
    SELECT
        s."norm_name",
        CASE
            WHEN s."collision_count" > 1 OR s."base_slug" = 'owner'
                THEN s."base_slug" || '-' || SUBSTRING(MD5(s."norm_name"), 1, 8)
            ELSE s."base_slug"
        END AS "slug"
    FROM slug_candidates s
)
INSERT INTO "AccountOwnership" ("id", "accountId", "ownerId", "ownershipPercent")
SELECT
    gen_random_uuid()::text,
    acc."id",
    o."id",
    100
FROM "Account" acc
JOIN resolved_slugs rs ON rs."norm_name" = LOWER(BTRIM(acc."name"))
JOIN "Owner" o ON o."slug" = rs."slug"
WHERE NULLIF(BTRIM(acc."name"), '') IS NOT NULL
ON CONFLICT ("accountId", "ownerId") DO NOTHING;

-- Ensure at least one Owner is flagged as default if any exist
WITH first_owner AS (
    SELECT "id" FROM "Owner" ORDER BY "createdAt" ASC, "id" ASC LIMIT 1
)
UPDATE "Owner"
SET "isDefault" = true
WHERE "id" IN (SELECT "id" FROM first_owner)
  AND NOT EXISTS (SELECT 1 FROM "Owner" WHERE "isDefault" = true);

-- 12. Ensure new Wave 1 system ActivityTypes exist without overwriting user-customized entries
INSERT INTO "ActivityType" ("id", "name", "behavior", "isSystem")
VALUES
    (gen_random_uuid()::text, 'RETURN_OF_CAPITAL', 'ROC', true),
    (gen_random_uuid()::text, 'PHANTOM_DIST', 'PHANTOM_DIST', true),
    (gen_random_uuid()::text, 'ACCOUNT_FEE', 'CASH_OUT', true),
    (gen_random_uuid()::text, 'TAX_WITHHELD', 'CASH_OUT', true),
    (gen_random_uuid()::text, 'FX_CONVERSION', 'FX_CONVERSION', true)
ON CONFLICT ("name") DO NOTHING;
