import { createHash } from 'node:crypto';
import type { HoldingsLookThroughConstituent } from './holdings-look-through.ts';

export const VALID_EQUITY_GRANT_TYPES = ['RSU', 'ESPP', 'ISO', 'NSO'] as const;
export type EquityGrantType = (typeof VALID_EQUITY_GRANT_TYPES)[number];

export const VALID_EQUITY_TRANCHE_STATUSES = ['UNVESTED', 'VESTED', 'POSTED', 'FORFEITED'] as const;
export type EquityTrancheStatus = (typeof VALID_EQUITY_TRANCHE_STATUSES)[number];

export const VALID_VEST_FREQUENCIES = ['MONTHLY', 'QUARTERLY', 'SEMI_ANNUAL', 'ANNUAL', 'ONCE'] as const;
export type VestFrequency = (typeof VALID_VEST_FREQUENCIES)[number];

export interface EquityVestTranche {
    id: string;
    vestDate: string; // YYYY-MM-DD (UTC)
    shares: number;
    status: EquityTrancheStatus;
    postedActivityHash?: string | null;
    postedAt?: string | null;
    vestFmv?: number | null;
    withheldShares?: number | null;
    netShares?: number | null;
    purchasePrice?: number | null;
    taxWithheld?: number | null;
}

export interface EquityGrantRecord {
    id: string;
    ownerId: string;
    accountId: string | null;
    symbol: string;
    grantType: EquityGrantType;
    grantName: string;
    grantDate: string | Date;
    totalShares: number;
    vestedShares: number;
    strikePrice?: number | null;
    esppDiscountPct?: number | null; // Percentage 0..100 (e.g. 15 = 15%)
    offeringStartPrice?: number | null;
    withholdingTaxPct: number; // Percentage 0..100 (e.g. 42 = 42%)
    vestSchedule: EquityVestTranche[];
    currency: string;
    notes?: string | null;
}

export interface SellToCoverResult {
    grossShares: number;
    withheldShares: number;
    netShares: number;
    withholdingTaxPct: number;
    grossValue: number;
    taxWithheldValue: number;
    netValue: number;
}

export interface EsppPurchaseResult {
    lookbackBase: number;
    purchasePrice: number;
    discountPerShare: number;
    discountPct: number;
}

export interface OptionSpreadResult {
    strikePrice: number;
    fmv: number;
    spreadPerShare: number;
    totalIntrinsicValue: number;
    inTheMoney: boolean;
}

export interface EquityTrancheMetrics {
    grossValue: number;
    taxWithheldValue: number;
    netValue: number;
    withheldShares: number;
    netShares: number;
    esppPurchasePrice: number | null;
    esppDiscountPerShare: number | null;
    esppGainValue: number;
    optionSpreadPerShare: number | null;
}

export interface EquityGrantSummary {
    grantId: string;
    symbol: string;
    grantType: EquityGrantType;
    spotPrice: number;
    effectiveWithholdingPct: number;
    totalShares: number;
    vestedShares: number;
    postedShares: number;
    unvestedShares: number;
    forfeitedShares: number;
    vestProgressPct: number;
    vestedValue: number;
    unvestedGrossValue: number;
    unvestedTaxWithheldValue: number;
    unvestedNetValue: number;
    nextTranche: EquityVestTranche | null;
    esppEstimate: EsppPurchaseResult | null;
    optionSpread: OptionSpreadResult | null;
}

export interface QuarterlyWaterfallItem {
    grantId: string;
    grantName: string;
    symbol: string;
    grantType: EquityGrantType;
    trancheId: string;
    vestDate: string;
    shares: number;
    netValue: number;
    taxWithheld: number;
    esppGain: number;
}

export interface QuarterlyWaterfallBucket {
    quarterKey: string; // e.g. '2027-Q1'
    label: string; // e.g. 'Q1 27'
    startDate: string; // YYYY-MM-DD
    endDate: string; // YYYY-MM-DD
    rsuGrossValue: number;
    rsuNetValue: number;
    rsuTaxWithheld: number;
    esppGainValue: number;
    esppPurchaseValue: number;
    optionSpreadNetValue: number;
    optionTaxWithheld: number;
    totalGrossValue: number;
    totalNetValue: number;
    trancheCount: number;
    items: QuarterlyWaterfallItem[];
}

export interface PostVestActivityDraft {
    type: 'BUY' | 'SELL';
    date: string; // YYYY-MM-DD
    quantity: number;
    price: number;
    fee: number;
    currency: string;
    importHash: string;
    notes: string;
    meta: Record<string, unknown>;
}

export interface PostVestPlan {
    grantId: string;
    trancheId: string;
    symbol: string;
    grantType: EquityGrantType;
    vestDate: string;
    importHash: string; // Primary BUY leg importHash saved on tranche.postedActivityHash
    grossShares: number;
    withheldShares: number;
    netShares: number;
    vestFmv: number;
    purchasePrice: number | null;
    taxWithheldValue: number;
    netValue: number;
    activities: PostVestActivityDraft[];
}

