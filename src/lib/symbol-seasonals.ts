import {
    ACTIVE_QUANTITY_EPSILON,
    isSplitActivityType,
    normalizeActivityType,
} from './activity-helpers.ts';
import {
    AVERAGE_SERIES_KEY,
    buildChartRows,
    computeAverageSeries,
    getSeasonalAxisConfig,
    getSeasonalGroupDescriptor,
    getSeriesColor,
    normalizeSeasonalRange,
    parseIsoDateParts,
    type SeasonalAverageSeries,
    type SeasonalAxisTick,
    type SeasonalChartRow,
    type SeasonalDataset,
    type SeasonalPoint,
    type SeasonalRange,
    type SeasonalSeries,
    type SeasonalTableColumn,
} from './seasonals.ts';
import { type ThemePolarity } from './themes.ts';

export const YOURS_SERIES_PREFIX = 'yours__';
export const MARKET_SERIES_PREFIX = 'market__';
export const AVERAGE_YOURS_SERIES_KEY = '__SYMBOL_AVG_YOURS__';
export const AVERAGE_MARKET_SERIES_KEY = '__SYMBOL_AVG_MARKET__';

export type SymbolComparisonMode = 'compare' | 'market' | 'yours';
export type SymbolSeasonalMetric =
    | 'return_pct'
    | 'timing_alpha'
    | 'pl'
    | 'net_value'
    | 'price_change';

export interface SymbolActivityInput {
    id?: string;
    type: string;
    date: Date | string;
    quantity: number;
    price: number;
    fee?: number | null;
    accountId?: string | null;
}

export interface SymbolPositionPoint {
    date: string;
    marketPrice: number;
    shares: number;
    marketValue: number;
    cumExternalInflows: number;
    cumProceedsOut: number;
    cumDividends: number;
    cumDividendsReinvested: number;
    totalPL: number;
    hasActivity?: boolean;
    dayPeakOutlay?: number;
}

export interface SymbolSeasonalPeriod {
    key: string;
    label: string;
    color: string;
    isCurrent: boolean;
    hasMarket: boolean;
    hasPosition: boolean;
    marketSeries: SeasonalSeries | null;
    yoursSeries: SeasonalSeries | null;
    alphaSeries: SeasonalSeries | null;
    marketFinalVal: number | null;
    yoursFinalVal: number | null;
    alphaFinalVal: number | null;
    marketReturnPct: number | null;
    yoursReturnPct: number | null;
    timingAlphaPct: number | null;
    marketSubPeriodValues: (number | null)[];
    yoursSubPeriodValues: (number | null)[];
    alphaSubPeriodValues: (number | null)[];
    periodPL: number | null;
    periodInflows: number;
    periodOutflows: number;
    periodDividends: number;
    peakCapital: number;
}

export interface SymbolActivityImpactSummary {
    avgMarketReturn: number | null;
    avgYoursReturn: number | null;
    avgTimingAlpha: number | null;
    comparablePeriodCount: number;
    positiveAlphaCount: number;
    beatRatePct: number | null;
    totalDividends: number;
    netPeriodPL: number;
}

export interface SymbolSeasonalDataset {
    range: SeasonalRange;
    mode: SymbolComparisonMode;
    metric: SymbolSeasonalMetric;
    cycleLabel: string;
    maxSlot: number;
    xTicks: SeasonalAxisTick[];
    xDividers: number[];
    tableCols: SeasonalTableColumn[];
    periods: SymbolSeasonalPeriod[];
    marketSeriesList: SeasonalSeries[];
    yoursSeriesList: SeasonalSeries[];
    alphaSeriesList: SeasonalSeries[];
    hasAnyPosition: boolean;
    latestDate: string | null;
    formatSlot: (slot: number) => string;
}

const VALID_COMPARE_METRICS: ReadonlySet<SymbolSeasonalMetric> = new Set([
    'return_pct',
    'timing_alpha',
]);
const VALID_MARKET_METRICS: ReadonlySet<SymbolSeasonalMetric> = new Set([
    'return_pct',
    'price_change',
]);
const VALID_YOURS_METRICS: ReadonlySet<SymbolSeasonalMetric> = new Set([
    'return_pct',
    'pl',
    'net_value',
]);

export function normalizeSymbolComparisonMode(mode: unknown): SymbolComparisonMode {
    if (mode === 'compare' || mode === 'market' || mode === 'yours') return mode;
    return 'compare';
}

export function normalizeSymbolSeasonalMetric(
    mode: SymbolComparisonMode,
    metric: unknown
): SymbolSeasonalMetric {
    const candidate = typeof metric === 'string' ? (metric as SymbolSeasonalMetric) : 'return_pct';
    if (mode === 'compare' && VALID_COMPARE_METRICS.has(candidate)) return candidate;
    if (mode === 'market' && VALID_MARKET_METRICS.has(candidate)) return candidate;
    if (mode === 'yours' && VALID_YOURS_METRICS.has(candidate)) return candidate;
    return 'return_pct';
}

function isStrictIsoDayInRange(value: unknown): value is string {
    if (typeof value !== 'string' || value.length !== 10) return false;
    const parts = parseIsoDateParts(value);
    return Boolean(parts && parts.year >= 1900 && parts.year <= 2100);
}

function getIsoDayFromInput(dateInput: Date | string | null | undefined): string | null {
    if (!dateInput) return null;
    if (typeof dateInput === 'string') {
        const trimmed = dateInput.trim();
        if (trimmed.length === 10) {
            return isStrictIsoDayInRange(trimmed) ? trimmed : null;
        }
    }
    const parsed = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(parsed.getTime())) return null;
    const year = parsed.getUTCFullYear();
    if (year < 1900 || year > 2100) return null;
    const iso = parsed.toISOString().slice(0, 10);
    return isStrictIsoDayInRange(iso) ? iso : null;
}

function resolveBehavior(type: string, behaviorMap?: Map<string, string>): string {
    const normalized = normalizeActivityType(type);
    if (behaviorMap) {
        const found = behaviorMap.get(type) ?? behaviorMap.get(normalized);
        if (found) return found.toUpperCase();
    }
    if (isSplitActivityType(normalized)) return 'SPLIT';
    if (normalized === 'DIVIDEND') return 'DIVIDEND';
    if (
        normalized === 'BUY' ||
        normalized === 'ADD' ||
        normalized === 'DRIP' ||
        normalized === 'DEPOSIT' ||
        normalized === 'TRANSFER_IN'
    ) {
        return 'ADD';
    }
    if (
        normalized === 'SELL' ||
        normalized === 'REMOVE' ||
        normalized === 'WITHDRAWAL' ||
        normalized === 'TRANSFER_OUT'
    ) {
        return 'REMOVE';
    }
    return 'NEUTRAL';
}

function activitySameDayRank(type: string, behavior: string): number {
    if (behavior === 'SPLIT') return 0;
    if (behavior === 'DIVIDEND' || type === 'DIVIDEND') return 1;
    if (type === 'DRIP') return 2;
    if (behavior === 'ADD') return 3;
    if (behavior === 'REMOVE') return 4;
    return 5;
}

interface NormalizedActivity {
    day: string;
    normalizedType: string;
    behavior: string;
    quantity: number;
    price: number;
    fee: number;
    accountId: string | null;
    orderIdx: number;
}

