/* eslint-disable @typescript-eslint/no-explicit-any */
import YahooFinance from 'yahoo-finance2';
import { prisma } from './prisma.ts';
import { analyzeDividendHistory, type DividendEventPoint } from './dividend-estimator.ts';
import { getEffectivePriceTtlMs, getMarketConfig } from './market-hours.ts';
import { invalidateMarketCaches } from './cache-invalidation.ts';
import {
    enqueueBackgroundPriceSync,
    registerBackgroundPriceRunner,
    setThrottlerSnapshot,
    type ThrottlerStatusSnapshot,
} from './sync-state.ts';
import { resolveIssuerAllocations } from './issuers/index.ts';
import { extractYahooTopHoldings, sanitizeStoredHoldings } from './issuers/holdings.ts';
import type { UnderlyingHoldingEntry } from './issuers/types.ts';
import { inferSingleCountryFromFundName } from './look-through.ts';
import { isDemoMode } from './demo-mode.ts';
import {
    buildUnadjustedDemoHistory,
    generateDemoIntradaySeries,
    lookupDemoPriceAtDate,
    searchDemoCatalog,
} from '../../prisma/demo-seed-data.ts';
import {
    extractAmfiSchemeCode,
    fetchAmfiHistory,
    formatAmfiSymbol,
    getAmfiCatalog,
    getAmfiQuote,
    isAmfiSymbol,
    searchAmfiSchemes,
} from './amfi.ts';
import {
    buildUlipYahooSearchAliases,
    extractUlipSfinCode,
    findUlipByYahooSymbol,
    formatUlipSymbol,
    hasUlipQueryHint,
    inferDefaultIndianFundCountry,
    isKnownUlipYahooSymbol,
    isUlipSymbol,
    isUnambiguousUlipQuery,
    resolveUlipFundInfo,
    searchUlipFunds,
    type UlipFundRecord,
} from './ulip.ts';

const AMFI_SCHEME_OR_ISIN_QUERY_REGEX = /^(?:INF[A-Z0-9]{9}|\d{4,7}|\d{4,7}\.AMFI)$/i;
const INDIAN_MF_QUERY_HINT_REGEX = /\b(uti|aditya|birla|absl|hdfc|sbi|icici|nippon|kotak|axis|mirae|parag|parikh|ppfas|mosl|dsp|motilal|oswal|quant|tata|canara|edelweiss|franklin|direct|idcw|mutual|fund|flexi|nifty|elss|midcap|smallcap|largecap)\b/i;
const AMFI_SUPPORTED_ISSUER_HINT_REGEX = /\b(uti|aditya\s+birla|birla\s+sun\s+life|absl|hdfc|icici(?:\s+pru(?:dential)?)?|sbi|nippon(?:\s+india)?|ppfas|parag\s+parikh)\b/i;

function canonicalizeMarketSymbol(symbol: string): string {
    const amfiCode = extractAmfiSchemeCode(symbol);
    if (amfiCode) {
        return formatAmfiSymbol(amfiCode);
    }
    const ulipSfin = extractUlipSfinCode(symbol);
    if (ulipSfin) {
        return formatUlipSymbol(ulipSfin);
    }
    return typeof symbol === 'string' ? symbol.trim() : '';
}

function isNonEmptyPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value as Record<string, unknown>).length > 0;
}

function mergeAmfiNavIntoCachedHistory(
    cachedHistory: unknown,
    navDate: string,
    price: number
): Record<string, number> | undefined {
    if (!isNonEmptyPlainObject(cachedHistory)) {
        return undefined;
    }
    return {
        ...(cachedHistory as Record<string, number>),
        [navDate]: price,
    };
}

function inferDefaultAmfiCountry(fundName?: string | null): string | undefined {
    return inferDefaultIndianFundCountry(fundName);
}

interface ResolvedMarketTarget {
    storageSymbol: string;
    fetchSymbol: string | null;
    isUlip: boolean;
    ulipRecord: UlipFundRecord | null;
}

async function resolveMarketTarget(symbol: string): Promise<ResolvedMarketTarget> {
    if (!isUlipSymbol(symbol)) {
        return {
            storageSymbol: symbol,
            fetchSymbol: symbol,
            isUlip: false,
            ulipRecord: null,
        };
    }

    const ulipRecord = await resolveUlipFundInfo(symbol, {
        yahooSearchFn: async (query) => {
            const res = (await apiThrottler.add(() =>
                yahooFinance.search(
                    query,
                    {
                        quotesCount: 8,
                        newsCount: 0,
                        enableNavLinks: false,
                        enableEnhancedTrivialQuery: false,
                    },
                    { validateResult: false }
                )
            )) as { quotes?: Array<{ symbol?: unknown; shortname?: unknown; longname?: unknown; quoteType?: unknown }> };

            return (res?.quotes ?? [])
                .filter((q) => typeof q?.symbol === 'string')
                .map((q) => {
                    const sym = String(q.symbol).trim();
                    const shortName = typeof q.shortname === 'string' ? q.shortname.trim() : '';
                    const longName = typeof q.longname === 'string' ? q.longname.trim() : '';
                    const name =
                        (shortName && shortName.toUpperCase() !== sym.toUpperCase() ? shortName : '') ||
                        (longName && longName.toUpperCase() !== sym.toUpperCase() ? longName : '') ||
                        sym;
                    return {
                        symbol: sym,
                        name,
                        quoteType: typeof q.quoteType === 'string' ? q.quoteType : undefined,
                    };
                });
        },
    });

    return {
        storageSymbol: symbol,
        fetchSymbol: ulipRecord?.yahooSymbol ?? null,
        isUlip: true,
        ulipRecord,
    };
}

function buildFallbackUlipPriceData(record: UlipFundRecord, now: Date) {
    const price = record.nav ?? 0;
    const prevPrice = record.prevNav && record.prevNav > 0 ? record.prevNav : undefined;
    const change = prevPrice !== undefined ? price - prevPrice : 0;
    const changePercent = prevPrice ? (change / prevPrice) * 100 : 0;
    const marketTime = record.navDate ? new Date(`${record.navDate}T16:00:00.000Z`) : now;
    const resolvedCountry = inferDefaultIndianFundCountry(record.name);
    const countryAllocations = resolvedCountry === 'India' ? [{ India: 1 }] : [];
    return {
        price,
        change,
        changePercent,
        currency: 'INR',
        country: resolvedCountry,
        countryAllocations,
        marketTime,
    };
}

export const yahooFinance = new YahooFinance({
    suppressNotices: ['yahooSurvey', 'ripHistorical'],
});

// Throttler to prevent 429 Errors
export class Throttler {
    private queue: Array<{ fn: () => Promise<any>, resolve: (v: any) => void, reject: (e: any) => void }> = [];
    private activeCount = 0;
    private isRateLimited = false;
    private resetTime: Date | null = null;
    private maxConcurrent: number;
    private delayMs: number;
    private publishGlobal: boolean;

    constructor(maxConcurrent: number, delayMs: number, publishGlobal = false) {
        this.maxConcurrent = maxConcurrent;
        this.delayMs = delayMs;
        this.publishGlobal = publishGlobal;
    }

    getStatus(): ThrottlerStatusSnapshot {
        return {
            isRateLimited: this.isRateLimited,
            resetTime: this.resetTime ? this.resetTime.toISOString() : null,
            queueLength: this.queue.length,
            activeCount: this.activeCount,
        };
    }

    private publishStatus() {
        if (this.publishGlobal) {
            setThrottlerSnapshot(this.getStatus());
        }
    }

    reset() {
        this.queue = [];
        this.activeCount = 0;
        this.isRateLimited = false;
        this.resetTime = null;
        this.publishStatus();
    }

    add<T>(fn: () => Promise<T>): Promise<T> {
        if (this.isRateLimited) {
            const remaining = this.resetTime ? Math.ceil((this.resetTime.getTime() - Date.now()) / 1000) : 60;
            this.publishStatus();
            return Promise.reject(new Error(`Rate limit exceeded. Cooling down for ${remaining}s.`));
        }

        return new Promise((resolve, reject) => {
            this.queue.push({ fn, resolve, reject });
            this.publishStatus();
            this.process();
        });
    }

    private process() {
        if (this.isRateLimited || this.activeCount >= this.maxConcurrent) return;

        const item = this.queue.shift();
        if (!item) {
            this.publishStatus();
            return;
        }

        this.activeCount++;
        this.publishStatus();

        Promise.resolve()
            .then(() => item.fn())
            .then(item.resolve)
            .catch((error: any) => {
                // Check for 429
                // Log the keys to help debugging if this fails again
                console.error('[THROTTLER ERROR]', JSON.stringify({ message: error.message, code: error.code, name: error.name }));

                if (
                    error.message?.includes('429') ||
                    error.message?.includes('Too Many Requests') ||
                    error.response?.status === 429 ||
                    error.status === 429 ||
                    error.code === 429 || // Yahoo Finance library often puts it here
                    (error.name === 'HTTPError' && error.message === 'Too Many Requests')
                ) {
                    this.triggerCircuitBreaker();
                }
                item.reject(error);
            })
            .finally(() => {
                const timer = setTimeout(() => {
                    this.activeCount = Math.max(0, this.activeCount - 1);
                    this.publishStatus();
                    this.process();
                }, this.delayMs);
                if (this.queue.length === 0 && typeof timer.unref === 'function') {
                    timer.unref();
                }
            });
    }

    private triggerCircuitBreaker() {
        if (this.isRateLimited) return;

        console.error(' [THROTTLER] 429 DETECTED! Triggering Circuit Breaker for 60 seconds.');
        this.isRateLimited = true;
        this.resetTime = new Date(Date.now() + 60000); // 1 minute

        // Better to reject all pending to give immediate feedback to UI
        while (this.queue.length > 0) {
            const item = this.queue.shift();
            item?.reject(new Error('Circuit Breaker: Rate limit exceeded. Request cancelled.'));
        }
        this.publishStatus();

        const timer = setTimeout(() => {
            console.log(' [THROTTLER] Circuit Breaker Reset. Resuming requests.');
            this.isRateLimited = false;
            this.resetTime = null;
            this.publishStatus();
            this.process();
        }, 60000);
        if (timer.unref) timer.unref();
    }
}

// Global instance: 5 concurrent requests, 300ms delay between completions
export const apiThrottler = new Throttler(5, 300, true);

export interface DividendEstimateDetails {
    nextDate?: Date;
    nextAmount?: number;
    trailingAnnualRate?: number;
}

export interface GetPriceOptions {
    forceRefresh?: boolean;
    mode?: 'swr' | 'blocking';
    includeMetadata?: boolean;
    includeHoldings?: boolean;
    onDiagnostic?: (message: string) => void;
}

function getInFlightMap<T>(key: string): Map<string, Promise<T>> {
    const g = globalThis as Record<string, unknown>;
    if (!(g[key] instanceof Map)) {
        g[key] = new Map<string, Promise<T>>();
    }
    return g[key] as Map<string, Promise<T>>;
}

async function readCachedMarketRowSafely(symbol: string) {
    try {
        return await prisma.marketDataCache.findUnique({ where: { symbol } });
    } catch (cacheErr) {
        console.error(`Error reading fallback cache for ${symbol}:`, cacheErr);
        return null;
    }
}

function firstPositive(...values: unknown[]): number | undefined {
    for (const val of values) {
        if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
            return val;
        }
    }
    return undefined;
}

function shouldEstimateDividends(symbol: string, quoteType?: string): boolean {
    if (!symbol || symbol.endsWith('=X') || symbol.startsWith('^')) return false;
    if (isAmfiSymbol(symbol) || isUlipSymbol(symbol) || isKnownUlipYahooSymbol(symbol)) return false;
    if (quoteType && ['CURRENCY', 'CRYPTOCURRENCY', 'INDEX'].includes(quoteType.toUpperCase())) {
        return false;
    }
    return true;
}

function isFundLikeAsset(quoteType?: string, profileCountry?: string, name?: string): boolean {
    const upperQuoteType = typeof quoteType === 'string' ? quoteType.toUpperCase() : '';
    if (upperQuoteType === 'ETF' || upperQuoteType === 'MUTUALFUND') {
        return true;
    }
    if (upperQuoteType && upperQuoteType !== 'ETF' && upperQuoteType !== 'MUTUALFUND') {
        return false;
    }
    return !profileCountry && Boolean(name && /\b(etf|ishares)\b/i.test(name));
}

function parseOptionalMarketDate(raw: unknown): Date | undefined {
    if (raw === null || raw === undefined || raw === '') return undefined;
    if (raw instanceof Date) {
        return Number.isNaN(raw.getTime()) ? undefined : raw;
    }
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
        // # Reason: With validateResult: false, Yahoo Finance returns epoch seconds (~1e9-1e10);
        // values >= 1e12 are already milliseconds.
        const ms = raw < 1e12 ? raw * 1000 : raw;
        const parsed = new Date(ms);
        return Number.isNaN(parsed.getTime()) ? undefined : parsed;
    }
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed) return undefined;
        if (/^\d+(\.\d+)?$/.test(trimmed)) {
            const numeric = Number(trimmed);
            if (Number.isFinite(numeric) && numeric > 0) {
                const ms = numeric < 1e12 ? numeric * 1000 : numeric;
                const parsed = new Date(ms);
                return Number.isNaN(parsed.getTime()) ? undefined : parsed;
            }
        }
        const parsed = new Date(trimmed);
        return Number.isNaN(parsed.getTime()) ? undefined : parsed;
    }
    return undefined;
}

function parseMarketTime(raw: unknown, fallback: Date): Date {
    return parseOptionalMarketDate(raw) ?? fallback;
}

function isDirectIssuerHoldingsList(holdings: UnderlyingHoldingEntry[]): boolean {
    return holdings.length > 10 || holdings.some((h) => Boolean(h.source && h.source !== 'yahoo'));
}

function mapCachedRowToMarketData(cached: any, includeHoldings = true): MarketData {
    const cachedTopHoldings =
        includeHoldings && Array.isArray(cached.topHoldings)
            ? sanitizeStoredHoldings(cached.topHoldings)
            : undefined;

    return {
        symbol: cached.symbol,
        price: cached.price,
        currency: cached.currency,
        regularMarketTime: cached.marketTime || cached.lastUpdated,
        regularMarketChange: cached.change,
        regularMarketChangePercent: cached.changePercent,
        sector: cached.sector || undefined,
        country: cached.country || undefined,
        sectorAllocations: cached.sectorAllocations as any[],
        countryAllocations: cached.countryAllocations as any[],
        topHoldings: cachedTopHoldings,
        dividendRate: cached.dividendRate || undefined,
        dividendYield: cached.dividendYield || undefined,
        exDividendDate: cached.exDividendDate || undefined,
        estNextDividendAmount: cached.estNextDividendAmount || undefined,
        expenseRatio:
            typeof cached.expenseRatio === 'number' && Number.isFinite(cached.expenseRatio)
                ? cached.expenseRatio
                : null,
        fundDomicile: typeof cached.fundDomicile === 'string' ? cached.fundDomicile : null,
    };
}