export interface UnvestedEmployerExposureRow {
    symbol: string;
    grantCount: number;
    unvestedShares: number;
    valueInTargetCurrency: number;
}

const EPSILON = 1e-9;

function clampPct(value: number | null | undefined, fallback: number = 0): number {
    const num = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
    return Math.max(0, Math.min(100, num));
}

function roundShares(value: number): number {
    return Math.round(value * 10000) / 10000;
}

function toUtcDateKey(input: string | Date): string {
    if (typeof input === 'string') {
        const trimmed = input.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
        const parsed = new Date(trimmed);
        if (!Number.isNaN(parsed.getTime())) {
            return parsed.toISOString().slice(0, 10);
        }
        return trimmed.slice(0, 10);
    }
    if (input instanceof Date && !Number.isNaN(input.getTime())) {
        return input.toISOString().slice(0, 10);
    }
    return new Date().toISOString().slice(0, 10);
}

function addMonthsUtc(base: Date, months: number): Date {
    const y = base.getUTCFullYear();
    const m = base.getUTCMonth() + months;
    const d = base.getUTCDate();
    const target = new Date(Date.UTC(y, m, 1));
    const maxDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(d, maxDay));
    return target;
}

function stepMonthsForFrequency(frequency: VestFrequency): number {
    switch (frequency) {
        case 'MONTHLY':
            return 1;
        case 'QUARTERLY':
            return 3;
        case 'SEMI_ANNUAL':
            return 6;
        case 'ANNUAL':
            return 12;
        case 'ONCE':
            return 0;
    }
}

/**
 * Generates an exact-sum vesting schedule supporting cliff + periodic tranches (monthly/quarterly/semi-annual/annual/once).
 */
export function generateVestSchedule(params: {
    grantDate: string | Date;
    totalShares: number;
    cliffMonths?: number;
    cliffPct?: number; // Percentage 0..100
    totalMonths?: number;
    frequency?: VestFrequency;
    idPrefix?: string;
    asOfDate?: Date;
}): EquityVestTranche[] {
    const totalShares = Number.isFinite(params.totalShares) && params.totalShares > 0 ? params.totalShares : 0;
    if (totalShares <= 0) return [];

    const startKey = toUtcDateKey(params.grantDate);
    const startDate = new Date(`${startKey}T00:00:00.000Z`);
    const asOfKey = toUtcDateKey(params.asOfDate ?? new Date());
    const idPrefix = (params.idPrefix || 'tranche').replace(/[^a-zA-Z0-9_-]/g, '') || 'tranche';
    const frequency: VestFrequency = params.frequency ?? 'QUARTERLY';

    if (frequency === 'ONCE') {
        const vestDate = toUtcDateKey(addMonthsUtc(startDate, Math.max(0, Math.round(params.totalMonths ?? params.cliffMonths ?? 6))));
        return [
            {
                id: `${idPrefix}-1`,
                vestDate,
                shares: roundShares(totalShares),
                status: vestDate <= asOfKey ? 'VESTED' : 'UNVESTED',
            },
        ];
    }

    const stepMonths = stepMonthsForFrequency(frequency);
    const totalMonths = Math.max(stepMonths, Math.round(params.totalMonths ?? 48));
    const cliffMonths = Math.max(0, Math.min(totalMonths, Math.round(params.cliffMonths ?? 0)));
    const cliffPct = cliffMonths > 0
        ? clampPct(params.cliffPct, Math.min(100, (cliffMonths / totalMonths) * 100))
        : 0;

    const isIntegerGrant = Math.abs(totalShares - Math.round(totalShares)) < EPSILON;
    const tranches: EquityVestTranche[] = [];
    let allocated = 0;

    if (cliffMonths > 0 && cliffPct > 0) {
        const rawCliff = (totalShares * cliffPct) / 100;
        const cliffShares = isIntegerGrant ? Math.floor(rawCliff + EPSILON) : roundShares(rawCliff);
        if (cliffShares > 0) {
            const vestDate = toUtcDateKey(addMonthsUtc(startDate, cliffMonths));
            tranches.push({
                id: `${idPrefix}-cliff`,
                vestDate,
                shares: cliffShares,
                status: vestDate <= asOfKey ? 'VESTED' : 'UNVESTED',
            });
            allocated += cliffShares;
        }
    }

    const remainingMonths = Math.max(0, totalMonths - cliffMonths);
    const remainingShares = Math.max(0, totalShares - allocated);
    if (remainingShares > EPSILON && remainingMonths > 0) {
        const count = Math.max(1, Math.floor(remainingMonths / stepMonths));
        const baseShares = isIntegerGrant
            ? Math.floor((remainingShares + EPSILON) / count)
            : roundShares(remainingShares / count);
        let remainder = isIntegerGrant ? Math.round(remainingShares - baseShares * count) : 0;

        let addedSum = 0;
        for (let i = 1; i <= count; i++) {
            const monthOffset = i === count ? totalMonths : cliffMonths + i * stepMonths;
            const vestDate = toUtcDateKey(addMonthsUtc(startDate, monthOffset));
            let shares: number;
            if (isIntegerGrant) {
                shares = baseShares + (remainder > 0 ? 1 : 0);
                if (remainder > 0) remainder -= 1;
            } else if (i === count) {
                shares = roundShares(Math.max(0, remainingShares - addedSum));
            } else {
                shares = baseShares;
            }
            addedSum += shares;
            if (shares > EPSILON) {
                tranches.push({
                    id: `${idPrefix}-${i}`,
                    vestDate,
                    shares: isIntegerGrant ? shares : roundShares(shares),
                    status: vestDate <= asOfKey ? 'VESTED' : 'UNVESTED',
                });
            }
        }
    } else if (remainingShares > EPSILON && tranches.length > 0) {
        tranches[tranches.length - 1].shares = roundShares(tranches[tranches.length - 1].shares + remainingShares);
    } else if (remainingShares > EPSILON) {
        const vestDate = toUtcDateKey(addMonthsUtc(startDate, totalMonths));
        tranches.push({
            id: `${idPrefix}-1`,
            vestDate,
            shares: roundShares(remainingShares),
            status: vestDate <= asOfKey ? 'VESTED' : 'UNVESTED',
        });
    }

    return tranches;
}

