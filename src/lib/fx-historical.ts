import { isDemoMode } from './demo-mode.ts';

export interface FxSeriesEntry {
    sortedDates: string[];
    rates: Record<string, number>;
    spotRate: number;
}

export interface FxLookupTable {
    /** Map from uppercase currency code (e.g. 'CAD', 'INR') to USD -> CUR series */
    usdToCurrency: Map<string, FxSeriesEntry>;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Normalizes a Date or ISO-like string to UTC YYYY-MM-DD.
 */
export function toIsoDayKey(input: Date | string): string {
    if (typeof input === 'string') {
        const trimmed = input.trim();
        if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
            return trimmed.slice(0, 10);
        }
        const parsed = new Date(trimmed);
        return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 10);
    }
    if (input instanceof Date && !Number.isNaN(input.getTime())) {
        return input.toISOString().slice(0, 10);
    }
    return '';
}

/**
 * Binary-searches a pre-sorted ISO date series for the exact trade-date rate
 * or the nearest prior trading day (<= isoDate). Falls back to earliest known
 * historical point, then fallbackSpot.
 */
export function resolveHistoricalFxRateFromSeries(
    series: FxSeriesEntry | undefined,
    isoDate: string,
    fallbackSpot: number = 1
): number {
    if (!series) {
        return fallbackSpot > 0 && Number.isFinite(fallbackSpot) ? fallbackSpot : 1;
    }
    const { sortedDates, rates, spotRate } = series;
    const effectiveFallback =
        spotRate > 0 && Number.isFinite(spotRate)
            ? spotRate
            : fallbackSpot > 0 && Number.isFinite(fallbackSpot)
              ? fallbackSpot
              : 1;

    if (sortedDates.length === 0) {
        return effectiveFallback;
    }

    if (isoDate && rates[isoDate] > 0 && Number.isFinite(rates[isoDate])) {
        return rates[isoDate];
    }

    if (!isoDate) {
        return effectiveFallback;
    }

    // Binary search for largest sortedDates[idx] <= isoDate
    let lo = 0;
    let hi = sortedDates.length - 1;
    let matchIdx = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (sortedDates[mid] <= isoDate) {
            matchIdx = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }

    if (matchIdx >= 0) {
        const rate = rates[sortedDates[matchIdx]];
        if (rate > 0 && Number.isFinite(rate)) return rate;
    }

    // Trade predates cached FX history: fall back to earliest valid point
    const firstRate = rates[sortedDates[0]];
    if (firstRate > 0 && Number.isFinite(firstRate)) {
        return firstRate;
    }

    return effectiveFallback;
}

/**
 * Builds an in-memory USD-pivoted historical FX lookup table from MarketDataCache rows.
 * Accepts both shorthand `CUR=X` (USD -> CUR) and explicit `CURUSD=X` (CUR -> USD, inverted).
 */
export function buildHistoricalUsdFxLookupFromRows(
    currencies: string[],
    cacheRows: Array<{ symbol: string; price?: number | null; history?: unknown }>,
    spotUsdToCurrency?: Record<string, number>
): FxLookupTable {
    const usdToCurrency = new Map<string, FxSeriesEntry>();
    const rowBySymbol = new Map<string, { price: number; history: Record<string, number> }>();

    for (const row of cacheRows) {
        const sym = String(row.symbol || '').trim().toUpperCase();
        if (!sym) continue;
        const price = typeof row.price === 'number' && Number.isFinite(row.price) && row.price > 0 ? row.price : 0;
        const history: Record<string, number> = {};
        if (row.history && typeof row.history === 'object' && !Array.isArray(row.history)) {
            for (const [k, v] of Object.entries(row.history as Record<string, unknown>)) {
                const dayKey = k.slice(0, 10);
                const num = Number(v);
                if (ISO_DATE_RE.test(dayKey) && Number.isFinite(num) && num > 0) {
                    history[dayKey] = num;
                }
            }
        }
        rowBySymbol.set(sym, { price, history });
    }

    const uniqueCurrencies = new Set(
        currencies.map((c) => String(c || '').trim().toUpperCase()).filter((c) => c && c !== 'USD')
    );

    for (const cur of uniqueCurrencies) {
        const directShort = rowBySymbol.get(`${cur}=X`);
        const directPair = rowBySymbol.get(`USD${cur}=X`);
        const inversePair = rowBySymbol.get(`${cur}USD=X`);

        const mergedRates: Record<string, number> = {};

        // Lowest priority: inverted CURUSD=X
        if (inversePair) {
            for (const [d, v] of Object.entries(inversePair.history)) {
                if (v > 0) mergedRates[d] = 1 / v;
            }
        }
        // Next: explicit USDCUR=X
        if (directPair) {
            for (const [d, v] of Object.entries(directPair.history)) {
                if (v > 0) mergedRates[d] = v;
            }
        }
        // Highest priority: Yahoo shorthand CUR=X (refreshed by Ascend crons)
        if (directShort) {
            for (const [d, v] of Object.entries(directShort.history)) {
                if (v > 0) mergedRates[d] = v;
            }
        }

        const spotOverride = spotUsdToCurrency?.[cur];
        const spotRate =
            (directShort?.price && directShort.price > 0 ? directShort.price : 0) ||
            (directPair?.price && directPair.price > 0 ? directPair.price : 0) ||
            (inversePair?.price && inversePair.price > 0 ? 1 / inversePair.price : 0) ||
            (spotOverride && spotOverride > 0 && Number.isFinite(spotOverride) ? spotOverride : 0) ||
            1;

        const sortedDates = Object.keys(mergedRates).sort();
        usdToCurrency.set(cur, {
            sortedDates,
            rates: mergedRates,
            spotRate,
        });
    }

    return { usdToCurrency };
}

