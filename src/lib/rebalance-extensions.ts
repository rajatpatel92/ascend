import {
    computeRebalancePlan,
    inferPriceInDisplayCurrency,
    type AccountHoldingBreakdown,
    type PlannedRebalanceRow,
    type RebalanceItem,
    type RebalancePlanOptions,
    type RebalancePlanSummary,
    type TargetConfig
} from './rebalance-planner.ts';
import {
    buildOwnerAccountTypeBucketKey,
    type OwnerAccountTypeRoomSummary,
    type TaxStatus
} from './contribution-limits.ts';

export type { TaxStatus };

export type FundingSource =
    | 'INTERNAL_PROCEEDS'
    | 'INTERNAL_CASH'
    | 'NEW_CONTRIBUTION'
    | 'OVERFLOW'
    | 'MIXED'
    | 'NONE';

export interface EligibleAccountInfo {
    id: string;
    name: string;
    type: string;
    currency: string;
    platformName: string;
    taxStatus: TaxStatus;
}

export interface AccountTradeAllocation {
    accountId?: string | null;
    accountName: string;
    accountType: string;
    accountCurrency?: string;
    platformName: string;
    taxStatus: TaxStatus;
    heldShares: number;
    heldValue: number;
    suggestedAction: 'BUY' | 'SELL' | 'HOLD';
    suggestedShares: number;
    suggestedValue: number;
    fundingSource?: FundingSource;
    internalProceedsValue?: number;
    internalCashValue?: number;
    newContributionValue?: number;
    overflowValue?: number;
    capYear?: number | null;
}

export interface AccountTradeGuidance {
    allocations: AccountTradeAllocation[];
    primaryVenueLabel: string | null;
    hasTaxableSellWarning: boolean;
    hasContributionCapSpill?: boolean;
    overflowValue?: number;
    hitCapAccounts?: string[];
    overflowTargetAccounts?: string[];
    capSpillNote?: string | null;
}

export type RebalanceDimension =
    | 'TICKER'
    | 'CATEGORY'
    | 'LOOKTHROUGH_GEO'
    | 'LOOKTHROUGH_SECTOR'
    | 'UNDERLYING_ASSET_CLASS';

export interface LookThroughTargetEntry {
    bucket: string;
    targetPercentage: number;
}

export interface CategoryTargetConfig {
    investmentType: string;
    targetPercentage: number;
}

export interface ConstituentAllocation {
    symbol: string;
    currentValue: number;
    currentPercentInCategory: number;
    suggestedShares: number;
    suggestedValue: number;
    assetPrice: number;
    assetCurrency: string;
}

export interface PlannedCategoryRow extends PlannedRebalanceRow {
    investmentType: string;
    constituents: ConstituentAllocation[];
}

export interface CategoryRebalanceResult {
    rows: PlannedCategoryRow[];
    summary: RebalancePlanSummary;
}

export interface RebalanceProfile {
    id: string;
    name: string;
    dimension: RebalanceDimension;
    tickerTargets: TargetConfig[];
    categoryTargets: CategoryTargetConfig[];
    lookThroughTargets?: Record<string, LookThroughTargetEntry[]>;
    candidateTickers?: Record<string, string>;
    concentrationCapEnabled?: boolean;
    maxSingleStockPercent?: number;
    includeUnvestedEquity?: boolean;
    accountTypes?: string[];
    investmentTypes?: string[];
    excludeSymbols?: string;
    updatedAt: string;
}

export interface RebalanceProfileStore {
    activeProfileId: string;
    profiles: RebalanceProfile[];
}

export interface GlidePathScheduleReport {
    activeCount: number;
    netAnnualDrift: number;
    hasNetDriftWarning: boolean;
    lastAdjustedDate: string | null;
    nextAdjustmentDate: string | null;
}

const VALUE_EPSILON = 0.01;

const TAX_FREE_TYPES = new Set([
    'TFSA',
    'ROTH IRA',
    'FHSA',
    'PPF',
    'NRE'
]);

const TAX_DEFERRED_TYPES = new Set([
    'RRSP',
    'LIRA',
    'RESP',
    '401(K)',
    'TRADITIONAL IRA',
    'EPF',
    'NPS'
]);

/**
 * Classifies an account type into Tax-Free, Tax-Deferred, or Taxable buckets.
 * Prefers user-configured DB taxStatusMap (matching `TYPE::CURRENCY` then `TYPE`),
 * falling back to legacy defaults only when no DB entry exists.
 */
export function classifyAccountTaxStatus(
    accountType: string,
    taxStatusMap?: Map<string, TaxStatus>,
    currency?: string
): TaxStatus {
    const normalized = (accountType || '').trim().toUpperCase();
    if (taxStatusMap && normalized) {
        const currKey = (currency || '').trim().toUpperCase();
        if (currKey && taxStatusMap.has(`${normalized}::${currKey}`)) {
            return taxStatusMap.get(`${normalized}::${currKey}`)!;
        }
        if (taxStatusMap.has(normalized)) {
            return taxStatusMap.get(normalized)!;
        }
    }
    if (TAX_FREE_TYPES.has(normalized)) return 'TAX_FREE';
    if (TAX_DEFERRED_TYPES.has(normalized)) return 'TAX_DEFERRED';
    return 'TAXABLE';
}

export function getTaxStatusLabel(status: TaxStatus): string {
    if (status === 'TAX_FREE') return 'Tax-Free';
    if (status === 'TAX_DEFERRED') return 'Tax-Deferred';
    return 'Taxable';
}

function getSellPriorityRank(status: TaxStatus): number {
    if (status === 'TAX_FREE') return 0;
    if (status === 'TAX_DEFERRED') return 1;
    return 2;
}

/**
 * Allocates a planned symbol trade across the accounts holding that symbol, prioritizing
 * tax-sheltered accounts for SELLs and highlighting taxable capital-gains warnings.
 */