/**
 * Validates and normalizes untrusted JSON into a clean EquityVestTranche array.
 */
export function sanitizeVestSchedule(raw: unknown): EquityVestTranche[] {
    if (!Array.isArray(raw)) return [];
    const MAX_VEST_TRANCHES = 240;
    const out: EquityVestTranche[] = [];
    const seenIds = new Set<string>();
    const limit = Math.min(raw.length, MAX_VEST_TRANCHES);
    for (let i = 0; i < limit; i++) {
        const entry = raw[i];
        if (!entry || typeof entry !== 'object') continue;
        const obj = entry as Record<string, unknown>;
        const rawId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 80) : `tranche-${i + 1}`;
        let id = rawId;
        let dedupe = 2;
        while (seenIds.has(id)) {
            id = `${rawId}-${dedupe++}`;
        }
        seenIds.add(id);

        const vestDateRaw = typeof obj.vestDate === 'string' ? obj.vestDate.trim() : '';
        if (!/^\d{4}-\d{2}-\d{2}/.test(vestDateRaw)) continue;
        const vestDate = toUtcDateKey(vestDateRaw);

        const shares = Number(obj.shares);
        if (!Number.isFinite(shares) || shares <= 0) continue;

        const rawStatus = typeof obj.status === 'string' ? obj.status.trim().toUpperCase() : 'UNVESTED';
        const status: EquityTrancheStatus = (VALID_EQUITY_TRANCHE_STATUSES as readonly string[]).includes(rawStatus)
            ? (rawStatus as EquityTrancheStatus)
            : 'UNVESTED';

        out.push({
            id,
            vestDate,
            shares: roundShares(shares),
            status,
            ...(typeof obj.postedActivityHash === 'string' && obj.postedActivityHash.trim()
                ? { postedActivityHash: obj.postedActivityHash.trim() }
                : {}),
            ...(typeof obj.postedAt === 'string' && obj.postedAt.trim() ? { postedAt: obj.postedAt.trim() } : {}),
            ...(typeof obj.vestFmv === 'number' && Number.isFinite(obj.vestFmv) ? { vestFmv: obj.vestFmv } : {}),
            ...(typeof obj.withheldShares === 'number' && Number.isFinite(obj.withheldShares)
                ? { withheldShares: obj.withheldShares }
                : {}),
            ...(typeof obj.netShares === 'number' && Number.isFinite(obj.netShares) ? { netShares: obj.netShares } : {}),
            ...(typeof obj.purchasePrice === 'number' && Number.isFinite(obj.purchasePrice)
                ? { purchasePrice: obj.purchasePrice }
                : {}),
            ...(typeof obj.taxWithheld === 'number' && Number.isFinite(obj.taxWithheld)
                ? { taxWithheld: obj.taxWithheld }
                : {}),
        });
    }
    return out.sort((a, b) => a.vestDate.localeCompare(b.vestDate));
}

/**
 * ESPP lookback discount formula: min(offeringStartPrice, purchaseFmv) * (1 - discountPct / 100).
 */