/**
 * Loads all required FX histories from MarketDataCache in a single batched query (zero N+1).
 */
export async function loadHistoricalUsdFxLookup(
    prismaClient: {
        marketDataCache?: {
            findMany?: (args: {
                where: { symbol: { in: string[] } };
                select: { symbol: true; price: true; history: true };
            }) => Promise<Array<{ symbol: string; price?: number | null; history?: unknown }>>;
        };
    },
    currencies: string[],
    spotUsdToCurrency?: Record<string, number>
): Promise<FxLookupTable> {
    const uniqueCurrencies = Array.from(
        new Set(currencies.map((c) => String(c || '').trim().toUpperCase()).filter((c) => c && c !== 'USD'))
    );

    if (uniqueCurrencies.length === 0 || typeof prismaClient.marketDataCache?.findMany !== 'function') {
        return { usdToCurrency: new Map() };
    }

    const symbolsToFetch: string[] = [];
    for (const cur of uniqueCurrencies) {
        symbolsToFetch.push(`${cur}=X`, `USD${cur}=X`, `${cur}USD=X`);
    }

    const rows = await prismaClient.marketDataCache.findMany({
        where: { symbol: { in: symbolsToFetch } },
        select: { symbol: true, price: true, history: true },
    });

    return buildHistoricalUsdFxLookupFromRows(uniqueCurrencies, rows, spotUsdToCurrency);
}

/**
 * Resolves the multiplier converting 1 unit of `fromCurrency` to `toCurrency` on a trade date.
 * Always returns exact 1.0 when currencies match to prevent round-trip FX drift.
 */
export function resolveHistoricalPairRate(
    fromCurrency: string,
    toCurrency: string,
    isoDate: string,
    fxLookup: FxLookupTable,
    options?: {
        persistedFromToUsd?: number | null;
        spotFromToUsd?: number;
        spotUsdToTarget?: number;
    }
): number {
    const from = String(fromCurrency || 'USD').trim().toUpperCase() || 'USD';
    const to = String(toCurrency || 'USD').trim().toUpperCase() || 'USD';
    if (from === to) return 1.0;

    let fromToUsd: number;
    if (from === 'USD') {
        fromToUsd = 1.0;
    } else if (
        typeof options?.persistedFromToUsd === 'number' &&
        Number.isFinite(options.persistedFromToUsd) &&
        options.persistedFromToUsd > 0
    ) {
        fromToUsd = options.persistedFromToUsd;
    } else {
        const usdToFrom = resolveHistoricalFxRateFromSeries(
            fxLookup.usdToCurrency.get(from),
            isoDate,
            options?.spotFromToUsd && options.spotFromToUsd > 0 ? 1 / options.spotFromToUsd : 1
        );
        fromToUsd = usdToFrom > 0 ? 1 / usdToFrom : 1;
    }

    if (to === 'USD') {
        return fromToUsd;
    }

    const usdToTarget = resolveHistoricalFxRateFromSeries(
        fxLookup.usdToCurrency.get(to),
        isoDate,
        options?.spotUsdToTarget && options.spotUsdToTarget > 0 ? options.spotUsdToTarget : 1
    );

    const combined = fromToUsd * usdToTarget;
    return Number.isFinite(combined) && combined > 0 ? combined : 1.0;
}