export function allocateTradeAcrossAccounts(
    accounts: AccountHoldingBreakdown[] | undefined,
    effectiveAction: 'BUY' | 'SELL' | 'HOLD',
    tradeValue: number,
    tradeShares: number,
    wholeShares: boolean,
    taxStatusMap?: Map<string, TaxStatus>
): AccountTradeGuidance {
    if (!accounts || accounts.length === 0) {
        return {
            allocations: [],
            primaryVenueLabel: null,
            hasTaxableSellWarning: false
        };
    }

    const totalHeldValue = accounts.reduce((s, a) => s + a.value, 0);
    const totalHeldShares = accounts.reduce((s, a) => s + a.quantity, 0);
    const unitValue = totalHeldShares > 0 && totalHeldValue > 0
        ? totalHeldValue / totalHeldShares
        : (tradeShares > 0 ? tradeValue / tradeShares : 0);

    const enriched = accounts.map((a) => ({
        ...a,
        taxStatus: a.taxStatus ?? classifyAccountTaxStatus(a.accountType, taxStatusMap, a.accountCurrency)
    }));

    if (effectiveAction === 'HOLD' || tradeValue <= VALUE_EPSILON) {
        return {
            allocations: enriched.map((a) => ({
                accountName: a.accountName,
                accountType: a.accountType,
                platformName: a.platformName,
                taxStatus: a.taxStatus,
                heldShares: a.quantity,
                heldValue: a.value,
                suggestedAction: 'HOLD',
                suggestedShares: 0,
                suggestedValue: 0
            })),
            primaryVenueLabel: null,
            hasTaxableSellWarning: false
        };
    }

    if (effectiveAction === 'SELL') {
        // Order: TAX_FREE -> TAX_DEFERRED -> TAXABLE, then largest balance first
        const ordered = [...enriched].sort((a, b) => {
            const rankDiff = getSellPriorityRank(a.taxStatus) - getSellPriorityRank(b.taxStatus);
            if (rankDiff !== 0) return rankDiff;
            return b.value - a.value;
        });

        let remainingValue = tradeValue;
        let hasTaxableSellWarning = false;

        const allocations: AccountTradeAllocation[] = ordered.map((a) => {
            if (remainingValue <= VALUE_EPSILON || a.value <= VALUE_EPSILON) {
                return {
                    accountName: a.accountName,
                    accountType: a.accountType,
                    platformName: a.platformName,
                    taxStatus: a.taxStatus,
                    heldShares: a.quantity,
                    heldValue: a.value,
                    suggestedAction: 'HOLD',
                    suggestedShares: 0,
                    suggestedValue: 0
                };
            }

            let assignValue = Math.min(remainingValue, a.value);
            let assignShares = unitValue > 0 ? Math.min(a.quantity, assignValue / unitValue) : 0;

            if (wholeShares && unitValue > 0) {
                assignShares = Math.min(Math.floor(a.quantity), Math.round(assignShares));
                assignValue = assignShares * unitValue;
            }

            if (assignValue > VALUE_EPSILON && (assignShares > 0.0001 || !wholeShares)) {
                remainingValue = Math.max(0, remainingValue - assignValue);
                if (a.taxStatus === 'TAXABLE') {
                    hasTaxableSellWarning = true;
                }
                return {
                    accountName: a.accountName,
                    accountType: a.accountType,
                    platformName: a.platformName,
                    taxStatus: a.taxStatus,
                    heldShares: a.quantity,
                    heldValue: a.value,
                    suggestedAction: 'SELL',
                    suggestedShares: assignShares,
                    suggestedValue: assignValue
                };
            }

            return {
                accountName: a.accountName,
                accountType: a.accountType,
                platformName: a.platformName,
                taxStatus: a.taxStatus,
                heldShares: a.quantity,
                heldValue: a.value,
                suggestedAction: 'HOLD',
                suggestedShares: 0,
                suggestedValue: 0
            };
        });

        const activeSells = allocations.filter((a) => a.suggestedAction === 'SELL');
        let primaryVenueLabel: string | null = null;
        if (activeSells.length === 1) {
            primaryVenueLabel = `Sell in ${activeSells[0].accountName} (${getTaxStatusLabel(activeSells[0].taxStatus)})`;
        } else if (activeSells.length > 1) {
            primaryVenueLabel = `Sell across ${activeSells.length} accounts (${activeSells[0].accountName} first)`;
        }

        return {
            allocations,
            primaryVenueLabel,
            hasTaxableSellWarning
        };
    }

    // BUY: Prefer highest tax-sheltered account already holding the position
    const orderedBuy = [...enriched].sort((a, b) => {
        const rankDiff = getSellPriorityRank(a.taxStatus) - getSellPriorityRank(b.taxStatus);
        if (rankDiff !== 0) return rankDiff;
        return b.value - a.value;
    });
    const preferred = orderedBuy[0];

    const allocations: AccountTradeAllocation[] = orderedBuy.map((a, idx) => ({
        accountName: a.accountName,
        accountType: a.accountType,
        platformName: a.platformName,
        taxStatus: a.taxStatus,
        heldShares: a.quantity,
        heldValue: a.value,
        suggestedAction: idx === 0 ? 'BUY' : 'HOLD',
        suggestedShares: idx === 0 ? tradeShares : 0,
        suggestedValue: idx === 0 ? tradeValue : 0
    }));

    const primaryVenueLabel = preferred
        ? `Buy in ${preferred.accountName} (${getTaxStatusLabel(preferred.taxStatus)})`
        : null;

    return {
        allocations,
        primaryVenueLabel,
        hasTaxableSellWarning: false
    };
}

export interface PlanAccountRoutingResult {
    guidanceBySymbol: Map<string, AccountTradeGuidance>;
    postPlanRoomSummaries: OwnerAccountTypeRoomSummary[];
    taxableSellCount: number;
    capSpillCount: number;
}

/**
 * Portfolio-wide sequential tax- and contribution-limit-aware router.
 *
 * Pass 1 (SELLs): Routes sells Tax-Free -> Tax-Deferred -> Taxable and credits
 *                 internal sell proceeds per accountId (consuming $0 room on subsequent buys).
 * Pass 2 (BUYs):  Sorted largest-first for deterministic allocation:
 *                 (2a) Uses same-account internal sell proceeds first (INTERNAL_PROCEEDS).
 *                 (2b) Routes remaining external cash Tax-Free -> Tax-Deferred -> Taxable,
 *                      preferring accounts already holding the symbol within the same tier,
 *                      enforcing shared per-owner contribution room caps across all rows,
 *                      and auto-spilling excess buys to the next eligible active account.
 */