export function computeEsppPurchasePrice(
    offeringStartPrice: number | null | undefined,
    purchaseFmv: number,
    esppDiscountPct: number | null | undefined
): EsppPurchaseResult {
    const safeFmv = Number.isFinite(purchaseFmv) && purchaseFmv > 0 ? purchaseFmv : 0;
    const hasStart = typeof offeringStartPrice === 'number' && Number.isFinite(offeringStartPrice) && offeringStartPrice > 0;
    const lookbackBase = hasStart ? Math.min(offeringStartPrice, safeFmv) : safeFmv;
    const discountPct = clampPct(esppDiscountPct, 0);
    const purchasePrice = lookbackBase * (1 - discountPct / 100);
    const discountPerShare = Math.max(0, safeFmv - purchasePrice);
    return {
        lookbackBase,
        purchasePrice,
        discountPerShare,
        discountPct,
    };
}

/**
 * Computes intrinsic spread value for ISO / NSO stock options.
 */
export function computeOptionSpread(
    strikePrice: number | null | undefined,
    fmv: number,
    shares: number
): OptionSpreadResult {
    const safeStrike = typeof strikePrice === 'number' && Number.isFinite(strikePrice) && strikePrice >= 0 ? strikePrice : 0;
    const safeFmv = Number.isFinite(fmv) && fmv > 0 ? fmv : 0;
    const safeShares = Number.isFinite(shares) && shares > 0 ? shares : 0;
    const spreadPerShare = Math.max(0, safeFmv - safeStrike);
    return {
        strikePrice: safeStrike,
        fmv: safeFmv,
        spreadPerShare,
        totalIntrinsicValue: spreadPerShare * safeShares,
        inTheMoney: safeFmv > safeStrike && safeShares > 0,
    };
}

/**
 * Computes Sell-to-Cover share withholding:
 * withheldShares = min(grossShares, ceil(grossShares * r_withhold - 1e-9))
 * netShares = grossShares - withheldShares
 */
export function computeSellToCover(
    grossShares: number,
    vestFmv: number,
    withholdingTaxPct: number
): SellToCoverResult {
    const safeGross = Number.isFinite(grossShares) && grossShares > 0 ? grossShares : 0;
    const safeFmv = Number.isFinite(vestFmv) && vestFmv > 0 ? vestFmv : 0;
    const pct = clampPct(withholdingTaxPct, 0);
    const withheldShares =
        pct <= 0 || safeGross <= 0
            ? 0
            : Math.min(safeGross, Math.ceil(safeGross * (pct / 100) - EPSILON));
    const netShares = Math.max(0, roundShares(safeGross - withheldShares));
    return {
        grossShares: safeGross,
        withheldShares,
        netShares,
        withholdingTaxPct: pct,
        grossValue: safeGross * safeFmv,
        taxWithheldValue: withheldShares * safeFmv,
        netValue: netShares * safeFmv,
    };
}

/**
 * Computes gross, withheld tax, net value, and type-specific metrics for a single tranche.
 */
export function computeTrancheMetrics(
    grant: Pick<EquityGrantRecord, 'grantType' | 'strikePrice' | 'esppDiscountPct' | 'offeringStartPrice' | 'withholdingTaxPct'>,
    shares: number,
    fmv: number,
    overrideWithholdingPct?: number | null
): EquityTrancheMetrics {
    const safeShares = Number.isFinite(shares) && shares > 0 ? shares : 0;
    const safeFmv = Number.isFinite(fmv) && fmv > 0 ? fmv : 0;
    const taxPct = clampPct(overrideWithholdingPct ?? grant.withholdingTaxPct, 0);

    if (grant.grantType === 'ESPP') {
        const espp = computeEsppPurchasePrice(grant.offeringStartPrice, safeFmv, grant.esppDiscountPct);
        const grossValue = safeShares * safeFmv;
        return {
            grossValue,
            taxWithheldValue: 0,
            netValue: grossValue,
            withheldShares: 0,
            netShares: safeShares,
            esppPurchasePrice: espp.purchasePrice,
            esppDiscountPerShare: espp.discountPerShare,
            esppGainValue: espp.discountPerShare * safeShares,
            optionSpreadPerShare: null,
        };
    }

    if (grant.grantType === 'ISO' || grant.grantType === 'NSO') {
        const spread = computeOptionSpread(grant.strikePrice, safeFmv, safeShares);
        const taxWithheldValue = grant.grantType === 'NSO' ? spread.totalIntrinsicValue * (taxPct / 100) : 0;
        const withheldShares =
            grant.grantType === 'NSO' && safeFmv > 0 && taxWithheldValue > 0
                ? Math.min(safeShares, Math.ceil(taxWithheldValue / safeFmv - EPSILON))
                : 0;
        const netShares = Math.max(0, roundShares(safeShares - withheldShares));
        const netValue = Math.max(0, spread.totalIntrinsicValue - taxWithheldValue);
        return {
            grossValue: spread.totalIntrinsicValue,
            taxWithheldValue,
            netValue,
            withheldShares,
            netShares,
            esppPurchasePrice: null,
            esppDiscountPerShare: null,
            esppGainValue: 0,
            optionSpreadPerShare: spread.spreadPerShare,
        };
    }

    const stc = computeSellToCover(safeShares, safeFmv, taxPct);
    return {
        grossValue: stc.grossValue,
        taxWithheldValue: stc.taxWithheldValue,
        netValue: stc.netValue,
        withheldShares: stc.withheldShares,
        netShares: stc.netShares,
        esppPurchasePrice: null,
        esppDiscountPerShare: null,
        esppGainValue: 0,
        optionSpreadPerShare: null,
    };
}