const MAX_BACKFILL_LOOKBACK_DAYS = 7;
const DEFAULT_BACKFILL_COOLDOWN_MS = 10 * 60_000;
const MS_PER_DAY = 86_400_000;

function hasRecentHistoricalRate(
    series: FxSeriesEntry | undefined,
    isoDate: string,
    maxLookbackDays: number = MAX_BACKFILL_LOOKBACK_DAYS
): number | null {
    if (!series || !isoDate || series.sortedDates.length === 0) return null;
    const direct = series.rates[isoDate];
    if (direct && Number.isFinite(direct) && direct > 0) return direct;

    let lo = 0;
    let hi = series.sortedDates.length - 1;
    let matchIdx = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (series.sortedDates[mid] <= isoDate) {
            matchIdx = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    if (matchIdx < 0) return null;
    const matchDate = series.sortedDates[matchIdx];
    const diffDays = (Date.parse(`${isoDate}T00:00:00Z`) - Date.parse(`${matchDate}T00:00:00Z`)) / MS_PER_DAY;
    if (!Number.isFinite(diffDays) || diffDays < 0 || diffDays > maxLookbackDays) return null;
    const rate = series.rates[matchDate];
    return rate && Number.isFinite(rate) && rate > 0 ? rate : null;
}

/**
 * Non-blocking best-effort backfill for legacy Activity rows lacking `fxRateToUsd`.
 * Strictly a no-op in DEMO_MODE so zero external writes or egress happen.
 * Never overwrites AUTO/MANUAL/BROKER-supplied FX rates and never persists spot/ancient fallbacks.
 */
export async function backfillMissingActivityFxRates(
    prismaClient: {
        activity?: {
            updateMany?: (args: {
                where: { id: string; fxRateSource: null; fxRateToUsd?: null };
                data: { fxRateToUsd: number; fxRateSource: 'AUTO' };
            }) => Promise<{ count?: number } | unknown>;
        };
    },
    activities: Array<{
        id?: string;
        currency?: string | null;
        date: Date | string;
        fxRateToUsd?: number | null;
        fxRateSource?: string | null;
    }>,
    fxLookup: FxLookupTable,
    maxPerRun: number = 50,
    options?: { force?: boolean; cooldownMs?: number }
): Promise<number> {
    if (isDemoMode() || typeof prismaClient.activity?.updateMany !== 'function') {
        return 0;
    }

    const g = globalThis as typeof globalThis & {
        _fxBackfillInFlight?: boolean;
        _fxBackfillLastRunAt?: number;
    };
    const cooldownMs = options?.cooldownMs ?? DEFAULT_BACKFILL_COOLDOWN_MS;
    if (!options?.force) {
        if (g._fxBackfillInFlight) return 0;
        if (g._fxBackfillLastRunAt && Date.now() - g._fxBackfillLastRunAt < cooldownMs) {
            return 0;
        }
    }

    g._fxBackfillInFlight = true;
    g._fxBackfillLastRunAt = Date.now();
    let updated = 0;
    try {
        for (const act of activities) {
            if (updated >= maxPerRun) break;
            if (!act.id) continue;
            if (typeof act.fxRateToUsd === 'number' && act.fxRateToUsd > 0) continue;
            if (act.fxRateSource !== null && act.fxRateSource !== undefined) continue;

            const cur = String(act.currency || 'USD').trim().toUpperCase();
            const isoDay = toIsoDayKey(act.date);
            if (!isoDay) continue;

            let rate: number | null = null;
            if (cur === 'USD') {
                rate = 1.0;
            } else {
                const usdToCur = hasRecentHistoricalRate(fxLookup.usdToCurrency.get(cur), isoDay);
                if (usdToCur && usdToCur > 0) {
                    rate = 1 / usdToCur;
                }
            }
            if (rate === null || !Number.isFinite(rate) || rate <= 0) continue;

            try {
                const res = await prismaClient.activity.updateMany({
                    where: { id: act.id, fxRateSource: null, fxRateToUsd: null },
                    data: { fxRateToUsd: rate, fxRateSource: 'AUTO' },
                });
                const count = (res as { count?: number } | null | undefined)?.count;
                if (typeof count === 'number' ? count > 0 : true) {
                    updated += 1;
                }
            } catch {
                // Best-effort backfill; never fail interactive reads
            }
        }
    } finally {
        g._fxBackfillInFlight = false;
    }

    return updated;
}