// Helper to analyze trailing 12M dividend history and estimate next payout
export async function estimateDividendDetails(
    symbol: string,
    options: { rollForwardTo?: Date } = {}
): Promise<DividendEstimateDetails | undefined> {
    if (isDemoMode()) {
        return undefined;
    }
    try {
        const endDate = options.rollForwardTo ? new Date(Math.max(Date.now(), options.rollForwardTo.getTime())) : new Date();
        const startDate = new Date(endDate);
        startDate.setFullYear(endDate.getFullYear() - 1); // Last 12 months

        let rawEvents: DividendEventPoint[] = [];

        try {
            const chartResult = await apiThrottler.add(() => yahooFinance.chart(symbol, {
                period1: startDate,
                period2: endDate,
                interval: '1d',
                events: 'div'
            })) as any;

            const chartDividends = chartResult?.events?.dividends;
            if (Array.isArray(chartDividends) && chartDividends.length > 0) {
                rawEvents = chartDividends.map((d: any) => ({
                    date: d?.date,
                    perShareAmount: Number(d?.amount)
                }));
            }
        } catch {
            // Fallback to historical() below if chart dividend feed fails
        }

        if (rawEvents.length === 0) {
            const events = await apiThrottler.add(() => yahooFinance.historical(symbol, {
                period1: startDate,
                period2: endDate,
                events: 'dividends'
            }));

            if (Array.isArray(events) && events.length > 0) {
                rawEvents = events.map((e: any) => ({
                    date: e?.date,
                    perShareAmount: Number(e?.dividends)
                }));
            }
        }

        if (rawEvents.length === 0) return undefined;

        const analyzed = analyzeDividendHistory(
            rawEvents,
            options.rollForwardTo
                ? { now: options.rollForwardTo, rollForward: true }
                : {}
        );
        if (!analyzed) return undefined;

        return {
            nextDate: analyzed.nextDate,
            nextAmount: analyzed.nextAmount,
            trailingAnnualRate: analyzed.trailingAnnualRate
        };
    } catch {
        return undefined;
    }
}

// Helper to estimate next dividend
export async function estimateNextDividend(symbol: string): Promise<{ date: Date, amount: number } | undefined> {
    const details = await estimateDividendDetails(symbol);
    if (!details?.nextDate || details.nextAmount === undefined) return undefined;
    return {
        date: details.nextDate,
        amount: details.nextAmount
    };
}

export interface StockSearchResult {
    symbol: string;
    name: string;
    exchange: string;
    type: string;
}

export interface MarketData {
    symbol: string;
    price: number;
    currency: string;
    regularMarketTime: Date;
    regularMarketChange: number;
    regularMarketChangePercent: number;
    sector?: string;
    country?: string;
    fiftyTwoWeekHigh?: number;
    fiftyTwoWeekLow?: number;
    sectorAllocations?: any[];
    countryAllocations?: any[];
    topHoldings?: UnderlyingHoldingEntry[];
    dividendRate?: number;
    dividendYield?: number;
    exDividendDate?: Date;
    estNextDividendAmount?: number;
    expenseRatio?: number | null;
    fundDomicile?: string | null;
    name?: string;
}

export class MarketDataService {
    /**
     * Search for symbols (stocks, ETFs, AMFI Indian mutual funds, and Indian ULIP SFIN funds)
     */
    static async searchSymbols(query: string): Promise<StockSearchResult[]> {
        if (isDemoMode()) {
            return searchDemoCatalog(query);
        }
        const trimmed = typeof query === 'string' ? query.trim() : '';
        if (!trimmed) return [];

        const isUnambiguousAmfiQuery = AMFI_SCHEME_OR_ISIN_QUERY_REGEX.test(trimmed);
        const isUnambiguousUlip = isUnambiguousUlipQuery(trimmed);
        const ulipSyncResults = searchUlipFunds(trimmed, 10);

        const yahooQueries =
            isUnambiguousAmfiQuery || isUnambiguousUlip
                ? []
                : [trimmed, ...buildUlipYahooSearchAliases(trimmed)];

        const [yahooSettledList, amfiSettled, resolvedUnknownUlipSettled] = await Promise.allSettled([
            Promise.allSettled(
                yahooQueries.map(
                    (q) =>
                        apiThrottler.add(() =>
                            yahooFinance.search(
                                q,
                                {
                                    quotesCount: 10,
                                    newsCount: 0,
                                    enableNavLinks: false,
                                    enableEnhancedTrivialQuery: false,
                                },
                                { validateResult: false }
                            )
                        ) as Promise<any>
                )
            ),
            searchAmfiSchemes(trimmed, 10),
            isUnambiguousUlip && ulipSyncResults.length === 0
                ? resolveUlipFundInfo(trimmed)
                : Promise.resolve(null),
        ]);

        const rawYahooQuotes: any[] = [];
        if (yahooSettledList.status === 'fulfilled') {
            for (const settled of yahooSettledList.value) {
                if (settled.status === 'rejected') {
                    console.error('Error searching symbols:', settled.reason);
                } else if (Array.isArray(settled.value?.quotes)) {
                    rawYahooQuotes.push(...settled.value.quotes);
                }
            }
        }
        if (amfiSettled.status === 'rejected') {
            console.error('Error searching AMFI schemes:', amfiSettled.reason);
        }
        const resolvedUnknownUlip =
            resolvedUnknownUlipSettled.status === 'fulfilled' ? resolvedUnknownUlipSettled.value : null;

        const yahooResults: StockSearchResult[] = rawYahooQuotes
            .filter((quote: any) => {
                if (!quote?.isYahooFinance || !quote?.symbol) return false;
                const sym = String(quote.symbol).trim();
                const quoteType = String(quote.quoteType || '').toUpperCase();
                const shortName = typeof quote.shortname === 'string' ? quote.shortname.trim() : '';
                const longName = typeof quote.longname === 'string' ? quote.longname.trim() : '';
                const resolvedName =
                    (shortName && shortName.toUpperCase() !== sym.toUpperCase() ? shortName : '') ||
                    (longName && longName.toUpperCase() !== sym.toUpperCase() ? longName : '');
                // # Reason: Filter out broken Yahoo Indian mutual fund stubs that lack any human-readable
                // shortname or longname, while keeping ULIPs whose human-readable label is stored in longname.
                if (quoteType === 'MUTUALFUND' && /^0P[A-Z0-9]+\.BO$/i.test(sym) && !resolvedName) {
                    return false;
                }
                return true;
            })
            .map((quote: any) => {
                const sym = String(quote.symbol).trim();
                const knownUlip = findUlipByYahooSymbol(sym);
                if (knownUlip) {
                    return {
                        symbol: knownUlip.symbol,
                        name: knownUlip.name,
                        exchange: 'ULIP',
                        type: 'MUTUALFUND',
                    };
                }
                const shortName = typeof quote.shortname === 'string' ? quote.shortname.trim() : '';
                const longName = typeof quote.longname === 'string' ? quote.longname.trim() : '';
                const resolvedName =
                    (shortName && shortName.toUpperCase() !== sym.toUpperCase() ? shortName : '') ||
                    (longName && longName.toUpperCase() !== sym.toUpperCase() ? longName : '') ||
                    sym;
                return {
                    symbol: sym,
                    name: resolvedName,
                    exchange: quote.exchange,
                    type: quote.quoteType,
                };
            });

        const amfiResults: StockSearchResult[] = amfiSettled.status === 'fulfilled' && Array.isArray(amfiSettled.value)
            ? amfiSettled.value
            : [];

        const ulipResults: StockSearchResult[] =
            resolvedUnknownUlip
                ? [
                      {
                          symbol: resolvedUnknownUlip.symbol,
                          name: resolvedUnknownUlip.name,
                          exchange: 'ULIP',
                          type: 'MUTUALFUND',
                      },
                  ]
                : ulipSyncResults.map((u) => ({
                      symbol: u.symbol,
                      name: u.name,
                      exchange: u.exchange,
                      type: u.type,
                  }));

        const trimmedUpper = trimmed.toUpperCase();
        const hasExactYahooSymbol = yahooResults.some((q) => String(q.symbol).toUpperCase() === trimmedUpper);
        const prioritizeUlip =
            (isUnambiguousUlip || hasUlipQueryHint(trimmed)) && ulipResults.length > 0;
        const prioritizeAmfi =
            !prioritizeUlip &&
            (isUnambiguousAmfiQuery ||
                (!hasExactYahooSymbol && INDIAN_MF_QUERY_HINT_REGEX.test(trimmed) && amfiResults.length > 0));

        const rankedGroups: StockSearchResult[] = prioritizeUlip
            ? [...ulipResults.slice(0, 8), ...yahooResults.slice(0, 6), ...amfiResults.slice(0, 4)]
            : prioritizeAmfi
              ? [...amfiResults.slice(0, 8), ...ulipResults.slice(0, 4), ...yahooResults.slice(0, 4)]
              : [...yahooResults.slice(0, 8), ...ulipResults.slice(0, 4), ...amfiResults.slice(0, 4)];

        const merged: StockSearchResult[] = [];
        const seen = new Set<string>();
        for (const item of rankedGroups) {
            const key = String(item.symbol || '').trim().toUpperCase();
            if (!key || seen.has(key)) continue;
            seen.add(key);
            merged.push(item);
            if (merged.length >= 12) break;
        }

        return merged;
    }