/**
 * Computes summary metrics for a single grant in the grant's native currency.
 */
export function computeGrantSummary(
    grant: EquityGrantRecord,
    spotPrice: number,
    overrideWithholdingPct?: number | null
): EquityGrantSummary {
    const safeSpot = Number.isFinite(spotPrice) && spotPrice > 0 ? spotPrice : 0;
    const effectiveWithholdingPct = clampPct(overrideWithholdingPct ?? grant.withholdingTaxPct, 0);
    const schedule = sanitizeVestSchedule(grant.vestSchedule);

    let vestedShares = 0;
    let postedShares = 0;
    let unvestedShares = 0;
    let forfeitedShares = 0;
    let nextTranche: EquityVestTranche | null = null;

    for (const t of schedule) {
        if (t.status === 'FORFEITED') {
            forfeitedShares += t.shares;
        } else if (t.status === 'POSTED') {
            postedShares += t.shares;
            vestedShares += t.shares;
        } else if (t.status === 'VESTED') {
            vestedShares += t.shares;
        } else {
            unvestedShares += t.shares;
            if (!nextTranche || t.vestDate < nextTranche.vestDate) {
                nextTranche = t;
            }
        }
    }

    // If no vest schedule rows exist, fall back to grant.vestedShares / totalShares
    if (schedule.length === 0) {
        vestedShares = Math.min(grant.totalShares, Math.max(0, grant.vestedShares));
        unvestedShares = Math.max(0, grant.totalShares - vestedShares);
    }

    const totalShares = Math.max(grant.totalShares, vestedShares + unvestedShares + forfeitedShares);
    const activeTotal = Math.max(0, totalShares - forfeitedShares);
    const vestProgressPct = activeTotal > 0 ? Math.min(100, (vestedShares / activeTotal) * 100) : 0;

    const vestedMetrics = computeTrancheMetrics(grant, vestedShares, safeSpot, effectiveWithholdingPct);
    const unvestedMetrics = computeTrancheMetrics(grant, unvestedShares, safeSpot, effectiveWithholdingPct);

    return {
        grantId: grant.id,
        symbol: grant.symbol,
        grantType: grant.grantType,
        spotPrice: safeSpot,
        effectiveWithholdingPct,
        totalShares: roundShares(totalShares),
        vestedShares: roundShares(vestedShares),
        postedShares: roundShares(postedShares),
        unvestedShares: roundShares(unvestedShares),
        forfeitedShares: roundShares(forfeitedShares),
        vestProgressPct,
        vestedValue: vestedMetrics.grossValue,
        unvestedGrossValue: unvestedMetrics.grossValue,
        unvestedTaxWithheldValue: unvestedMetrics.taxWithheldValue,
        unvestedNetValue: unvestedMetrics.netValue,
        nextTranche,
        esppEstimate:
            grant.grantType === 'ESPP'
                ? computeEsppPurchasePrice(grant.offeringStartPrice, safeSpot, grant.esppDiscountPct)
                : null,
        optionSpread:
            grant.grantType === 'ISO' || grant.grantType === 'NSO'
                ? computeOptionSpread(grant.strikePrice, safeSpot, unvestedShares)
                : null,
    };
}

/**
 * Projects an N-quarter (default 8-quarter) vesting & ESPP purchase waterfall in the target display currency.
 */
