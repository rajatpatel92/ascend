import { createHash } from 'node:crypto';

export const VALID_OPTION_TYPES = ['CALL', 'PUT'] as const;
export type OptionType = (typeof VALID_OPTION_TYPES)[number];

export const VALID_OPTION_SIDES = ['SHORT', 'LONG'] as const;
export type OptionSide = (typeof VALID_OPTION_SIDES)[number];

export const VALID_OPTION_STATUSES = ['OPEN', 'CLOSED', 'EXPIRED', 'ROLLED', 'ASSIGNED'] as const;
export type OptionStatus = (typeof VALID_OPTION_STATUSES)[number];

export const VALID_OPTION_ACTIONS = ['CLOSE', 'EXPIRE', 'ROLL', 'ASSIGN'] as const;
export type OptionLifecycleAction = (typeof VALID_OPTION_ACTIONS)[number];

export type OptionMoneyness =
    | 'OTM Safe'
    | 'Near ATM'
    | 'ITM Assignment Risk'
    | 'ITM Profitable'
    | 'No Spot';

export interface OptionContractRecord {
    id: string;
    ownerId: string;
    accountId: string | null;
    underlyingSymbol: string;
    optionType: OptionType;
    side: OptionSide;
    strikePrice: number;
    expiryDate: string | Date;
    contracts: number;
    multiplier: number;
    openPremium: number;
    openFees: number;
    closePremium?: number | null;
    closeFees?: number | null;
    status: OptionStatus;
    openedAt: string | Date;
    closedAt?: string | Date | null;
    linkedActivityId?: string | null;
    rolledToId?: string | null;
    currency: string;
    notes?: string | null;
}

export interface OptionEvaluation {
    shares: number;
    spotPrice: number;
    dte: number;
    daysHeld: number;
    moneyness: OptionMoneyness;
    distancePct: number | null;
    isItm: boolean;
    openTotalPremiumNative: number;
    closeTotalPremiumNative: number;
    netCreditNative: number;
    realizedPnlNative: number;
    collateralNative: number;
    annualizedYieldPct: number;
    breakevenPrice: number;
}

export interface AssignmentActivityPlan {
    contractId: string;
    symbol: string;
    optionType: OptionType;
    side: OptionSide;
    activityType: 'BUY' | 'SELL';
    date: string; // YYYY-MM-DD
    quantity: number;
    strikePrice: number;
    openPremium: number;
    openFees: number;
    effectivePricePerShare: number;
    totalEffectiveValue: number;
    currency: string;
    importHash: string;
    notes: string;
    meta: Record<string, unknown>;
}

export interface RollCalculationResult {
    oldCloseCashNative: number;
    newOpenCashNative: number;
    netCreditNative: number; // positive = net credit, negative = net debit
    isNetCredit: boolean;
}

export interface OptionsPortfolioSummary {
    openCount: number;
    openShortPutCount: number;
    openShortCallCount: number;
    openLongCount: number;
    ytdRealizedPremiumDisplay: number;
    openCollateralDisplay: number;
    weightedAnnualizedYieldPct: number;
    winRatePct: number;
    expiredWorthlessCount: number;
    closedShortCount: number;
    assignedCount: number;
    rolledCount: number;
}

const MS_PER_DAY = 86_400_000;
const NEAR_ATM_BAND_PCT = 3.0;

function toUtcDate(input: string | Date): Date {
    if (input instanceof Date && !Number.isNaN(input.getTime())) {
        return new Date(Date.UTC(input.getUTCFullYear(), input.getUTCMonth(), input.getUTCDate()));
    }
    const raw = String(input || '').trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
        const [y, m, d] = raw.slice(0, 10).split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, d));
    }
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
        return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
    }
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function toUtcDateKey(input: string | Date): string {
    return toUtcDate(input).toISOString().slice(0, 10);
}

export function daysBetweenOptionDates(startInput: string | Date, endInput: string | Date): number {
    return Math.round((toUtcDate(endInput).getTime() - toUtcDate(startInput).getTime()) / MS_PER_DAY);
}

/**
 * Computes DTE, moneyness, collateral, net credit, realized P&L, and annualized Wheel Yield.
 */
