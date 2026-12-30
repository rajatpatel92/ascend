import { NextResponse, NextRequest } from 'next/server';
/* eslint-disable @typescript-eslint/no-explicit-any */
import { prisma } from '@/lib/prisma';
import { MarketDataService } from '@/lib/market-data';
import { calculateXIRR, Transaction } from '@/lib/xirr';
import { calculatePortfolioCAGR } from '@/lib/cagr';
import { calculateLookThrough } from '@/lib/look-through';
import {
    analyzeDividendHistory,
    buildPerShareDividendEventsFromActivities,
    type PortfolioActivityLike
} from '@/lib/dividend-estimator';
import { ACTIVE_QUANTITY_EPSILON, buildBehaviorMap, normalizeActivityType } from '@/lib/activity-helpers';
import { calculateHoldingDayChange } from '@/lib/day-change';
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { auth } from '@/auth';
import { requireAuth } from '@/lib/api-auth';
import { getCacheVersions } from '@/lib/cache-invalidation';
import { getEffectivePriceTtlMs } from '@/lib/market-hours';
import { getThrottlerSnapshot, isSyncActive } from '@/lib/sync-state';
import { checkDemoRateLimit } from '@/lib/demo-mode';
import { backfillMissingActivityFxRates, loadHistoricalUsdFxLookup } from '@/lib/fx-historical';
import { replayTaxLotsAndCostBasis, type TaxLotAccountMeta } from '@/lib/tax-lots';
import { buildTaxStatusMap } from '@/lib/contribution-limits';
import { classifyAccountTaxStatus } from '@/lib/rebalance-extensions';
import {
    assertAccountAccess,
    buildAccountOwnerWhere,
    buildActivityOwnerWhere,
    filterActivitiesByOwnerScope,
    resolveAccessibleOwnerScope,
} from '@/lib/household-scope';
import {
    computeAccountCashBalances,
    summarizeTrackedCashDisplay,
    type CashLedgerAccountInput,
} from '@/lib/cash-ledger';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';

const SUPPORTED_CURRENCY_CODES = new Set(SUPPORTED_CURRENCIES.map((c) => c.code));

export const dynamic = 'force-dynamic';

interface PortfolioCacheEntry {
    timestamp: number;
    data: unknown;
}

const PORTFOLIO_SERVER_CACHE_TTL_MS = 60_000;
const MAX_PORTFOLIO_CACHE_ENTRIES = 16;

function getPortfolioSummaryCache(): Map<string, PortfolioCacheEntry> {
    const g = globalThis as typeof globalThis & {
        _portfolioSummaryCache?: Map<string, PortfolioCacheEntry>;
    };
    if (!g._portfolioSummaryCache) {
        g._portfolioSummaryCache = new Map<string, PortfolioCacheEntry>();
    }
    return g._portfolioSummaryCache;
}