export function buildQuarterlyWaterfall(
    grants: EquityGrantRecord[],
    params: {
        priceBySymbol: Record<string, number>;
        priceByGrantId?: Record<string, number>;
        fxToTarget: (amount: number, currency: string) => number;
        startDate?: Date;
        quarters?: number;
        overrideWithholdingPct?: number | null;
        priceOverrideSymbol?: string | null;
        overridePrice?: number | null;
    }
): QuarterlyWaterfallBucket[] {
    const numQuarters = Math.max(1, Math.min(20, Math.round(params.quarters ?? 8)));
    const baseDate = params.startDate ?? new Date();
    const startYear = baseDate.getUTCFullYear();
    const startQuarter = Math.floor(baseDate.getUTCMonth() / 3); // 0..3

    const buckets: QuarterlyWaterfallBucket[] = [];
    const bucketByKey = new Map<string, QuarterlyWaterfallBucket>();

    for (let i = 0; i < numQuarters; i++) {
        const totalQ = startQuarter + i;
        const year = startYear + Math.floor(totalQ / 4);
        const qNum = (totalQ % 4) + 1;
        const startMonth = (qNum - 1) * 3;
        const qStart = new Date(Date.UTC(year, startMonth, 1));
        const qEnd = new Date(Date.UTC(year, startMonth + 3, 0));
        const quarterKey = `${year}-Q${qNum}`;
        const bucket: QuarterlyWaterfallBucket = {
            quarterKey,
            label: `Q${qNum} ${String(year).slice(-2)}`,
            startDate: qStart.toISOString().slice(0, 10),
            endDate: qEnd.toISOString().slice(0, 10),
            rsuGrossValue: 0,
            rsuNetValue: 0,
            rsuTaxWithheld: 0,
            esppGainValue: 0,
            esppPurchaseValue: 0,
            optionSpreadNetValue: 0,
            optionTaxWithheld: 0,
            totalGrossValue: 0,
            totalNetValue: 0,
            trancheCount: 0,
            items: [],
        };
        buckets.push(bucket);
        bucketByKey.set(quarterKey, bucket);
    }

    const overrideSym = params.priceOverrideSymbol ? params.priceOverrideSymbol.trim().toUpperCase() : null;
    const hasOverridePrice =
        typeof params.overridePrice === 'number' && Number.isFinite(params.overridePrice) && params.overridePrice > 0;

    for (const grant of grants) {
        const upperSym = grant.symbol.trim().toUpperCase();
        const price =
            hasOverridePrice && (!overrideSym || overrideSym === upperSym)
                ? params.overridePrice!
                : params.priceByGrantId?.[grant.id] ??
                  params.priceBySymbol[upperSym] ??
                  params.priceBySymbol[grant.symbol] ??
                  0;

        for (const tranche of sanitizeVestSchedule(grant.vestSchedule)) {
            if (tranche.status === 'FORFEITED' || tranche.status === 'POSTED') continue;
            const parsed = new Date(`${tranche.vestDate}T00:00:00.000Z`);
            if (Number.isNaN(parsed.getTime())) continue;
            const qKey = `${parsed.getUTCFullYear()}-Q${Math.floor(parsed.getUTCMonth() / 3) + 1}`;
            const bucket = bucketByKey.get(qKey);
            if (!bucket) continue;

            const metrics = computeTrancheMetrics(grant, tranche.shares, price, params.overrideWithholdingPct);
            const grossDisplay = params.fxToTarget(metrics.grossValue, grant.currency);
            const netDisplay = params.fxToTarget(metrics.netValue, grant.currency);
            const taxDisplay = params.fxToTarget(metrics.taxWithheldValue, grant.currency);
            const esppGainDisplay = params.fxToTarget(metrics.esppGainValue, grant.currency);

            if (grant.grantType === 'RSU') {
                bucket.rsuGrossValue += grossDisplay;
                bucket.rsuNetValue += netDisplay;
                bucket.rsuTaxWithheld += taxDisplay;
                bucket.totalGrossValue += grossDisplay;
                bucket.totalNetValue += netDisplay;
            } else if (grant.grantType === 'ESPP') {
                const purchaseVal = params.fxToTarget((metrics.esppPurchasePrice ?? 0) * tranche.shares, grant.currency);
                bucket.esppPurchaseValue += purchaseVal;
                bucket.esppGainValue += esppGainDisplay;
                bucket.totalGrossValue += grossDisplay;
                bucket.totalNetValue += esppGainDisplay;
            } else {
                bucket.optionSpreadNetValue += netDisplay;
                bucket.optionTaxWithheld += taxDisplay;
                bucket.totalGrossValue += grossDisplay;
                bucket.totalNetValue += netDisplay;
            }

            bucket.trancheCount += 1;
            bucket.items.push({
                grantId: grant.id,
                grantName: grant.grantName,
                symbol: upperSym,
                grantType: grant.grantType,
                trancheId: tranche.id,
                vestDate: tranche.vestDate,
                shares: tranche.shares,
                netValue: grant.grantType === 'ESPP' ? esppGainDisplay : netDisplay,
                taxWithheld: taxDisplay,
                esppGain: esppGainDisplay,
            });
        }
    }

    return buckets;
}

/**
 * Deterministic SHA-256 idempotency hash for posted equity-vest ledger rows.
 */
export function buildPostVestImportHash(
    grantId: string,
    trancheId: string,
    leg: 'BUY' | 'SELL_TAX'
): string {
    return createHash('sha256')
        .update(`ascend:equity-vest:${grantId}:${trancheId}:${leg}`)
        .digest('hex');
}

/**
 * Builds deterministic, idempotent Activity rows for posting a vested RSU/ESPP/ISO/NSO tranche.
 * - BUY gross vested shares at vest FMV (locks exact FMV tax basis in tax-lots.ts)
 * - Optional SELL of Sell-to-Cover withheld shares at vest FMV (zero extra capital gain on vest day)
 */