export function allocatePlanAcrossAccounts(params: {
    rows: PlannedRebalanceRow[];
    eligibleAccounts: EligibleAccountInfo[];
    roomSummaries: OwnerAccountTypeRoomSummary[];
    idleCashByAccount?: Map<string, number> | Array<{ accountId: string; cashDisplay: number }>;
    taxStatusMap?: Map<string, TaxStatus>;
    wholeShares: boolean;
    formatMoney?: (val: number) => string;
}): PlanAccountRoutingResult {
    const {
        rows,
        eligibleAccounts,
        roomSummaries,
        idleCashByAccount,
        taxStatusMap,
        wholeShares,
        formatMoney = (val) => val.toFixed(0)
    } = params;

    const guidanceBySymbol = new Map<string, AccountTradeGuidance>();
    const internalProceedsByAccId = new Map<string, number>();
    const internalCashByAccId = new Map<string, number>();
    if (idleCashByAccount instanceof Map) {
        for (const [accId, cash] of idleCashByAccount.entries()) {
            if (accId && Number.isFinite(cash) && cash > VALUE_EPSILON) {
                internalCashByAccId.set(accId, cash);
            }
        }
    } else if (Array.isArray(idleCashByAccount)) {
        for (const item of idleCashByAccount) {
            if (item?.accountId && Number.isFinite(item.cashDisplay) && item.cashDisplay > VALUE_EPSILON) {
                internalCashByAccId.set(item.accountId, item.cashDisplay);
            }
        }
    }

    // Build shared mutable room ledgers (display currency)
    interface RoomLedger {
        summary: OwnerAccountTypeRoomSummary;
        primaryRemaining: number;
        nextRemaining: number;
        plannedPrimary: number;
        plannedNext: number;
    }

    const roomLedgerByBucket = new Map<string, RoomLedger>();
    for (const s of roomSummaries) {
        roomLedgerByBucket.set(s.bucketKey, {
            summary: s,
            primaryRemaining: s.hasLimit ? Math.max(0, s.remainingDisplay) : Infinity,
            nextRemaining: s.overlappingNextWindow ? Math.max(0, s.overlappingNextWindow.remainingDisplay) : 0,
            plannedPrimary: 0,
            plannedNext: 0
        });
    }

    // Build canonical bucket key lookup (matches computeOwnerContributionUsage when CAD/USD accounts share one config)
    const canonicalBucketByOwnerType = new Map<string, string>();
    for (const s of roomSummaries) {
        const prefixKey = `${(s.ownerName || '').trim().toUpperCase()}::${(s.accountType || '').trim().toUpperCase()}`;
        if (!canonicalBucketByOwnerType.has(prefixKey)) {
            canonicalBucketByOwnerType.set(prefixKey, s.bucketKey);
        }
    }

    const getBucketKey = (ownerName: string, accountType: string, currency: string) => {
        const exact = buildOwnerAccountTypeBucketKey(ownerName, accountType, currency);
        if (roomLedgerByBucket.has(exact)) return exact;
        const prefixKey = `${(ownerName || '').trim().toUpperCase()}::${(accountType || '').trim().toUpperCase()}`;
        return canonicalBucketByOwnerType.get(prefixKey) || exact;
    };

    const getAvailableRoom = (bucketKey: string): number => {
        const ledger = roomLedgerByBucket.get(bucketKey);
        if (!ledger || !ledger.summary.hasLimit) return Infinity;
        return ledger.primaryRemaining + ledger.nextRemaining;
    };

    const consumeRoom = (bucketKey: string, amount: number): number | null => {
        const ledger = roomLedgerByBucket.get(bucketKey);
        if (!ledger || !ledger.summary.hasLimit || amount <= VALUE_EPSILON) return null;

        let rem = amount;
        let usedYear: number | null = ledger.summary.taxYear;

        if (ledger.primaryRemaining > VALUE_EPSILON) {
            const takePrimary = Math.min(rem, ledger.primaryRemaining);
            ledger.primaryRemaining = Math.max(0, ledger.primaryRemaining - takePrimary);
            ledger.plannedPrimary += takePrimary;
            rem -= takePrimary;
        }
        if (rem > VALUE_EPSILON && ledger.nextRemaining > VALUE_EPSILON) {
            const takeNext = Math.min(rem, ledger.nextRemaining);
            ledger.nextRemaining = Math.max(0, ledger.nextRemaining - takeNext);
            ledger.plannedNext += takeNext;
            rem -= takeNext;
            if (!usedYear || takeNext > 0 && ledger.primaryRemaining <= VALUE_EPSILON) {
                usedYear = ledger.summary.overlappingNextWindow?.taxYear ?? usedYear;
            }
        }
        return usedYear;
    };

    const sellRows = rows.filter((r) => r.effectiveAction === 'SELL' && r.tradeValue > VALUE_EPSILON);
    const buyRows = rows
        .filter((r) => r.effectiveAction === 'BUY' && r.tradeValue > VALUE_EPSILON)
        .sort((a, b) => b.tradeValue - a.tradeValue);
    const holdRows = rows.filter((r) => r.effectiveAction === 'HOLD' || r.tradeValue <= VALUE_EPSILON);

    // Populate HOLD rows
    for (const row of holdRows) {
        const held = row.accounts || [];
        guidanceBySymbol.set(row.symbol, {
            allocations: held.map((a) => ({
                accountId: a.accountId,
                accountName: a.accountName,
                accountType: a.accountType,
                accountCurrency: a.accountCurrency,
                platformName: a.platformName,
                taxStatus: a.taxStatus ?? classifyAccountTaxStatus(a.accountType, taxStatusMap, a.accountCurrency),
                heldShares: a.quantity,
                heldValue: a.value,
                suggestedAction: 'HOLD',
                suggestedShares: 0,
                suggestedValue: 0,
                fundingSource: 'NONE'
            })),
            primaryVenueLabel: null,
            hasTaxableSellWarning: false,
            hasContributionCapSpill: false,
            capSpillNote: null
        });
    }

    // Pass 1: SELLs (Tax-Free -> Tax-Deferred -> Taxable)
    let taxableSellCount = 0;
    for (const row of sellRows) {
        const held = row.accounts || [];
        if (held.length === 0) {
            guidanceBySymbol.set(row.symbol, {
                allocations: [],
                primaryVenueLabel: null,
                hasTaxableSellWarning: false,
                hasContributionCapSpill: false,
                capSpillNote: null
            });
            continue;
        }

        const totalHeldValue = held.reduce((s, a) => s + a.value, 0);
        const totalHeldShares = held.reduce((s, a) => s + a.quantity, 0);
        const unitPrice = inferPriceInDisplayCurrency(row) ||
            (totalHeldShares > 0 && totalHeldValue > 0 ? totalHeldValue / totalHeldShares : 0);

        const ordered = [...held]
            .map((a) => ({
                ...a,
                taxStatus: a.taxStatus ?? classifyAccountTaxStatus(a.accountType, taxStatusMap, a.accountCurrency)
            }))
            .sort((a, b) => {
                const rankDiff = getSellPriorityRank(a.taxStatus) - getSellPriorityRank(b.taxStatus);
                if (rankDiff !== 0) return rankDiff;
                return b.value - a.value;
            });

        let remainingValue = row.tradeValue;
        let hasTaxableSellWarning = false;

        const allocations: AccountTradeAllocation[] = ordered.map((a) => {
            if (remainingValue <= VALUE_EPSILON || a.value <= VALUE_EPSILON) {
                return {
                    accountId: a.accountId,
                    accountName: a.accountName,
                    accountType: a.accountType,
                    accountCurrency: a.accountCurrency,
                    platformName: a.platformName,
                    taxStatus: a.taxStatus,
                    heldShares: a.quantity,
                    heldValue: a.value,
                    suggestedAction: 'HOLD',
                    suggestedShares: 0,
                    suggestedValue: 0,
                    fundingSource: 'NONE'
                };
            }

            let assignValue = Math.min(remainingValue, a.value);
            let assignShares = unitPrice > 0 ? Math.min(a.quantity, assignValue / unitPrice) : 0;

            if (wholeShares && unitPrice > 0) {
                assignShares = Math.min(Math.floor(a.quantity + 1e-6), Math.round(assignShares));
                assignValue = Math.min(assignShares * unitPrice, a.value);
            }

            if (assignValue > VALUE_EPSILON && (assignShares > 0.0001 || !wholeShares)) {
                remainingValue = Math.max(0, remainingValue - assignValue);
                if (a.taxStatus === 'TAXABLE') {
                    hasTaxableSellWarning = true;
                }
                if (a.accountId) {
                    internalProceedsByAccId.set(
                        a.accountId,
                        (internalProceedsByAccId.get(a.accountId) || 0) + assignValue
                    );
                }
                return {
                    accountId: a.accountId,
                    accountName: a.accountName,
                    accountType: a.accountType,
                    accountCurrency: a.accountCurrency,
                    platformName: a.platformName,
                    taxStatus: a.taxStatus,
                    heldShares: a.quantity,
                    heldValue: a.value,
                    suggestedAction: 'SELL',
                    suggestedShares: assignShares,
                    suggestedValue: assignValue,
                    fundingSource: 'NONE'
                };
            }

            return {
                accountId: a.accountId,
                accountName: a.accountName,
                accountType: a.accountType,
                accountCurrency: a.accountCurrency,
                platformName: a.platformName,
                taxStatus: a.taxStatus,
                heldShares: a.quantity,
                heldValue: a.value,
                suggestedAction: 'HOLD',
                suggestedShares: 0,
                suggestedValue: 0,
                fundingSource: 'NONE'
            };
        });

        if (hasTaxableSellWarning) taxableSellCount += 1;

        const activeSells = allocations.filter((a) => a.suggestedAction === 'SELL');
        let primaryVenueLabel: string | null = null;
        if (activeSells.length === 1) {
            primaryVenueLabel = `Sell in ${activeSells[0].accountName} ${activeSells[0].accountType} (${getTaxStatusLabel(activeSells[0].taxStatus)})`;
        } else if (activeSells.length > 1) {
            primaryVenueLabel = `Sell across ${activeSells.length} accounts (${activeSells[0].accountName} ${activeSells[0].accountType} first)`;
        }

        guidanceBySymbol.set(row.symbol, {
            allocations,
            primaryVenueLabel,
            hasTaxableSellWarning,
            hasContributionCapSpill: false,
            capSpillNote: null
        });
    }

    // Pass 2: BUYs (Internal proceeds -> Tracked idle cash -> Tax-Free -> Tax-Deferred -> Taxable with cap & auto-spill)
    let capSpillCount = 0;

    for (const row of buyRows) {
        const held = row.accounts || [];
        const unitPrice = inferPriceInDisplayCurrency(row) ||
            (row.tradeShares > 0 ? row.tradeValue / row.tradeShares : 0);

        // Merge held accounts with all eligible active accounts for auto-spill routing
        interface Candidate {
            key: string;
            accountId: string | null;
            accountName: string;
            accountType: string;
            accountCurrency: string;
            platformName: string;
            taxStatus: TaxStatus;
            heldShares: number;
            heldValue: number;
            isHolding: boolean;
            bucketKey: string;
        }

        const candidateMap = new Map<string, Candidate>();
        for (const h of held) {
            const accCurr = (h.accountCurrency || 'USD').toUpperCase();
            const key = h.accountId || `unassigned:${h.accountName}:${h.accountType}:${h.platformName}`;
            candidateMap.set(key, {
                key,
                accountId: h.accountId,
                accountName: h.accountName,
                accountType: h.accountType,
                accountCurrency: accCurr,
                platformName: h.platformName,
                taxStatus: h.taxStatus ?? classifyAccountTaxStatus(h.accountType, taxStatusMap, accCurr),
                heldShares: h.quantity,
                heldValue: h.value,
                isHolding: true,
                bucketKey: getBucketKey(h.accountName, h.accountType, accCurr)
            });
        }
        for (const ea of eligibleAccounts) {
            const accCurr = (ea.currency || 'USD').toUpperCase();
            if (!candidateMap.has(ea.id)) {
                candidateMap.set(ea.id, {
                    key: ea.id,
                    accountId: ea.id,
                    accountName: ea.name,
                    accountType: ea.type,
                    accountCurrency: accCurr,
                    platformName: ea.platformName,
                    taxStatus: ea.taxStatus ?? classifyAccountTaxStatus(ea.type, taxStatusMap, accCurr),
                    heldShares: 0,
                    heldValue: 0,
                    isHolding: false,
                    bucketKey: getBucketKey(ea.name, ea.type, accCurr)
                });
            }
        }

        const candidates = Array.from(candidateMap.values());
        if (candidates.length === 0) {
            guidanceBySymbol.set(row.symbol, {
                allocations: [],
                primaryVenueLabel: null,
                hasTaxableSellWarning: false,
                hasContributionCapSpill: false,
                capSpillNote: null
            });
            continue;
        }

        // Order: Tax-Free -> Tax-Deferred -> Taxable, already-holding first, then larger holding value
        candidates.sort((a, b) => {
            const rankDiff = getSellPriorityRank(a.taxStatus) - getSellPriorityRank(b.taxStatus);
            if (rankDiff !== 0) return rankDiff;
            if (a.isHolding !== b.isHolding) return a.isHolding ? -1 : 1;
            return b.heldValue - a.heldValue;
        });

        const assignedByKey = new Map<string, {
            shares: number;
            value: number;
            internalProceedsValue: number;
            internalCashValue: number;
            newContributionValue: number;
            overflowValue: number;
            fundingSource: FundingSource;
            capYear: number | null;
        }>();

        const recordAllocation = (
            cand: Candidate,
            shares: number,
            value: number,
            fundingSource: FundingSource,
            capYear: number | null
        ) => {
            const prev = assignedByKey.get(cand.key);
            const incInternal = fundingSource === 'INTERNAL_PROCEEDS' ? value : 0;
            const incCash = fundingSource === 'INTERNAL_CASH' ? value : 0;
            const incNew = fundingSource === 'NEW_CONTRIBUTION' ? value : 0;
            const incOverflow = fundingSource === 'OVERFLOW' ? value : 0;

            if (!prev) {
                assignedByKey.set(cand.key, {
                    shares,
                    value,
                    internalProceedsValue: incInternal,
                    internalCashValue: incCash,
                    newContributionValue: incNew,
                    overflowValue: incOverflow,
                    fundingSource,
                    capYear
                });
            } else {
                prev.shares += shares;
                prev.value += value;
                prev.internalProceedsValue += incInternal;
                prev.internalCashValue += incCash;
                prev.newContributionValue += incNew;
                prev.overflowValue += incOverflow;
                const activeKinds = [
                    prev.internalProceedsValue > VALUE_EPSILON,
                    prev.internalCashValue > VALUE_EPSILON,
                    prev.newContributionValue > VALUE_EPSILON,
                    prev.overflowValue > VALUE_EPSILON
                ].filter(Boolean).length;
                if (activeKinds > 1) {
                    prev.fundingSource = 'MIXED';
                } else if (prev.overflowValue > VALUE_EPSILON) {
                    prev.fundingSource = 'OVERFLOW';
                } else if (prev.newContributionValue > VALUE_EPSILON) {
                    prev.fundingSource = 'NEW_CONTRIBUTION';
                } else if (prev.internalCashValue > VALUE_EPSILON) {
                    prev.fundingSource = 'INTERNAL_CASH';
                } else {
                    prev.fundingSource = 'INTERNAL_PROCEEDS';
                }
                if (capYear && !prev.capYear) {
                    prev.capYear = capYear;
                }
            }
        };

        let remainingValue = row.tradeValue;
        let remainingShares = row.tradeShares;

        const computeAssignable = (maxBudget: number): { shares: number; value: number } => {
            if (maxBudget <= VALUE_EPSILON || unitPrice <= 0) return { shares: 0, value: 0 };
            if (wholeShares) {
                const sh = Math.floor((maxBudget + 1e-6) / unitPrice);
                if (sh < 1) return { shares: 0, value: 0 };
                return { shares: sh, value: sh * unitPrice };
            }
            const sh = maxBudget / unitPrice;
            return { shares: sh, value: maxBudget };
        };

        // Step 2a: Consume same-account internal sell proceeds first (prefers holding accounts)
        const proceedsOrdered = [...candidates].sort((a, b) => {
            const aProc = a.accountId ? (internalProceedsByAccId.get(a.accountId) || 0) : 0;
            const bProc = b.accountId ? (internalProceedsByAccId.get(b.accountId) || 0) : 0;
            if (a.isHolding !== b.isHolding) return a.isHolding ? -1 : 1;
            const rankDiff = getSellPriorityRank(a.taxStatus) - getSellPriorityRank(b.taxStatus);
            if (rankDiff !== 0) return rankDiff;
            return bProc - aProc;
        });

        for (const cand of proceedsOrdered) {
            if (remainingValue <= VALUE_EPSILON) break;
            if (!cand.accountId) continue;
            const availableProceeds = internalProceedsByAccId.get(cand.accountId) || 0;
            if (availableProceeds <= VALUE_EPSILON) continue;

            const { shares, value } = computeAssignable(Math.min(remainingValue, availableProceeds));
            if (value <= VALUE_EPSILON) continue;

            internalProceedsByAccId.set(cand.accountId, Math.max(0, availableProceeds - value));
            remainingValue = Math.max(0, remainingValue - value);
            remainingShares = Math.max(0, remainingShares - shares);
            recordAllocation(cand, shares, value, 'INTERNAL_PROCEEDS', null);
        }

        // Step 2a-cash: Consume already-deposited tracked idle cash (deducts $0 from annual contribution room)
        if (internalCashByAccId.size > 0 && remainingValue > VALUE_EPSILON) {
            const cashOrdered = [...candidates].sort((a, b) => {
                const rankDiff = getSellPriorityRank(a.taxStatus) - getSellPriorityRank(b.taxStatus);
                if (rankDiff !== 0) return rankDiff;
                if (a.isHolding !== b.isHolding) return a.isHolding ? -1 : 1;
                const aCash = a.accountId ? (internalCashByAccId.get(a.accountId) || 0) : 0;
                const bCash = b.accountId ? (internalCashByAccId.get(b.accountId) || 0) : 0;
                return bCash - aCash;
            });

            for (const cand of cashOrdered) {
                if (remainingValue <= VALUE_EPSILON) break;
                if (!cand.accountId) continue;
                const availableCash = internalCashByAccId.get(cand.accountId) || 0;
                if (availableCash <= VALUE_EPSILON) continue;

                const { shares, value } = computeAssignable(Math.min(remainingValue, availableCash));
                if (value <= VALUE_EPSILON) continue;

                internalCashByAccId.set(cand.accountId, Math.max(0, availableCash - value));
                remainingValue = Math.max(0, remainingValue - value);
                remainingShares = Math.max(0, remainingShares - shares);
                recordAllocation(cand, shares, value, 'INTERNAL_CASH', null);
            }
        }

        // Step 2b: Route remaining external buy with tax-tier priority, contribution caps, and auto-spill
        const hitCapAccounts: string[] = [];
        let spilled = false;

        for (const cand of candidates) {
            if (remainingValue <= VALUE_EPSILON) break;
            const roomLeft = getAvailableRoom(cand.bucketKey);
            const ledger = roomLedgerByBucket.get(cand.bucketKey);
            const isLimitedSheltered = Boolean(ledger?.summary.hasLimit && cand.taxStatus !== 'TAXABLE');

            if (roomLeft <= VALUE_EPSILON) {
                if (isLimitedSheltered) {
                    const label = `${cand.accountName} ${cand.accountType}`;
                    if (!hitCapAccounts.includes(label)) hitCapAccounts.push(label);
                }
                continue;
            }

            const budget = Math.min(remainingValue, roomLeft);
            const { shares, value } = computeAssignable(budget);
            if (value <= VALUE_EPSILON) {
                if (isLimitedSheltered && remainingValue >= unitPrice) {
                    const label = `${cand.accountName} ${cand.accountType}`;
                    if (!hitCapAccounts.includes(label)) hitCapAccounts.push(label);
                }
                continue;
            }

            const usedYear = consumeRoom(cand.bucketKey, value);
            const isOverflow = hitCapAccounts.length > 0;
            if (isOverflow) spilled = true;

            remainingValue = Math.max(0, remainingValue - value);
            remainingShares = Math.max(0, remainingShares - shares);
            recordAllocation(
                cand,
                shares,
                value,
                isOverflow ? 'OVERFLOW' : 'NEW_CONTRIBUTION',
                usedYear
            );

            // Mark limited sheltered account as capped when remaining room cannot fund another unit/share
            const roomAfter = getAvailableRoom(cand.bucketKey);
            const minUsefulRoom = wholeShares && unitPrice > 0 ? unitPrice - 1e-6 : VALUE_EPSILON;
            const remainingCanFit = remainingValue >= minUsefulRoom;
            if (isLimitedSheltered && remainingCanFit && roomAfter < minUsefulRoom) {
                const label = `${cand.accountName} ${cand.accountType}`;
                if (!hitCapAccounts.includes(label)) hitCapAccounts.push(label);
            }
        }

        // Build final allocations list: include all held accounts + any newly-used overflow accounts
        const allocations: AccountTradeAllocation[] = [];
        for (const cand of candidates) {
            const assigned = assignedByKey.get(cand.key);
            if (!cand.isHolding && !assigned) continue;
            allocations.push({
                accountId: cand.accountId,
                accountName: cand.accountName,
                accountType: cand.accountType,
                accountCurrency: cand.accountCurrency,
                platformName: cand.platformName,
                taxStatus: cand.taxStatus,
                heldShares: cand.heldShares,
                heldValue: cand.heldValue,
                suggestedAction: assigned ? 'BUY' : 'HOLD',
                suggestedShares: assigned ? assigned.shares : 0,
                suggestedValue: assigned ? assigned.value : 0,
                fundingSource: assigned ? assigned.fundingSource : 'NONE',
                internalProceedsValue: assigned ? assigned.internalProceedsValue : 0,
                internalCashValue: assigned ? assigned.internalCashValue : 0,
                newContributionValue: assigned ? assigned.newContributionValue : 0,
                overflowValue: assigned ? assigned.overflowValue : 0,
                capYear: assigned ? assigned.capYear : null
            });
        }

        allocations.sort((a, b) => {
            if ((a.suggestedAction === 'BUY') !== (b.suggestedAction === 'BUY')) {
                return a.suggestedAction === 'BUY' ? -1 : 1;
            }
            return b.suggestedValue - a.suggestedValue || b.heldValue - a.heldValue;
        });

        const activeBuys = allocations.filter((a) => a.suggestedAction === 'BUY');
        let primaryVenueLabel: string | null = null;
        if (activeBuys.length === 1) {
            primaryVenueLabel = `Buy in ${activeBuys[0].accountName} ${activeBuys[0].accountType} (${getTaxStatusLabel(activeBuys[0].taxStatus)})`;
        } else if (activeBuys.length > 1) {
            primaryVenueLabel = `Buy across ${activeBuys.length} accounts (${activeBuys[0].accountName} ${activeBuys[0].accountType} first)`;
        }

        const overflowSum = activeBuys.reduce((s, a) => s + (a.overflowValue || 0), 0);
        const overflowTargets = activeBuys
            .filter((a) => (a.overflowValue || 0) > VALUE_EPSILON)
            .map((a) => `${a.accountName} ${a.accountType}`);

        let capSpillNote: string | null = null;
        if (spilled && hitCapAccounts.length > 0) {
            capSpillCount += 1;
            const cappedLabel = hitCapAccounts.length > 1
                ? `${hitCapAccounts[0]} +${hitCapAccounts.length - 1} more`
                : hitCapAccounts[0];
            const targetLabel = overflowTargets.length > 1
                ? `${overflowTargets[0]} +${overflowTargets.length - 1} more`
                : overflowTargets[0];
            capSpillNote = `${cappedLabel} cap reached — ${formatMoney(overflowSum)} overflow routed${targetLabel ? ` to ${targetLabel}` : ''}`;
        }

        guidanceBySymbol.set(row.symbol, {
            allocations,
            primaryVenueLabel,
            hasTaxableSellWarning: false,
            hasContributionCapSpill: spilled,
            overflowValue: overflowSum,
            hitCapAccounts,
            overflowTargetAccounts: overflowTargets,
            capSpillNote
        });
    }

    // Update room summaries with post-plan utilization
    const postPlanRoomSummaries: OwnerAccountTypeRoomSummary[] = roomSummaries.map((s) => {
        const ledger = roomLedgerByBucket.get(s.bucketKey);
        if (!ledger || !s.hasLimit) return s;
        const plannedPrimary = ledger.plannedPrimary;
        const remainingAfterDisplay = Math.max(0, ledger.primaryRemaining);
        const nextRemainingAfter = ledger.summary.overlappingNextWindow
            ? Math.max(0, ledger.nextRemaining)
            : 0;
        return {
            ...s,
            plannedContributionDisplay: plannedPrimary,
            remainingAfterDisplay,
            isCapReached: remainingAfterDisplay <= VALUE_EPSILON && nextRemainingAfter <= VALUE_EPSILON,
            overlappingNextWindow: s.overlappingNextWindow
                ? {
                    ...s.overlappingNextWindow,
                    remainingDisplay: nextRemainingAfter
                }
                : undefined
        };
    });

    return {
        guidanceBySymbol,
        postPlanRoomSummaries,
        taxableSellCount,
        capSpillCount
    };
}