export function evaluateOptionContract(
    record: OptionContractRecord,
    spotPrice: number,
    asOfDate: Date = new Date()
): OptionEvaluation {
    const safeSpot = Number.isFinite(spotPrice) && spotPrice > 0 ? spotPrice : 0;
    const multiplier = Math.max(1, Math.round(record.multiplier || 100));
    const contracts = Math.max(1, Math.round(record.contracts || 1));
    const shares = contracts * multiplier;

    const strike = Math.max(0, Number.isFinite(record.strikePrice) ? record.strikePrice : 0);
    const openPrem = Math.max(0, Number.isFinite(record.openPremium) ? record.openPremium : 0);
    const openFees = Math.max(0, Number.isFinite(record.openFees) ? record.openFees : 0);
    const closePrem =
        record.status === 'OPEN' || record.status === 'EXPIRED' || record.status === 'ASSIGNED'
            ? 0
            : Math.max(0, typeof record.closePremium === 'number' && Number.isFinite(record.closePremium) ? record.closePremium : 0);
    const closeFees =
        record.status === 'OPEN' || record.status === 'EXPIRED' || record.status === 'ASSIGNED'
            ? 0
            : Math.max(0, typeof record.closeFees === 'number' && Number.isFinite(record.closeFees) ? record.closeFees : 0);

    const openTotalPremiumNative = openPrem * shares;
    const closeTotalPremiumNative = closePrem * shares;

    const netCreditNative =
        record.side === 'SHORT'
            ? openTotalPremiumNative - openFees - (closeTotalPremiumNative + closeFees)
            : closeTotalPremiumNative - closeFees - (openTotalPremiumNative + openFees);

    // Under CRA IT-479R / IRS Pub. 550, ASSIGNED premium is folded into equity basis (zero standalone option P&L)
    const realizedPnlNative =
        record.status === 'CLOSED' || record.status === 'EXPIRED' || record.status === 'ROLLED'
            ? netCreditNative
            : 0;

    const asOf = toUtcDate(asOfDate);
    const opened = toUtcDate(record.openedAt);
    const expiry = toUtcDate(record.expiryDate);
    const closed = record.closedAt ? toUtcDate(record.closedAt) : expiry;

    const dte = record.status === 'OPEN' ? Math.max(0, daysBetweenOptionDates(asOf, expiry)) : 0;
    const daysHeld =
        record.status === 'OPEN'
            ? Math.max(1, daysBetweenOptionDates(opened, asOf))
            : Math.max(1, daysBetweenOptionDates(opened, closed));

    let collateralNative = 0;
    if (record.side === 'SHORT') {
        collateralNative =
            record.optionType === 'PUT'
                ? strike * shares
                : safeSpot > 0
                  ? safeSpot * shares
                  : strike * shares;
    } else {
        collateralNative = openTotalPremiumNative + openFees;
    }

    const annualizedYieldPct =
        collateralNative > 0 ? (netCreditNative / collateralNative) * (365 / daysHeld) * 100 : 0;

    let isItm = false;
    let distancePct: number | null = null;
    let moneyness: OptionMoneyness = 'No Spot';
    if (safeSpot > 0 && strike > 0) {
        isItm = record.optionType === 'PUT' ? safeSpot < strike : safeSpot > strike;
        distancePct = ((safeSpot - strike) / strike) * 100;
        if (isItm) {
            moneyness = record.side === 'SHORT' ? 'ITM Assignment Risk' : 'ITM Profitable';
        } else if (Math.abs(distancePct) <= NEAR_ATM_BAND_PCT) {
            moneyness = 'Near ATM';
        } else {
            moneyness = 'OTM Safe';
        }
    }

    const feePerShare = shares > 0 ? openFees / shares : 0;
    const breakevenPrice =
        record.optionType === 'PUT'
            ? record.side === 'SHORT'
                ? Math.max(0, strike - openPrem + feePerShare)
                : Math.max(0, strike - openPrem - feePerShare)
            : record.side === 'SHORT'
              ? Math.max(0, strike + openPrem - feePerShare)
              : Math.max(0, strike + openPrem + feePerShare);

    return {
        shares,
        spotPrice: safeSpot,
        dte,
        daysHeld,
        moneyness,
        distancePct,
        isItm,
        openTotalPremiumNative,
        closeTotalPremiumNative,
        netCreditNative,
        realizedPnlNative,
        collateralNative,
        annualizedYieldPct,
        breakevenPrice,
    };
}