export function buildPostVestActivities(params: {
    grant: EquityGrantRecord;
    tranche: EquityVestTranche;
    vestFmv: number;
    withholdingTaxPct?: number | null;
    sellToCover?: boolean;
}): PostVestPlan {
    const { grant, tranche } = params;
    const vestFmv = Number.isFinite(params.vestFmv) && params.vestFmv > 0 ? params.vestFmv : 0;
    const vestDate = toUtcDateKey(tranche.vestDate);
    const grossShares = roundShares(tranche.shares);
    const effectiveWithholdingPct = clampPct(params.withholdingTaxPct ?? grant.withholdingTaxPct, 0);
    const sellToCoverEnabled = params.sellToCover !== false;
    const buyHash = buildPostVestImportHash(grant.id, tranche.id, 'BUY');
    const sellHash = buildPostVestImportHash(grant.id, tranche.id, 'SELL_TAX');

    if (grant.grantType === 'ESPP') {
        const espp = computeEsppPurchasePrice(grant.offeringStartPrice, vestFmv, grant.esppDiscountPct);
        const buyDraft: PostVestActivityDraft = {
            type: 'BUY',
            date: vestDate,
            quantity: grossShares,
            price: vestFmv,
            fee: 0,
            currency: grant.currency.toUpperCase(),
            importHash: buyHash,
            notes: `ESPP purchase: ${grant.grantName} (${vestDate}, paid ${espp.purchasePrice.toFixed(2)}/sh, FMV ${vestFmv.toFixed(2)}/sh)`,
            meta: {
                source: 'EQUITY_COMP_VEST',
                grantId: grant.id,
                trancheId: tranche.id,
                grantType: 'ESPP',
                leg: 'BUY',
                purchasePrice: espp.purchasePrice,
                discountPerShare: espp.discountPerShare,
                discountPct: espp.discountPct,
                vestFmv,
            },
        };
        return {
            grantId: grant.id,
            trancheId: tranche.id,
            symbol: grant.symbol.toUpperCase(),
            grantType: 'ESPP',
            vestDate,
            importHash: buyHash,
            grossShares,
            withheldShares: 0,
            netShares: grossShares,
            vestFmv,
            purchasePrice: espp.purchasePrice,
            taxWithheldValue: 0,
            netValue: grossShares * vestFmv,
            activities: [buyDraft],
        };
    }

    if (grant.grantType === 'ISO' || grant.grantType === 'NSO') {
        const strike = typeof grant.strikePrice === 'number' && Number.isFinite(grant.strikePrice) ? grant.strikePrice : vestFmv;
        const spread = computeOptionSpread(strike, vestFmv, grossShares);
        const buyPrice = grant.grantType === 'ISO' ? strike : vestFmv;
        const withheldShares =
            grant.grantType === 'NSO' && sellToCoverEnabled && vestFmv > 0
                ? Math.min(
                      grossShares,
                      Math.ceil((spread.totalIntrinsicValue * (effectiveWithholdingPct / 100)) / vestFmv - EPSILON)
                  )
                : 0;
        const netShares = Math.max(0, roundShares(grossShares - withheldShares));
        const activities: PostVestActivityDraft[] = [
            {
                type: 'BUY',
                date: vestDate,
                quantity: grossShares,
                price: buyPrice,
                fee: 0,
                currency: grant.currency.toUpperCase(),
                importHash: buyHash,
                notes: `${grant.grantType} exercise: ${grant.grantName} (${vestDate}, strike ${strike.toFixed(2)}, FMV ${vestFmv.toFixed(2)})`,
                meta: {
                    source: 'EQUITY_COMP_VEST',
                    grantId: grant.id,
                    trancheId: tranche.id,
                    grantType: grant.grantType,
                    leg: 'BUY',
                    strikePrice: strike,
                    vestFmv,
                    spreadPerShare: spread.spreadPerShare,
                },
            },
        ];
        if (withheldShares > 0) {
            activities.push({
                type: 'SELL',
                date: vestDate,
                quantity: withheldShares,
                price: vestFmv,
                fee: 0,
                currency: grant.currency.toUpperCase(),
                importHash: sellHash,
                notes: `${grant.grantType} tax withholding sell-to-cover: ${grant.grantName} (${vestDate})`,
                meta: {
                    source: 'EQUITY_COMP_VEST',
                    grantId: grant.id,
                    trancheId: tranche.id,
                    grantType: grant.grantType,
                    leg: 'SELL_TAX',
                    withholdingTaxPct: effectiveWithholdingPct,
                    vestFmv,
                },
            });
        }
        return {
            grantId: grant.id,
            trancheId: tranche.id,
            symbol: grant.symbol.toUpperCase(),
            grantType: grant.grantType,
            vestDate,
            importHash: buyHash,
            grossShares,
            withheldShares,
            netShares,
            vestFmv,
            purchasePrice: strike,
            taxWithheldValue: withheldShares * vestFmv,
            netValue: Math.max(0, netShares * vestFmv),
            activities,
        };
    }

    // RSU (default)
    const stc = computeSellToCover(grossShares, vestFmv, sellToCoverEnabled ? effectiveWithholdingPct : 0);
    const activities: PostVestActivityDraft[] = [
        {
            type: 'BUY',
            date: vestDate,
            quantity: grossShares,
            price: vestFmv,
            fee: 0,
            currency: grant.currency.toUpperCase(),
            importHash: buyHash,
            notes: `RSU vest: ${grant.grantName} (${vestDate}, FMV ${vestFmv.toFixed(2)}/sh)`,
            meta: {
                source: 'EQUITY_COMP_VEST',
                grantId: grant.id,
                trancheId: tranche.id,
                grantType: 'RSU',
                leg: 'BUY',
                vestFmv,
            },
        },
    ];
    if (sellToCoverEnabled && stc.withheldShares > 0) {
        activities.push({
            type: 'SELL',
            date: vestDate,
            quantity: stc.withheldShares,
            price: vestFmv,
            fee: 0,
            currency: grant.currency.toUpperCase(),
            importHash: sellHash,
            notes: `RSU sell-to-cover tax withholding: ${grant.grantName} (${vestDate}, ${stc.withholdingTaxPct}%)`,
            meta: {
                source: 'EQUITY_COMP_VEST',
                grantId: grant.id,
                trancheId: tranche.id,
                grantType: 'RSU',
                leg: 'SELL_TAX',
                withholdingTaxPct: stc.withholdingTaxPct,
                vestFmv,
            },
        });
    }

    return {
        grantId: grant.id,
        trancheId: tranche.id,
        symbol: grant.symbol.toUpperCase(),
        grantType: 'RSU',
        vestDate,
        importHash: buyHash,
        grossShares,
        withheldShares: stc.withheldShares,
        netShares: stc.netShares,
        vestFmv,
        purchasePrice: null,
        taxWithheldValue: stc.taxWithheldValue,
        netValue: stc.netValue,
        activities,
    };
}