/**
 * Aggregates ticker holdings by Asset Type (investmentType) and computes category-level rebalance actions
 * plus pro-rata constituent share allocations.
 */
export function computeCategoryRebalancePlan(
    items: RebalanceItem[],
    categoryTargets: CategoryTargetConfig[],
    options: RebalancePlanOptions
): CategoryRebalanceResult {
    const targetByType = new Map<string, number>();
    for (const ct of categoryTargets) {
        const key = ct.investmentType.trim();
        if (key) targetByType.set(key, Math.max(0, ct.targetPercentage));
    }

    const totalValue = items.reduce((s, item) => s + item.currentValue, 0);
    const groupMap = new Map<string, RebalanceItem[]>();

    for (const item of items) {
        const typeName = (item.investmentType || 'Uncategorized').trim() || 'Uncategorized';
        const list = groupMap.get(typeName) || [];
        list.push(item);
        groupMap.set(typeName, list);
    }

    for (const ct of categoryTargets) {
        const typeName = ct.investmentType.trim();
        if (typeName && !groupMap.has(typeName)) {
            groupMap.set(typeName, []);
        }
    }

    const categoryItems: RebalanceItem[] = Array.from(groupMap.entries()).map(([typeName, members]) => {
        const currentValue = members.reduce((s, m) => s + m.currentValue, 0);
        const currentPercent = totalValue > 0 ? (currentValue / totalValue) * 100 : 0;
        const targetPercent = targetByType.get(typeName) ?? 0;
        const targetValue = (targetPercent / 100) * totalValue;
        const driftValue = currentValue - targetValue;
        const driftPercent = currentPercent - targetPercent;

        return {
            symbol: typeName,
            investmentType: typeName,
            currentPercent,
            targetPercent,
            glidePathPercent: null,
            driftPercent,
            currentValue,
            targetValue,
            driftValue,
            action: Math.abs(driftValue) > VALUE_EPSILON ? (driftValue > 0 ? 'SELL' : 'BUY') : 'HOLD',
            actionShares: Math.abs(driftValue),
            assetPrice: 1, // Category rows price trades in currency units ($1/unit)
            assetCurrency: members[0]?.assetCurrency || 'USD'
        };
    });

    const planned = computeRebalancePlan(categoryItems, {
        ...options,
        wholeShares: false // Currency-denominated category trade totals
    });

    const rows: PlannedCategoryRow[] = planned.rows
        .map((row) => {
            const members = groupMap.get(row.symbol) || [];
            const memberTotalValue = members.reduce((s, m) => s + m.currentValue, 0);
            const equalShare = members.length > 0 ? 1 / members.length : 0;

            const constituents: ConstituentAllocation[] = members.map((m) => {
                const weight = memberTotalValue > VALUE_EPSILON ? m.currentValue / memberTotalValue : equalShare;
                const suggestedValue = row.effectiveAction === 'HOLD' ? 0 : row.tradeValue * weight;
                const unitPrice = inferPriceInDisplayCurrency(m);
                const rawShares = unitPrice > 0 ? suggestedValue / unitPrice : 0;
                const heldShares = m.accounts && m.accounts.length > 0
                    ? m.accounts.reduce((s, a) => s + a.quantity, 0)
                    : (unitPrice > 0 ? m.currentValue / unitPrice : 0);

                let suggestedShares = rawShares;
                if (options.wholeShares) {
                    suggestedShares = options.mode === 'BUY_ONLY'
                        ? Math.floor(rawShares)
                        : Math.round(rawShares);
                    if (row.effectiveAction === 'SELL') {
                        suggestedShares = Math.min(Math.floor(heldShares + 1e-6), suggestedShares);
                    }
                } else if (row.effectiveAction === 'SELL') {
                    suggestedShares = Math.min(heldShares, rawShares);
                }

                const finalValue = options.wholeShares && unitPrice > 0
                    ? (row.effectiveAction === 'SELL' ? Math.min(suggestedShares * unitPrice, m.currentValue) : suggestedShares * unitPrice)
                    : (row.effectiveAction === 'SELL' ? Math.min(suggestedValue, m.currentValue) : suggestedValue);

                return {
                    symbol: m.symbol,
                    currentValue: m.currentValue,
                    currentPercentInCategory: weight * 100,
                    suggestedShares,
                    suggestedValue: finalValue,
                    assetPrice: m.assetPrice,
                    assetCurrency: m.assetCurrency
                };
            });

            return {
                ...row,
                investmentType: row.symbol,
                constituents
            };
        })
        .sort((a, b) => a.driftPercent - b.driftPercent);

    return {
        rows,
        summary: planned.summary
    };
}