/**
 * Deterministic SHA-256 idempotency hash for option lifecycle ledger rows.
 */
export function buildOptionImportHash(contractId: string, action: 'ASSIGN' = 'ASSIGN'): string {
    return createHash('sha256')
        .update(`ascend:option:${contractId}:${action}`)
        .digest('hex');
}

/**
 * Builds the exact CRA IT-479R / IRS Pub. 550 adjusted equity Activity row for option assignment/exercise.
 * Opening commission is folded into `effectivePricePerShare` (`fee: 0`) to prevent double-counting in `tax-lots.ts`.
 *
 * - SHORT PUT assigned  -> BUY  at strike - openPremium + openFees / shares
 * - SHORT CALL assigned -> SELL at strike + openPremium - openFees / shares
 * - LONG PUT exercised  -> SELL at strike - openPremium - openFees / shares
 * - LONG CALL exercised -> BUY  at strike + openPremium + openFees / shares
 */
export function buildAssignmentActivity(
    record: OptionContractRecord,
    assignmentDate?: string | Date
): AssignmentActivityPlan {
    const symbol = record.underlyingSymbol.trim().toUpperCase();
    const multiplier = Math.max(1, Math.round(record.multiplier || 100));
    const contracts = Math.max(1, Math.round(record.contracts || 1));
    const quantity = contracts * multiplier;
    const strikePrice = Math.max(0, Number.isFinite(record.strikePrice) ? record.strikePrice : 0);
    const openPremium = Math.max(0, Number.isFinite(record.openPremium) ? record.openPremium : 0);
    const openFees = Math.max(0, Number.isFinite(record.openFees) ? record.openFees : 0);
    const feePerShare = quantity > 0 ? openFees / quantity : 0;

    let activityType: 'BUY' | 'SELL';
    let rawEffective: number;

    if (record.side === 'SHORT' && record.optionType === 'PUT') {
        activityType = 'BUY';
        rawEffective = strikePrice - openPremium + feePerShare;
    } else if (record.side === 'SHORT' && record.optionType === 'CALL') {
        activityType = 'SELL';
        rawEffective = strikePrice + openPremium - feePerShare;
    } else if (record.side === 'LONG' && record.optionType === 'PUT') {
        activityType = 'SELL';
        rawEffective = strikePrice - openPremium - feePerShare;
    } else {
        // LONG CALL
        activityType = 'BUY';
        rawEffective = strikePrice + openPremium + feePerShare;
    }

    const effectivePricePerShare = Math.max(0, Math.round(rawEffective * 10000) / 10000);
    const date = toUtcDateKey(assignmentDate ?? record.closedAt ?? record.expiryDate);
    const currency = record.currency.trim().toUpperCase();
    const importHash = buildOptionImportHash(record.id, 'ASSIGN');

    const basisWord = activityType === 'BUY' ? 'cost basis' : 'proceeds';
    const notes = `${record.side} ${record.optionType} assigned (${contracts}x ${symbol} ${strikePrice} ${currency}): ${openPremium.toFixed(2)}/sh premium folded into ${basisWord} (CRA IT-479R / IRS Pub. 550)`;

    return {
        contractId: record.id,
        symbol,
        optionType: record.optionType,
        side: record.side,
        activityType,
        date,
        quantity,
        strikePrice,
        openPremium,
        openFees,
        effectivePricePerShare,
        totalEffectiveValue: effectivePricePerShare * quantity,
        currency,
        importHash,
        notes,
        meta: {
            source: 'OPTION_ASSIGNMENT',
            optionContractId: record.id,
            optionType: record.optionType,
            side: record.side,
            contracts,
            multiplier,
            rawStrikePrice: strikePrice,
            openPremium,
            openFees,
            effectivePricePerShare,
        },
    };
}

/**
 * Computes net cash credit/debit when rolling an existing option leg into a new expiration/strike.
 */