export async function GET(request: NextRequest) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(request, 'portfolio-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const rawCurrency = searchParams.get('currency');
        const targetCurrency = rawCurrency ? rawCurrency.trim().toUpperCase() : 'USD';
        if (!SUPPORTED_CURRENCY_CODES.has(targetCurrency)) {
            return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
        }
        const investmentTypes = (searchParams.get('investmentTypes') || '').split(',').map(s => s.trim()).filter(Boolean);
        const accountTypes = (searchParams.get('accountTypes') || '').split(',').map(s => s.trim()).filter(Boolean);
        const includeHoldings = searchParams.get('includeHoldings') === 'true';

        // 1. Resolve owner scope and fetch activities, activity types, account types, accounts, and users in parallel
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const activityOwnerWhere = buildActivityOwnerWhere(scope);
        const accountOwnerWhere = buildAccountOwnerWhere(scope);
        const prismaAnyInit = prisma as unknown as {
            accountType?: { findMany?: () => Promise<Array<{ name: string; currency?: string; taxStatus?: string | null }>> };
            systemSetting?: { findUnique?: (args: { where: { key: string }; select: { value: true } }) => Promise<{ value: string } | null> };
            account?: {
                findMany?: (args: unknown) => Promise<
                    Array<
                        CashLedgerAccountInput & {
                            isActive?: boolean;
                            platform?: { name?: string } | null;
                            ownerships?: Array<{ ownerId: string; ownershipPercent?: number | null }>;
                        }
                    >
                >;
            };
        };
        const [rawAllActivities, activityTypes, users, configuredAccountTypes, rawAllAccounts, merOverrideSetting] = await Promise.all([
            prisma.activity.findMany({
                ...(activityOwnerWhere ? { where: activityOwnerWhere as any } : {}),
                include: {
                    investment: true,
                    platform: true,
                    account: {
                        include: {
                            ownerships: {
                                include: {
                                    owner: true,
                                },
                            },
                        },
                    },
                },
                orderBy: { date: 'asc' }
            }),
            prisma.activityType.findMany(),
            prisma.user.findMany(),
            typeof prismaAnyInit.accountType?.findMany === 'function'
                ? prismaAnyInit.accountType.findMany()
                : Promise.resolve([]),
            typeof prismaAnyInit.account?.findMany === 'function'
                ? prismaAnyInit.account.findMany({
                      ...(accountOwnerWhere ? { where: accountOwnerWhere } : {}),
                      include: {
                          platform: true,
                          ownerships: { select: { ownerId: true, ownershipPercent: true } },
                      },
                  })
                : Promise.resolve([]),
            typeof prismaAnyInit.systemSetting?.findUnique === 'function'
                ? prismaAnyInit.systemSetting.findUnique({
                      where: { key: 'mer_overrides_v1' },
                      select: { value: true },
                  }).catch(() => null)
                : Promise.resolve(null),
        ]);
        const merOverridesMap: Record<string, number> = {};
        if (merOverrideSetting?.value) {
            try {
                const parsed = JSON.parse(merOverrideSetting.value);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    for (const [k, v] of Object.entries(parsed)) {
                        const sym = k.trim().toUpperCase();
                        const num = Number(v);
                        if (sym && Number.isFinite(num) && num >= 0 && num <= 0.25) {
                            merOverridesMap[sym] = num;
                        }
                    }
                }
            } catch {
                // Ignore malformed setting JSON
            }
        }
        const merKeyPart = Object.entries(merOverridesMap)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => `${k}:${v}`)
            .join(',');
        const allActivities = filterActivitiesByOwnerScope(rawAllActivities, scope);
        const scopedCashAccounts = (Array.isArray(rawAllAccounts) ? rawAllAccounts : []).filter(
            (acc) =>
                (scope.unrestricted || assertAccountAccess(acc, scope, 'READ')) &&
                (accountTypes.length === 0 || (acc.type ? accountTypes.includes(acc.type) : false))
        );
        const includeCashForFilter =
            investmentTypes.length === 0 || investmentTypes.some((t) => t.toUpperCase() === 'CASH');
        const cashMap = includeCashForFilter
            ? computeAccountCashBalances(scopedCashAccounts, allActivities)
            : new Map();
        const cashKeyPart = Array.from(cashMap.values())
            .filter((e) => e.tracked)
            .map((e) => {
                const sortedBalances = Object.entries(e.balancesByCurrency)
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([cur, amt]) => `${cur}:${(Number(amt) || 0).toFixed(4)}`)
                    .join(',');
                return `${e.accountId}:${e.anchorDate || ''}:${sortedBalances}`;
            })
            .sort()
            .join('|');
        const taxStatusMap = buildTaxStatusMap(Array.isArray(configuredAccountTypes) ? configuredAccountTypes : []);

        const ttlInfo = getEffectivePriceTtlMs();
        const versions = getCacheVersions();
        const hasBatchMarketLookup = typeof (MarketDataService as unknown as { getPortfolioBatch?: unknown }).getPortfolioBatch === 'function';

        const latestActTs = allActivities.reduce((max, a) => {
            const t = Math.max(
                a.date ? new Date(a.date).getTime() || 0 : 0,
                (a as any).updatedAt ? new Date((a as any).updatedAt).getTime() || 0 : 0
            );
            return t > max ? t : max;
        }, 0);

        const summaryCacheKey = `${scope.scopeKey}|${targetCurrency}|${investmentTypes.slice().sort().join(',')}|${accountTypes.slice().sort().join(',')}|${includeHoldings}|v${versions.marketDataVersion}_${versions.portfolioMutationVersion}|${allActivities.length}|${latestActTs}|${cashKeyPart}|${merKeyPart}`;
        if (hasBatchMarketLookup) {
            const cache = getPortfolioSummaryCache();
            const cachedEntry = cache.get(summaryCacheKey);
            const effectiveCacheTtl = Math.min(PORTFOLIO_SERVER_CACHE_TTL_MS, ttlInfo.ttlMs);
            if (cachedEntry && Date.now() - cachedEntry.timestamp < effectiveCacheTtl) {
                const throttler = getThrottlerSnapshot();
                const cachedObj = cachedEntry.data as Record<string, any>;
                return NextResponse.json({
                    ...cachedObj,
                    syncStatus: cachedObj?.syncStatus
                        ? {
                            ...cachedObj.syncStatus,
                            isRefreshing: isSyncActive(),
                            throttledUntil: throttler.isRateLimited ? throttler.resetTime : null,
                        }
                        : cachedObj?.syncStatus,
                });
            }
        }

        // Apply Filters (exclude pure cash rows from security holdings loop)
        const behaviorMap = buildBehaviorMap(activityTypes);
        const getOrderRank = (rawType: string): number => {
            const norm = normalizeActivityType(rawType);
            const beh = behaviorMap.get(rawType) || behaviorMap.get(norm) || 'NEUTRAL';
            if (norm === 'TRANSFER_OUT') return 5;
            if (norm === 'TRANSFER_IN') return 6;
            if (beh === 'ADD') return norm === 'DRIP' ? 1 : 0;
            if (beh === 'SPLIT') return 2;
            if (beh === 'PHANTOM_DIST') return 3;
            if (beh === 'ROC') return 4;
            if (beh === 'REMOVE') return 7;
            return 8;
        };

        let activities = allActivities
            .filter(
                (a): a is typeof a & { investment: NonNullable<typeof a.investment> } =>
                    Boolean(a.investment && a.investmentId !== null)
            )
            .map((a, idx) => ({ a, idx, day: a.date ? new Date(a.date).toISOString().slice(0, 10) : '', rank: getOrderRank(a.type) }))
            .sort((x, y) => {
                if (x.day !== y.day) return x.day.localeCompare(y.day);
                if (x.rank !== y.rank) return x.rank - y.rank;
                return x.idx - y.idx;
            })
            .map((x) => x.a);
        if (investmentTypes.length > 0) {
            activities = activities.filter(a => investmentTypes.includes(a.investment.type));
        }
        if (accountTypes.length > 0) {
            activities = activities.filter(a => a.account && accountTypes.includes(a.account.type));
        }

        // Display Name mapping
        const userMap = new Map<string, string>();
        users.forEach(u => {
            if (u.name) {
                userMap.set(u.username.toLowerCase(), u.name);
            }
        });

        // 2. Calculate holdings
        const holdingsMap = new Map<string, {
            quantity: number,
            investment: any,
            lastActivityCurrency: string,
            platforms: Map<string, number>,
            accounts: Map<string, { accountId: string | null, name: string, quantity: number, platformName: string, accountType: string, costBasis: number, lifetimeDividends: number, dividendsYTD: number, realizedGain: number, cashFlows: Transaction[], firstBuyDate: Date | null }>,
            appliedSplits: Set<string>,
            rawActivities: PortfolioActivityLike[]
        }>();

        const currentUtcYear = new Date().getUTCFullYear();

        for (const activity of activities) {
            const symbol = activity.investment.symbol;
            if (!holdingsMap.has(symbol)) {
                holdingsMap.set(symbol, {
                    quantity: 0,
                    investment: activity.investment,
                    lastActivityCurrency: activity.currency || activity.investment?.currencyCode || 'USD',
                    platforms: new Map(),
                    accounts: new Map(),
                    appliedSplits: new Set(),
                    rawActivities: []
                });
            }

            const current = holdingsMap.get(symbol)!;
            if (activity.currency) {
                current.lastActivityCurrency = activity.currency;
            }
            current.rawActivities.push({
                type: activity.type,
                date: activity.date,
                quantity: activity.quantity,
                price: activity.price,
                fee: activity.fee,
                accountId: activity.accountId
            });

            const platformName = activity.platform?.name || 'Unknown';
            let accountName = activity.account?.name || 'Unassigned';
            const displayName = userMap.get(accountName.toLowerCase());
            if (displayName) {
                accountName = displayName;
            }
            const accountType = activity.account?.type || 'Unassigned';
            const normalizedActType = normalizeActivityType(activity.type);
            const behavior = behaviorMap.get(activity.type) || behaviorMap.get(normalizedActType) || 'NEUTRAL';
            const absQty = Math.abs(activity.quantity);
            const amount = absQty * activity.price;
            const fee = activity.fee || 0;

            if (behavior === 'SPLIT') {
                const multiplier = absQty;
                if (multiplier > 0) {
                    const dayKey = new Date(activity.date).toISOString().split('T')[0];
                    if (activity.accountId) {
                        for (const [accKey, aData] of current.accounts.entries()) {
                            if (aData.accountId === activity.accountId && aData.quantity > 0) {
                                const dedupKey = `${dayKey}:${accKey}:${multiplier}`;
                                if (!current.appliedSplits.has(dedupKey)) {
                                    current.appliedSplits.add(dedupKey);
                                    aData.quantity *= multiplier;
                                }
                            }
                        }
                    } else {
                        const hasUnassignedShares = Array.from(current.accounts.values()).some(
                            aData => !aData.accountId && aData.quantity > 0
                        );
                        for (const [accKey, aData] of current.accounts.entries()) {
                            if (hasUnassignedShares && aData.accountId) continue;
                            if (aData.quantity > 0) {
                                const dedupKey = `${dayKey}:${accKey}:${multiplier}`;
                                if (!current.appliedSplits.has(dedupKey)) {
                                    current.appliedSplits.add(dedupKey);
                                    aData.quantity *= multiplier;
                                }
                            }
                        }
                    }
                }
                continue;
            }

            // Generate Unique Key for Account aggregation
            const accountKey = `${accountName}:${accountType}:${platformName}`;

            // Get account data or init
            let acc = current.accounts.get(accountKey);
            if (!acc) {
                acc = { accountId: activity.accountId || null, name: accountName, quantity: 0, platformName, accountType, costBasis: 0, lifetimeDividends: 0, dividendsYTD: 0, realizedGain: 0, cashFlows: [], firstBuyDate: null };
                current.accounts.set(accountKey, acc);
            } else if (!acc.accountId && activity.accountId) {
                acc.accountId = activity.accountId;
            }

            if (behavior === 'ADD') {
                // Cost Basis Addition: (Qty * Price) + Fee
                const cost = (absQty * activity.price) + fee;
                acc.quantity += absQty;
                acc.costBasis += cost;
                acc.cashFlows.push({ amount: -(amount + fee), date: activity.date });

                // Track First Buy Date
                if (!acc.firstBuyDate || new Date(activity.date) < new Date(acc.firstBuyDate)) {
                    acc.firstBuyDate = activity.date;
                }

            } else if (behavior === 'REMOVE') {
                const proportion = acc.quantity > 0 ? Math.min(1, absQty / acc.quantity) : 0;
                const costToRemove = acc.costBasis * proportion;

                // Realized Gain: (Proceeds) - (Cost of these specific shares)
                const realized = (amount - fee) - costToRemove;
                acc.realizedGain += realized;

                acc.quantity = Math.max(0, acc.quantity - absQty);
                if (acc.quantity < 1e-9) acc.quantity = 0;
                acc.costBasis = Math.max(0, acc.costBasis - costToRemove);
                acc.cashFlows.push({ amount: (amount - fee), date: activity.date });

            } else if (normalizedActType === 'DIVIDEND') {
                // Dividends are cash inflows for the account
                const netDiv = Math.max(0, amount - fee);
                acc.cashFlows.push({ amount: netDiv, date: activity.date });
                acc.lifetimeDividends += netDiv;

                if (new Date(activity.date).getUTCFullYear() === currentUtcYear) {
                    acc.dividendsYTD += netDiv;
                }
            }
        }

        // Derive symbol & platform quantities cleanly from account positions and clamp float dust
        for (const holding of holdingsMap.values()) {
            let symbolQty = 0;
            holding.platforms.clear();

            for (const acc of holding.accounts.values()) {
                if (acc.quantity <= ACTIVE_QUANTITY_EPSILON) {
                    acc.quantity = 0;
                    acc.costBasis = 0;
                } else {
                    symbolQty += acc.quantity;
                    holding.platforms.set(
                        acc.platformName,
                        (holding.platforms.get(acc.platformName) || 0) + acc.quantity
                    );
                }
            }

            holding.quantity = symbolQty <= ACTIVE_QUANTITY_EPSILON ? 0 : symbolQty;
        }

        // 3. Fetch market data and calculate totals
        let totalValue = 0;
        let totalCostBasis = 0; // Track total cost basis
        let totalDayChange = 0;
        let totalRealizedGain = 0;
        const allocationByType: Record<string, number> = {};
        const allocationByPlatform: Record<string, number> = {};
        const allocationByAccount: Record<string, { value: number, platformName: string }> = {};
        const allocationByAccountType: Record<string, number> = {};
        const allocationByAsset: { name: string; value: number }[] = [];
        const constituents: any[] = [];
        const upcomingDividends: any[] = [];
        let dividendsYTD = 0;
        let totalLifetimeDividends = 0;
        let projectedDividends = 0;

        // Global Cash Flows for Portfolio XIRR
        const portfolioCashFlows: Transaction[] = [];
        let globalFirstBuyDate: Date | null = null;
        const nowGlobal = new Date();
        const date1YGlobal = new Date(nowGlobal); date1YGlobal.setFullYear(nowGlobal.getFullYear() - 1);

        const fxWarningSet = new Set<string>();
        const fxToUsdPromiseCache = new Map<string, Promise<number>>();
        const getRateToUSD = (cur: string): Promise<number> => {
            if (!cur || cur === 'USD') return Promise.resolve(1);
            const existing = fxToUsdPromiseCache.get(cur);
            if (existing) return existing;
            const promise = MarketDataService.getExchangeRate(cur, 'USD')
                .then((r) => {
                    if (r && r > 0) return r;
                    fxWarningSet.add(`${cur} -> USD`);
                    return 1;
                })
                .catch(() => {
                    fxWarningSet.add(`${cur} -> USD`);
                    return 1;
                });
            fxToUsdPromiseCache.set(cur, promise);
            return promise;
        };

        const activeSymbols = Array.from(holdingsMap.entries())
            .filter(([, h]) => h.quantity > ACTIVE_QUANTITY_EPSILON)
            .map(([sym]) => sym);

        const batchData =
            hasBatchMarketLookup && activeSymbols.length > 0
                ? await MarketDataService.getPortfolioBatch(activeSymbols, { includeHoldings })
                : null;

        // ... (Market Data Fetching Loop) ...
        // Process Assets (Batched)
        const processHolding = async ([symbol, data]: [string, any]) => {
            try {
                const hasActiveHolding = data.quantity > ACTIVE_QUANTITY_EPSILON;

                // Calculate accurate Cost Basis, Realized Gains, and Dividends from Accounts map
                let costBasis = 0;
                let realizedGainNative = 0;
                let localDividendsYTD = 0;
                let localLifetimeDividends = 0;

                for (const acc of data.accounts.values()) {
                    costBasis += acc.costBasis;
                    realizedGainNative += acc.realizedGain;
                    localDividendsYTD += acc.dividendsYTD;
                    localLifetimeDividends += acc.lifetimeDividends;
                }

                // 1. Fetch Market Data & History ONLY for active positions (using prefetched batch when available)
                const [marketData, historicalPrices] = hasActiveHolding
                    ? batchData
                        ? [
                            batchData.prices.get(symbol) ?? null,
                            batchData.histories.get(symbol) ?? ({} as Record<string, number>)
                        ]
                        : await Promise.all([
                            MarketDataService.getPrice(symbol),
                            MarketDataService.getHistoricalPrices(symbol)
                        ])
                    : [null, {} as Record<string, number>];

                const price = marketData?.price || 0;
                let regularMarketChange = marketData?.regularMarketChange || 0;
                let regularMarketChangePercent = marketData?.regularMarketChangePercent || 0;
                const currency = marketData?.currency || data.investment?.currencyCode || data.lastActivityCurrency || 'USD';

                // 24-Hour Rule: If data is older than 24h, show 0 change
                if (marketData?.regularMarketTime) {
                    const dataTime = new Date(marketData.regularMarketTime).getTime();
                    const nowTime = new Date().getTime();
                    const diffHours = (nowTime - dataTime) / (1000 * 60 * 60);

                    if (diffHours > 24) {
                        regularMarketChange = 0;
                        regularMarketChangePercent = 0;
                    }
                }

                // Get exchange rate only if active OR holding has realized gain / dividend history
                const needsFxConversion =
                    currency !== 'USD' &&
                    (hasActiveHolding || localLifetimeDividends > 0 || Math.abs(realizedGainNative) > 0.01);
                const rateToUSD = needsFxConversion ? await getRateToUSD(currency) : 1;

                // 2. Calculate Cost Basis & Cash Flows from already-collected date-sorted rawActivities
                const symbolCashFlows: Transaction[] = [];
                const symbolActivities: PortfolioActivityLike[] = data.rawActivities;
                let firstBuyDate: Date | null = null;

                // Process Activities for Cash Flows
                for (const activity of symbolActivities) {
                    const absQty = Math.abs(activity.quantity);
                    const amount = absQty * activity.price;
                    const fee = activity.fee || 0;
                    const actNormType = normalizeActivityType(activity.type);
                    const behavior = behaviorMap.get(activity.type) || behaviorMap.get(actNormType) || 'NEUTRAL';
                    const actDate = activity.date instanceof Date ? activity.date : new Date(activity.date);

                    if (behavior === 'ADD') {
                        symbolCashFlows.push({ amount: -(amount + fee), date: actDate });
                        if (!firstBuyDate || actDate < firstBuyDate) {
                            firstBuyDate = actDate;
                        }
                    } else if (behavior === 'REMOVE') {
                        symbolCashFlows.push({ amount: (amount - fee), date: actDate });
                    } else if (actNormType === 'DIVIDEND') {
                        const netAmount = amount - fee;
                        symbolCashFlows.push({ amount: netAmount, date: actDate });
                    }
                }

                const avgBuyPrice = hasActiveHolding ? costBasis / data.quantity : 0;
                const value = hasActiveHolding ? data.quantity * price : 0;
                const dayChange = hasActiveHolding
                    ? calculateHoldingDayChange({
                        quantity: data.quantity,
                        price,
                        regularMarketChange,
                        regularMarketTime: marketData?.regularMarketTime,
                        activities: symbolActivities,
                        behaviorMap,
                        now: nowGlobal,
                    })
                    : 0;

                // Add Current Value as "Inflow" for XIRR
                if (hasActiveHolding) {
                    symbolCashFlows.push({ amount: value, date: new Date() });
                }

                // XIRR Calculation
                let xirr = null;
                // Calculate period start dates
                const now = new Date();
                const date1W = new Date(now); date1W.setDate(now.getDate() - 7);
                const date1M = new Date(now); date1M.setMonth(now.getMonth() - 1);
                const date1Y = new Date(now); date1Y.setFullYear(now.getFullYear() - 1);
                const dateYTD = new Date(now.getFullYear(), 0, 1);

                const resolvedFirstBuyDate = firstBuyDate ?? new Date();

                if (resolvedFirstBuyDate <= date1Y) {
                    xirr = calculateXIRR(symbolCashFlows);
                }

                // Historical Changes
                const calculateChange = (oldPrice: number, periodStartDate: Date) => {
                    if (!oldPrice || resolvedFirstBuyDate > periodStartDate) return null;
                    const change = price - oldPrice;
                    return {
                        absolute: change * data.quantity,
                        percent: (change / oldPrice) * 100
                    };
                };

                const change1W = calculateChange(historicalPrices['1W'], date1W);
                const change1M = calculateChange(historicalPrices['1M'], date1M);
                const change1Y = calculateChange(historicalPrices['1Y'], date1Y);
                const changeYTD = calculateChange(historicalPrices['YTD'], dateYTD);

                const inceptionChange = {
                    absolute: value - costBasis,
                    percent: costBasis > 0 ? ((value - costBasis) / costBasis) * 100 : 0
                };

                // Upcoming Dividends (only for currently held positions with a positive estimated payout)
                let upcomingDividend = null;
                const startOfToday = new Date(now);
                startOfToday.setUTCHours(0, 0, 0, 0);
                const cutoff = new Date(startOfToday);
                cutoff.setUTCDate(cutoff.getUTCDate() + 45); // Next 45 days (~1.5 months)

                const marketExDate = marketData?.exDividendDate ? new Date(marketData.exDividendDate) : null;
                const hasDeclaredFutureExDate = Boolean(marketExDate && !Number.isNaN(marketExDate.getTime()) && marketExDate >= startOfToday);
                const hasMarketFutureExDateInWindow = Boolean(hasDeclaredFutureExDate && marketExDate! <= cutoff);
                const hasMarketDividendRate = Boolean(marketData?.dividendRate && marketData.dividendRate > 0);
                const hasMarketNextAmount = Boolean(marketData?.estNextDividendAmount && marketData.estNextDividendAmount > 0);

                // # Reason: If Yahoo Finance omits dividend data or lags behind (common for Canadian money-market
                // ETFs like ZMMK.TO), infer cadence, annual run-rate, and next payout from recorded DIVIDEND activities.
                const needsActivityFallback = hasActiveHolding && (!hasMarketDividendRate || !hasDeclaredFutureExDate || !hasMarketNextAmount);
                const activityDivEvents = needsActivityFallback
                    ? buildPerShareDividendEventsFromActivities(data.rawActivities, behaviorMap)
                    : [];
                const localDivEstimate = activityDivEvents.length > 0
                    ? analyzeDividendHistory(activityDivEvents, {
                        now: startOfToday,
                        filterLastYearFromNow: true,
                        rollForward: true,
                        annualizeShortHistory: true
                    })
                    : undefined;

                const effectiveDividendRate = hasMarketDividendRate
                    ? marketData!.dividendRate!
                    : (localDivEstimate?.annualizedRate || localDivEstimate?.trailingAnnualRate || 0);
                const effectiveDividendYield = (marketData?.dividendYield && marketData.dividendYield > 0)
                    ? marketData.dividendYield
                    : (effectiveDividendRate > 0 && price > 0 ? effectiveDividendRate / price : 0);

                if (hasActiveHolding) {
                    if (hasMarketFutureExDateInWindow && marketExDate) {
                        const estimatedAmountPerShare = hasMarketNextAmount
                            ? marketData!.estNextDividendAmount!
                            : (localDivEstimate?.nextAmount && localDivEstimate.nextAmount > 0
                                ? localDivEstimate.nextAmount
                                : effectiveDividendRate / 4);
                        const estimatedAmountUSD = estimatedAmountPerShare * data.quantity * rateToUSD;

                        if (estimatedAmountUSD > 0) {
                            upcomingDividend = {
                                symbol,
                                exDate: marketExDate.toISOString(),
                                rate: effectiveDividendRate,
                                quantity: data.quantity,
                                estimatedAmount: estimatedAmountUSD,
                                isEstimated: false
                            };
                        }
                    } else if (!hasDeclaredFutureExDate && localDivEstimate?.nextDate) {
                        const estExDate = localDivEstimate.nextDate;
                        if (estExDate >= startOfToday && estExDate <= cutoff) {
                            const estimatedAmountPerShare =
                                (localDivEstimate.nextAmount && localDivEstimate.nextAmount > 0)
                                    ? localDivEstimate.nextAmount
                                    : effectiveDividendRate / 4;
                            const estimatedAmountUSD = estimatedAmountPerShare * data.quantity * rateToUSD;

                            if (estimatedAmountUSD > 0) {
                                upcomingDividend = {
                                    symbol,
                                    exDate: estExDate.toISOString(),
                                    rate: effectiveDividendRate,
                                    quantity: data.quantity,
                                    estimatedAmount: estimatedAmountUSD,
                                    isEstimated: true
                                };
                            }
                        }
                    }
                }

                return {
                    success: true,
                    symbol,
                    marketData,
                    data,
                    price,
                    rateToUSD,
                    value,
                    costBasis,
                    dayChange,
                    valueUSD: hasActiveHolding ? value * rateToUSD : 0,
                    costBasisUSD: hasActiveHolding ? costBasis * rateToUSD : 0,
                    dayChangeUSD: hasActiveHolding ? dayChange * rateToUSD : 0,
                    symbolCashFlows,
                    dividendsYTD: localDividendsYTD * rateToUSD,
                    lifetimeDividends: localLifetimeDividends * rateToUSD,
                    projectedDividends: ((hasActiveHolding && effectiveDividendRate > 0) ? (effectiveDividendRate * data.quantity) : 0) * rateToUSD,
                    constituent: (hasActiveHolding || localLifetimeDividends > 0 || Math.abs(realizedGainNative) > 0.01) ? {
                        symbol,
                        name: data.investment.name,
                        type: data.investment.type,
                        quantity: data.quantity,
                        price,
                        avgPrice: avgBuyPrice,
                        bookValue: costBasis,
                        value,
                        rateToUSD,
                        currency,
                        sector: marketData?.sector || null,
                        country: marketData?.country || null,
                        sectorAllocations: marketData?.sectorAllocations || null,
                        countryAllocations: marketData?.countryAllocations || null,
                        topHoldings: includeHoldings ? (marketData?.topHoldings || null) : undefined,
                        expenseRatio:
                            Object.prototype.hasOwnProperty.call(merOverridesMap, symbol.toUpperCase())
                                ? merOverridesMap[symbol.toUpperCase()]
                                : typeof marketData?.expenseRatio === 'number'
                                  ? marketData.expenseRatio
                                  : null,
                        expenseRatioSource:
                            Object.prototype.hasOwnProperty.call(merOverridesMap, symbol.toUpperCase())
                                ? 'OVERRIDE'
                                : typeof marketData?.expenseRatio === 'number'
                                  ? 'AUTO'
                                  : null,
                        fundDomicile: marketData?.fundDomicile || null,
                        dayChange: {
                            absolute: dayChange,
                            percent: regularMarketChangePercent
                        },
                        change1W,
                        change1M,
                        change1Y,
                        changeYTD,
                        inceptionChange,
                        xirr,
                        dividendYield: effectiveDividendYield,
                        lifetimeDividends: localLifetimeDividends * rateToUSD,
                        lifetimeDividendsNative: localLifetimeDividends,
                        dividendsYTD: localDividendsYTD * rateToUSD,
                        dividendsYTDNative: localDividendsYTD,
                        realizedGain: realizedGainNative * rateToUSD,
                        accountTypes: Array.from(new Set(Array.from((data.accounts as Map<string, any>).values()).map((a: any) => a.accountType || 'Unassigned'))),
                        accountNames: Array.from(new Set(Array.from((data.accounts as Map<string, any>).entries()).map(([k, a]: [string, any]) => a.name || k.split(':')[0] || 'Unassigned'))),

                        accountsBreakdown: Object.fromEntries(
                            Array.from((data.accounts as Map<string, any>).entries())
                                .filter(([, val]: [string, any]) => val.quantity > ACTIVE_QUANTITY_EPSILON || val.lifetimeDividends > 0 || Math.abs(val.realizedGain) > 0.01)
                                .map(([key, val]: [string, any]) => {
                                    // Prefer explicit name stored on account entry, fallback to composite key prefix
                                    const accName = val.name || key.split(':')[0] || 'Unassigned';

                                    // Calculate Account XIRR
                                    // Add current value as final inflow
                                    const isAccountActive = val.quantity > ACTIVE_QUANTITY_EPSILON;
                                    const accountValueUSD = isAccountActive ? val.quantity * price * rateToUSD : 0;
                                    const finalCashFlows = isAccountActive
                                        ? [...val.cashFlows, { amount: val.quantity * price, date: new Date() }]
                                        : [...val.cashFlows];
                                    // Note: val.cashFlows are in native currency. 
                                    // calculateXIRR expects consistent currency.
                                    // Since all history is native, we use native final value for XIRR calc.
                                    const accXirr = calculateXIRR(finalCashFlows);

                                    return [key, {
                                        name: accName, // Explicit Account Name
                                        quantity: val.quantity,
                                        value: accountValueUSD, // USD
                                        costBasis: val.costBasis * rateToUSD, // USD
                                        // Native Values for accurate reconstruction
                                        valueNative: isAccountActive ? val.quantity * price : 0,
                                        costBasisNative: val.costBasis,
                                        lifetimeDividends: val.lifetimeDividends * rateToUSD,
                                        lifetimeDividendsNative: val.lifetimeDividends,
                                        dividendsYTD: val.dividendsYTD * rateToUSD,
                                        dividendsYTDNative: val.dividendsYTD,
                                        realizedGain: val.realizedGain * rateToUSD,
                                        realizedGainNative: val.realizedGain,
                                        accountType: val.accountType || 'Unassigned',
                                        platformName: val.platformName,
                                        xirr: accXirr,
                                        firstBuyDate: val.firstBuyDate
                                    }];
                                })
                        )
                    } : null,
                    upcomingDividend,
                    firstBuyDate: resolvedFirstBuyDate
                };

            } catch (error) {
                console.error(`Error processing asset ${symbol}:`, error);
                return { success: false, symbol };
            }
        };

        const holdingsEntries = Array.from(holdingsMap.entries());
        const results: any[] = [];
        const batchSize = 15;

        // Execute Batches
        for (let i = 0; i < holdingsEntries.length; i += batchSize) {
            const batch = holdingsEntries.slice(i, i + batchSize);
            const batchResults = await Promise.all(batch.map(processHolding));
            results.push(...batchResults);
        }

        // 3b. Resolve target currency FX rate and run batched historical trade-date FX + Tax-Lot replay
        let finalRate = 1;
        if (targetCurrency !== 'USD') {
            try {
                const r = await MarketDataService.getExchangeRate('USD', targetCurrency);
                if (r && r > 0) {
                    finalRate = r;
                } else {
                    fxWarningSet.add(`USD -> ${targetCurrency}`);
                }
            } catch {
                fxWarningSet.add(`USD -> ${targetCurrency}`);
            }
        }

        const currencySet = new Set<string>([targetCurrency]);
        for (const r of results) {
            if (r.success && r.currency) currencySet.add(String(r.currency).trim().toUpperCase());
        }
        for (const a of activities) {
            if (a.currency) currencySet.add(String(a.currency).trim().toUpperCase());
            if (a.investment?.currencyCode) currencySet.add(String(a.investment.currencyCode).trim().toUpperCase());
        }
        for (const entry of cashMap.values()) {
            if (!entry.tracked) continue;
            for (const [cur, amt] of Object.entries(entry.balancesByCurrency)) {
                if (Math.abs(Number(amt) || 0) > 1e-6) {
                    currencySet.add(cur.trim().toUpperCase());
                }
            }
        }
        const allCurrencies = Array.from(currencySet).filter(Boolean);

        const spotFromToUsdByCurrency: Record<string, number> = { USD: 1 };
        const spotUsdToCurrency: Record<string, number> = { USD: 1 };
        await Promise.all(
            allCurrencies.map(async (cur) => {
                if (cur === 'USD') return;
                if (cur === targetCurrency && finalRate > 0) {
                    spotUsdToCurrency[cur] = finalRate;
                    spotFromToUsdByCurrency[cur] = 1 / finalRate;
                    return;
                }
                const rateToUsd = fxToUsdPromiseCache.has(cur)
                    ? await fxToUsdPromiseCache.get(cur)!
                    : await getRateToUSD(cur);
                const safeRateToUsd = rateToUsd && rateToUsd > 0 ? rateToUsd : 1;
                spotFromToUsdByCurrency[cur] = safeRateToUsd;
                spotUsdToCurrency[cur] = 1 / safeRateToUsd;
            })
        );

        const fxLookup = await loadHistoricalUsdFxLookup(prisma as any, allCurrencies, spotUsdToCurrency);

        const currentPricesBySymbol = new Map<string, { price: number; currency: string }>();
        const currentRatesToTarget = new Map<string, number>();
        const currentRatesToUsd = new Map<string, number>();

        for (const cur of allCurrencies) {
            const toUsd = cur === 'USD' ? 1 : (spotFromToUsdByCurrency[cur] || 1);
            currentRatesToUsd.set(cur, toUsd);
            currentRatesToTarget.set(cur, cur === targetCurrency ? 1.0 : toUsd * finalRate);
        }

        for (const r of results) {
            if (!r.success || !r.symbol) continue;
            const cur = String(r.currency || r.data?.investment?.currencyCode || 'USD').trim().toUpperCase();
            currentPricesBySymbol.set(r.symbol, { price: r.price || 0, currency: cur });
            if (!currentRatesToTarget.has(cur)) {
                const toUsd = cur === 'USD' ? 1 : (r.rateToUSD || spotFromToUsdByCurrency[cur] || 1);
                currentRatesToUsd.set(cur, toUsd);
                currentRatesToTarget.set(cur, cur === targetCurrency ? 1.0 : toUsd * finalRate);
            }
        }

        const accountMetaById = new Map<string, TaxLotAccountMeta>();
        for (const a of allActivities) {
            const acc = a.account as any;
            if (!acc || !a.accountId || accountMetaById.has(a.accountId)) continue;
            const rawOwnerships = Array.isArray(acc.ownerships) ? acc.ownerships : [];
            const ownerships = rawOwnerships
                .filter((o: any) => o && o.ownerId && Number.isFinite(Number(o.ownershipPercent)) && Number(o.ownershipPercent) > 0)
                .map((o: any) => ({
                    ownerId: o.ownerId,
                    ownerName: o.owner?.name || acc.name || 'Owner',
                    ownershipPercent: Number(o.ownershipPercent),
                    costBasisMethod: o.owner?.costBasisMethod || null,
                    taxJurisdiction: o.owner?.taxJurisdiction || null,
                }));
            accountMetaById.set(a.accountId, {
                id: a.accountId,
                name: acc.name || 'Unassigned',
                displayName: acc.displayName || null,
                type: acc.type || 'Unassigned',
                currency: acc.currency || 'USD',
                taxStatus: classifyAccountTaxStatus(acc.type || 'Unassigned', taxStatusMap, acc.currency || 'USD'),
                costBasisMethodOverride: acc.costBasisMethodOverride || null,
                ownerships: ownerships.length > 0 ? ownerships : undefined,
            });
        }

        const taxReplayActivities = activities.map((a) => ({
            id: a.id,
            type: a.type,
            date: a.date,
            quantity: a.quantity,
            price: a.price,
            fee: a.fee,
            currency: a.currency,
            accountId: a.accountId,
            platformId: a.platformId,
            platform: a.platform,
            account: a.account ? accountMetaById.get(a.accountId || '') || {
                id: (a.account as any).id || a.accountId || '',
                name: (a.account as any).name || 'Unassigned',
                displayName: (a.account as any).displayName || null,
                type: (a.account as any).type || 'Unassigned',
                currency: (a.account as any).currency || 'USD',
                taxStatus: classifyAccountTaxStatus((a.account as any).type || 'Unassigned', taxStatusMap, (a.account as any).currency || 'USD'),
                costBasisMethodOverride: (a.account as any).costBasisMethodOverride || null,
            } : null,
            investment: a.investment,
            fxRateToUsd: (a as any).fxRateToUsd ?? null,
            fxRateSource: (a as any).fxRateSource ?? null,
            lotSelection: (a as any).lotSelection ?? null,
        }));

        const taxReplayTarget = replayTaxLotsAndCostBasis({
            activities: taxReplayActivities,
            displayCurrency: targetCurrency,
            fxLookup,
            currentPricesBySymbol,
            spotUsdToDisplay: finalRate,
            spotFromToUsdByCurrency,
            currentRatesByCurrency: currentRatesToTarget,
            behaviorMap,
            accountMetaById,
            asOfDate: nowGlobal,
        });

        const taxReplayUsd =
            targetCurrency === 'USD'
                ? taxReplayTarget
                : replayTaxLotsAndCostBasis({
                      activities: taxReplayActivities,
                      displayCurrency: 'USD',
                      fxLookup,
                      currentPricesBySymbol,
                      spotUsdToDisplay: 1,
                      spotFromToUsdByCurrency,
                      currentRatesByCurrency: currentRatesToUsd,
                      behaviorMap,
                      accountMetaById,
                      asOfDate: nowGlobal,
                  });

        // Precompute historical-FX USD realized gain per (symbol, accountId) for accountsBreakdown
        const realizedUsdBySymbolAccount = new Map<string, number>();
        const realizedNativeBySymbolAccount = new Map<string, number>();
        for (const disp of taxReplayUsd.realizedDisposals) {
            const key = `${disp.symbol}|${disp.accountId || '__unassigned__'}`;
            realizedUsdBySymbolAccount.set(key, (realizedUsdBySymbolAccount.get(key) || 0) + disp.totalRealizedGainDisplay);
            realizedNativeBySymbolAccount.set(key, (realizedNativeBySymbolAccount.get(key) || 0) + disp.realizedGainNative);
        }

        // Fire-and-forget best-effort backfill (singleflight + 10m cooldown; strict no-op in DEMO_MODE)
        void backfillMissingActivityFxRates(prisma as any, allActivities, fxLookup, 50).catch(() => {});

        let latestDataTimestamp: Date | null = null;
        let totalValueTarget = 0;
        let totalCostBasisTarget = 0;
        let totalRealizedGainTarget = 0;
        let localUnrealizedGain = 0;
        let fxUnrealizedGain = 0;
        let localRealizedGain = 0;
        let fxRealizedGain = 0;
        const successfulSymbols = new Set<string>();

        // Aggregate Results
        for (const result of results) {
            if (!result.success || !result.data) continue;
            successfulSymbols.add(result.symbol);

            const {
                data,
                valueUSD,
                dayChangeUSD,
                symbolCashFlows,
                dividendsYTD: localDividendsYTD,
                lifetimeDividends: localLifetimeDividends,
                projectedDividends: localProjected,
                constituent,
                upcomingDividend,
                price,
                rateToUSD,
                marketData,
                firstBuyDate
            } = result;

            const taxSymTarget = taxReplayTarget.bySymbol.get(result.symbol);
            const taxSymUsd = taxReplayUsd.bySymbol.get(result.symbol);

            // Update timestamp tracking
            if (marketData && marketData.regularMarketTime) {
                const ts = new Date(marketData.regularMarketTime);

                if (!latestDataTimestamp || ts > latestDataTimestamp) {
                    latestDataTimestamp = ts;
                }
            }

            // Merge Cash Flows
            if (firstBuyDate && firstBuyDate <= date1YGlobal) {
                portfolioCashFlows.push(...symbolCashFlows);
            }
            if (firstBuyDate && (!globalFirstBuyDate || firstBuyDate < globalFirstBuyDate)) {
                globalFirstBuyDate = firstBuyDate;
            }

            // Sum Dividends
            dividendsYTD += localDividendsYTD;
            totalLifetimeDividends += localLifetimeDividends;
            projectedDividends += localProjected;

            const usdCostBasisHist = taxSymUsd ? taxSymUsd.costBasisDisplay : result.costBasisUSD;
            const usdRealizedHist = taxSymUsd ? taxSymUsd.realizedGainDisplay : (constituent?.realizedGain || 0);
            const targetCostBasisHist = taxSymTarget ? taxSymTarget.costBasisDisplay : (result.costBasisUSD * finalRate);
            const targetRealizedHist = taxSymTarget ? taxSymTarget.realizedGainDisplay : ((constituent?.realizedGain || 0) * finalRate);
            const symCurrency = String(constituent?.currency || result.currency || 'USD').trim().toUpperCase();
            const exactConversionRate = symCurrency === targetCurrency ? 1.0 : (rateToUSD || 1) * finalRate;

            totalRealizedGain += usdRealizedHist;

            if (constituent) {
                const activeValueTarget = data.quantity > ACTIVE_QUANTITY_EPSILON ? constituent.value * exactConversionRate : 0;
                constituent.costBasisUSD = data.quantity > ACTIVE_QUANTITY_EPSILON ? usdCostBasisHist : 0;
                constituent.bookValue = data.quantity > ACTIVE_QUANTITY_EPSILON && taxSymTarget
                    ? taxSymTarget.costBasisNative
                    : constituent.bookValue;
                constituent.avgPrice = data.quantity > ACTIVE_QUANTITY_EPSILON ? constituent.bookValue / data.quantity : 0;
                constituent.inceptionChange = {
                    absolute: activeValueTarget - targetCostBasisHist,
                    percent: targetCostBasisHist > 0 ? ((activeValueTarget - targetCostBasisHist) / targetCostBasisHist) * 100 : 0,
                };
                constituent.bookValueDisplay = data.quantity > ACTIVE_QUANTITY_EPSILON ? targetCostBasisHist : 0;
                constituent.bookValueTarget = data.quantity > ACTIVE_QUANTITY_EPSILON ? targetCostBasisHist : 0;
                constituent.realizedGain = usdRealizedHist;
                constituent.realizedGainDisplay = targetRealizedHist;
                constituent.realizedGainTarget = targetRealizedHist;
                constituent.realizedLocalGainDisplay = taxSymTarget?.realizedLocalGainDisplay ?? 0;
                constituent.realizedFxGainDisplay = taxSymTarget?.realizedFxGainDisplay ?? 0;
                constituent.localGainDisplay = data.quantity > ACTIVE_QUANTITY_EPSILON ? (taxSymTarget?.localGainDisplay ?? 0) : 0;
                constituent.fxGainDisplay = data.quantity > ACTIVE_QUANTITY_EPSILON ? (taxSymTarget?.fxGainDisplay ?? 0) : 0;
                constituent.totalGainDisplay = data.quantity > ACTIVE_QUANTITY_EPSILON ? (taxSymTarget?.totalGainDisplay ?? 0) : 0;
                constituent.avgAcqFxToDisplay = taxSymTarget?.avgAcqFxToDisplay ?? exactConversionRate;
                constituent.costBasisMethod = taxSymTarget?.primaryMethod ?? 'CRA_ACB';
                constituent.openLotCount = taxSymTarget?.openLotCount ?? 0;
                constituent.conversionRate = exactConversionRate;
                constituent.valueTarget = activeValueTarget;

                // Align per-account breakdown cost basis & realized gains directly with tax replay pools
                if (constituent.accountsBreakdown && typeof constituent.accountsBreakdown === 'object') {
                    const entries = Object.entries(constituent.accountsBreakdown as Record<string, any>);
                    const accountCountById = new Map<string, number>();
                    for (const [accKey] of entries) {
                        const accMeta = (data.accounts as Map<string, any>).get(accKey);
                        const accIdKey = accMeta?.accountId || '__unassigned__';
                        accountCountById.set(accIdKey, (accountCountById.get(accIdKey) || 0) + 1);
                    }
                    const totalQtyByAccId = new Map<string, number>();
                    for (const [accKey, entry] of entries) {
                        const accMeta = (data.accounts as Map<string, any>).get(accKey);
                        const accIdKey = accMeta?.accountId || '__unassigned__';
                        totalQtyByAccId.set(accIdKey, (totalQtyByAccId.get(accIdKey) || 0) + (entry.quantity || 0));
                    }

                    for (const [accKey, entry] of entries) {
                        const accMeta = (data.accounts as Map<string, any>).get(accKey);
                        const accIdKey = accMeta?.accountId || '__unassigned__';
                        const accLookupKey = `${result.symbol}|${accIdKey}`;
                        const shareWithinId =
                            (accountCountById.get(accIdKey) || 1) > 1 && (totalQtyByAccId.get(accIdKey) || 0) > 0
                                ? (entry.quantity || 0) / totalQtyByAccId.get(accIdKey)!
                                : 1;

                        const exactPoolCost = taxReplayUsd.accountCostBySymbolAccount.get(accLookupKey);
                        if (exactPoolCost) {
                            entry.costBasis = exactPoolCost.costBasisDisplay * shareWithinId;
                            entry.costBasisNative = exactPoolCost.costBasisNative * shareWithinId;
                        } else if ((entry.quantity || 0) <= ACTIVE_QUANTITY_EPSILON) {
                            entry.costBasis = 0;
                            entry.costBasisNative = 0;
                        }

                        if (realizedUsdBySymbolAccount.has(accLookupKey)) {
                            entry.realizedGain = realizedUsdBySymbolAccount.get(accLookupKey)! * shareWithinId;
                            entry.realizedGainNative = (realizedNativeBySymbolAccount.get(accLookupKey) || 0) * shareWithinId;
                        } else {
                            entry.realizedGain = 0;
                            entry.realizedGainNative = 0;
                        }
                    }
                }
            }

            if (data.quantity > ACTIVE_QUANTITY_EPSILON) {
                totalValue += valueUSD;
                totalCostBasis += usdCostBasisHist;
                totalDayChange += dayChangeUSD;
                const activeValueTarget = constituent ? constituent.valueTarget : valueUSD * finalRate;
                totalValueTarget += activeValueTarget;
                totalCostBasisTarget += targetCostBasisHist;
                localUnrealizedGain += taxSymTarget?.localGainDisplay ?? (activeValueTarget - targetCostBasisHist);
                fxUnrealizedGain += taxSymTarget?.fxGainDisplay ?? 0;

                // Allocation by Type
                const type = data.investment.type || 'EQUITY';
                allocationByType[type] = (allocationByType[type] || 0) + valueUSD;

                // Allocation by Platform
                for (const [platformName, qty] of data.platforms.entries()) {
                    if (qty > ACTIVE_QUANTITY_EPSILON) {
                        const platformValue = qty * price;
                        const platformValueUSD = platformValue * rateToUSD;
                        allocationByPlatform[platformName] = (allocationByPlatform[platformName] || 0) + platformValueUSD;
                    }
                }

                // Allocation by Account & Account Type
                for (const [accountKey, accData] of data.accounts.entries()) {
                    if (accData.quantity > ACTIVE_QUANTITY_EPSILON) {
                        const accountValue = accData.quantity * price;
                        const accountValueUSD = accountValue * rateToUSD;

                        const accountName = accData.name || accountKey.split(':')[0] || 'Unassigned';
                        const compositeKey = `${accountName} - ${accData.platformName}`;
                        const existing = allocationByAccount[compositeKey] || { value: 0, platformName: accData.platformName };
                        allocationByAccount[compositeKey] = {
                            value: existing.value + accountValueUSD,
                            platformName: accData.platformName
                        };

                        const accType = accData.accountType || 'Unassigned';
                        allocationByAccountType[accType] = (allocationByAccountType[accType] || 0) + accountValueUSD;
                    }
                }

                allocationByAsset.push({
                    name: result.symbol,
                    value: valueUSD
                });

                if (constituent) {
                    constituents.push(constituent);
                }
            } else if (
                constituent &&
                (constituent.lifetimeDividends > 0 ||
                    Math.abs(constituent.realizedGain) > 0.01 ||
                    Math.abs(targetRealizedHist) > 0.01)
            ) {
                constituents.push(constituent);
            }

            if (upcomingDividend) {
                upcomingDividends.push(upcomingDividend);
            }
        }

        // Sum realized gains across successful symbols only (includes CRA s.40(3) negative-ACB gains)
        for (const [sym, symSummary] of taxReplayTarget.bySymbol.entries()) {
            if (!successfulSymbols.has(sym)) continue;
            totalRealizedGainTarget += symSummary.realizedGainDisplay;
            localRealizedGain += symSummary.realizedLocalGainDisplay;
            fxRealizedGain += symSummary.realizedFxGainDisplay;
        }

        // Calculate Portfolio XIRR
        const portfolioXIRR = calculateXIRR(portfolioCashFlows);
        const isPortfolioYoungerThan1Y = globalFirstBuyDate ? globalFirstBuyDate > date1YGlobal : true;

        // Sort constituents by value (USD) desc
        constituents.sort((a, b) => (b.value * b.rateToUSD) - (a.value * a.rateToUSD));

        const allocationByTypeArray = Object.entries(allocationByType).map(([name, value]) => ({
            name,
            value
        })).sort((a, b) => b.value - a.value);

        const allocationByPlatformArray = Object.entries(allocationByPlatform).map(([name, value]) => ({
            name,
            value
        })).sort((a, b) => b.value - a.value);

        const allocationByAccountArray = Object.entries(allocationByAccount).map(([name, data]) => ({
            name,
            value: data.value,
            platformName: data.platformName
        })).sort((a, b) => b.value - a.value);

        const allocationByAccountTypeArray = Object.entries(allocationByAccountType).map(([name, value]) => ({
            name,
            value
        })).sort((a, b) => b.value - a.value);

        // Convert flow/allocation series to Target Currency; use exact historical-FX target values for holdings
        const totalLifetimeDividendsTarget = totalLifetimeDividends * finalRate;
        const totalDayChangeTarget = totalDayChange * finalRate;
        const dividendsYTDTarget = dividendsYTD * finalRate;
        const projectedDividendsTarget = projectedDividends * finalRate;

        const totalGrowthTarget =
            (totalValueTarget - totalCostBasisTarget) +
            totalLifetimeDividendsTarget +
            totalRealizedGainTarget;
        const totalGrowthPercent = totalCostBasisTarget > 0 ? (totalGrowthTarget / totalCostBasisTarget) * 100 : 0;
        const portfolioCAGR = isPortfolioYoungerThan1Y
            ? null
            : calculatePortfolioCAGR({
                totalCostBasis: totalCostBasisTarget,
                totalGrowth: totalGrowthTarget,
                firstBuyDate: globalFirstBuyDate,
                now: nowGlobal,
            });

        totalValue = totalValueTarget;
        totalCostBasis = totalCostBasisTarget;
        totalDayChange = totalDayChangeTarget;
        const totalGrowth = totalGrowthTarget;
        totalLifetimeDividends = totalLifetimeDividendsTarget;
        totalRealizedGain = totalRealizedGainTarget;
        dividendsYTD = dividendsYTDTarget;
        projectedDividends = projectedDividendsTarget;

        if (finalRate !== 1) {
            // Update Allocation Arrays
            allocationByTypeArray.forEach(x => x.value *= finalRate);
            allocationByPlatformArray.forEach(x => x.value *= finalRate);
            allocationByAccountArray.forEach(x => x.value *= finalRate);
            allocationByAccountTypeArray.forEach(x => x.value *= finalRate);

            // Update Upcoming Dividends
            upcomingDividends.forEach(x => x.estimatedAmount *= finalRate);
        }

        const cashSummaryBase = summarizeTrackedCashDisplay(
            cashMap,
            (amt, fromCur) => {
                const cur = (fromCur || 'USD').trim().toUpperCase();
                if (cur === targetCurrency) return amt;
                const toUsd = cur === 'USD' ? 1 : (spotFromToUsdByCurrency[cur] || 1);
                return amt * toUsd * finalRate;
            }
        );
        const marginDebtDisplay = cashSummaryBase.byAccount.reduce(
            (sum, acc) => (acc.totalDisplay < -0.01 ? sum + Math.abs(acc.totalDisplay) : sum),
            0
        );
        const cashSummary = {
            ...cashSummaryBase,
            marginDebtDisplay,
        };

        // Include tracked net cash in total portfolio value (keeping totalGrowth strictly investment-based)
        totalValue += cashSummary.totalCashDisplay;

        if (cashSummary.positiveIdleCashDisplay > 0.01) {
            const cashTypeEntry = allocationByTypeArray.find((x) => x.name === 'Cash');
            if (cashTypeEntry) {
                cashTypeEntry.value += cashSummary.positiveIdleCashDisplay;
            } else {
                allocationByTypeArray.push({ name: 'Cash', value: cashSummary.positiveIdleCashDisplay });
            }
            allocationByTypeArray.sort((a, b) => b.value - a.value);
        }

        if (cashSummary.byAccount.some((acc) => Math.abs(acc.totalDisplay) > 0.01)) {
            const scopedAccountById = new Map(scopedCashAccounts.map((acc) => [acc.id, acc]));
            for (const cashAcc of cashSummary.byAccount) {
                if (Math.abs(cashAcc.totalDisplay) <= 0.01) continue;
                const accMeta = scopedAccountById.get(cashAcc.accountId);
                const platformName = accMeta?.platform?.name || 'Unknown';
                const accType = accMeta?.type || 'Unassigned';
                const rawName = accMeta?.name || cashAcc.accountLabel;
                const resolvedAccName = userMap.get(String(rawName).toLowerCase()) || rawName;
                const compositeKey = `${resolvedAccName} - ${platformName}`;

                const accEntry = allocationByAccountArray.find((x) => x.name === compositeKey);
                if (accEntry) {
                    accEntry.value = Math.max(0, accEntry.value + cashAcc.totalDisplay);
                } else if (cashAcc.totalDisplay > 0.01) {
                    allocationByAccountArray.push({
                        name: compositeKey,
                        value: cashAcc.totalDisplay,
                        platformName,
                    });
                }

                const platEntry = allocationByPlatformArray.find((x) => x.name === platformName);
                if (platEntry) {
                    platEntry.value = Math.max(0, platEntry.value + cashAcc.totalDisplay);
                } else if (cashAcc.totalDisplay > 0.01) {
                    allocationByPlatformArray.push({ name: platformName, value: cashAcc.totalDisplay });
                }

                const typeEntry = allocationByAccountTypeArray.find((x) => x.name === accType);
                if (typeEntry) {
                    typeEntry.value = Math.max(0, typeEntry.value + cashAcc.totalDisplay);
                } else if (cashAcc.totalDisplay > 0.01) {
                    allocationByAccountTypeArray.push({ name: accType, value: cashAcc.totalDisplay });
                }
            }

            // Drop zeroed-out slices after subtracting margin debits so pie charts stay strictly positive
            for (const arr of [allocationByAccountArray, allocationByPlatformArray, allocationByAccountTypeArray]) {
                for (let i = arr.length - 1; i >= 0; i--) {
                    if (arr[i].value <= 0.01) arr.splice(i, 1);
                }
                arr.sort((a, b) => b.value - a.value);
            }
        }

        // Enrich remaining target fields on Constituents without clobbering historical-FX cost basis / realized gain
        constituents.forEach(c => {
            const conversionRate = c.conversionRate ?? (c.currency === targetCurrency ? 1.0 : (c.rateToUSD || 1) * finalRate);
            c.conversionRate = conversionRate;
            c.valueTarget = c.valueTarget ?? c.value * conversionRate;
            c.bookValueTarget = c.bookValueTarget ?? c.bookValueDisplay ?? c.bookValue * conversionRate;
            c.realizedGainTarget = c.realizedGainTarget ?? c.realizedGainDisplay ?? (c.realizedGain || 0) * finalRate;
            c.lifetimeDividendsTarget = (c.lifetimeDividends || 0) * finalRate;
            c.dividendsYTDTarget = (c.dividendsYTD || 0) * finalRate;

            const absUSD = c.dayChange.absolute * (c.rateToUSD || 1);
            c.dayChange.absoluteTarget = absUSD * finalRate;
        });

        // Calculate Look-Through (Portfolio X-Ray: Sector & Geographic Exposure)
        const lookThroughConstituents = constituents
            .filter(c => c.quantity > ACTIVE_QUANTITY_EPSILON)
            .map(c => ({
                symbol: c.symbol,
                name: c.name,
                type: c.type,
                value: c.valueTarget ?? (c.value * (c.rateToUSD || 1) * finalRate),
                currency: c.currency,
                sector: c.sector,
                country: c.country,
                sectorAllocations: c.sectorAllocations,
                countryAllocations: c.countryAllocations
            }));
        const lookThrough = calculateLookThrough(lookThroughConstituents);

        // Generate Top Movers (Pre-converted for Dashboard)
        const topMovers = constituents.map(c => {
            const rate = c.conversionRate ?? ((c.rateToUSD || 1) * finalRate);
            const convertedAbsChange = c.dayChange.absolute * rate;
            const convertedPrice = c.price * rate;

            return {
                symbol: c.symbol,
                name: c.name,
                price: convertedPrice,
                avgPrice: c.avgPrice * rate,
                currency: targetCurrency,
                itemRate: rate,
                rateToUSD: 1,
                dayChange: {
                    absolute: convertedAbsChange,
                    percent: c.dayChange.percent
                },
                impact: Math.abs(convertedAbsChange)
            };
        }).sort((a, b) => b.impact - a.impact).slice(0, 10);

        const prevTotalValue = totalValue - totalDayChange;

        const throttler = getThrottlerSnapshot();
        let syncedAt: string | null = null;
        let staleCount = 0;

        const prismaAny = prisma as unknown as Record<string, any>;
        if (activeSymbols.length > 0 && (batchData || typeof prismaAny.marketDataCache?.findMany === 'function')) {
            try {
                let cacheMap = batchData?.cacheStats;
                if (!cacheMap) {
                    const cacheRows = await prismaAny.marketDataCache.findMany({
                        where: { symbol: { in: activeSymbols } },
                        select: { symbol: true, price: true, lastUpdated: true },
                    });
                    cacheMap = new Map<string, { price: number; lastUpdated: Date | string }>(
                        (cacheRows || []).map((r: any) => [r.symbol, r])
                    );
                }
                const nowMs = Date.now();
                let maxUpdatedMs = 0;

                for (const sym of activeSymbols) {
                    const row = cacheMap.get(sym);
                    if (!row || row.price <= 0) {
                        staleCount++;
                        continue;
                    }
                    const ts = new Date(row.lastUpdated).getTime();
                    if (nowMs - ts > ttlInfo.ttlMs) {
                        staleCount++;
                    }
                    if (ts > maxUpdatedMs) {
                        maxUpdatedMs = ts;
                    }
                }

                if (maxUpdatedMs > 0) {
                    syncedAt = new Date(maxUpdatedMs).toISOString();
                }
            } catch {
                // Non-critical telemetry fallback
            }
        }

        const responsePayload = {
            totalValue,
            totalCostBasis,
            dayChange: totalDayChange,
            dayChangePercent: totalValue > 0 && prevTotalValue > 0 ? (totalDayChange / prevTotalValue) * 100 : 0,
            totalGrowth,
            totalGrowthPercent,
            totalLifetimeDividends,
            totalRealizedGain,
            localUnrealizedGain,
            fxUnrealizedGain,
            localRealizedGain,
            fxRealizedGain,
            negativeAcbGains: taxReplayTarget.negativeAcbGains,
            cashSummary,
            fxWarnings: Array.from(fxWarningSet),
            xirr: portfolioXIRR,
            cagr: portfolioCAGR,
            isPortfolioYoungerThan1Y,
            lastUpdated: latestDataTimestamp,
            syncStatus: {
                syncedAt,
                marketTime: latestDataTimestamp ? latestDataTimestamp.toISOString() : null,
                isRefreshing: isSyncActive(),
                staleCount,
                marketDataVersion: versions.marketDataVersion,
                isMarketOpen: ttlInfo.isMarketOpen,
                effectivePriceTtlMs: ttlInfo.ttlMs,
                throttledUntil: throttler.isRateLimited ? throttler.resetTime : null,
            },
            allocationByType: allocationByTypeArray,
            allocationByPlatform: allocationByPlatformArray,
            allocationByAccount: allocationByAccountArray,
            allocationByAccountType: allocationByAccountTypeArray,
            allocationBySector: lookThrough.bySector,
            allocationByCountry: lookThrough.byCountry,
            sectorLookThrough: lookThrough.sectorDetails,
            countryLookThrough: lookThrough.countryDetails,
            constituents,
            topMovers,
            dividendsYTD,
            projectedDividends,
            upcomingDividends: upcomingDividends.sort((a, b) => new Date(a.exDate).getTime() - new Date(b.exDate).getTime())
        };

        if (hasBatchMarketLookup) {
            const cache = getPortfolioSummaryCache();
            if (cache.size >= MAX_PORTFOLIO_CACHE_ENTRIES) {
                const oldestKey = cache.keys().next().value;
                if (oldestKey) cache.delete(oldestKey);
            }
            cache.set(summaryCacheKey, { timestamp: Date.now(), data: responsePayload });
        }

        return NextResponse.json(responsePayload);
    } catch (error) {
        console.error('Error calculating portfolio:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}