/**
 * Proportionally normalizes CategoryTargetConfig entries to sum to 100.0%.
 */
export function normalizeCategoryTargetsTo100(targets: CategoryTargetConfig[]): CategoryTargetConfig[] {
    const positive = targets.filter((t) => t.targetPercentage > 0 && t.investmentType.trim() !== '');
    const total = positive.reduce((sum, t) => sum + t.targetPercentage, 0);
    if (total <= 0) return targets;

    const scaled = targets.map((t) => {
        if (t.targetPercentage <= 0 || t.investmentType.trim() === '') {
            return { ...t, targetPercentage: 0 };
        }
        return {
            ...t,
            targetPercentage: Math.round(((t.targetPercentage / total) * 100) * 10) / 10
        };
    });

    const roundedTotal = scaled.reduce((sum, t) => sum + t.targetPercentage, 0);
    const diff = Math.round((100 - roundedTotal) * 10) / 10;
    if (Math.abs(diff) > 0) {
        let maxIdx = -1;
        let maxVal = -1;
        scaled.forEach((t, idx) => {
            if (t.targetPercentage > maxVal) {
                maxVal = t.targetPercentage;
                maxIdx = idx;
            }
        });
        if (maxIdx !== -1) {
            scaled[maxIdx] = {
                ...scaled[maxIdx],
                targetPercentage: Math.max(0, Math.round((scaled[maxIdx].targetPercentage + diff) * 10) / 10)
            };
        }
    }

    return scaled;
}