    /**
     * Get current price for a symbol with market-hours aware SWR caching and singleflight deduplication.
     *
     * @param symbol - Ticker symbol (e.g., AAPL, XEQT.TO, CAD=X)
     * @param forceRefreshOrOptions - Boolean `forceRefresh` or `{ forceRefresh, mode: 'swr' | 'blocking', includeMetadata }`
     */
    static async getPrice(
        rawSymbol: string,
        forceRefreshOrOptions: boolean | GetPriceOptions = false
    ): Promise<MarketData | null> {
        const symbol = canonicalizeMarketSymbol(rawSymbol);
        const forceRefresh = typeof forceRefreshOrOptions === 'boolean'
            ? forceRefreshOrOptions
            : Boolean(forceRefreshOrOptions?.forceRefresh);
        const mode: 'swr' | 'blocking' = forceRefresh
            ? 'blocking'
            : (typeof forceRefreshOrOptions === 'object' && forceRefreshOrOptions?.mode
                ? forceRefreshOrOptions.mode
                : 'swr');
        const includeMetadata = forceRefresh || (typeof forceRefreshOrOptions === 'object' && Boolean(forceRefreshOrOptions?.includeMetadata));
        const includeHoldings =
            forceRefresh ||
            typeof forceRefreshOrOptions !== 'object' ||
            forceRefreshOrOptions?.includeHoldings !== false;
        const onDiagnostic = typeof forceRefreshOrOptions === 'object' ? forceRefreshOrOptions?.onDiagnostic : undefined;

        try {
            // 1. Check Cache (unless forcing full synchronous refresh)
            const cached = await prisma.marketDataCache.findUnique({
                where: { symbol },
                select: {
                    symbol: true,
                    price: true,
                    change: true,
                    changePercent: true,
                    currency: true,
                    sector: true,
                    country: true,
                    sectorAllocations: true,
                    countryAllocations: true,
                    ...(includeHoldings ? { topHoldings: true } : {}),
                    ...(isAmfiSymbol(symbol) ? { history: true } : {}),
                    dividendRate: true,
                    dividendYield: true,
                    exDividendDate: true,
                    estNextDividendAmount: true,
                    expenseRatio: true,
                    fundDomicile: true,
                    marketTime: true,
                    lastUpdated: true,
                },
            });

            const hasUsableCached = Boolean(cached && cached.price > 0);
            if (isDemoMode()) {
                return hasUsableCached ? mapCachedRowToMarketData(cached, includeHoldings) : null;
            }
            const effectiveTtlMs = getEffectivePriceTtlMs().ttlMs;
            const lastUpdatedMs = cached?.lastUpdated ? new Date(cached.lastUpdated).getTime() : Number.NaN;
            const ageMs = Number.isFinite(lastUpdatedMs) ? (Date.now() - lastUpdatedMs) : Number.POSITIVE_INFINITY;
            const isStale = !cached || cached.price <= 0 || ageMs > effectiveTtlMs;

            if (!forceRefresh && hasUsableCached) {
                if (!isStale) {
                    return mapCachedRowToMarketData(cached, includeHoldings);
                }

                // # Reason: Stale-While-Revalidate serves cached quotes instantaneously to interactive
                // browsers and coalesces a background quote batch across concurrent mobile/desktop loads.
                if (mode === 'swr') {
                    enqueueBackgroundPriceSync([symbol]);
                    return mapCachedRowToMarketData(cached, includeHoldings);
                }
            }

            // 2. Singleflight Fetch from API (cold miss, blocking read, or forceRefresh)
            const inFlightMap = getInFlightMap<MarketData | null>('_marketPriceInFlight');
            const forcedFullKey = `forced-full:${symbol}`;
            const fullKey = `full:${symbol}`;
            const quoteKey = `quote:${symbol}`;
            const targetKey = forceRefresh ? forcedFullKey : (includeMetadata ? fullKey : quoteKey);

            // Never downgrade a forceRefresh caller onto a non-forced flight that swallows errors.
            if (forceRefresh) {
                if (inFlightMap.has(forcedFullKey)) {
                    return await inFlightMap.get(forcedFullKey)!;
                }
            } else {
                if (inFlightMap.has(forcedFullKey)) {
                    return await inFlightMap.get(forcedFullKey)!;
                }
                if (!includeMetadata && inFlightMap.has(fullKey)) {
                    return await inFlightMap.get(fullKey)!;
                }
                if (inFlightMap.has(targetKey)) {
                    return await inFlightMap.get(targetKey)!;
                }
            }

            const execPromise = (async (): Promise<MarketData | null> => {
                try {
                    const now = new Date();
                    const startOfToday = new Date(now);
                    startOfToday.setUTCHours(0, 0, 0, 0);

                    if (isAmfiSymbol(symbol)) {
                        const amfiQuote = await getAmfiQuote(symbol, {
                            forceRefresh,
                            cachedHistory: ((cached as any)?.history as Record<string, number> | null | undefined) ?? undefined,
                            previousCloseHint:
                                cached && typeof cached.price === 'number' && cached.price > 0
                                    ? { price: cached.price, marketTime: cached.marketTime }
                                    : undefined,
                        });
                        if (!amfiQuote || amfiQuote.price <= 0) {
                            throw new Error(`Failed to fetch AMFI market data for ${symbol}`);
                        }

                        const issuerAllocations = includeMetadata
                            ? await resolveIssuerAllocations({
                                  symbol,
                                  fundName: amfiQuote.name,
                                  quoteType: 'MUTUALFUND',
                                  currency: 'INR',
                                  onDiagnostic,
                              })
                            : null;

                        const isSupportedIndianIssuer = AMFI_SUPPORTED_ISSUER_HINT_REGEX.test(amfiQuote.name);
                        if (includeMetadata) {
                            if (issuerAllocations) {
                                const msg =
                                    `[MarketData] Resolved ${issuerAllocations.providerId} allocations for ${symbol}: ` +
                                    `${issuerAllocations.countryAllocations.length} countries` +
                                    (issuerAllocations.sectorAllocations?.length
                                        ? `, ${issuerAllocations.sectorAllocations.length} sectors`
                                        : '') +
                                    (issuerAllocations.topHoldings?.length
                                        ? `, ${issuerAllocations.topHoldings.length} holdings`
                                        : '');
                                console.log(msg);
                                onDiagnostic?.(msg);
                            } else if (isSupportedIndianIssuer) {
                                const msg =
                                    `[MarketData] No issuer allocations resolved for ${symbol} ` +
                                    `(name="${amfiQuote.name}", quoteType="MUTUALFUND")`;
                                console.warn(msg);
                                onDiagnostic?.(msg);
                            }
                        }

                        const cachedSectorAllocations = Array.isArray(cached?.sectorAllocations)
                            ? (cached.sectorAllocations as any[])
                            : [];
                        const cachedCountryAllocations = Array.isArray(cached?.countryAllocations)
                            ? (cached.countryAllocations as any[])
                            : [];
                        const cachedTopHoldings = sanitizeStoredHoldings(cached?.topHoldings);
                        const cachedHasDirectIssuerHoldings = isDirectIssuerHoldingsList(cachedTopHoldings);
                        const hasIssuerSectors = Boolean(
                            issuerAllocations?.sectorAllocations && issuerAllocations.sectorAllocations.length > 0
                        );
                        const hasIssuerCountries = Boolean(
                            issuerAllocations?.countryAllocations && issuerAllocations.countryAllocations.length > 0
                        );
                        const issuerTopHoldings = issuerAllocations?.topHoldings ?? [];

                        const resolvedSectorAllocations = hasIssuerSectors
                            ? issuerAllocations!.sectorAllocations
                            : cachedSectorAllocations.length > 0
                              ? cachedSectorAllocations
                              : includeMetadata
                                ? []
                                : undefined;

                        const resolvedCountryAllocations = hasIssuerCountries
                            ? issuerAllocations!.countryAllocations
                            : cachedCountryAllocations.length > 0
                              ? cachedCountryAllocations
                              : includeMetadata
                                ? []
                                : undefined;

                        const resolvedTopHoldings = issuerTopHoldings.length > 0
                            ? issuerTopHoldings
                            : cachedTopHoldings.length > 0
                              ? cachedTopHoldings
                              : includeMetadata
                                ? []
                                : undefined;

                        const resolvedCountry = cached?.country ?? inferDefaultAmfiCountry(amfiQuote.name);
                        const data: MarketData = {
                            symbol,
                            price: amfiQuote.price,
                            currency: 'INR',
                            regularMarketTime: amfiQuote.marketTime,
                            regularMarketChange: amfiQuote.change,
                            regularMarketChangePercent: amfiQuote.changePercent,
                            sector: cached?.sector ?? undefined,
                            country: resolvedCountry,
                            sectorAllocations: resolvedSectorAllocations,
                            countryAllocations: resolvedCountryAllocations,
                            topHoldings: resolvedTopHoldings,
                            dividendRate: cached?.dividendRate ?? undefined,
                            dividendYield: cached?.dividendYield ?? undefined,
                            exDividendDate: cached?.exDividendDate ?? undefined,
                            estNextDividendAmount: cached?.estNextDividendAmount ?? undefined,
                            name: amfiQuote.name,
                        };

                        const amfiUpdatePayload: Record<string, any> = {
                            price: data.price,
                            change: data.regularMarketChange,
                            changePercent: data.regularMarketChangePercent,
                            currency: 'INR',
                            marketTime: data.regularMarketTime,
                            lastUpdated: now,
                        };
                        const mergedHistory = mergeAmfiNavIntoCachedHistory(
                            (cached as any)?.history,
                            amfiQuote.navDate,
                            amfiQuote.price
                        );
                        if (mergedHistory) {
                            amfiUpdatePayload.history = mergedHistory;
                        }
                        if (resolvedCountry) {
                            amfiUpdatePayload.country = resolvedCountry;
                        }
                        if (hasIssuerSectors) {
                            amfiUpdatePayload.sectorAllocations = data.sectorAllocations;
                        }
                        if (hasIssuerCountries) {
                            amfiUpdatePayload.countryAllocations = data.countryAllocations;
                        }
                        if (issuerTopHoldings.length > 0) {
                            amfiUpdatePayload.topHoldings = issuerTopHoldings;
                        }
                        const amfiMetadataResolved =
                            includeMetadata &&
                            !(issuerAllocations === null && isSupportedIndianIssuer && !cachedHasDirectIssuerHoldings);
                        if (amfiMetadataResolved) {
                            amfiUpdatePayload.metadataUpdatedAt = now;
                        }

                        const amfiCreatePayload: Record<string, any> = {
                            symbol,
                            price: data.price,
                            change: data.regularMarketChange,
                            changePercent: data.regularMarketChangePercent,
                            currency: 'INR',
                            country: resolvedCountry,
                            sectorAllocations: data.sectorAllocations ?? [],
                            countryAllocations: data.countryAllocations ?? [],
                            topHoldings: data.topHoldings ?? [],
                            marketTime: data.regularMarketTime,
                            lastUpdated: now,
                        };
                        if (amfiMetadataResolved) {
                            amfiCreatePayload.metadataUpdatedAt = now;
                        }

                        await prisma.marketDataCache.upsert({
                            where: { symbol },
                            update: amfiUpdatePayload as any,
                            create: amfiCreatePayload as any,
                        });

                        invalidateMarketCaches({ symbols: [symbol] });
                        return data;
                    }

                    const target = await resolveMarketTarget(symbol);

                    if (target.isUlip && !target.fetchSymbol) {
                        if (!target.ulipRecord?.nav || target.ulipRecord.nav <= 0) {
                            throw new Error(`Failed to fetch ULIP market data for ${symbol}`);
                        }
                        const fallback = buildFallbackUlipPriceData(target.ulipRecord, now);
                        const cachedSectorAllocations = Array.isArray(cached?.sectorAllocations)
                            ? (cached.sectorAllocations as any[])
                            : [];
                        const cachedTopHoldings = sanitizeStoredHoldings(cached?.topHoldings);
                        const data: MarketData = {
                            symbol,
                            price: fallback.price,
                            currency: 'INR',
                            regularMarketTime: fallback.marketTime,
                            regularMarketChange: fallback.change,
                            regularMarketChangePercent: fallback.changePercent,
                            sector: cached?.sector ?? undefined,
                            country: fallback.country ?? cached?.country ?? undefined,
                            sectorAllocations: cachedSectorAllocations.length > 0 ? cachedSectorAllocations : (includeMetadata ? [] : undefined),
                            countryAllocations: fallback.countryAllocations.length > 0 ? fallback.countryAllocations : (includeMetadata ? [] : undefined),
                            topHoldings: cachedTopHoldings.length > 0 ? cachedTopHoldings : (includeMetadata ? [] : undefined),
                            name: target.ulipRecord.name,
                        };
                        await prisma.marketDataCache.upsert({
                            where: { symbol },
                            update: {
                                price: data.price,
                                change: data.regularMarketChange,
                                changePercent: data.regularMarketChangePercent,
                                currency: 'INR',
                                country: data.country,
                                ...(fallback.countryAllocations.length > 0 ? { countryAllocations: fallback.countryAllocations } : {}),
                                marketTime: data.regularMarketTime,
                                lastUpdated: now,
                                ...(includeMetadata ? { metadataUpdatedAt: now } : {}),
                            } as any,
                            create: {
                                symbol,
                                price: data.price,
                                change: data.regularMarketChange,
                                changePercent: data.regularMarketChangePercent,
                                currency: 'INR',
                                country: data.country,
                                sectorAllocations: data.sectorAllocations ?? [],
                                countryAllocations: data.countryAllocations ?? [],
                                topHoldings: data.topHoldings ?? [],
                                marketTime: data.regularMarketTime,
                                lastUpdated: now,
                                ...(includeMetadata ? { metadataUpdatedAt: now } : {}),
                            } as any,
                        });
                        invalidateMarketCaches({ symbols: [symbol] });
                        return data;
                    }

                    const fetchSymbol = target.fetchSymbol!;
                    let quoteRealtime: any = null;
                    let lastError: any = null;
                    try {
                        quoteRealtime = await apiThrottler.add(() => yahooFinance.quote(fetchSymbol, {}, { validateResult: false })) as any;
                    } catch (e: any) {
                        lastError = e;
                    }

                    // Fetch heavy quoteSummary when explicitly requested for metadata-bearing symbols OR if fast quote omitted price.
                    const supportsMetadata = !fetchSymbol.endsWith('=X') && !fetchSymbol.startsWith('^');
                    let quoteSummary: any = null;
                    let quoteSummaryError: unknown = null;
                    const needsSummaryFallback = !quoteRealtime || !(typeof quoteRealtime.regularMarketPrice === 'number' && Number.isFinite(quoteRealtime.regularMarketPrice) && quoteRealtime.regularMarketPrice > 0);
                    if ((includeMetadata && supportsMetadata) || needsSummaryFallback) {
                        try {
                            quoteSummary = await apiThrottler.add(() => yahooFinance.quoteSummary(
                                fetchSymbol,
                                { modules: ['price', 'summaryProfile', 'summaryDetail', 'topHoldings', 'calendarEvents', 'defaultKeyStatistics', 'fundProfile'] },
                                { validateResult: false }
                            )) as any;
                        } catch (e: any) {
                            quoteSummaryError = e;
                            if (!lastError) lastError = e;
                        }
                    }

                    const rtPrice = typeof quoteRealtime?.regularMarketPrice === 'number' && Number.isFinite(quoteRealtime.regularMarketPrice) && quoteRealtime.regularMarketPrice > 0
                        ? quoteRealtime.regularMarketPrice
                        : 0;
                    const summaryPrice = typeof quoteSummary?.price?.regularMarketPrice === 'number' && Number.isFinite(quoteSummary.price.regularMarketPrice) && quoteSummary.price.regularMarketPrice > 0
                        ? quoteSummary.price.regularMarketPrice
                        : 0;
                    const priceVal = rtPrice || summaryPrice;

                    if (priceVal <= 0) {
                        if (forceRefresh && lastError) throw lastError;
                        throw new Error('Failed to fetch market data from API');
                    }

                    const changeVal = quoteRealtime?.regularMarketChange ?? quoteSummary?.price?.regularMarketChange ?? 0;
                    const changePercentVal = quoteRealtime?.regularMarketChangePercent ?? quoteSummary?.price?.regularMarketChangePercent ?? 0;
                    const currencyVal = target.isUlip ? 'INR' : (quoteRealtime?.currency || quoteSummary?.price?.currency || cached?.currency || 'USD');
                    const nameVal = target.ulipRecord?.name || quoteRealtime?.longName || quoteRealtime?.shortName || quoteSummary?.price?.longName || quoteSummary?.price?.shortName;
                    const quoteType = quoteRealtime?.quoteType || quoteSummary?.price?.quoteType;

                    const marketTime = parseMarketTime(
                        quoteRealtime?.regularMarketTime ?? quoteSummary?.price?.regularMarketTime,
                        now
                    );

                    const profile: any = quoteSummary?.summaryProfile || {};
                    const detail: any = quoteSummary?.summaryDetail || {};
                    const holdings: any = quoteSummary?.topHoldings || {};
                    const calendar: any = quoteSummary?.calendarEvents || {};
                    const keyStats: any = quoteSummary?.defaultKeyStatistics || {};
                    const fundProfile: any = quoteSummary?.fundProfile || {};

                    let dividendRate = firstPositive(
                        detail.dividendRate,
                        quoteRealtime?.dividendRate,
                        detail.trailingAnnualDividendRate,
                        quoteRealtime?.trailingAnnualDividendRate
                    );
                    let dividendYield = firstPositive(
                        detail.dividendYield,
                        detail.yield,
                        detail.trailingAnnualDividendYield,
                        quoteRealtime?.trailingAnnualDividendYield,
                        keyStats.yield
                    );

                    if (!dividendRate && dividendYield && priceVal) {
                        dividendRate = priceVal * dividendYield;
                    }
                    if (!dividendYield && dividendRate && priceVal) {
                        dividendYield = dividendRate / priceVal;
                    }

                    const isFundLike = target.isUlip || isFundLikeAsset(quoteType, profile.country, nameVal);
                    const issuerAllocations =
                        includeMetadata && supportsMetadata && isFundLike && !target.isUlip
                            ? await resolveIssuerAllocations({
                                  symbol: fetchSymbol,
                                  fundName: nameVal,
                                  quoteType,
                                  currency: currencyVal,
                                  onDiagnostic,
                              })
                            : null;

                    if (includeMetadata && supportsMetadata && !target.isUlip) {
                        if (isFundLike) {
                            if (issuerAllocations) {
                                const msg =
                                    `[MarketData] Resolved ${issuerAllocations.providerId} allocations for ${symbol}: ` +
                                    `${issuerAllocations.countryAllocations.length} countries` +
                                    (issuerAllocations.sectorAllocations?.length
                                        ? `, ${issuerAllocations.sectorAllocations.length} sectors`
                                        : '') +
                                    (issuerAllocations.topHoldings?.length
                                        ? `, ${issuerAllocations.topHoldings.length} holdings`
                                        : '');
                                console.log(msg);
                                onDiagnostic?.(msg);
                            } else if (nameVal && /\b(ishares|blackrock|vanguard|bmo|td|cibc|uti|aditya\s+birla|absl)\b/i.test(nameVal)) {
                                const msg =
                                    `[MarketData] No issuer allocations resolved for ${symbol} ` +
                                    `(name="${nameVal}", quoteType="${quoteType ?? ''}")`;
                                console.warn(msg);
                                onDiagnostic?.(msg);
                            }
                        } else if (nameVal && /\b(ishares|blackrock|vanguard|bmo|td|cibc|uti|aditya\s+birla|absl)\b/i.test(nameVal)) {
                            const msg =
                                `[MarketData] Skipped issuer allocations for ${symbol}: ` +
                                `isFundLike=false (name="${nameVal}", quoteType="${quoteType ?? ''}", profileCountry="${profile.country ?? ''}")`;
                            console.warn(msg);
                            onDiagnostic?.(msg);
                        }
                    }

                    const cachedSectorAllocations = Array.isArray(cached?.sectorAllocations)
                        ? (cached.sectorAllocations as any[])
                        : [];
                    const cachedCountryAllocations = Array.isArray(cached?.countryAllocations)
                        ? (cached.countryAllocations as any[])
                        : [];
                    const cachedTopHoldings = sanitizeStoredHoldings(cached?.topHoldings);
                    const cachedHasDirectIssuerHoldings = isDirectIssuerHoldingsList(cachedTopHoldings);

                    const yahooSectorAllocations = Array.isArray(holdings.sectorWeightings)
                        ? holdings.sectorWeightings
                        : [];
                    const hasIssuerSectors = Boolean(
                        issuerAllocations?.sectorAllocations && issuerAllocations.sectorAllocations.length > 0
                    );
                    const hasIssuerCountries = Boolean(
                        issuerAllocations?.countryAllocations && issuerAllocations.countryAllocations.length > 0
                    );
                    const issuerTopHoldings = issuerAllocations?.topHoldings ?? [];
                    const yahooTopHoldings = isFundLike ? extractYahooTopHoldings(holdings.holdings) : [];

                    const resolvedSectorAllocations =
                        yahooSectorAllocations.length > 0
                            ? yahooSectorAllocations
                            : quoteSummary
                              ? hasIssuerSectors
                                ? issuerAllocations!.sectorAllocations
                                : isFundLike && cachedSectorAllocations.length > 0
                                  ? cachedSectorAllocations
                                  : []
                              : cachedSectorAllocations.length > 0
                                ? (cached?.sectorAllocations as any[])
                                : hasIssuerSectors
                                  ? issuerAllocations!.sectorAllocations
                                  : (cached?.sectorAllocations as any[] | undefined);

                    const inferredFundCountry =
                        isFundLike && !profile.country
                            ? inferSingleCountryFromFundName(nameVal) ??
                              (target.isUlip ? inferDefaultIndianFundCountry(nameVal) : null)
                            : null;
                    const resolvedCountry = profile.country ?? inferredFundCountry ?? cached?.country ?? undefined;

                    // # Reason: Yahoo quoteSummary omits ETF country weightings; preserve previously cached
                    // direct-issuer breakdown if an issuer lookup fails transiently on refresh.
                    const baseCountryAllocations = hasIssuerCountries
                        ? issuerAllocations!.countryAllocations
                        : isFundLike && cachedCountryAllocations.length > 0
                          ? cachedCountryAllocations
                          : quoteSummary
                            ? []
                            : (cached?.countryAllocations as any[] | undefined);

                    const ulipDefaultIndiaAlloc =
                        target.isUlip && (!baseCountryAllocations || baseCountryAllocations.length === 0) && resolvedCountry === 'India';
                    const resolvedCountryAllocations = ulipDefaultIndiaAlloc
                        ? [{ India: 1 }]
                        : baseCountryAllocations;

                    // # Reason: Direct-issuer underlying holdings take precedence over Yahoo's partial Top 10;
                    // never overwrite previously cached direct-issuer holdings with Yahoo Top 10 if a scrape fails.
                    let resolvedTopHoldings: UnderlyingHoldingEntry[] | undefined;
                    if (issuerTopHoldings.length > 0) {
                        resolvedTopHoldings = issuerTopHoldings;
                    } else if (cachedHasDirectIssuerHoldings) {
                        resolvedTopHoldings = cachedTopHoldings;
                    } else if (yahooTopHoldings.length > 0) {
                        resolvedTopHoldings = yahooTopHoldings;
                    } else if (quoteSummary) {
                        resolvedTopHoldings = isFundLike && cachedTopHoldings.length > 0 ? cachedTopHoldings : [];
                    } else if (Array.isArray(cached?.topHoldings)) {
                        resolvedTopHoldings = cachedTopHoldings;
                    }

                    const data: MarketData = {
                        symbol,
                        price: priceVal,
                        currency: currencyVal,
                        regularMarketTime: marketTime,
                        regularMarketChange: typeof changeVal === 'number' && Number.isFinite(changeVal) ? changeVal : 0,
                        regularMarketChangePercent: typeof changePercentVal === 'number' && Number.isFinite(changePercentVal) ? changePercentVal : 0,
                        sector: profile.sector ?? cached?.sector ?? undefined,
                        country: resolvedCountry,
                        fiftyTwoWeekHigh: detail.fiftyTwoWeekHigh,
                        fiftyTwoWeekLow: detail.fiftyTwoWeekLow,
                        sectorAllocations: resolvedSectorAllocations,
                        countryAllocations: resolvedCountryAllocations,
                        topHoldings: resolvedTopHoldings,
                        dividendRate,
                        dividendYield,
                        exDividendDate: parseOptionalMarketDate(calendar.exDividendDate) ?? parseOptionalMarketDate(quoteRealtime?.exDividendDate),
                        name: nameVal,
                    };

                    if (
                        forceRefresh &&
                        shouldEstimateDividends(symbol, quoteType) &&
                        (!data.dividendRate || !data.exDividendDate || data.exDividendDate < startOfToday || !data.estNextDividendAmount)
                    ) {
                        const details = await estimateDividendDetails(fetchSymbol, { rollForwardTo: startOfToday });
                        if (details) {
                            if (!data.dividendRate && details.trailingAnnualRate) {
                                data.dividendRate = details.trailingAnnualRate;
                                if (!data.dividendYield && data.price > 0) {
                                    data.dividendYield = details.trailingAnnualRate / data.price;
                                }
                            }
                            if (details.nextDate && (!data.exDividendDate || data.exDividendDate < startOfToday)) {
                                data.exDividendDate = details.nextDate;
                            }
                            if (details.nextAmount) {
                                data.estNextDividendAmount = details.nextAmount;
                            }
                        }
                    } else if (!forceRefresh && cached) {
                        // # Reason: Non-forced interactive/blocking reads skip the historical dividend check;
                        // preserve previously resolved ETF dividend metadata when quote/summary omits it.
                        if (!data.dividendRate && !data.dividendYield && cached.dividendRate) {
                            data.dividendRate = cached.dividendRate;
                            data.dividendYield = cached.dividendYield || (data.price > 0 ? cached.dividendRate / data.price : undefined);
                        }
                        if ((!data.exDividendDate || data.exDividendDate < startOfToday) && cached.exDividendDate && new Date(cached.exDividendDate) >= startOfToday) {
                            data.exDividendDate = cached.exDividendDate;
                        }
                        if (!data.estNextDividendAmount && cached.estNextDividendAmount) {
                            data.estNextDividendAmount = cached.estNextDividendAmount;
                        }
                    }

                    const metadataResolved = Boolean(quoteSummary) || (
                        includeMetadata &&
                        !quoteSummaryError &&
                        (!supportsMetadata || !shouldEstimateDividends(symbol, quoteType))
                    );

                    const rawExpRatio =
                        typeof fundProfile?.feesExpensesInvestment?.annualReportExpenseRatio === 'number'
                            ? fundProfile.feesExpensesInvestment.annualReportExpenseRatio
                            : typeof fundProfile?.feesExpensesInvestment?.netExpRatio === 'number'
                              ? fundProfile.feesExpensesInvestment.netExpRatio
                              : typeof detail?.annualReportExpenseRatio === 'number'
                                ? detail.annualReportExpenseRatio
                                : null;
                    const normalizedExpenseRatio =
                        rawExpRatio !== null && Number.isFinite(rawExpRatio) && rawExpRatio >= 0 && rawExpRatio <= 0.25
                            ? rawExpRatio
                            : cached?.expenseRatio ?? null;
                    const upperSym = fetchSymbol.toUpperCase();
                    const inferredDomicile =
                        (typeof fundProfile?.domicile === 'string' && fundProfile.domicile.trim().length > 0
                            ? fundProfile.domicile.trim().toUpperCase().slice(0, 8)
                            : null) ??
                        (upperSym.endsWith('.TO') || upperSym.endsWith('.V') || upperSym.endsWith('.NE') || upperSym.endsWith('.CN')
                            ? 'CA'
                            : upperSym.endsWith('.NS') || upperSym.endsWith('.BO') || upperSym.endsWith('.AMFI') || upperSym.endsWith('.ULIP')
                              ? 'IN'
                              : isFundLike
                                ? 'US'
                                : null);
                    const resolvedFundDomicile = inferredDomicile ?? cached?.fundDomicile ?? null;

                    const updatePayload: Record<string, any> = {
                        price: data.price,
                        change: data.regularMarketChange,
                        changePercent: data.regularMarketChangePercent,
                        currency: data.currency,
                        dividendRate: data.dividendRate,
                        dividendYield: data.dividendYield,
                        exDividendDate: data.exDividendDate,
                        estNextDividendAmount: data.estNextDividendAmount,
                        ...(normalizedExpenseRatio !== null ? { expenseRatio: normalizedExpenseRatio } : {}),
                        ...(resolvedFundDomicile ? { fundDomicile: resolvedFundDomicile } : {}),
                        marketTime: data.regularMarketTime,
                        lastUpdated: now,
                    };

                    const shouldPersistTopHoldings =
                        issuerTopHoldings.length > 0 ||
                        (!cachedHasDirectIssuerHoldings && yahooTopHoldings.length > 0) ||
                        (Boolean(quoteSummary) && !isFundLike);

                    if (quoteSummary) {
                        updatePayload.sector = data.sector;
                        updatePayload.country = data.country;
                        if (yahooSectorAllocations.length > 0 || hasIssuerSectors || !isFundLike) {
                            updatePayload.sectorAllocations = data.sectorAllocations ?? [];
                        }
                        if (hasIssuerCountries || !isFundLike || ulipDefaultIndiaAlloc) {
                            updatePayload.countryAllocations = data.countryAllocations ?? [];
                        }
                    } else {
                        if (hasIssuerSectors && cachedSectorAllocations.length === 0) {
                            updatePayload.sectorAllocations = data.sectorAllocations;
                        }
                        if (hasIssuerCountries || ulipDefaultIndiaAlloc) {
                            updatePayload.countryAllocations = data.countryAllocations;
                        }
                    }
                    if (shouldPersistTopHoldings) {
                        updatePayload.topHoldings = resolvedTopHoldings ?? [];
                    }
                    if (metadataResolved) {
                        updatePayload.metadataUpdatedAt = now;
                    }

                    const createPayload: Record<string, any> = {
                        symbol: data.symbol,
                        price: data.price,
                        change: data.regularMarketChange,
                        changePercent: data.regularMarketChangePercent,
                        currency: data.currency,
                        sector: data.sector,
                        country: data.country,
                        sectorAllocations: data.sectorAllocations ?? [],
                        countryAllocations: data.countryAllocations ?? [],
                        topHoldings: data.topHoldings ?? [],
                        dividendRate: data.dividendRate,
                        dividendYield: data.dividendYield,
                        exDividendDate: data.exDividendDate,
                        estNextDividendAmount: data.estNextDividendAmount,
                        marketTime: data.regularMarketTime,
                        lastUpdated: now,
                    };

                    if (metadataResolved) {
                        createPayload.metadataUpdatedAt = now;
                    }

                    await prisma.marketDataCache.upsert({
                        where: { symbol },
                        update: updatePayload as any,
                        create: createPayload as any,
                    });

                    invalidateMarketCaches({ symbols: [symbol] });
                    return data;
                } catch (error: any) {
                    const msg = error?.message || '';
                    if (msg.includes('Failed to fetch') || msg.includes('429') || msg.includes('crumb')) {
                        console.warn(`[MarketData] API Error for ${symbol} (${msg}). Using cache.`);
                    } else {
                        console.error(`Error fetching price for ${symbol}:`, error);
                    }

                    if (forceRefresh) throw error;

                    const fallbackCached = cached || await readCachedMarketRowSafely(symbol);
                    if (fallbackCached) {
                        return mapCachedRowToMarketData(fallbackCached, includeHoldings);
                    }
                    return null;
                } finally {
                    inFlightMap.delete(targetKey);
                }
            })();

            inFlightMap.set(targetKey, execPromise);
            return await execPromise;
        } catch (error: any) {
            if (forceRefresh) throw error;

            const cached = await readCachedMarketRowSafely(symbol);
            if (cached) {
                return mapCachedRowToMarketData(cached, includeHoldings);
            }
            return null;
        }
    }