export function computeRollNetCredit(
    oldContract: Pick<OptionContractRecord, 'side' | 'contracts' | 'multiplier'>,
    closePremium: number,
    closeFees: number,
    newLeg: { side: OptionSide; contracts: number; multiplier: number; openPremium: number; openFees: number }
): RollCalculationResult {
    const oldShares = Math.max(1, oldContract.contracts) * Math.max(1, oldContract.multiplier || 100);
    const newShares = Math.max(1, newLeg.contracts) * Math.max(1, newLeg.multiplier || 100);
    const safeClosePrem = Math.max(0, Number.isFinite(closePremium) ? closePremium : 0);
    const safeCloseFees = Math.max(0, Number.isFinite(closeFees) ? closeFees : 0);
    const safeNewPrem = Math.max(0, Number.isFinite(newLeg.openPremium) ? newLeg.openPremium : 0);
    const safeNewFees = Math.max(0, Number.isFinite(newLeg.openFees) ? newLeg.openFees : 0);

    const oldCloseCashNative =
        oldContract.side === 'SHORT'
            ? -(safeClosePrem * oldShares + safeCloseFees)
            : safeClosePrem * oldShares - safeCloseFees;
    const newOpenCashNative =
        newLeg.side === 'SHORT'
            ? safeNewPrem * newShares - safeNewFees
            : -(safeNewPrem * newShares + safeNewFees);
    const netCreditNative = oldCloseCashNative + newOpenCashNative;

    return {
        oldCloseCashNative,
        newOpenCashNative,
        netCreditNative,
        isNetCredit: netCreditNative >= 0,
    };
}

/**
 * Aggregates portfolio-level Options Wheel KPIs in the target display currency.
 */
export function summarizeOptionsPortfolio(
    evaluated: Array<{
        record: OptionContractRecord;
        evaluation: OptionEvaluation;
        realizedPnlDisplay: number;
        collateralDisplay: number;
    }>,
    asOfDate: Date = new Date()
): OptionsPortfolioSummary {
    const currentYear = toUtcDate(asOfDate).getUTCFullYear();
    const open = evaluated.filter((e) => e.record.status === 'OPEN');
    const openShortPutCount = open.filter((e) => e.record.side === 'SHORT' && e.record.optionType === 'PUT').length;
    const openShortCallCount = open.filter((e) => e.record.side === 'SHORT' && e.record.optionType === 'CALL').length;
    const openLongCount = open.filter((e) => e.record.side === 'LONG').length;

    const openCollateralDisplay = open.reduce((s, e) => s + e.collateralDisplay, 0);

    let ytdRealizedPremiumDisplay = 0;
    let closedShortCount = 0;
    let expiredWorthlessCount = 0;
    let assignedCount = 0;
    let rolledCount = 0;

    for (const item of evaluated) {
        const st = item.record.status;
        if (st === 'ASSIGNED') assignedCount += 1;
        if (st === 'ROLLED') rolledCount += 1;

        if (st === 'CLOSED' || st === 'EXPIRED' || st === 'ROLLED') {
            const eventDate = toUtcDate(item.record.closedAt ?? item.record.expiryDate);
            if (eventDate.getUTCFullYear() === currentYear) {
                ytdRealizedPremiumDisplay += item.realizedPnlDisplay;
            }
        }

        if (item.record.side === 'SHORT' && st !== 'OPEN') {
            closedShortCount += 1;
            if (st === 'EXPIRED') {
                expiredWorthlessCount += 1;
            }
        }
    }

    const yieldPool = open.filter((e) => e.record.side === 'SHORT' && e.collateralDisplay > 0);
    const fallbackPool =
        yieldPool.length > 0
            ? yieldPool
            : evaluated.filter(
                  (e) =>
                      e.record.side === 'SHORT' &&
                      (e.record.status === 'CLOSED' || e.record.status === 'EXPIRED' || e.record.status === 'ROLLED') &&
                      e.collateralDisplay > 0
              );
    const totalYieldCollateral = fallbackPool.reduce((s, e) => s + e.collateralDisplay, 0);
    const weightedAnnualizedYieldPct =
        totalYieldCollateral > 0
            ? fallbackPool.reduce((s, e) => s + e.collateralDisplay * e.evaluation.annualizedYieldPct, 0) /
              totalYieldCollateral
            : 0;

    const winRatePct = closedShortCount > 0 ? (expiredWorthlessCount / closedShortCount) * 100 : 0;

    return {
        openCount: open.length,
        openShortPutCount,
        openShortCallCount,
        openLongCount,
        ytdRealizedPremiumDisplay,
        openCollateralDisplay,
        weightedAnnualizedYieldPct,
        winRatePct,
        expiredWorthlessCount,
        closedShortCount,
        assignedCount,
        rolledCount,
    };
}