/**
 * Reconstructs daily portfolio position history across all accounts for a single symbol.
 * Combines split-adjusted market prices with chronological ledger activities (including
 * corporate splits, dividends, DRIP, multi-account transfers, buys, and sells) so total P/L
 * obeys TotalPL = MarketValue + ProceedsOut + UnreinvestedDividends - ExternalInflows.
 */
export function buildSymbolPositionHistory(
    historicalPrices: Record<string, number>,
    activities: SymbolActivityInput[] = [],
    behaviorMap?: Map<string, string>,
    currentPrice?: number
): SymbolPositionPoint[] {
    const priceByDay = new Map<string, number>();
    if (historicalPrices && typeof historicalPrices === 'object') {
        for (const [key, rawPrice] of Object.entries(historicalPrices)) {
            if (!isStrictIsoDayInRange(key)) continue;
            const num = Number(rawPrice);
            if (!Number.isFinite(num) || num <= 0) continue;
            priceByDay.set(key, num);
        }
    }

    const sortedPriceDates = Array.from(priceByDay.keys()).sort((a, b) => a.localeCompare(b));

    const parsedActivities: NormalizedActivity[] = [];
    if (Array.isArray(activities)) {
        for (let i = 0; i < activities.length; i += 1) {
            const act = activities[i];
            if (!act) continue;
            const day = getIsoDayFromInput(act.date);
            if (!day) continue;
            const normalizedType = normalizeActivityType(act.type);
            const behavior = resolveBehavior(act.type, behaviorMap);
            const rawQty = Number(act.quantity);
            const absQty = Number.isFinite(rawQty) ? Math.abs(rawQty) : 0;
            const rawPrice = Number(act.price);
            const price = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : 0;
            const rawFee = Number(act.fee ?? 0);
            const fee = Number.isFinite(rawFee) && rawFee > 0 ? rawFee : 0;
            parsedActivities.push({
                day,
                normalizedType,
                behavior,
                quantity: absQty,
                price,
                fee,
                accountId: act.accountId || null,
                orderIdx: i,
            });
        }
    }

    if (parsedActivities.length === 0) {
        return [];
    }

    parsedActivities.sort((a, b) => {
        if (a.day !== b.day) return a.day.localeCompare(b.day);
        const ra = activitySameDayRank(a.normalizedType, a.behavior);
        const rb = activitySameDayRank(b.normalizedType, b.behavior);
        if (ra !== rb) return ra - rb;
        return a.orderIdx - b.orderIdx;
    });

    const validCurrent =
        Number.isFinite(Number(currentPrice)) && Number(currentPrice) > 0
            ? Number(currentPrice)
            : 0;
    const latestActDay = parsedActivities[parsedActivities.length - 1].day;

    // If historicalPrices is completely empty, fall back safely only if currentPrice + activities exist.
    if (sortedPriceDates.length === 0) {
        if (validCurrent <= 0) {
            return [];
        }
        priceByDay.set(latestActDay, validCurrent);
        sortedPriceDates.push(latestActDay);
    } else if (latestActDay > sortedPriceDates[sortedPriceDates.length - 1] && validCurrent > 0) {
        // Same-day or post-close activity after last historical close uses live currentPrice
        priceByDay.set(latestActDay, validCurrent);
        sortedPriceDates.push(latestActDay);
    }

    // Group activities by UTC day and compute deduplicated corporate split events
    // so pre-split unadjusted share counts match Yahoo Finance split-adjusted historicalPrices.
    const dayGroups: Array<{ day: string; items: NormalizedActivity[] }> = [];
    const corpSplitByDay = new Map<string, number>();
    const corpSplitDedup = new Set<string>();

    for (const act of parsedActivities) {
        const lastGroup = dayGroups[dayGroups.length - 1];
        if (lastGroup && lastGroup.day === act.day) {
            lastGroup.items.push(act);
        } else {
            dayGroups.push({ day: act.day, items: [act] });
        }

        if (act.behavior === 'SPLIT' && act.quantity > 0) {
            const corpKey = `${act.day}:${act.quantity}`;
            if (!corpSplitDedup.has(corpKey)) {
                corpSplitDedup.add(corpKey);
                corpSplitByDay.set(act.day, (corpSplitByDay.get(act.day) ?? 1) * act.quantity);
            }
        }
    }

    const splitDaysSorted = Array.from(corpSplitByDay.entries()).sort((a, b) =>
        a[0].localeCompare(b[0])
    );

    // O(log S) suffix split product strictly after `day`
    const suffixSplitProd = new Array<number>(splitDaysSorted.length + 1).fill(1);
    for (let i = splitDaysSorted.length - 1; i >= 0; i -= 1) {
        suffixSplitProd[i] = suffixSplitProd[i + 1] * splitDaysSorted[i][1];
    }
    const futureSplitAfterIndex = (day: string): number => {
        if (splitDaysSorted.length === 0) return 1;
        let lo = 0;
        let hi = splitDaysSorted.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (splitDaysSorted[mid][0] <= day) {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        const factor = suffixSplitProd[lo];
        return Number.isFinite(factor) && factor > 0 ? factor : 1;
    };

    const roundMoney = (v: number): number => (Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : 0);
    const roundShares = (v: number): number => (Number.isFinite(v) ? Math.round(v * 1e8) / 1e8 : 0);

    const unadjQtyByAccount = new Map<string, number>();
    const dividendPoolByAccount = new Map<string, number>();
    const appliedAccountSplits = new Set<string>();

    let cumExternalInflows = 0;
    let cumProceedsOut = 0;
    let cumDividends = 0;
    let cumDividendsReinvested = 0;

    const getTotalUnadjShares = (): number => {
        let total = 0;
        for (const q of unadjQtyByAccount.values()) {
            if (q > ACTIVE_QUANTITY_EPSILON) {
                total += q;
            }
        }
        return total;
    };

    const firstValidPrice = priceByDay.get(sortedPriceDates[0]) ?? 0;
    let lastKnownPrice = firstValidPrice;
    let nextPriceIdx = 0;

    const resolveFallbackPriceForActivityDay = (day: string): number => {
        const exact = priceByDay.get(day);
        if (exact !== undefined && exact > 0) return exact;
        while (nextPriceIdx < sortedPriceDates.length && sortedPriceDates[nextPriceIdx] < day) {
            const p = priceByDay.get(sortedPriceDates[nextPriceIdx]);
            if (p !== undefined && p > 0) lastKnownPrice = p;
            nextPriceIdx += 1;
        }
        if (day < sortedPriceDates[0]) {
            return firstValidPrice;
        }
        return lastKnownPrice > 0 ? lastKnownPrice : firstValidPrice;
    };

    let groupIdx = 0;
    const result: SymbolPositionPoint[] = [];

    const replayDayGroup = (group: {
        day: string;
        items: NormalizedActivity[];
    }): { hadActivity: boolean; peakOutlay: number } => {
        const refPrice = resolveFallbackPriceForActivityDay(group.day);
        const unadjRefPrice = refPrice * futureSplitAfterIndex(group.day);
        const startIn = cumExternalInflows;
        const startReinv = cumDividendsReinvested;
        const startOut = cumProceedsOut;
        let hadActivity = false;

        // Calculate matched same-day TRANSFER_IN / TRANSFER_OUT ratios so internal
        // moves across accounts do not artificially inflate external inflows/outflows.
        let totalTransferInShares = 0;
        let totalTransferOutShares = 0;
        for (const item of group.items) {
            if (item.normalizedType === 'TRANSFER_IN') {
                totalTransferInShares += item.quantity;
            } else if (item.normalizedType === 'TRANSFER_OUT') {
                totalTransferOutShares += item.quantity;
            }
        }
        const matchedTransferShares = Math.min(totalTransferInShares, totalTransferOutShares);
        const externalTransferInRatio =
            totalTransferInShares > 0
                ? Math.max(0, totalTransferInShares - matchedTransferShares) / totalTransferInShares
                : 0;
        const externalTransferOutRatio =
            totalTransferOutShares > 0
                ? Math.max(0, totalTransferOutShares - matchedTransferShares) / totalTransferOutShares
                : 0;

        for (const item of group.items) {
            const accKey = item.accountId || '__unassigned__';

            if (item.behavior === 'SPLIT') {
                const ratio = item.quantity;
                if (ratio <= 0) continue;
                hadActivity = true;

                if (item.accountId) {
                    const splitKey = `${group.day}:${item.accountId}:${ratio}`;
                    if (!appliedAccountSplits.has(splitKey)) {
                        appliedAccountSplits.add(splitKey);
                        const prev = unadjQtyByAccount.get(item.accountId) ?? 0;
                        if (prev > 0) {
                            unadjQtyByAccount.set(item.accountId, prev * ratio);
                        }
                    }
                } else if ((unadjQtyByAccount.get('__unassigned__') ?? 0) > ACTIVE_QUANTITY_EPSILON) {
                    const splitKey = `${group.day}:__unassigned__:${ratio}`;
                    if (!appliedAccountSplits.has(splitKey)) {
                        appliedAccountSplits.add(splitKey);
                        unadjQtyByAccount.set(
                            '__unassigned__',
                            (unadjQtyByAccount.get('__unassigned__') ?? 0) * ratio
                        );
                    }
                } else {
                    for (const [k, q] of unadjQtyByAccount.entries()) {
                        if (q <= 0) continue;
                        const splitKey = `${group.day}:${k}:${ratio}`;
                        if (!appliedAccountSplits.has(splitKey)) {
                            appliedAccountSplits.add(splitKey);
                            unadjQtyByAccount.set(k, q * ratio);
                        }
                    }
                }
                continue;
            }

            if (item.behavior === 'DIVIDEND' || item.normalizedType === 'DIVIDEND') {
                const gross = item.quantity * item.price;
                const netDiv = Math.max(0, gross - item.fee);
                if (netDiv > 0) {
                    hadActivity = true;
                    cumDividends += netDiv;
                    dividendPoolByAccount.set(accKey, (dividendPoolByAccount.get(accKey) ?? 0) + netDiv);
                }
                continue;
            }

            if (item.behavior === 'ADD') {
                if (item.quantity <= 0 && item.fee <= 0) continue;
                hadActivity = true;

                if (item.normalizedType === 'DRIP') {
                    const execPrice = item.price > 0 ? item.price : unadjRefPrice;
                    const dripCost = item.quantity * execPrice + item.fee;
                    const poolAvail = dividendPoolByAccount.get(accKey) ?? 0;
                    const drawnFromPool = Math.min(dripCost, poolAvail);
                    if (drawnFromPool > 0) {
                        dividendPoolByAccount.set(accKey, Math.max(0, poolAvail - drawnFromPool));
                        cumDividendsReinvested += drawnFromPool;
                    }
                    // Uncovered fees beyond DRIP pool are treated as external fee drag
                    if (item.fee > 0 && drawnFromPool < dripCost) {
                        cumExternalInflows += Math.min(item.fee, dripCost - drawnFromPool);
                    }
                    unadjQtyByAccount.set(accKey, Math.max(0, (unadjQtyByAccount.get(accKey) ?? 0) + item.quantity));
                } else if (item.normalizedType === 'TRANSFER_IN') {
                    const execPrice = item.price > 0 ? item.price : unadjRefPrice;
                    const transferVal = item.quantity * execPrice;
                    cumExternalInflows += transferVal * externalTransferInRatio + item.fee;
                    unadjQtyByAccount.set(accKey, Math.max(0, (unadjQtyByAccount.get(accKey) ?? 0) + item.quantity));
                } else {
                    const execPrice = item.price > 0 ? item.price : unadjRefPrice;
                    const buyCost = item.quantity * execPrice + item.fee;
                    const poolAvail = dividendPoolByAccount.get(accKey) ?? 0;
                    const drawnFromPool = Math.min(buyCost, poolAvail);
                    if (drawnFromPool > 0) {
                        dividendPoolByAccount.set(accKey, Math.max(0, poolAvail - drawnFromPool));
                        cumDividendsReinvested += drawnFromPool;
                    }
                    cumExternalInflows += Math.max(0, buyCost - drawnFromPool);
                    unadjQtyByAccount.set(accKey, Math.max(0, (unadjQtyByAccount.get(accKey) ?? 0) + item.quantity));
                }
                continue;
            }

            if (item.behavior === 'REMOVE') {
                if (item.quantity <= 0 && item.fee <= 0) continue;
                hadActivity = true;

                const prevQty = unadjQtyByAccount.get(accKey) ?? 0;
                const execPrice = item.price > 0 ? item.price : unadjRefPrice;

                if (item.normalizedType === 'TRANSFER_OUT') {
                    const transferVal = item.quantity * execPrice;
                    const netCredit = transferVal * externalTransferOutRatio - item.fee;
                    if (netCredit >= 0) {
                        cumProceedsOut += netCredit;
                    } else {
                        cumExternalInflows += Math.abs(netCredit);
                    }
                } else {
                    const proceeds = item.quantity * execPrice - item.fee;
                    if (proceeds >= 0) {
                        cumProceedsOut += proceeds;
                    } else {
                        cumExternalInflows += Math.abs(proceeds);
                    }
                }

                const nextQty = prevQty - item.quantity;
                if (nextQty <= 1e-9) {
                    if (nextQty < -ACTIVE_QUANTITY_EPSILON && item.normalizedType !== 'TRANSFER_OUT') {
                        // Oversell guard mirrors PortfolioAnalytics so short-sell deficit offsets inflows
                        const deficitVal = Math.abs(nextQty) * execPrice;
                        cumExternalInflows += deficitVal;
                    }
                    unadjQtyByAccount.set(accKey, 0);
                } else {
                    unadjQtyByAccount.set(accKey, nextQty);
                }
                continue;
            }

            if (item.fee > 0) {
                hadActivity = true;
                cumExternalInflows += item.fee;
            }
        }

        const addCash = Math.max(0, cumExternalInflows - startIn) + Math.max(0, cumDividendsReinvested - startReinv);
        const hadOutflow = cumProceedsOut > startOut;
        return {
            hadActivity,
            peakOutlay: hadOutflow && addCash > 0 ? addCash : 0,
        };
    };

    let hasStartedPosition = false;

    for (let dateIdx = 0; dateIdx < sortedPriceDates.length; dateIdx += 1) {
        const dateStr = sortedPriceDates[dateIdx];
        const prevTradingDate = dateIdx > 0 ? sortedPriceDates[dateIdx - 1] : null;
        let dayHadActivity = false;
        const windowInStart = cumExternalInflows;
        const windowReinvStart = cumDividendsReinvested;
        const windowOutStart = cumProceedsOut;

        while (groupIdx < dayGroups.length && dayGroups[groupIdx].day <= dateStr) {
            const groupDay = dayGroups[groupIdx].day;
            const { hadActivity: groupActive } = replayDayGroup(dayGroups[groupIdx]);
            if (
                groupActive &&
                (groupDay === dateStr ||
                    result.length > 0 ||
                    (prevTradingDate !== null && groupDay > prevTradingDate))
            ) {
                dayHadActivity = true;
            }
            groupIdx += 1;
        }
        const windowAdds =
            Math.max(0, cumExternalInflows - windowInStart) +
            Math.max(0, cumDividendsReinvested - windowReinvStart);
        const windowPeakOutlay =
            cumProceedsOut > windowOutStart && windowAdds > 0 ? windowAdds : 0;

        const marketPrice = priceByDay.get(dateStr)!;
        lastKnownPrice = marketPrice;
        const unadjTotal = getTotalUnadjShares();
        if (
            !hasStartedPosition &&
            (unadjTotal > ACTIVE_QUANTITY_EPSILON ||
                cumExternalInflows > 0 ||
                cumDividends > 0 ||
                cumProceedsOut > 0)
        ) {
            hasStartedPosition = true;
        }
        if (!hasStartedPosition) {
            continue;
        }

        const futureSplit = futureSplitAfterIndex(dateStr);
        const postSplitShares = unadjTotal > ACTIVE_QUANTITY_EPSILON ? unadjTotal * futureSplit : 0;
        const marketValue = postSplitShares * marketPrice;
        const unreinvestedDiv = Math.max(0, cumDividends - cumDividendsReinvested);
        const totalPL = marketValue + cumProceedsOut + unreinvestedDiv - cumExternalInflows;

        result.push({
            date: dateStr,
            marketPrice: roundMoney(marketPrice),
            shares: roundShares(postSplitShares),
            marketValue: roundMoney(marketValue),
            cumExternalInflows: roundMoney(cumExternalInflows),
            cumProceedsOut: roundMoney(cumProceedsOut),
            cumDividends: roundMoney(cumDividends),
            cumDividendsReinvested: roundMoney(cumDividendsReinvested),
            totalPL: roundMoney(totalPL),
            ...(dayHadActivity ? { hasActivity: true } : {}),
            ...(dayHadActivity && windowPeakOutlay > 1e-6 ? { dayPeakOutlay: roundMoney(windowPeakOutlay) } : {}),
        });
    }

    return result;
}

function toPointMap(pts: SeasonalPoint[]): Map<number, SeasonalPoint> {
    const map = new Map<number, SeasonalPoint>();
    for (const p of pts) {
        map.set(p.slot, p);
    }
    return map;
}

interface RawTradingPoint {
    date: string;
    parts: NonNullable<ReturnType<typeof parseIsoDateParts>>;
    marketPrice: number;
    pos: SymbolPositionPoint | null;
}

function buildSinglePositionMetricSeries(params: {
    key: string;
    label: string;
    isCurrent: boolean;
    baselinePos: SymbolPositionPoint;
    periodRows: Array<{
        slot: number;
        subCol: number;
        date: string;
        pos: SymbolPositionPoint;
    }>;
    hasPriorHeldPosition: boolean;
    metric: 'return_pct' | 'pl' | 'net_value';
    numSubCols: number;
}): {
    series: SeasonalSeries;
    returnSeries: SeasonalSeries;
    subValues: (number | null)[];
    returnSubValues: (number | null)[];
    returnPctFinal: number;
    plFinal: number;
    peakCapital: number;
    periodInflows: number;
    periodOutflows: number;
    periodDividends: number;
} | null {
    const {
        key,
        label,
        isCurrent,
        baselinePos,
        periodRows,
        hasPriorHeldPosition,
        metric,
        numSubCols,
    } = params;

    if (periodRows.length === 0) return null;

    const baselineUnreinvestedDiv = Math.max(
        0,
        baselinePos.cumDividends - baselinePos.cumDividendsReinvested
    );
    let runningPeakCapital = hasPriorHeldPosition ? Math.max(0, baselinePos.marketValue) : 0;
    const points: SeasonalPoint[] = [];
    const returnPoints: SeasonalPoint[] = [];

    if (hasPriorHeldPosition && periodRows[0].slot > 0) {
        points.push({ slot: 0, date: baselinePos.date, val: 0 });
        returnPoints.push({ slot: 0, date: baselinePos.date, val: 0 });
    }

    let lastReturnPct = 0;
    let lastPL = 0;
    let lastValueDelta = 0;
    let prevCommittedCapital = hasPriorHeldPosition ? Math.max(0, baselinePos.marketValue) : 0;

    for (const row of periodRows) {
        const p = row.pos;
        const deltaIn = Math.max(0, p.cumExternalInflows - baselinePos.cumExternalInflows);
        const deltaOut = Math.max(0, p.cumProceedsOut - baselinePos.cumProceedsOut);
        const deltaDivReinv = Math.max(
            0,
            p.cumDividendsReinvested - baselinePos.cumDividendsReinvested
        );
        const priorDivDeployed = Math.min(deltaDivReinv, baselineUnreinvestedDiv);
        const netCapitalCommitted =
            (hasPriorHeldPosition ? baselinePos.marketValue : 0) +
            deltaIn +
            priorDivDeployed -
            deltaOut;
        const intradayCommitted =
            p.dayPeakOutlay && p.dayPeakOutlay > 0
                ? Math.max(0, prevCommittedCapital) + p.dayPeakOutlay
                : 0;
        runningPeakCapital = Math.max(
            runningPeakCapital,
            netCapitalCommitted,
            intradayCommitted
        );
        prevCommittedCapital = netCapitalCommitted;

        const periodPL = p.totalPL - baselinePos.totalPL;
        const returnPct =
            runningPeakCapital > 1e-6 ? (periodPL / runningPeakCapital) * 100 : 0;
        const valueDelta =
            p.marketValue - (hasPriorHeldPosition ? baselinePos.marketValue : 0);

        const safeReturn = !Number.isFinite(returnPct)
            ? 0
            : Math.abs(returnPct) < 1e-9
                ? 0
                : returnPct;
        const safePL = Number.isFinite(periodPL) ? periodPL : 0;
        const safeValueDelta = Number.isFinite(valueDelta) ? valueDelta : 0;

        lastReturnPct = safeReturn;
        lastPL = safePL;
        lastValueDelta = safeValueDelta;

        returnPoints.push({ slot: row.slot, date: row.date, val: safeReturn });

        let selectedVal = safeReturn;
        if (metric === 'pl') selectedVal = safePL;
        else if (metric === 'net_value') selectedVal = safeValueDelta;

        points.push({ slot: row.slot, date: row.date, val: selectedVal });
    }

    // Compute standalone sub-period returns / P&L / value delta for table cells
    const subValues: (number | null)[] = new Array(numSubCols).fill(null);
    const returnSubValues: (number | null)[] = new Array(numSubCols).fill(null);
    const subReturnsRecord: Record<number, number | null> = {};
    const returnSubReturnsRecord: Record<number, number | null> = {};

    const rowsBySubCol = new Map<number, typeof periodRows>();
    for (const row of periodRows) {
        if (row.subCol < 0 || row.subCol >= numSubCols) continue;
        const arr = rowsBySubCol.get(row.subCol);
        if (arr) arr.push(row);
        else rowsBySubCol.set(row.subCol, [row]);
    }

    let prevSubEndPos: SymbolPositionPoint = baselinePos;
    for (let c = 0; c < numSubCols; c += 1) {
        const subRows = rowsBySubCol.get(c);
        if (!subRows || subRows.length === 0) {
            subReturnsRecord[c] = null;
            returnSubReturnsRecord[c] = null;
            continue;
        }

        const lastRow = subRows[subRows.length - 1];
        const startBaseline = prevSubEndPos;

        const hadStartShares = (startBaseline.shares || 0) > ACTIVE_QUANTITY_EPSILON;
        const hadSubActivity = subRows.some(
            (r) => r.pos.shares > ACTIVE_QUANTITY_EPSILON || r.pos.hasActivity
        );
        const subDeltaIn = Math.max(0, lastRow.pos.cumExternalInflows - startBaseline.cumExternalInflows);
        const subDeltaOut = Math.max(0, lastRow.pos.cumProceedsOut - startBaseline.cumProceedsOut);
        const subDeltaDiv = Math.max(0, lastRow.pos.cumDividends - startBaseline.cumDividends);

        if (hadStartShares || hadSubActivity || subDeltaIn > 0 || subDeltaOut > 0 || subDeltaDiv > 0) {
            const subBaseUnreinvDiv = Math.max(
                0,
                startBaseline.cumDividends - startBaseline.cumDividendsReinvested
            );
            let subPeak = hadStartShares ? Math.max(0, startBaseline.marketValue) : 0;
            let prevSubCommitted = hadStartShares ? Math.max(0, startBaseline.marketValue) : 0;
            for (const r of subRows) {
                const sIn = Math.max(0, r.pos.cumExternalInflows - startBaseline.cumExternalInflows);
                const sOut = Math.max(0, r.pos.cumProceedsOut - startBaseline.cumProceedsOut);
                const sReinv = Math.max(
                    0,
                    r.pos.cumDividendsReinvested - startBaseline.cumDividendsReinvested
                );
                const sPriorDiv = Math.min(sReinv, subBaseUnreinvDiv);
                const cap =
                    (hadStartShares ? startBaseline.marketValue : 0) +
                    sIn +
                    sPriorDiv -
                    sOut;
                const intradayCap =
                    r.pos.dayPeakOutlay && r.pos.dayPeakOutlay > 0
                        ? Math.max(0, prevSubCommitted) + r.pos.dayPeakOutlay
                        : 0;
                subPeak = Math.max(subPeak, cap, intradayCap);
                prevSubCommitted = cap;
            }
            const subPL = lastRow.pos.totalPL - startBaseline.totalPL;
            const subRet = subPeak > 1e-6 ? (subPL / subPeak) * 100 : 0;
            const safeSubRet = !Number.isFinite(subRet)
                ? 0
                : Math.abs(subRet) < 1e-9
                    ? 0
                    : subRet;
            const subValDelta =
                lastRow.pos.marketValue - (hadStartShares ? startBaseline.marketValue : 0);

            returnSubValues[c] = safeSubRet;
            returnSubReturnsRecord[c] = safeSubRet;

            if (metric === 'pl') {
                subValues[c] = Number.isFinite(subPL) ? subPL : 0;
            } else if (metric === 'net_value') {
                subValues[c] = Number.isFinite(subValDelta) ? subValDelta : 0;
            } else {
                subValues[c] = safeSubRet;
            }
        }

        subReturnsRecord[c] = subValues[c];
        prevSubEndPos = lastRow.pos;
    }

    const lastPos = periodRows[periodRows.length - 1].pos;
    const finalVal =
        metric === 'pl' ? lastPL : metric === 'net_value' ? lastValueDelta : lastReturnPct;

    const firstSlot = points[0].slot;
    const finalSlot = points[points.length - 1].slot;

    return {
        series: {
            key,
            label,
            isCurrent,
            points,
            pointMap: toPointMap(points),
            firstSlot,
            finalSlot,
            finalVal,
            subReturns: subReturnsRecord,
        },
        returnSeries: {
            key,
            label,
            isCurrent,
            points: returnPoints,
            pointMap: toPointMap(returnPoints),
            firstSlot: returnPoints[0].slot,
            finalSlot: returnPoints[returnPoints.length - 1].slot,
            finalVal: lastReturnPct,
            subReturns: returnSubReturnsRecord,
        },
        subValues,
        returnSubValues,
        returnPctFinal: lastReturnPct,
        plFinal: lastPL,
        peakCapital: runningPeakCapital,
        periodInflows: Math.max(0, lastPos.cumExternalInflows - baselinePos.cumExternalInflows),
        periodOutflows: Math.max(0, lastPos.cumProceedsOut - baselinePos.cumProceedsOut),
        periodDividends: Math.max(0, lastPos.cumDividends - baselinePos.cumDividends),
    };
}

/**
 * Builds the full Symbol Seasonal comparison dataset comparing Absolute Symbol
 * market performance against Portfolio Position performance across all accounts.
 */
export function buildSymbolSeasonalComparison(params: {
    historicalPrices: Record<string, number>;
    positionHistory?: SymbolPositionPoint[];
    activities?: SymbolActivityInput[];
    behaviorMap?: Map<string, string>;
    currentPrice?: number;
    range: SeasonalRange;
    mode: SymbolComparisonMode;
    metric: SymbolSeasonalMetric;
    theme?: ThemePolarity;
    accentColor?: string;
}): SymbolSeasonalDataset {
    const range = normalizeSeasonalRange(params.range);
    const mode = normalizeSymbolComparisonMode(params.mode);
    const metric = normalizeSymbolSeasonalMetric(mode, params.metric);
    const theme = params.theme ?? 'dark';
    const accentColor = params.accentColor ?? '#3b82f6';

    const resolvedPositionHistory =
        params.positionHistory !== undefined
            ? params.positionHistory
            : buildSymbolPositionHistory(
                  params.historicalPrices,
                  params.activities ?? [],
                  params.behaviorMap,
                  params.currentPrice
              );

    const posByDay = new Map<string, SymbolPositionPoint>();
    for (const pt of resolvedPositionHistory) {
        if (!pt || !isStrictIsoDayInRange(pt.date)) continue;
        if (
            !Number.isFinite(pt.marketPrice) ||
            pt.marketPrice <= 0 ||
            !Number.isFinite(pt.shares) ||
            !Number.isFinite(pt.marketValue) ||
            !Number.isFinite(pt.cumExternalInflows) ||
            !Number.isFinite(pt.cumProceedsOut) ||
            !Number.isFinite(pt.cumDividends) ||
            !Number.isFinite(pt.cumDividendsReinvested) ||
            !Number.isFinite(pt.totalPL) ||
            (pt.dayPeakOutlay !== undefined && !Number.isFinite(pt.dayPeakOutlay))
        ) {
            continue;
        }
        posByDay.set(pt.date, pt);
    }

    const tradingMap = new Map<string, number>();
    if (params.historicalPrices && typeof params.historicalPrices === 'object') {
        for (const [dateStr, rawPrice] of Object.entries(params.historicalPrices)) {
            if (!isStrictIsoDayInRange(dateStr)) continue;
            const num = Number(rawPrice);
            if (!Number.isFinite(num) || num <= 0) continue;
            tradingMap.set(dateStr, num);
        }
    }
    if (posByDay.size > 0) {
        let latestHistDate = '';
        for (const d of tradingMap.keys()) {
            if (d > latestHistDate) latestHistDate = d;
        }
        for (const [dateStr, pt] of posByDay.entries()) {
            if (
                Number.isFinite(pt.marketPrice) &&
                pt.marketPrice > 0 &&
                !tradingMap.has(dateStr) &&
                (tradingMap.size === 0 || dateStr > latestHistDate)
            ) {
                tradingMap.set(dateStr, pt.marketPrice);
            }
        }
    }

    const sortedDates = Array.from(tradingMap.keys()).sort((a, b) => a.localeCompare(b));
    if (sortedDates.length === 0) {
        const fallbackAxis = getSeasonalAxisConfig(range, {
            year: new Date().getUTCFullYear(),
            monthIndex: 0,
            day: 1,
        });
        return {
            range,
            mode,
            metric,
            cycleLabel: fallbackAxis.cycleLabel,
            maxSlot: fallbackAxis.maxSlot,
            xTicks: fallbackAxis.ticks,
            xDividers: fallbackAxis.dividers,
            tableCols: fallbackAxis.tableCols,
            periods: [],
            marketSeriesList: [],
            yoursSeriesList: [],
            alphaSeriesList: [],
            hasAnyPosition: false,
            latestDate: null,
            formatSlot: fallbackAxis.formatSlot,
        };
    }

    const rawPoints: RawTradingPoint[] = sortedDates.map((date) => ({
        date,
        parts: parseIsoDateParts(date)!,
        marketPrice: tradingMap.get(date)!,
        pos: posByDay.get(date) ?? null,
    }));

    const latestRaw = rawPoints[rawPoints.length - 1];
    const axis = getSeasonalAxisConfig(range, latestRaw.parts);

    interface PeriodBucket {
        key: string;
        label: string;
        isCurrent: boolean;
        priorIdx: number;
        rows: Array<{
            rawIdx: number;
            slot: number;
            subCol: number;
            date: string;
            marketPrice: number;
            pos: SymbolPositionPoint | null;
        }>;
    }

    const bucketMap = new Map<string, PeriodBucket>();
    const buckets: PeriodBucket[] = [];

    for (let i = 0; i < rawPoints.length; i += 1) {
        const pt = rawPoints[i];
        const desc = getSeasonalGroupDescriptor(
            pt.parts,
            range,
            latestRaw.parts.year,
            latestRaw.parts.monthIndex
        );

        let bucket = bucketMap.get(desc.key);
        if (!bucket) {
            bucket = {
                key: desc.key,
                label: desc.label,
                isCurrent: desc.isCurrent,
                priorIdx: i - 1,
                rows: [],
            };
            bucketMap.set(desc.key, bucket);
            buckets.push(bucket);
        }

        // For YTD clip prior cycles at the latest canonical slot so periods are apples-to-apples
        if (range === 'YTD' && !desc.isCurrent && desc.slot > axis.maxSlot) {
            continue;
        }
        if (desc.slot < 0 || desc.slot > axis.maxSlot) {
            continue;
        }

        bucket.rows.push({
            rawIdx: i,
            slot: desc.slot,
            subCol: desc.subCol,
            date: pt.date,
            marketPrice: pt.marketPrice,
            pos: pt.pos,
        });
    }

    // Filter out empty buckets (or YTD cycles that had no points within cutoff)
    const nonEmptyBuckets = buckets.filter((b) => b.rows.length > 0);
    const totalCols = axis.tableCols.length;
    const marketReturnMetric = metric === 'price_change' ? 'price_change' : 'return_pct';
    const yoursValueMetric =
        metric === 'pl' ? 'pl' : metric === 'net_value' ? 'net_value' : 'return_pct';

    // Determine held-period color count vs total count cleanly
    const heldFlags = nonEmptyBuckets.map((bucket) =>
        bucket.rows.some(
            (r) =>
                r.pos !== null &&
                (r.pos.shares > ACTIVE_QUANTITY_EPSILON || r.pos.hasActivity)
        )
    );
    let heldCursor = 0;

    const periods: SymbolSeasonalPeriod[] = [];
    const marketSeriesList: SeasonalSeries[] = [];
    const yoursSeriesList: SeasonalSeries[] = [];
    const alphaSeriesList: SeasonalSeries[] = [];

    const toSubRecord = (arr: (number | null)[]): Record<number, number | null> => {
        const rec: Record<number, number | null> = {};
        for (let i = 0; i < arr.length; i += 1) {
            rec[i] = arr[i];
        }
        return rec;
    };

    for (let bIdx = 0; bIdx < nonEmptyBuckets.length; bIdx += 1) {
        const bucket = nonEmptyBuckets[bIdx];
        const colorIdx =
            mode === 'market' ? bIdx : heldFlags[bIdx] ? heldCursor++ : bIdx;
        const seriesColor = getSeriesColor(
            { isCurrent: bucket.isCurrent },
            colorIdx,
            theme,
            accentColor
        );

        // 1. Absolute Market Performance Series
        const priorPt = bucket.priorIdx >= 0 ? rawPoints[bucket.priorIdx] : null;
        const hasMarketBaseline = priorPt !== null && priorPt.marketPrice > 0;
        const marketBasePrice = hasMarketBaseline
            ? priorPt!.marketPrice
            : bucket.rows[0].marketPrice;
        const marketBaseDate = hasMarketBaseline ? priorPt!.date : bucket.rows[0].date;

        const mPoints: SeasonalPoint[] = [];
        const mReturnPoints: SeasonalPoint[] = [];
        if (hasMarketBaseline && bucket.rows[0].slot > 0) {
            mPoints.push({ slot: 0, date: marketBaseDate, val: 0 });
            mReturnPoints.push({ slot: 0, date: marketBaseDate, val: 0 });
        }

        const mReturnSub: (number | null)[] = new Array(totalCols).fill(null);
        const mChangeSub: (number | null)[] = new Array(totalCols).fill(null);
        const mRowsBySub = new Map<number, typeof bucket.rows>();
        for (const row of bucket.rows) {
            const ret =
                marketBasePrice > 0 ? (row.marketPrice / marketBasePrice - 1) * 100 : 0;
            const chg = row.marketPrice - marketBasePrice;
            const safeRet = Number.isFinite(ret) ? ret : 0;
            const safeChg = Number.isFinite(chg) ? chg : 0;
            mReturnPoints.push({ slot: row.slot, date: row.date, val: safeRet });
            mPoints.push({
                slot: row.slot,
                date: row.date,
                val: marketReturnMetric === 'price_change' ? safeChg : safeRet,
            });
            if (row.subCol >= 0 && row.subCol < totalCols) {
                const list = mRowsBySub.get(row.subCol);
                if (list) list.push(row);
                else mRowsBySub.set(row.subCol, [row]);
            }
        }

        let prevSubMarketBase = hasMarketBaseline ? priorPt!.marketPrice : bucket.rows[0].marketPrice;
        for (let c = 0; c < totalCols; c += 1) {
            const subRows = mRowsBySub.get(c);
            if (!subRows || subRows.length === 0) continue;
            const endClose = subRows[subRows.length - 1].marketPrice;
            const subRet = prevSubMarketBase > 0 ? (endClose / prevSubMarketBase - 1) * 100 : 0;
            const subChg = endClose - prevSubMarketBase;
            mReturnSub[c] = Number.isFinite(subRet) ? subRet : 0;
            mChangeSub[c] = Number.isFinite(subChg) ? subChg : 0;
            prevSubMarketBase = endClose;
        }

        const marketFinalReturnPct = mReturnPoints[mReturnPoints.length - 1].val;
        const marketDisplayFinalVal = mPoints[mPoints.length - 1].val;
        const marketDisplaySub =
            marketReturnMetric === 'price_change' ? mChangeSub : mReturnSub;

        const marketSeries: SeasonalSeries = {
            key: mode === 'compare' ? `${MARKET_SERIES_PREFIX}${bucket.key}` : bucket.key,
            label: bucket.label,
            isCurrent: bucket.isCurrent,
            points: mPoints,
            pointMap: toPointMap(mPoints),
            firstSlot: mPoints[0].slot,
            finalSlot: mPoints[mPoints.length - 1].slot,
            finalVal: marketDisplayFinalVal,
            subReturns: toSubRecord(marketDisplaySub),
        };
        marketSeriesList.push(marketSeries);

        // 2. Portfolio Position Performance Series (across all accounts)
        const priorPos = priorPt?.pos ?? null;
        const hasPriorHeld =
            priorPos !== null && priorPos.shares > ACTIVE_QUANTITY_EPSILON;

        let activeStartIdx = -1;
        if (hasPriorHeld) {
            activeStartIdx = 0;
        } else {
            activeStartIdx = bucket.rows.findIndex(
                (r) =>
                    r.pos !== null &&
                    (r.pos.shares > ACTIVE_QUANTITY_EPSILON || r.pos.hasActivity)
            );
        }

        let builtPos: ReturnType<typeof buildSinglePositionMetricSeries> = null;
        if (activeStartIdx >= 0) {
            const activeRows = bucket.rows
                .slice(activeStartIdx)
                .filter((r): r is typeof r & { pos: SymbolPositionPoint } => r.pos !== null);

            if (activeRows.length > 0) {
                let baselinePos: SymbolPositionPoint;
                if (hasPriorHeld && priorPos) {
                    baselinePos = priorPos;
                } else {
                    const entryRawIdx = activeRows[0].rawIdx;
                    const beforeEntryPt = entryRawIdx > 0 ? rawPoints[entryRawIdx - 1]?.pos : null;
                    baselinePos = beforeEntryPt ?? {
                        date: activeRows[0].date,
                        marketPrice: activeRows[0].marketPrice,
                        shares: 0,
                        marketValue: 0,
                        cumExternalInflows: 0,
                        cumProceedsOut: 0,
                        cumDividends: 0,
                        cumDividendsReinvested: 0,
                        totalPL: 0,
                    };
                }

                builtPos = buildSinglePositionMetricSeries({
                    key: mode === 'compare' ? `${YOURS_SERIES_PREFIX}${bucket.key}` : bucket.key,
                    label: bucket.label,
                    isCurrent: bucket.isCurrent,
                    baselinePos,
                    periodRows: activeRows,
                    hasPriorHeldPosition: hasPriorHeld,
                    metric: yoursValueMetric,
                    numSubCols: totalCols,
                });
            }
        }

        // 3. Timing Alpha Δ (Yours Return % - Market Return %) at each shared slot
        let alphaSeries: SeasonalSeries | null = null;
        let alphaSub: (number | null)[] = new Array(totalCols).fill(null);
        let alphaFinalVal: number | null = null;

        if (builtPos) {
            yoursSeriesList.push(builtPos.series);
            const mBySlot = new Map<number, SeasonalPoint>();
            for (const mp of mReturnPoints) mBySlot.set(mp.slot, mp);

            const alphaPoints: SeasonalPoint[] = [];
            for (const yp of builtPos.returnSeries.points) {
                const mp = mBySlot.get(yp.slot);
                if (!mp) continue;
                const rawDiff = yp.val - mp.val;
                const diff = !Number.isFinite(rawDiff)
                    ? 0
                    : Math.abs(rawDiff) < 1e-9
                        ? 0
                        : rawDiff;
                alphaPoints.push({
                    slot: yp.slot,
                    date: yp.date,
                    val: diff,
                });
            }

            if (alphaPoints.length > 0) {
                alphaSub = mReturnSub.map((mVal, c) => {
                    const yVal = builtPos!.returnSubValues[c];
                    if (
                        mVal !== null &&
                        yVal !== null &&
                        Number.isFinite(mVal) &&
                        Number.isFinite(yVal)
                    ) {
                        const diff = yVal - mVal;
                        return Math.abs(diff) < 1e-9 ? 0 : diff;
                    }
                    return null;
                });
                const rawFinalDiff = builtPos.returnPctFinal - marketFinalReturnPct;
                alphaFinalVal = !Number.isFinite(rawFinalDiff)
                    ? 0
                    : Math.abs(rawFinalDiff) < 1e-9
                        ? 0
                        : rawFinalDiff;

                alphaSeries = {
                    key: bucket.key,
                    label: bucket.label,
                    isCurrent: bucket.isCurrent,
                    points: alphaPoints,
                    pointMap: toPointMap(alphaPoints),
                    firstSlot: alphaPoints[0].slot,
                    finalSlot: alphaPoints[alphaPoints.length - 1].slot,
                    finalVal: alphaFinalVal,
                    subReturns: toSubRecord(alphaSub),
                };
                alphaSeriesList.push(alphaSeries);
            }
        }

        periods.push({
            key: bucket.key,
            label: bucket.label,
            color: seriesColor,
            isCurrent: bucket.isCurrent,
            hasMarket: true,
            hasPosition: builtPos !== null,
            marketSeries,
            yoursSeries: builtPos?.series ?? null,
            alphaSeries,
            marketFinalVal: marketDisplayFinalVal,
            yoursFinalVal: builtPos?.series.finalVal ?? null,
            alphaFinalVal,
            marketReturnPct: marketFinalReturnPct,
            yoursReturnPct: builtPos?.returnPctFinal ?? null,
            timingAlphaPct: alphaFinalVal,
            marketSubPeriodValues: marketDisplaySub,
            yoursSubPeriodValues: builtPos?.subValues ?? new Array(totalCols).fill(null),
            alphaSubPeriodValues: alphaSub,
            periodPL: builtPos?.plFinal ?? null,
            periodInflows: builtPos?.periodInflows ?? 0,
            periodOutflows: builtPos?.periodOutflows ?? 0,
            periodDividends: builtPos?.periodDividends ?? 0,
            peakCapital: builtPos?.peakCapital ?? 0,
        });
    }

    return {
        range,
        mode,
        metric,
        cycleLabel: axis.cycleLabel,
        maxSlot: axis.maxSlot,
        xTicks: axis.ticks,
        xDividers: axis.dividers,
        tableCols: axis.tableCols,
        periods,
        marketSeriesList,
        yoursSeriesList,
        alphaSeriesList,
        hasAnyPosition: yoursSeriesList.length > 0,
        latestDate: latestRaw.date,
        formatSlot: axis.formatSlot,
    };
}

/**
 * Selects mode-appropriate periods for charts/sliders:
 * - compare & yours only surface periods where the user held/traded the symbol
 * - market surfaces full historical symbol cycles up to 20 years
 */
export function getPeriodsForMode(
    periods: SymbolSeasonalPeriod[],
    mode: SymbolComparisonMode
): SymbolSeasonalPeriod[] {
    if (mode === 'market') return periods;
    return periods.filter((p) => p.hasPosition);
}

/**
 * Default slider bounds by mode and range:
 * - Compare: last 3 active periods (or full window on multi-year/ALL)
 * - Market / Yours: last 6 periods (or full window on multi-year/ALL)
 */
export function getSymbolDefaultSliderRange(
    periodsCount: number,
    range: SeasonalRange,
    mode: SymbolComparisonMode
): [number, number] {
    if (periodsCount <= 1) return [0, 0];
    const maxIdx = periodsCount - 1;
    if (range === 'ALL' || range === '2Y' || range === '3Y' || range === '5Y') {
        return [0, maxIdx];
    }
    const windowSize = mode === 'compare' ? 3 : 6;
    return [Math.max(0, periodsCount - windowSize), maxIdx];
}

/**
 * Computes Activity Impact Summary KPIs for the currently visible slider window.
 */
export function computeActivityImpactSummary(
    visiblePeriods: SymbolSeasonalPeriod[]
): SymbolActivityImpactSummary {
    const comparable = visiblePeriods.filter(
        (p) =>
            p.hasPosition &&
            p.marketReturnPct !== null &&
            Number.isFinite(p.marketReturnPct) &&
            p.yoursReturnPct !== null &&
            Number.isFinite(p.yoursReturnPct)
    );

    let totalDividends = 0;
    let netPeriodPL = 0;
    for (const p of visiblePeriods) {
        if (Number.isFinite(p.periodDividends)) totalDividends += p.periodDividends;
        if (p.periodPL !== null && Number.isFinite(p.periodPL)) netPeriodPL += p.periodPL;
    }

    if (comparable.length === 0) {
        return {
            avgMarketReturn: null,
            avgYoursReturn: null,
            avgTimingAlpha: null,
            comparablePeriodCount: 0,
            positiveAlphaCount: 0,
            beatRatePct: null,
            totalDividends,
            netPeriodPL,
        };
    }

    let sumMarket = 0;
    let sumYours = 0;
    let positiveAlphaCount = 0;

    for (const p of comparable) {
        const m = p.marketReturnPct!;
        const y = p.yoursReturnPct!;
        sumMarket += m;
        sumYours += y;
        if (y - m > 1e-6) positiveAlphaCount += 1;
    }

    const avgMarketReturn = sumMarket / comparable.length;
    const avgYoursReturn = sumYours / comparable.length;
    const rawTimingAlpha = avgYoursReturn - avgMarketReturn;
    const avgTimingAlpha = Math.abs(rawTimingAlpha) < 1e-9 ? 0 : rawTimingAlpha;

    return {
        avgMarketReturn,
        avgYoursReturn,
        avgTimingAlpha,
        comparablePeriodCount: comparable.length,
        positiveAlphaCount,
        beatRatePct: (positiveAlphaCount / comparable.length) * 100,
        totalDividends,
        netPeriodPL,
    };
}

/**
 * Builds chart rows compatible with Recharts LineChart for any mode:
 * - Compare + return_pct: pairs Solid Yours curves and Dashed Market curves onto shared slots,
 *   plus optional independent Average (Yours) and Average (Market) baselines.
 * - Compare + timing_alpha / Market / Yours: uses single-series rows cleanly.
 */
export function buildPairedChartRows(
    visiblePeriods: SymbolSeasonalPeriod[],
    options: {
        dataset: SymbolSeasonalDataset;
        includeAverage: boolean;
        onlySelectedKeys?: ReadonlySet<string> | null;
    }
): {
    rows: SeasonalChartRow[];
    chartSeries: SeasonalSeries[];
    averageYours: SeasonalAverageSeries | null;
    averageMarket: SeasonalAverageSeries | null;
    singleAverage: SeasonalAverageSeries | null;
} {
    const { dataset, includeAverage, onlySelectedKeys } = options;
    const filteredPeriods = onlySelectedKeys
        ? visiblePeriods.filter((p) => onlySelectedKeys.has(p.key))
        : visiblePeriods;

    const buildBaseDataset = (seriesList: SeasonalSeries[]): SeasonalDataset => ({
        range: dataset.range,
        metric: 'twr',
        cycleLabel: dataset.cycleLabel,
        maxSlot: dataset.maxSlot,
        ticks: dataset.xTicks,
        dividers: dataset.xDividers,
        tableCols: dataset.tableCols,
        series: seriesList,
        formatSlot: dataset.formatSlot,
    });

    if (dataset.mode === 'compare' && dataset.metric === 'return_pct') {
        const yoursSeries = filteredPeriods
            .map((p) => p.yoursSeries)
            .filter((s): s is SeasonalSeries => s !== null);
        const marketSeries = filteredPeriods
            .map((p) => p.marketSeries)
            .filter((s): s is SeasonalSeries => s !== null);
        const pairedSeries = [...yoursSeries, ...marketSeries];

        const avgYours = includeAverage ? computeAverageSeries(yoursSeries) : null;
        const avgMarket = includeAverage ? computeAverageSeries(marketSeries) : null;

        const baseRows = buildChartRows(pairedSeries, null, buildBaseDataset(pairedSeries));
        if (avgYours || avgMarket) {
            const yoursPointMap = avgYours?.pointMap ?? null;
            const marketPointMap = avgMarket?.pointMap ?? null;
            let yCurIdx = 0;
            let yLastVal: number | null = null;
            let mCurIdx = 0;
            let mLastVal: number | null = null;

            for (const row of baseRows) {
                if (avgYours && yoursPointMap) {
                    while (
                        yCurIdx < avgYours.points.length &&
                        avgYours.points[yCurIdx].slot <= row.slot
                    ) {
                        yLastVal = avgYours.points[yCurIdx].val;
                        yCurIdx += 1;
                    }
                    if (row.slot < avgYours.firstSlot || row.slot > avgYours.finalSlot) {
                        row[AVERAGE_YOURS_SERIES_KEY] = null;
                    } else {
                        const exact = yoursPointMap.get(row.slot);
                        const val = exact !== undefined ? exact : yLastVal;
                        row[AVERAGE_YOURS_SERIES_KEY] =
                            val !== null && Number.isFinite(val) ? val : null;
                    }
                }

                if (avgMarket && marketPointMap) {
                    while (
                        mCurIdx < avgMarket.points.length &&
                        avgMarket.points[mCurIdx].slot <= row.slot
                    ) {
                        mLastVal = avgMarket.points[mCurIdx].val;
                        mCurIdx += 1;
                    }
                    if (row.slot < avgMarket.firstSlot || row.slot > avgMarket.finalSlot) {
                        row[AVERAGE_MARKET_SERIES_KEY] = null;
                    } else {
                        const exact = marketPointMap.get(row.slot);
                        const val = exact !== undefined ? exact : mLastVal;
                        row[AVERAGE_MARKET_SERIES_KEY] =
                            val !== null && Number.isFinite(val) ? val : null;
                    }
                }
            }
        }

        return {
            rows: baseRows,
            chartSeries: pairedSeries,
            averageYours: avgYours,
            averageMarket: avgMarket,
            singleAverage: null,
        };
    }

    let singleSeries: SeasonalSeries[] = [];
    if (dataset.mode === 'compare' && dataset.metric === 'timing_alpha') {
        singleSeries = filteredPeriods
            .map((p) => p.alphaSeries)
            .filter((s): s is SeasonalSeries => s !== null);
    } else if (dataset.mode === 'market') {
        singleSeries = filteredPeriods
            .map((p) => p.marketSeries)
            .filter((s): s is SeasonalSeries => s !== null);
    } else {
        singleSeries = filteredPeriods
            .map((p) => p.yoursSeries)
            .filter((s): s is SeasonalSeries => s !== null);
    }

    const singleAverage = includeAverage ? computeAverageSeries(singleSeries) : null;
    const rows = buildChartRows(singleSeries, singleAverage, buildBaseDataset(singleSeries));

    // Ensure AVERAGE_SERIES_KEY is re-exported cleanly for consumers
    void AVERAGE_SERIES_KEY;

    return {
        rows,
        chartSeries: singleSeries,
        averageYours: null,
        averageMarket: null,
        singleAverage,
    };
}