    /**
     * Batch-loads cached market data, historical snapshots, and cache freshness telemetry
     * for multiple active symbols in a single DB query, falling back to singleflight API
     * fetches only for cold cache misses.
     */
    static async getPortfolioBatch(
        symbols: string[],
        options: { includeHoldings?: boolean } = {}
    ): Promise<{
        prices: Map<string, MarketData | null>;
        histories: Map<string, Record<string, number>>;
        cacheStats: Map<string, { price: number; lastUpdated: Date | string }>;
    }> {
        const includeHoldings = options.includeHoldings !== false;
        const uniqueSymbols = Array.from(new Set(symbols.map((s) => s.trim()).filter(Boolean)));
        const prices = new Map<string, MarketData | null>();
        const histories = new Map<string, Record<string, number>>();
        const cacheStats = new Map<string, { price: number; lastUpdated: Date | string }>();

        if (uniqueSymbols.length === 0) {
            return { prices, histories, cacheStats };
        }

        const marketCacheRepo = prisma.marketDataCache as unknown as {
            findMany?: (args: any) => Promise<any[]>;
        };

        const staleSymbols: string[] = [];
        const missingPriceSymbols: string[] = [];
        const missingHistorySymbols: string[] = [];

        if (typeof marketCacheRepo?.findMany === 'function') {
            try {
                const rows = await marketCacheRepo.findMany({
                    where: { symbol: { in: uniqueSymbols } },
                    select: {
                        symbol: true,
                        price: true,
                        change: true,
                        changePercent: true,
                        currency: true,
                        sector: true,
                        country: true,
                        sectorAllocations: true,
                        countryAllocations: true,
                        ...(includeHoldings ? { topHoldings: true } : {}),
                        dividendRate: true,
                        dividendYield: true,
                        exDividendDate: true,
                        estNextDividendAmount: true,
                        expenseRatio: true,
                        fundDomicile: true,
                        marketTime: true,
                        lastUpdated: true,
                        history: true,
                    },
                });

                const rowMap = new Map<string, any>();
                for (const row of rows || []) {
                    if (row?.symbol) rowMap.set(row.symbol, row);
                }

                const effectiveTtlMs = getEffectivePriceTtlMs().ttlMs;
                const nowMs = Date.now();

                for (const sym of uniqueSymbols) {
                    const row = rowMap.get(sym);
                    if (row) {
                        cacheStats.set(sym, { price: row.price, lastUpdated: row.lastUpdated });
                    }

                    if (row && row.price > 0) {
                        prices.set(sym, mapCachedRowToMarketData(row, includeHoldings));
                        const lastUpdatedMs = row.lastUpdated ? new Date(row.lastUpdated).getTime() : Number.NaN;
                        const ageMs = Number.isFinite(lastUpdatedMs) ? nowMs - lastUpdatedMs : Number.POSITIVE_INFINITY;
                        if (ageMs > effectiveTtlMs) {
                            staleSymbols.push(sym);
                        }
                    } else {
                        missingPriceSymbols.push(sym);
                    }

                    if (
                        row?.history &&
                        typeof row.history === 'object' &&
                        Object.keys(row.history as Record<string, number>).length > 0
                    ) {
                        histories.set(sym, row.history as Record<string, number>);
                    } else {
                        missingHistorySymbols.push(sym);
                    }
                }
            } catch (err) {
                console.warn('[MarketData] Batch portfolio cache query failed, falling back to per-symbol reads:', err);
                missingPriceSymbols.push(...uniqueSymbols);
                missingHistorySymbols.push(...uniqueSymbols);
            }
        } else {
            missingPriceSymbols.push(...uniqueSymbols);
            missingHistorySymbols.push(...uniqueSymbols);
        }

        if (isDemoMode()) {
            for (const sym of missingPriceSymbols) {
                prices.set(sym, null);
            }
            for (const sym of missingHistorySymbols) {
                histories.set(sym, {});
            }
            return { prices, histories, cacheStats };
        }

        if (staleSymbols.length > 0) {
            enqueueBackgroundPriceSync(staleSymbols);
        }

        if (missingPriceSymbols.length > 0 || missingHistorySymbols.length > 0) {
            const batchSize = 15;
            const missSet = Array.from(new Set([...missingPriceSymbols, ...missingHistorySymbols]));
            const missingPriceSet = new Set(missingPriceSymbols);
            const missingHistorySet = new Set(missingHistorySymbols);

            for (let i = 0; i < missSet.length; i += batchSize) {
                const chunk = missSet.slice(i, i + batchSize);
                await Promise.all(
                    chunk.map(async (sym) => {
                        const [p, h] = await Promise.all([
                            missingPriceSet.has(sym)
                                ? this.getPrice(sym, { includeHoldings })
                                : Promise.resolve(undefined),
                            missingHistorySet.has(sym)
                                ? this.getHistoricalPrices(sym)
                                : Promise.resolve(undefined),
                        ]);
                        if (missingPriceSet.has(sym)) {
                            prices.set(sym, p ?? null);
                        }
                        if (missingHistorySet.has(sym)) {
                            histories.set(sym, h ?? {});
                        }
                    })
                );
            }
        }

        return { prices, histories, cacheStats };
    }