/**
 * Seeds category target weights from current holdings' InvestmentType breakdown.
 */
export function seedCategoryTargetsFromHoldings(items: RebalanceItem[]): CategoryTargetConfig[] {
    const totalValue = items.reduce((s, item) => s + item.currentValue, 0);
    if (totalValue <= VALUE_EPSILON) return [];

    const byType = new Map<string, number>();
    for (const item of items) {
        if (item.currentValue <= VALUE_EPSILON) continue;
        const typeName = (item.investmentType || 'Uncategorized').trim() || 'Uncategorized';
        byType.set(typeName, (byType.get(typeName) || 0) + item.currentValue);
    }

    const raw: CategoryTargetConfig[] = Array.from(byType.entries()).map(([investmentType, val]) => ({
        investmentType,
        targetPercentage: Math.round(((val / totalValue) * 100) * 10) / 10
    }));

    return normalizeCategoryTargetsTo100(raw).sort((a, b) => b.targetPercentage - a.targetPercentage);
}

/**
 * Generates an equal-weight target allocation across currently held or configured symbols.
 */
export function buildEqualWeightTargets(
    symbols: string[],
    existingTargets: TargetConfig[]
): TargetConfig[] {
    const unique = Array.from(new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean)));
    if (unique.length === 0) return [];

    const existingMap = new Map(existingTargets.map((t) => [t.symbol.trim().toUpperCase(), t]));
    const scale = 100 / unique.length < 0.1 ? 100 : 10;
    const step = 1 / scale;
    const totalTicks = 100 * scale;
    const baseTicks = Math.floor(totalTicks / unique.length);
    const remainderTicks = totalTicks - baseTicks * unique.length;

    const list: TargetConfig[] = unique.map((symbol, index) => ({
        symbol,
        targetPercentage: Math.round((baseTicks + (index < remainderTicks ? 1 : 0)) * step * scale) / scale,
        yearlyDriftAdjustment: existingMap.get(symbol)?.yearlyDriftAdjustment ?? null
    }));

    return list;
}