/**
 * Summarizes unvested employer equity exposure by symbol in the target currency.
 */
export function summarizeUnvestedEquityBySymbol(
    grants: EquityGrantRecord[],
    priceBySymbol: Record<string, number>,
    fxToTarget: (amount: number, currency: string) => number,
    priceByGrantId?: Record<string, number>
): UnvestedEmployerExposureRow[] {
    const bySym = new Map<string, { grantCount: number; unvestedShares: number; valueInTargetCurrency: number }>();

    for (const grant of grants) {
        const symbol = grant.symbol.trim().toUpperCase();
        if (!symbol) continue;
        const spot = priceByGrantId?.[grant.id] ?? priceBySymbol[symbol] ?? priceBySymbol[grant.symbol] ?? 0;
        if (!Number.isFinite(spot) || spot <= 0) continue;

        const schedule = sanitizeVestSchedule(grant.vestSchedule);
        let unvestedShares = 0;
        if (schedule.length > 0) {
            for (const t of schedule) {
                if (t.status === 'UNVESTED') unvestedShares += t.shares;
            }
        } else {
            unvestedShares = Math.max(0, grant.totalShares - grant.vestedShares);
        }
        if (unvestedShares <= EPSILON) continue;

        const nativeValue =
            grant.grantType === 'ISO' || grant.grantType === 'NSO'
                ? computeOptionSpread(grant.strikePrice, spot, unvestedShares).totalIntrinsicValue
                : unvestedShares * spot;
        const targetValue = fxToTarget(nativeValue, grant.currency);
        if (!Number.isFinite(targetValue) || targetValue <= 0.01) continue;

        const existing = bySym.get(symbol);
        if (existing) {
            existing.grantCount += 1;
            existing.unvestedShares = roundShares(existing.unvestedShares + unvestedShares);
            existing.valueInTargetCurrency += targetValue;
        } else {
            bySym.set(symbol, {
                grantCount: 1,
                unvestedShares: roundShares(unvestedShares),
                valueInTargetCurrency: targetValue,
            });
        }
    }

    return Array.from(bySym.entries())
        .map(([symbol, entry]) => ({ symbol, ...entry }))
        .sort((a, b) => b.valueInTargetCurrency - a.valueInTargetCurrency);
}

/**
 * Converts unvested employer equity grants into HoldingsLookThroughConstituent rows
 * so Concentration Guard evaluates Direct + ETF Look-Through + Unvested Employer Shares together.
 */
export function buildUnvestedEquityConstituents(
    grants: EquityGrantRecord[],
    priceBySymbol: Record<string, number>,
    fxToTarget: (amount: number, currency: string) => number,
    targetCurrency: string = 'USD',
    priceByGrantId?: Record<string, number>
): HoldingsLookThroughConstituent[] {
    return summarizeUnvestedEquityBySymbol(grants, priceBySymbol, fxToTarget, priceByGrantId).map((row) => ({
        symbol: row.symbol,
        name: `${row.symbol} (Unvested Equity)`,
        type: 'EQUITY',
        value: row.valueInTargetCurrency,
        currency: targetCurrency,
    }));
}