    /**
     * Get exchange rate between two currencies with singleflight coalescing and canonical USD-pair resolution.
     */
    static async getExchangeRate(from: string, to: string, forceRefresh = false): Promise<number | null> {
        if (from === to) return 1;
        const effectiveForceRefresh = isDemoMode() ? false : forceRefresh;

        const fxInFlight = getInFlightMap<number | null>('_marketFxInFlight');
        const key = `${from}->${to}:${Boolean(effectiveForceRefresh)}`;
        if (fxInFlight.has(key)) {
            return await fxInFlight.get(key)!;
        }

        const promise = (async (): Promise<number | null> => {
            try {
                const candidates: Array<{ symbol: string; invert: boolean }> = [];

                if (from === 'USD') {
                    // Canonical Yahoo ticker USD->X is X=X (e.g., CAD=X)
                    candidates.push({ symbol: `${to}=X`, invert: false });
                    candidates.push({ symbol: `USD${to}=X`, invert: false });
                    candidates.push({ symbol: `${to}USD=X`, invert: true });
                } else if (to === 'USD') {
                    // Prefer cron-warmed X=X shorthand (inverted) before XUSD=X to avoid uncached misses
                    candidates.push({ symbol: `${from}=X`, invert: true });
                    candidates.push({ symbol: `${from}USD=X`, invert: false });
                } else {
                    candidates.push({ symbol: `${from}${to}=X`, invert: false });
                    candidates.push({ symbol: `${to}${from}=X`, invert: true });
                }

                for (const candidate of candidates) {
                    try {
                        const data = await this.getPrice(candidate.symbol, {
                            forceRefresh: effectiveForceRefresh,
                            includeHoldings: false,
                        });
                        if (data?.price && data.price > 0) {
                            return candidate.invert ? 1 / data.price : data.price;
                        }
                    } catch {
                        // Candidate may fail under forceRefresh; continue trying fallback candidates
                    }
                }

                // Cross-currency triangulation fallback via USD (e.g. EUR -> USD -> CAD)
                if (from !== 'USD' && to !== 'USD') {
                    const [fromUsd, usdTo] = await Promise.all([
                        this.getExchangeRate(from, 'USD', effectiveForceRefresh),
                        this.getExchangeRate('USD', to, effectiveForceRefresh),
                    ]);
                    if (fromUsd && fromUsd > 0 && usdTo && usdTo > 0) {
                        return fromUsd * usdTo;
                    }
                }

                return null;
            } finally {
                fxInFlight.delete(key);
            }
        })();

        fxInFlight.set(key, promise);
        return await promise;
    }

    /**
     * Get historical exchange rate for a specific date with singleflight coalescing.
     */
    static async getHistoricalExchangeRate(from: string, to: string, date: Date): Promise<number | null> {
        if (from === to) return 1;

        if (isDemoMode()) {
            const gFx = globalThis as typeof globalThis & {
                _marketDemoFxHistoryCache?: Map<string, { price: number | null; history: Record<string, number> | null }>;
            };
            if (!(gFx._marketDemoFxHistoryCache instanceof Map)) {
                gFx._marketDemoFxHistoryCache = new Map();
            }
            const fxCache = gFx._marketDemoFxHistoryCache;

            const readCachedFxAtDate = async (pair: string): Promise<number | null> => {
                let entry = fxCache.get(pair);
                if (!entry) {
                    const row = await readCachedMarketRowSafely(pair);
                    if (!row) {
                        return null;
                    }
                    entry = {
                        price: row.price && row.price > 0 ? row.price : null,
                        history: row.history && typeof row.history === 'object' ? (row.history as Record<string, number>) : null,
                    };
                    if (fxCache.size < 64) {
                        fxCache.set(pair, entry);
                    }
                }
                if (entry.history) {
                    const hit = lookupDemoPriceAtDate(entry.history, date);
                    if (hit && hit > 0) return hit;
                }
                return entry.price;
            };

            const directSymbol = from === 'USD' ? `${to}=X` : `${from}${to}=X`;
            const direct = await readCachedFxAtDate(directSymbol);
            if (direct && direct > 0) return direct;

            const reverseSymbol = to === 'USD' ? `${from}=X` : `${to}${from}=X`;
            const reverse = await readCachedFxAtDate(reverseSymbol);
            if (reverse && reverse > 0) return 1 / reverse;

            if (from !== 'USD' && to !== 'USD') {
                const [fromUsd, usdTo] = await Promise.all([
                    this.getHistoricalExchangeRate(from, 'USD', date),
                    this.getHistoricalExchangeRate('USD', to, date),
                ]);
                if (fromUsd && fromUsd > 0 && usdTo && usdTo > 0) {
                    return fromUsd * usdTo;
                }
            }

            return await this.getExchangeRate(from, to, false);
        }

        const dateKey = new Date(date).toISOString().split('T')[0];
        const histFxInFlight = getInFlightMap<number | null>('_marketHistoricalFxInFlight');
        const key = `${from}->${to}:${dateKey}`;
        if (histFxInFlight.has(key)) {
            return await histFxInFlight.get(key)!;
        }

        const getRateForSymbol = async (ticker: string): Promise<number | null> => {
            try {
                const startDate = new Date(date);
                startDate.setDate(startDate.getDate() - 4);
                const endDate = new Date(date);
                endDate.setDate(endDate.getDate() + 1);

                const result = await apiThrottler.add(() => yahooFinance.chart(ticker, {
                    period1: startDate,
                    period2: endDate,
                    interval: '1d'
                })) as any;

                const quotes = result?.quotes || [];
                if (quotes.length === 0) return null;

                const targetTime = date.getTime();
                quotes.sort((a: any, b: any) => new Date(a.date).getTime() - new Date(b.date).getTime());

                let bestQuote = null;
                for (const q of quotes) {
                    const qTime = new Date(q.date).getTime();
                    if (qTime <= targetTime + (24 * 60 * 60 * 1000)) {
                        if (q.close || q.adjClose) {
                            bestQuote = q;
                        }
                    }
                }

                if (!bestQuote && quotes.length > 0) bestQuote = quotes[quotes.length - 1];
                return bestQuote ? (bestQuote.close || bestQuote.adjClose) : null;
            } catch {
                return null;
            }
        };

        const promise = (async (): Promise<number | null> => {
            try {
                let symbol = `${from}${to}=X`;
                if (from === 'USD') symbol = `${to}=X`;

                const rate = await getRateForSymbol(symbol);
                if (rate && rate > 0) return rate;

                let reverseSymbol = `${to}${from}=X`;
                if (to === 'USD') reverseSymbol = `${from}=X`;

                const reverseRate = await getRateForSymbol(reverseSymbol);
                if (reverseRate && reverseRate > 0) return 1 / reverseRate;

                if (from !== 'USD' && to !== 'USD') {
                    const [fromUsd, usdTo] = await Promise.all([
                        this.getHistoricalExchangeRate(from, 'USD', date),
                        this.getHistoricalExchangeRate('USD', to, date),
                    ]);
                    if (fromUsd && fromUsd > 0 && usdTo && usdTo > 0) {
                        return fromUsd * usdTo;
                    }
                }

                return null;
            } finally {
                histFxInFlight.delete(key);
            }
        })();

        histFxInFlight.set(key, promise);
        return await promise;
    }

    /**
     * Helper to process raw quotes into a history object with period snapshots
     */
    static processHistory(quotes: any[]): Record<string, number> {
        if (!quotes || quotes.length === 0) return {};

        const prices: Record<string, number> = {};

        for (const quote of quotes) {
            if (quote.date && (quote.close || quote.adjClose)) {
                const dateStr = new Date(quote.date).toISOString().split('T')[0];
                prices[dateStr] = quote.close || quote.adjClose;
            }
        }

        const findPrice = (targetDate: Date) => {
            const targetTime = targetDate.getTime();
            let closest = quotes[0];

            for (const candle of quotes) {
                const candleTime = new Date(candle.date).getTime();
                if (candleTime <= targetTime) {
                    closest = candle;
                } else {
                    break;
                }
            }
            return closest?.close || closest?.adjClose || 0;
        };

        const today = new Date();

        const oneWeekAgo = new Date(today);
        oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);
        prices['1W'] = findPrice(oneWeekAgo);

        const oneMonthAgo = new Date(today);
        oneMonthAgo.setMonth(oneMonthAgo.getMonth() - 1);
        prices['1M'] = findPrice(oneMonthAgo);

        const oneYearAgo = new Date(today);
        oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
        prices['1Y'] = findPrice(oneYearAgo);

        const ytd = new Date(today.getFullYear(), 0, 1);
        prices['YTD'] = findPrice(ytd);