/**
 * Validates glide path annual drift rules, checks whether net annual shift is 0.0%/yr,
 * and computes the next scheduled annual adjustment date.
 */
export function validateGlidePathSchedule(targets: TargetConfig[]): GlidePathScheduleReport {
    const active = targets.filter(
        (t) => t.symbol.trim() !== '' && t.yearlyDriftAdjustment !== null && t.yearlyDriftAdjustment !== 0
    );

    const netAnnualDrift = Math.round(
        active.reduce((sum, t) => sum + (t.yearlyDriftAdjustment || 0), 0) * 100
    ) / 100;

    let latestAdjustedMs = -Infinity;
    let earliestNextMs = Infinity;

    for (const t of active) {
        const refStr = t.lastAdjustmentDate || t.createdAt;
        if (!refStr) continue;
        const refDate = new Date(refStr);
        if (Number.isNaN(refDate.getTime())) continue;

        if (refDate.getTime() > latestAdjustedMs) {
            latestAdjustedMs = refDate.getTime();
        }
        const next = new Date(refDate);
        next.setFullYear(next.getFullYear() + 1);
        if (next.getTime() < earliestNextMs) {
            earliestNextMs = next.getTime();
        }
    }

    return {
        activeCount: active.length,
        netAnnualDrift,
        hasNetDriftWarning: active.length > 0 && Math.abs(netAnnualDrift) >= 0.05,
        lastAdjustedDate: latestAdjustedMs > -Infinity ? new Date(latestAdjustedMs).toISOString().split('T')[0] : null,
        nextAdjustmentDate: earliestNextMs < Infinity ? new Date(earliestNextMs).toISOString().split('T')[0] : null
    };
}

/**
 * Simulates applying N annual glide-path steps in-memory so the user can preview changes before saving.
 */
export function simulateGlideStep(
    targets: TargetConfig[],
    years: number = 1
): { simulatedTargets: TargetConfig[]; postStepTotal: number } {
    const simulatedTargets = targets.map((t) => {
        const adj = t.yearlyDriftAdjustment ?? 0;
        const nextPct = Math.min(100, Math.max(0, Math.round((t.targetPercentage + adj * years) * 10) / 10));
        return {
            ...t,
            targetPercentage: nextPct
        };
    });

    const postStepTotal = Math.round(
        simulatedTargets.reduce((sum, t) => sum + t.targetPercentage, 0) * 10
    ) / 10;

    return { simulatedTargets, postStepTotal };
}