        return prices;
    }

    /**
     * Get historical prices for performance calculation with singleflight coalescing.
     * Returns map of period -> price.
     */
    static async getHistoricalPrices(rawSymbol: string, forceRefresh = false): Promise<Record<string, number>> {
        const symbol = canonicalizeMarketSymbol(rawSymbol);
        const inFlightMap = getInFlightMap<Record<string, number>>('_marketHistoryInFlight');
        const key = `${symbol}:${Boolean(forceRefresh)}`;
        if (inFlightMap.has(key)) {
            return await inFlightMap.get(key)!;
        }

        const promise = (async (): Promise<Record<string, number>> => {
            try {
                const cached = await prisma.marketDataCache.findUnique({
                    where: { symbol },
                    select: { history: true },
                });

                if ((!forceRefresh || isDemoMode()) && cached?.history) {
                    if (typeof cached.history === 'object' && cached.history !== null) {
                        const h = cached.history as Record<string, number>;
                        if (Object.keys(h).length > 0) {
                            return h;
                        }
                    }
                }

                if (isDemoMode()) {
                    return {};
                }

                if (isAmfiSymbol(symbol)) {
                    const schemeCode = extractAmfiSchemeCode(symbol);
                    if (!schemeCode) {
                        throw new Error(`Invalid AMFI symbol ${symbol}`);
                    }
                    const entries = await fetchAmfiHistory(schemeCode, { forceRefresh });
                    const quotes = entries.map((entry) => ({
                        date: new Date(`${entry.date}T00:00:00.000Z`),
                        close: entry.nav,
                    }));
                    const prices = this.processHistory(quotes);
                    const now = new Date();

                    await prisma.marketDataCache.upsert({
                        where: { symbol },
                        update: {
                            history: prices,
                            historyUpdatedAt: now,
                        } as any,
                        create: {
                            symbol,
                            price: 0,
                            change: 0,
                            changePercent: 0,
                            currency: 'INR',
                            history: prices,
                            historyUpdatedAt: now,
                            lastUpdated: new Date(0),
                        } as any,
                    });

                    invalidateMarketCaches({ symbols: [symbol] });
                    return prices;
                }

                const target = await resolveMarketTarget(symbol);
                if (target.isUlip && !target.fetchSymbol) {
                    const cachedObj =
                        cached?.history && typeof cached.history === 'object'
                            ? (cached.history as Record<string, number>)
                            : {};
                    if (Object.keys(cachedObj).length > 0) {
                        return cachedObj;
                    }
                    return {};
                }
                const fetchSymbol = target.fetchSymbol!;

                const endDate = new Date();
                const startDate = new Date();
                startDate.setFullYear(startDate.getFullYear() - 20);
                startDate.setDate(startDate.getDate() - 7);

                const queryOptions = {
                    period1: startDate,
                    period2: endDate,
                    interval: '1d' as const,
                };

                const result = await apiThrottler.add(() => yahooFinance.chart(fetchSymbol, queryOptions)) as any;
                const quotes = result?.quotes || [];
                const prices = this.processHistory(quotes);
                const now = new Date();

                await prisma.marketDataCache.upsert({
                    where: { symbol },
                    update: {
                        history: prices,
                        historyUpdatedAt: now,
                    } as any,
                    create: {
                        symbol,
                        price: 0,
                        change: 0,
                        changePercent: 0,
                        currency: target.isUlip ? 'INR' : 'USD',
                        history: prices,
                        historyUpdatedAt: now,
                        lastUpdated: new Date(0),
                    } as any,
                });

                invalidateMarketCaches({ symbols: [symbol] });
                return prices;
            } catch (error) {
                console.error(`Error fetching historical for ${symbol}:`, error);
                if (forceRefresh) throw error;

                const cached = await readCachedMarketRowSafely(symbol);
                if (cached?.history && typeof cached.history === 'object') {
                    return cached.history as Record<string, number>;
                }
                return {};
            } finally {
                inFlightMap.delete(key);
            }
        })();

        inFlightMap.set(key, promise);
        return await promise;
    }

    private static get dailyUnadjustedCache() {
        if (!(globalThis as any)._marketDailyUnadjustedCache) {
            (globalThis as any)._marketDailyUnadjustedCache = new Map<string, { data: Record<string, number>, fromTime: number, timestamp: number }>();
        }
        return (globalThis as any)._marketDailyUnadjustedCache as Map<string, { data: Record<string, number>, fromTime: number, timestamp: number }>;
    }

    private static DAILY_UNADJUSTED_TTL = 12 * 60 * 60 * 1000; // 12 Hours

    /**
     * Get full unadjusted daily history for a symbol from a start date with singleflight coalescing.
     * Essential for Portfolio Unitization so holdings split multipliers align with historical closing prices.
     */
    static async getDailyHistory(rawSymbol: string, fromDate?: Date, forceRefresh = false): Promise<Record<string, number>> {
        const symbol = canonicalizeMarketSymbol(rawSymbol);
        const defaultStart = new Date();
        defaultStart.setFullYear(defaultStart.getFullYear() - 10);
        const startDate = fromDate || defaultStart;
        const requestedFromTime = startDate.getTime();
        const cachedEntry = this.dailyUnadjustedCache.get(symbol);

        if (
            !forceRefresh &&
            cachedEntry &&
            (Date.now() - cachedEntry.timestamp < this.DAILY_UNADJUSTED_TTL) &&
            cachedEntry.fromTime <= requestedFromTime + 24 * 60 * 60 * 1000 &&
            Object.keys(cachedEntry.data).length > 0
        ) {
            if (isDemoMode() && fromDate) {
                const fromIso = startDate.toISOString().split('T')[0];
                const filtered: Record<string, number> = {};
                for (const [d, p] of Object.entries(cachedEntry.data)) {
                    if (d >= fromIso) filtered[d] = p;
                }
                return filtered;
            }
            return cachedEntry.data;
        }

        const inFlightMap = getInFlightMap<Record<string, number>>('_marketDailyInFlight');
        const dateBucket = startDate.toISOString().split('T')[0];
        const key = `${symbol}:${dateBucket}:${Boolean(forceRefresh)}`;
        if (inFlightMap.has(key)) {
            return await inFlightMap.get(key)!;
        }

        const promise = (async (): Promise<Record<string, number>> => {
            try {
                if (isDemoMode()) {
                    const cached = await readCachedMarketRowSafely(symbol);
                    if (cached?.history && typeof cached.history === 'object') {
                        const seedNow = cached.historyUpdatedAt ?? cached.marketTime ?? cached.lastUpdated ?? new Date();
                        const unadjusted = buildUnadjustedDemoHistory(
                            symbol,
                            cached.history as Record<string, number>,
                            new Date(seedNow)
                        );
                        const fromIso = startDate.toISOString().split('T')[0];
                        const filtered: Record<string, number> = {};
                        for (const [d, p] of Object.entries(unadjusted)) {
                            if (d >= fromIso) filtered[d] = p;
                        }
                        if (Object.keys(filtered).length > 0) {
                            this.dailyUnadjustedCache.set(symbol, {
                                data: unadjusted,
                                fromTime: 0,
                                timestamp: Date.now(),
                            });
                            return filtered;
                        }
                    }
                    return {};
                }

                if (isAmfiSymbol(symbol)) {
                    const schemeCode = extractAmfiSchemeCode(symbol);
                    if (!schemeCode) {
                        throw new Error(`Invalid AMFI symbol ${symbol}`);
                    }
                    const startMidnight = new Date(startDate);
                    startMidnight.setUTCHours(0, 0, 0, 0);
                    const startMidnightTime = startMidnight.getTime();

                    const entries = await fetchAmfiHistory(schemeCode, { forceRefresh });
                    const prices: Record<string, number> = {};
                    for (const entry of entries) {
                        const entryTime = new Date(`${entry.date}T00:00:00.000Z`).getTime();
                        if (Number.isFinite(entryTime) && entryTime >= startMidnightTime && entry.nav > 0) {
                            prices[entry.date] = entry.nav;
                        }
                    }

                    if (Object.keys(prices).length > 0) {
                        this.dailyUnadjustedCache.set(symbol, {
                            data: prices,
                            fromTime: startMidnightTime,
                            timestamp: Date.now(),
                        });
                    }
                    return prices;
                }

                const target = await resolveMarketTarget(symbol);
                if (target.isUlip && !target.fetchSymbol) {
                    const cached = await readCachedMarketRowSafely(symbol);
                    if (cached?.history && typeof cached.history === 'object') {
                        return cached.history as Record<string, number>;
                    }
                    return {};
                }
                const fetchSymbol = target.fetchSymbol!;

                const endDate = new Date();
                const queryOptions = {
                    period1: startDate,
                    period2: endDate,
                    interval: '1d' as const,
                    events: 'split'
                };

                const result = await apiThrottler.add(() => yahooFinance.chart(fetchSymbol, queryOptions)) as any;
                const quotes = result?.quotes || [];
                const splits = result?.events?.splits || {};

                const splitMap: Record<string, number> = {};
                if (splits && typeof splits === 'object') {
                    Object.values(splits).forEach((s: any) => {
                        let ratio = 1;
                        if (s.numerator && s.denominator) {
                            ratio = s.numerator / s.denominator;
                        }
                        let dObj: Date;
                        if (s.date instanceof Date) {
                            dObj = s.date;
                        } else if (typeof s.date === 'string') {
                            dObj = new Date(s.date);
                        } else {
                            dObj = new Date(s.date * 1000);
                        }
                        const d = dObj.toISOString().split('T')[0];
                        if (Number.isFinite(ratio) && ratio > 0) {
                            splitMap[d] = ratio;
                        }
                    });
                }

                const prices: Record<string, number> = {};
                let splitFactor = 1;
                const sortedQuotes = [...quotes].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

                for (const quote of sortedQuotes) {
                    const d = new Date(quote.date);
                    const dateStr = d.toISOString().split('T')[0];
                    let price = quote.close || quote.adjClose;

                    if (price && price > 0) {
                        price = price * splitFactor;
                        prices[dateStr] = price;
                    }

                    if (splitMap[dateStr]) {
                        splitFactor *= splitMap[dateStr];
                    }
                }

                if (Object.keys(prices).length > 0) {
                    this.dailyUnadjustedCache.set(symbol, {
                        data: prices,
                        fromTime: requestedFromTime,
                        timestamp: Date.now()
                    });
                }

                return prices;
            } catch (error) {
                console.error(`Error fetching daily history for ${symbol}:`, error);
                if (forceRefresh) throw error;

                if (cachedEntry && Object.keys(cachedEntry.data).length > 0) {
                    return cachedEntry.data;
                }

                const cached = await readCachedMarketRowSafely(symbol);
                if (cached?.history && typeof cached.history === 'object') {
                    return cached.history as Record<string, number>;
                }
                return {};
            } finally {
                inFlightMap.delete(key);
            }
        })();

        inFlightMap.set(key, promise);
        return await promise;
    }

    /**
     * Refresh all market data for symbols (Price, Profile, History)
     * Coalesced via singleflight and throttled through apiThrottler.
     */
    static async refreshMarketData(symbols: string | string[]): Promise<void> {
        if (isDemoMode()) return;
        const symbolList = Array.isArray(symbols)
            ? Array.from(new Set(symbols.map((s) => canonicalizeMarketSymbol(s)).filter(Boolean)))
            : (symbols ? [canonicalizeMarketSymbol(symbols)].filter(Boolean) : []);
        if (symbolList.length === 0) return;

        const inFlightMap = getInFlightMap<void>('_marketFullRefreshInFlight');
        const batchKey = symbolList.slice().sort().join(',');
        if (inFlightMap.has(batchKey)) {
            return await inFlightMap.get(batchKey)!;
        }

        const promise = (async () => {
            try {
                console.log(`Refreshing market data for ${symbolList.length} symbol(s)...`);
                const now = new Date();
                const startOfToday = new Date(now);
                startOfToday.setUTCHours(0, 0, 0, 0);

                type SymbolProcessSuccess = {
                    ok: true;
                    symbol: string;
                    isFundLike: boolean;
                    hasIssuerTopHoldings: boolean;
                    metadataResolved: boolean;
                    priceData: {
                        price: number;
                        change: number;
                        changePercent: number;
                        currency: string;
                        sector: string | undefined;
                        country: string | undefined;
                        sectorAllocations: any[];
                        countryAllocations: any[];
                        topHoldings: UnderlyingHoldingEntry[];
                        dividendRate: number | undefined;
                        dividendYield: number | undefined;
                        exDividendDate: Date | undefined;
                        estNextDividendAmount: number | undefined;
                        marketTime: Date;
                    };
                    history: Record<string, number>;
                };
                type SymbolProcessFailure = {
                    ok: false;
                    symbol: string;
                    error: unknown;
                };

                const existingHoldingsMap = new Map<string, UnderlyingHoldingEntry[]>();
                const existingRowMap = new Map<
                    string,
                    {
                        history?: Record<string, number>;
                        price?: number;
                        marketTime?: Date | string | null;
                    }
                >();
                const marketCacheRepo = prisma.marketDataCache as unknown as {
                    findMany?: (args: any) => Promise<
                        Array<{
                            symbol: string;
                            topHoldings?: unknown;
                            history?: unknown;
                            price?: unknown;
                            marketTime?: Date | string | null;
                        }>
                    >;
                };
                if (typeof marketCacheRepo?.findMany === 'function') {
                    try {
                        const existingRows = await marketCacheRepo.findMany({
                            where: { symbol: { in: symbolList } },
                            select: { symbol: true, topHoldings: true, history: true, price: true, marketTime: true },
                        });
                        for (const row of existingRows || []) {
                            if (!row?.symbol) continue;
                            if (Array.isArray(row.topHoldings)) {
                                existingHoldingsMap.set(row.symbol, sanitizeStoredHoldings(row.topHoldings));
                            }
                            existingRowMap.set(row.symbol, {
                                history: isNonEmptyPlainObject(row.history)
                                    ? (row.history as Record<string, number>)
                                    : undefined,
                                price:
                                    typeof row.price === 'number' && Number.isFinite(row.price) && row.price > 0
                                        ? row.price
                                        : undefined,
                                marketTime: row.marketTime ?? null,
                            });
                        }
                    } catch (err) {
                        console.warn('[MarketData] Failed to inspect existing topHoldings before refresh:', err);
                    }
                }

                const processSymbol = async (symbol: string): Promise<SymbolProcessSuccess | SymbolProcessFailure> => {
                    try {
                        if (isAmfiSymbol(symbol)) {
                            const schemeCode = extractAmfiSchemeCode(symbol);
                            if (!schemeCode) {
                                throw new Error(`Invalid AMFI symbol ${symbol}`);
                            }

                            let history: Record<string, number> = {};
                            let amfiCatalogWarmed = false;
                            try {
                                const entries = await fetchAmfiHistory(schemeCode, { forceRefresh: true });
                                amfiCatalogWarmed = true;
                                if (entries.length > 0) {
                                    const quotes = entries.map((entry) => ({
                                        date: new Date(`${entry.date}T00:00:00.000Z`),
                                        close: entry.nav,
                                    }));
                                    history = this.processHistory(quotes);
                                }
                            } catch (historyErr) {
                                const msg = historyErr instanceof Error ? historyErr.message : String(historyErr);
                                console.warn(`[MarketData] AMFI history fetch failed for ${symbol} (${msg}); continuing with quote refresh`);
                            }

                            const existingRow = existingRowMap.get(symbol);
                            const amfiQuote = await getAmfiQuote(symbol, {
                                forceRefresh: !amfiCatalogWarmed,
                                cachedHistory:
                                    Object.keys(history).length > 0
                                        ? history
                                        : existingRow?.history,
                                previousCloseHint:
                                    existingRow?.price !== undefined
                                        ? { price: existingRow.price, marketTime: existingRow.marketTime }
                                        : undefined,
                            });
                            if (!amfiQuote || amfiQuote.price <= 0) {
                                throw new Error(`Invalid or missing AMFI NAV for ${symbol}`);
                            }

                            const issuerAllocations = await resolveIssuerAllocations({
                                symbol,
                                fundName: amfiQuote.name,
                                quoteType: 'MUTUALFUND',
                                currency: 'INR',
                            });

                            const isSupportedIndianIssuer = AMFI_SUPPORTED_ISSUER_HINT_REGEX.test(amfiQuote.name);
                            if (issuerAllocations) {
                                console.log(
                                    `[MarketData] Resolved ${issuerAllocations.providerId} allocations for ${symbol}: ` +
                                    `${issuerAllocations.countryAllocations.length} countries` +
                                    (issuerAllocations.topHoldings?.length
                                        ? `, ${issuerAllocations.topHoldings.length} holdings`
                                        : '')
                                );
                            } else if (isSupportedIndianIssuer) {
                                console.warn(
                                    `[MarketData] No issuer allocations resolved for ${symbol} ` +
                                    `(name="${amfiQuote.name}", quoteType="MUTUALFUND")`
                                );
                            }

                            const resolvedSectorAllocations = issuerAllocations?.sectorAllocations ?? [];
                            const resolvedCountryAllocations = issuerAllocations?.countryAllocations ?? [];
                            const issuerTopHoldings = issuerAllocations?.topHoldings ?? [];
                            const cachedHasDirectIssuer = isDirectIssuerHoldingsList(
                                existingHoldingsMap.get(symbol) ?? []
                            );
                            const metadataResolved = !(
                                issuerAllocations === null &&
                                isSupportedIndianIssuer &&
                                !cachedHasDirectIssuer
                            );

                            return {
                                ok: true,
                                symbol,
                                isFundLike: true,
                                hasIssuerTopHoldings: issuerTopHoldings.length > 0,
                                metadataResolved,
                                priceData: {
                                    price: amfiQuote.price,
                                    change: amfiQuote.change,
                                    changePercent: amfiQuote.changePercent,
                                    currency: 'INR',
                                    sector: undefined,
                                    country: inferDefaultAmfiCountry(amfiQuote.name),
                                    sectorAllocations: resolvedSectorAllocations,
                                    countryAllocations: resolvedCountryAllocations,
                                    topHoldings: issuerTopHoldings,
                                    dividendRate: undefined,
                                    dividendYield: undefined,
                                    exDividendDate: undefined,
                                    estNextDividendAmount: undefined,
                                    marketTime: amfiQuote.marketTime,
                                },
                                history,
                            };
                        }

                        const target = await resolveMarketTarget(symbol);
                        if (target.isUlip && !target.fetchSymbol) {
                            if (!target.ulipRecord?.nav || target.ulipRecord.nav <= 0) {
                                throw new Error(`Invalid or missing ULIP NAV for ${symbol}`);
                            }
                            const fallback = buildFallbackUlipPriceData(target.ulipRecord, now);
                            return {
                                ok: true,
                                symbol,
                                isFundLike: true,
                                hasIssuerTopHoldings: false,
                                metadataResolved: true,
                                priceData: {
                                    price: fallback.price,
                                    change: fallback.change,
                                    changePercent: fallback.changePercent,
                                    currency: 'INR',
                                    sector: undefined,
                                    country: fallback.country,
                                    sectorAllocations: [],
                                    countryAllocations: fallback.countryAllocations,
                                    topHoldings: [],
                                    dividendRate: undefined,
                                    dividendYield: undefined,
                                    exDividendDate: undefined,
                                    estNextDividendAmount: undefined,
                                    marketTime: fallback.marketTime,
                                },
                                history: existingRowMap.get(symbol)?.history ?? {},
                            };
                        }

                        const fetchSymbol = target.fetchSymbol!;
                        const quote = await apiThrottler.add(() => yahooFinance.quoteSummary(
                            fetchSymbol,
                            { modules: ['price', 'summaryProfile', 'summaryDetail', 'topHoldings', 'calendarEvents', 'defaultKeyStatistics'] },
                            { validateResult: false }
                        )) as any;

                        const p = quote?.price;
                        const rawPrice = p?.regularMarketPrice;
                        if (typeof rawPrice !== 'number' || !Number.isFinite(rawPrice) || rawPrice <= 0) {
                            throw new Error(`Invalid or missing quote price for ${symbol}`);
                        }

                        const profile = quote.summaryProfile || {};
                        const holdings = quote.topHoldings || {};
                        const calendar = quote.calendarEvents || {};
                        const detail = quote.summaryDetail || {};
                        const keyStats = quote.defaultKeyStatistics || {};
                        const quoteType: string | undefined = p.quoteType;
                        const fundName: string | undefined = target.ulipRecord?.name || p.longName || p.shortName;
                        const currency: string = target.isUlip ? 'INR' : (p.currency || 'USD');

                        let dividendRate = firstPositive(
                            detail.dividendRate,
                            detail.trailingAnnualDividendRate
                        );
                        let dividendYield = firstPositive(
                            detail.dividendYield,
                            detail.yield,
                            detail.trailingAnnualDividendYield,
                            keyStats.yield
                        );

                        if (!dividendRate && dividendYield && rawPrice > 0) {
                            dividendRate = rawPrice * dividendYield;
                        }
                        if (!dividendYield && dividendRate && rawPrice > 0) {
                            dividendYield = dividendRate / rawPrice;
                        }

                        const isFundLike = target.isUlip || isFundLikeAsset(quoteType, profile.country, fundName);
                        const issuerAllocations = isFundLike && !target.isUlip
                            ? await resolveIssuerAllocations({
                                  symbol: fetchSymbol,
                                  fundName,
                                  quoteType,
                                  currency,
                              })
                            : null;

                        if (issuerAllocations) {
                            console.log(
                                `[MarketData] Resolved ${issuerAllocations.providerId} allocations for ${symbol}: ` +
                                `${issuerAllocations.countryAllocations.length} countries` +
                                (issuerAllocations.topHoldings?.length
                                    ? `, ${issuerAllocations.topHoldings.length} holdings`
                                    : '')
                            );
                        } else if (!target.isUlip && isFundLike && fundName && /\b(ishares|blackrock|vanguard|bmo|td|cibc|uti|aditya\s+birla|absl)\b/i.test(fundName)) {
                            console.warn(
                                `[MarketData] No issuer allocations resolved for ${symbol} ` +
                                `(name="${fundName}", quoteType="${quoteType ?? ''}")`
                            );
                        }

                        const yahooSectorAllocations = Array.isArray(holdings.sectorWeightings)
                            ? holdings.sectorWeightings
                            : [];
                        const resolvedSectorAllocations =
                            yahooSectorAllocations.length > 0
                                ? yahooSectorAllocations
                                : (issuerAllocations?.sectorAllocations ?? []);

                        const inferredFundCountry =
                            isFundLike && !profile.country
                                ? inferSingleCountryFromFundName(fundName) ??
                                  (target.isUlip ? inferDefaultIndianFundCountry(fundName) : null)
                                : null;
                        const resolvedCountry = profile.country ?? inferredFundCountry ?? undefined;
                        const baseCountryAllocations = issuerAllocations?.countryAllocations ?? [];
                        const resolvedCountryAllocations =
                            target.isUlip && baseCountryAllocations.length === 0 && resolvedCountry === 'India'
                                ? [{ India: 1 }]
                                : baseCountryAllocations;

                        const issuerTopHoldings = issuerAllocations?.topHoldings ?? [];
                        const yahooTopHoldings = isFundLike ? extractYahooTopHoldings(holdings.holdings) : [];
                        const hasIssuerTopHoldings = issuerTopHoldings.length > 0;
                        const resolvedTopHoldings = hasIssuerTopHoldings ? issuerTopHoldings : yahooTopHoldings;

                        const priceData: SymbolProcessSuccess['priceData'] = {
                            price: rawPrice,
                            change: typeof p.regularMarketChange === 'number' && Number.isFinite(p.regularMarketChange) ? p.regularMarketChange : 0,
                            changePercent: typeof p.regularMarketChangePercent === 'number' && Number.isFinite(p.regularMarketChangePercent) ? p.regularMarketChangePercent : 0,
                            currency,
                            sector: profile.sector,
                            country: resolvedCountry,
                            sectorAllocations: resolvedSectorAllocations,
                            countryAllocations: resolvedCountryAllocations,
                            topHoldings: resolvedTopHoldings,
                            dividendRate,
                            dividendYield,
                            exDividendDate: parseOptionalMarketDate(calendar.exDividendDate),
                            estNextDividendAmount: undefined,
                            marketTime: parseMarketTime(p.regularMarketTime, now),
                        };

                        if (
                            shouldEstimateDividends(symbol, quoteType) &&
                            (!priceData.dividendRate || !priceData.exDividendDate || priceData.exDividendDate < startOfToday || !priceData.estNextDividendAmount)
                        ) {
                            const details = await estimateDividendDetails(fetchSymbol, { rollForwardTo: startOfToday });
                            if (details) {
                                if (!priceData.dividendRate && details.trailingAnnualRate) {
                                    priceData.dividendRate = details.trailingAnnualRate;
                                    if (!priceData.dividendYield && priceData.price > 0) {
                                        priceData.dividendYield = details.trailingAnnualRate / priceData.price;
                                    }
                                }
                                if (details.nextDate && (!priceData.exDividendDate || priceData.exDividendDate < startOfToday)) {
                                    priceData.exDividendDate = details.nextDate;
                                }
                                if (details.nextAmount) {
                                    priceData.estNextDividendAmount = details.nextAmount;
                                }
                            }
                        }

                        const endDate = new Date();
                        const startDate = new Date();
                        startDate.setFullYear(startDate.getFullYear() - 20);
                        startDate.setDate(startDate.getDate() - 7);

                        const queryOptions = {
                            period1: startDate,
                            period2: endDate,
                            interval: '1d' as const,
                        };

                        const chartResult = await apiThrottler.add(() => yahooFinance.chart(fetchSymbol, queryOptions)) as any;
                        const quotes = chartResult?.quotes || [];
                        const history = this.processHistory(quotes);

                        return { ok: true, symbol, isFundLike, hasIssuerTopHoldings, metadataResolved: true, priceData, history };
                    } catch (error) {
                        console.error(`Error processing market data for ${symbol}:`, error);
                        return { ok: false, symbol, error };
                    }
                };

                const results = await Promise.all(symbolList.map(symbol => processSymbol(symbol)));
                const validResults = results.filter((r): r is SymbolProcessSuccess => r.ok);
                const failedResults = results.filter((r): r is SymbolProcessFailure => !r.ok);

                if (validResults.length > 0) {
                    const upserts = validResults.map(({ symbol, isFundLike, hasIssuerTopHoldings, metadataResolved, priceData, history }) => {
                        const hasHistory = Object.keys(history).length > 0 || (!isAmfiSymbol(symbol) && !isUlipSymbol(symbol));
                        const updateFields: Record<string, any> = {
                            price: priceData.price,
                            change: priceData.change,
                            changePercent: priceData.changePercent,
                            currency: priceData.currency,
                            sector: priceData.sector,
                            country: priceData.country,
                            dividendRate: priceData.dividendRate,
                            dividendYield: priceData.dividendYield,
                            exDividendDate: priceData.exDividendDate,
                            estNextDividendAmount: priceData.estNextDividendAmount,
                            marketTime: priceData.marketTime,
                            lastUpdated: now
                        };
                        if (metadataResolved) {
                            updateFields.metadataUpdatedAt = now;
                        }
                        if (hasHistory) {
                            updateFields.history = history;
                            updateFields.historyUpdatedAt = now;
                        }
                        if (priceData.sectorAllocations.length > 0 || !isFundLike) {
                            updateFields.sectorAllocations = priceData.sectorAllocations;
                        }
                        if (priceData.countryAllocations.length > 0 || !isFundLike) {
                            updateFields.countryAllocations = priceData.countryAllocations;
                        }

                        const existingHoldings = existingHoldingsMap.get(symbol) ?? [];
                        const cachedHasDirectIssuer = isDirectIssuerHoldingsList(existingHoldings);
                        if (hasIssuerTopHoldings) {
                            updateFields.topHoldings = priceData.topHoldings;
                        } else if (cachedHasDirectIssuer) {
                            console.log(
                                `[MarketData] Preserving ${existingHoldings.length} cached direct-issuer holdings for ${symbol} (skipping Yahoo Top 10 overwrite)`
                            );
                        } else if (priceData.topHoldings.length > 0) {
                            updateFields.topHoldings = priceData.topHoldings;
                        } else if (!isFundLike) {
                            updateFields.topHoldings = [];
                        }

                        const createFields: Record<string, any> = {
                            symbol,
                            price: priceData.price,
                            change: priceData.change,
                            changePercent: priceData.changePercent,
                            currency: priceData.currency,
                            sector: priceData.sector,
                            country: priceData.country,
                            sectorAllocations: priceData.sectorAllocations,
                            countryAllocations: priceData.countryAllocations,
                            topHoldings: priceData.topHoldings,
                            dividendRate: priceData.dividendRate,
                            dividendYield: priceData.dividendYield,
                            exDividendDate: priceData.exDividendDate,
                            estNextDividendAmount: priceData.estNextDividendAmount,
                            marketTime: priceData.marketTime,
                            lastUpdated: now
                        };
                        if (metadataResolved) {
                            createFields.metadataUpdatedAt = now;
                        }
                        if (hasHistory) {
                            createFields.history = history;
                            createFields.historyUpdatedAt = now;
                        }

                        return prisma.marketDataCache.upsert({
                            where: { symbol },
                            update: updateFields as any,
                            create: createFields as any,
                        });
                    });

                    await prisma.$transaction(upserts);
                    invalidateMarketCaches({
                        symbols: validResults.map(r => r.symbol),
                        clearIntraday: true,
                        clearDailyUnadjusted: true,
                    });
                    console.log(`Market data refreshed for ${validResults.length} symbol(s)`);
                }

                if (validResults.length === 0 && failedResults.length > 0) {
                    throw failedResults[0].error instanceof Error
                        ? failedResults[0].error
                        : new Error(String(failedResults[0].error || 'Failed to refresh market data'));
                }
            } catch (error) {
                console.error(`Error refreshing market data for symbols:`, error);
                throw error;
            } finally {
                inFlightMap.delete(batchKey);
            }
        })();

        inFlightMap.set(batchKey, promise);
        await promise;
    }

    /**
     * Efficiently upserts ONLY current price, change, currency, and marketTime in chunked batches.
     * Creates missing cache rows cleanly while preserving existing metadata/history columns on update.
     * Deduplicates concurrent overlapping calls per symbol so overlapping cron/SWR/manual runs
     * never fire duplicate Yahoo quote requests.
     */
    static async refreshPriceOnly(symbols: string | string[]): Promise<number> {
        if (isDemoMode()) return 0;
        const rawList = Array.isArray(symbols) ? symbols : [symbols];
        const symbolList = Array.from(
            new Set(
                rawList
                    .map((s) => (typeof s === 'string' ? canonicalizeMarketSymbol(s) : ''))
                    .filter(Boolean)
            )
        );
        if (symbolList.length === 0) return 0;

        interface SymbolFlightDeferred {
            promise: Promise<boolean>;
            resolve: (updated: boolean) => void;
            reject: (err: unknown) => void;
        }

        const inFlightMap = getInFlightMap<boolean>('_marketPriceOnlySymbolInFlight');
        const waitPromises: Array<Promise<boolean>> = [];
        const toFetch: string[] = [];
        const claimed = new Map<string, SymbolFlightDeferred>();

        for (const sym of symbolList) {
            const existing = inFlightMap.get(sym);
            if (existing) {
                waitPromises.push(existing);
                continue;
            }

            let resolve!: (updated: boolean) => void;
            let reject!: (err: unknown) => void;
            const promise = new Promise<boolean>((res, rej) => {
                resolve = res;
                reject = rej;
            });
            // Prevent unhandled rejection crashes if an earlier chunk aborts before later chunks run.
            promise.catch(() => {});

            inFlightMap.set(sym, promise);
            claimed.set(sym, { promise, resolve, reject });
            waitPromises.push(promise);
            toFetch.push(sym);
        }

        if (toFetch.length > 0) {
            const batchSize = Math.max(1, getMarketConfig().incrementalBatchSize);
            const amfiToFetch = toFetch.filter(isAmfiSymbol);
            const yahooToFetch = toFetch.filter((s) => !isAmfiSymbol(s));

            const settleDeferred = (sym: string, updated: boolean) => {
                const deferred = claimed.get(sym);
                if (deferred) {
                    inFlightMap.delete(sym);
                    claimed.delete(sym);
                    deferred.resolve(updated);
                }
            };

            const rejectDeferred = (sym: string, err: unknown) => {
                const deferred = claimed.get(sym);
                if (deferred) {
                    inFlightMap.delete(sym);
                    claimed.delete(sym);
                    deferred.reject(err);
                }
            };

            if (amfiToFetch.length > 0) {
                try {
                    try {
                        await getAmfiCatalog();
                    } catch {
                        // Pre-warm best effort; getAmfiQuote falls back to MFAPI per symbol on AMFI outages.
                    }

                    const cachedRowBySymbol = new Map<
                        string,
                        {
                            history?: Record<string, number>;
                            price?: number;
                            marketTime?: Date | string | null;
                        }
                    >();
                    const marketCacheRepo = prisma.marketDataCache as unknown as {
                        findMany?: (args: any) => Promise<
                            Array<{
                                symbol: string;
                                history?: unknown;
                                price?: unknown;
                                marketTime?: Date | string | null;
                            }>
                        >;
                    };
                    if (typeof marketCacheRepo?.findMany === 'function') {
                        try {
                            const rows = await marketCacheRepo.findMany({
                                where: { symbol: { in: amfiToFetch } },
                                select: { symbol: true, history: true, price: true, marketTime: true },
                            });
                            for (const row of rows || []) {
                                if (!row?.symbol) continue;
                                cachedRowBySymbol.set(row.symbol, {
                                    history: isNonEmptyPlainObject(row.history)
                                        ? (row.history as Record<string, number>)
                                        : undefined,
                                    price:
                                        typeof row.price === 'number' && Number.isFinite(row.price) && row.price > 0
                                            ? row.price
                                            : undefined,
                                    marketTime: row.marketTime ?? null,
                                });
                            }
                        } catch (historyReadErr) {
                            console.warn('[MarketData] Failed to read cached AMFI history during price refresh:', historyReadErr);
                        }
                    }

                    const quotePairs = await Promise.all(
                        amfiToFetch.map(async (sym) => {
                            try {
                                const cachedRow = cachedRowBySymbol.get(sym);
                                const q = await getAmfiQuote(sym, {
                                    cachedHistory: cachedRow?.history ?? null,
                                    previousCloseHint:
                                        cachedRow?.price !== undefined
                                            ? { price: cachedRow.price, marketTime: cachedRow.marketTime }
                                            : undefined,
                                });
                                return { sym, q };
                            } catch {
                                return { sym, q: null };
                            }
                        })
                    );

                    const now = new Date();
                    const amfiUpdatedSymbols: string[] = [];
                    const upserts = quotePairs
                        .filter((pair): pair is { sym: string; q: NonNullable<typeof pair.q> } =>
                            Boolean(pair.q && Number.isFinite(pair.q.price) && pair.q.price > 0)
                        )
                        .map(({ sym, q }) => {
                            amfiUpdatedSymbols.push(sym);
                            const mergedHistory = mergeAmfiNavIntoCachedHistory(
                                cachedRowBySymbol.get(sym)?.history,
                                q.navDate,
                                q.price
                            );
                            const updateData: Record<string, any> = {
                                price: q.price,
                                change: q.change,
                                changePercent: q.changePercent,
                                currency: 'INR',
                                marketTime: q.marketTime,
                                lastUpdated: now,
                            };
                            if (mergedHistory) {
                                updateData.history = mergedHistory;
                            }
                            return prisma.marketDataCache.upsert({
                                where: { symbol: sym },
                                update: updateData,
                                create: {
                                    symbol: sym,
                                    price: q.price,
                                    change: q.change,
                                    changePercent: q.changePercent,
                                    currency: 'INR',
                                    marketTime: q.marketTime,
                                    lastUpdated: now,
                                },
                            });
                        });

                    if (upserts.length > 0) {
                        await prisma.$transaction(upserts);
                        invalidateMarketCaches({ symbols: amfiUpdatedSymbols });
                    }

                    const updatedSet = new Set(amfiUpdatedSymbols.map((s) => s.toUpperCase()));
                    for (const sym of amfiToFetch) {
                        settleDeferred(sym, updatedSet.has(sym.toUpperCase()));
                    }
                } catch (amfiErr) {
                    for (const sym of amfiToFetch) {
                        rejectDeferred(sym, amfiErr);
                    }
                }
            }

            try {
                // Partition ULIP symbols into Yahoo-backed fetch symbols (deduped) and fallback NAV entries.
                const fetchToStorageSymbols = new Map<string, string[]>();
                const uniqueFetchSymbols: string[] = [];
                const seenFetchUpper = new Set<string>();
                const ulipFallbackOps: Array<{ storageSymbol: string; record: UlipFundRecord }> = [];

                const resolvedTargets = await Promise.all(
                    yahooToFetch.map(async (sym) => ({ sym, target: await resolveMarketTarget(sym) }))
                );
                for (const { sym, target } of resolvedTargets) {
                    if (target.isUlip && !target.fetchSymbol) {
                        if (target.ulipRecord?.nav && target.ulipRecord.nav > 0) {
                            ulipFallbackOps.push({ storageSymbol: sym, record: target.ulipRecord });
                        }
                        continue;
                    }
                    const fetchSym = target.fetchSymbol ?? sym;
                    const fetchUpper = fetchSym.toUpperCase();
                    const list = fetchToStorageSymbols.get(fetchUpper);
                    if (list) {
                        list.push(sym);
                    } else {
                        fetchToStorageSymbols.set(fetchUpper, [sym]);
                    }
                    if (!seenFetchUpper.has(fetchUpper)) {
                        seenFetchUpper.add(fetchUpper);
                        uniqueFetchSymbols.push(fetchSym);
                    }
                }

                if (ulipFallbackOps.length > 0) {
                    const now = new Date();
                    const updatedFallbackSymbols: string[] = [];
                    const fallbackUpserts = ulipFallbackOps.map(({ storageSymbol, record }) => {
                        const fb = buildFallbackUlipPriceData(record, now);
                        updatedFallbackSymbols.push(storageSymbol);
                        return prisma.marketDataCache.upsert({
                            where: { symbol: storageSymbol },
                            update: {
                                price: fb.price,
                                change: fb.change,
                                changePercent: fb.changePercent,
                                currency: 'INR',
                                marketTime: fb.marketTime,
                                lastUpdated: now,
                            },
                            create: {
                                symbol: storageSymbol,
                                price: fb.price,
                                change: fb.change,
                                changePercent: fb.changePercent,
                                currency: 'INR',
                                country: fb.country,
                                countryAllocations: fb.countryAllocations,
                                marketTime: fb.marketTime,
                                lastUpdated: now,
                            },
                        });
                    });
                    await prisma.$transaction(fallbackUpserts);
                    invalidateMarketCaches({ symbols: updatedFallbackSymbols });
                    for (const sym of updatedFallbackSymbols) {
                        settleDeferred(sym, true);
                    }
                }

                for (let i = 0; i < uniqueFetchSymbols.length; i += batchSize) {
                    const chunk = uniqueFetchSymbols.slice(i, i + batchSize);
                    const quoteArg = !Array.isArray(symbols) && chunk.length === 1 && uniqueFetchSymbols.length === 1
                        ? chunk[0]
                        : chunk;

                    const result = await apiThrottler.add(() =>
                        yahooFinance.quote(quoteArg as any, {}, { validateResult: false })
                    );
                    const quotes: any[] = !result ? [] : (Array.isArray(result) ? result : [result]);

                    const now = new Date();
                    const validQuotes = quotes.filter(
                        (q) =>
                            q &&
                            typeof q.symbol === 'string' &&
                            q.symbol.trim().length > 0 &&
                            typeof q.regularMarketPrice === 'number' &&
                            Number.isFinite(q.regularMarketPrice) &&
                            q.regularMarketPrice > 0
                    );

                    const chunkUpdatedSymbols: string[] = [];
                    if (validQuotes.length > 0) {
                        const upserts = validQuotes.flatMap((q) => {
                            const fetchedSym = q.symbol.trim();
                            const targets = fetchToStorageSymbols.get(fetchedSym.toUpperCase()) ?? [fetchedSym];
                            const change = typeof q.regularMarketChange === 'number' && Number.isFinite(q.regularMarketChange)
                                ? q.regularMarketChange
                                : 0;
                            const changePercent = typeof q.regularMarketChangePercent === 'number' && Number.isFinite(q.regularMarketChangePercent)
                                ? q.regularMarketChangePercent
                                : 0;
                            const parsedMarketTime = q.regularMarketTime
                                ? parseMarketTime(q.regularMarketTime, now)
                                : undefined;

                            return targets.map((storageSym) => {
                                chunkUpdatedSymbols.push(storageSym);
                                const isUlip = isUlipSymbol(storageSym);
                                const currency = isUlip ? 'INR' : q.currency;
                                const updateData: Record<string, any> = {
                                    price: q.regularMarketPrice,
                                    change,
                                    changePercent,
                                    lastUpdated: now,
                                };
                                if (parsedMarketTime) {
                                    updateData.marketTime = parsedMarketTime;
                                }
                                if (currency) {
                                    updateData.currency = currency;
                                }

                                return prisma.marketDataCache.upsert({
                                    where: { symbol: storageSym },
                                    update: updateData,
                                    create: {
                                        symbol: storageSym,
                                        price: q.regularMarketPrice,
                                        change,
                                        changePercent,
                                        currency: currency || 'USD',
                                        marketTime: parsedMarketTime ?? now,
                                        lastUpdated: now,
                                    }
                                });
                            });
                        });

                        await prisma.$transaction(upserts);
                        invalidateMarketCaches({ symbols: chunkUpdatedSymbols });
                    }

                    const updatedUpper = new Set(chunkUpdatedSymbols.map((s) => s.toUpperCase()));
                    for (const fetchSym of chunk) {
                        const targets = fetchToStorageSymbols.get(fetchSym.toUpperCase()) ?? [fetchSym];
                        for (const storageSym of targets) {
                            settleDeferred(storageSym, updatedUpper.has(storageSym.toUpperCase()));
                        }
                    }
                }
            } catch (err) {
                for (const sym of yahooToFetch) {
                    rejectDeferred(sym, err);
                }
            } finally {
                for (const sym of toFetch) {
                    settleDeferred(sym, false);
                }
            }
        }

        const outcomes = await Promise.all(waitPromises);
        return outcomes.filter(Boolean).length;
    }

    static async getIntradayHistory(symbol: string): Promise<Record<string, number>> {
        const prices: Record<string, number> = {};
        try {
            const list = await this.getIntradayPrices(symbol);
            list.forEach(p => {
                const d = new Date(p.date).toISOString();
                prices[d] = p.value;
            });
        } catch (error) {
            console.error(`[MarketData] Failed to get intraday history for ${symbol}`, error);
        }
        return prices;
    }

    private static get intradayCache() {
        if (!(globalThis as any)._marketIntradayCache) {
            (globalThis as any)._marketIntradayCache = new Map<string, { data: { date: string, value: number }[], timestamp: number }>();
        }
        return (globalThis as any)._marketIntradayCache as Map<string, { data: { date: string, value: number }[], timestamp: number }>;
    }

    private static INTRADAY_TTL = 5 * 60 * 1000; // 5 Minutes

    /**
     * Fetches 15m intraday series for a symbol with 5-minute caching and singleflight coalescing.
     */
    static async getIntradayPrices(rawSymbol: string): Promise<{ date: string, value: number }[]> {
        const symbol = canonicalizeMarketSymbol(rawSymbol);
        if (isAmfiSymbol(symbol) || isUlipSymbol(symbol) || isKnownUlipYahooSymbol(symbol)) {
            return [];
        }

        const now = Date.now();
        const cached = this.intradayCache.get(symbol);

        if (cached && (now - cached.timestamp < this.INTRADAY_TTL)) {
            return cached.data;
        }

        if (isDemoMode()) {
            const row = await readCachedMarketRowSafely(symbol);
            if (!row || !row.price || row.price <= 0) {
                return [];
            }
            const data = generateDemoIntradaySeries(symbol, row.price, row.change || 0);
            this.intradayCache.set(symbol, { data, timestamp: Date.now() });
            return data;
        }

        const inFlightMap = getInFlightMap<{ date: string, value: number }[]>('_marketIntradayInFlight');
        if (inFlightMap.has(symbol)) {
            return await inFlightMap.get(symbol)!;
        }

        const promise = (async (): Promise<{ date: string, value: number }[]> => {
            try {
                const startDate = new Date();
                startDate.setDate(startDate.getDate() - 5);

                const queryOptions = {
                    period1: startDate,
                    interval: '15m' as const,
                    includePrePost: false
                };

                const result = await apiThrottler.add(() => yahooFinance.chart(symbol, queryOptions)) as any;
                const quotes = result?.quotes || [];

                const data = quotes
                    .filter((q: any) => q.date && (q.close || q.open))
                    .map((q: any) => ({
                        date: new Date(q.date).toISOString(),
                        value: q.close || q.open
                    }));

                this.intradayCache.set(symbol, { data, timestamp: Date.now() });
                return data;
            } finally {
                inFlightMap.delete(symbol);
            }
        })();

        inFlightMap.set(symbol, promise);
        return await promise;
    }
}

// Register background SWR price flusher dynamically on MarketDataService so tests mocking refreshPriceOnly intercept it.
registerBackgroundPriceRunner((batch) => MarketDataService.refreshPriceOnly(batch));
