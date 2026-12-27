import { NextResponse } from 'next/server';
/* eslint-disable @typescript-eslint/no-explicit-any */
import { prisma } from '@/lib/prisma';
import { MarketDataService } from '@/lib/market-data';
import { requireAuth } from '@/lib/api-auth';
import { ACTIVE_QUANTITY_EPSILON, buildBehaviorMap, normalizeActivityType } from '@/lib/activity-helpers';
import { canonicalizeSymbolInput } from '@/lib/symbol-holdings';
import {
    analyzeDividendHistory,
    buildPerShareDividendEventsFromActivities,
    type PortfolioActivityLike
} from '@/lib/dividend-estimator';
import { parseIsoDateParts } from '@/lib/seasonals';
import { buildSymbolPositionHistory } from '@/lib/symbol-seasonals';
import { checkDemoRateLimit } from '@/lib/demo-mode';
import { loadHistoricalUsdFxLookup } from '@/lib/fx-historical';
import { replayTaxLotsAndCostBasis, type TaxLotAccountMeta } from '@/lib/tax-lots';
import { buildTaxStatusMap } from '@/lib/contribution-limits';
import { classifyAccountTaxStatus } from '@/lib/rebalance-extensions';
import { filterActivitiesByOwnerScope, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';

const SUPPORTED_CURRENCY_CODES = new Set(SUPPORTED_CURRENCIES.map((c) => c.code));

function toValidIsoDay(value: unknown): string | null {
    if (!value) return null;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.length === 10) {
            const parts = parseIsoDateParts(trimmed);
            return parts && parts.year >= 1900 && parts.year <= 2100 ? trimmed : null;
        }
    }
    const d = value instanceof Date ? value : new Date(value as string | number);
    if (Number.isNaN(d.getTime())) return null;
    const year = d.getUTCFullYear();
    if (year < 1900 || year > 2100) return null;
    const iso = d.toISOString().slice(0, 10);
    return parseIsoDateParts(iso) ? iso : null;
}

export const dynamic = 'force-dynamic';

export async function GET(request: Request, props: { params: Promise<{ symbol: string }> }) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'analysis-symbol', 60, 60_000);
    if (rateLimited) return rateLimited;

    const params = await props.params;
    const rawSymbol = params.symbol;
    const symbol = canonicalizeSymbolInput(rawSymbol) || rawSymbol;
    let requestedCurrency = '';
    try {
        const rawCur = new URL(request.url).searchParams.get('currency');
        if (rawCur !== null && rawCur.trim() !== '') {
            const upper = rawCur.trim().toUpperCase();
            if (!SUPPORTED_CURRENCY_CODES.has(upper)) {
                return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
            }
            requestedCurrency = upper;
        }
    } catch {
        // Ignore malformed URL in tests
    }
    const canPersistMetadata =
        authResult.auth.role === 'ADMIN' || authResult.auth.role === 'EDITOR';

    try {
        // 1. Fetch Investment and Activities
        const investment = await prisma.investment.findUnique({
            where: { symbol },
            include: {
                activities: {
                    include: {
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
                }
            }
        });

        if (!investment) {
            return NextResponse.json({ error: 'Investment not found' }, { status: 404 });
        }

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        if (!scope.unrestricted) {
            investment.activities = filterActivitiesByOwnerScope(investment.activities, scope);
            if (investment.activities.length === 0) {
                return NextResponse.json({ error: 'Investment not found' }, { status: 404 });
            }
        }

        // 2. Fetch Market Data, Historical Prices, Activity Types, and Account Types concurrently
        const prismaAnyInit = prisma as unknown as {
            accountType?: { findMany?: () => Promise<Array<{ name: string; currency?: string; taxStatus?: string | null }>> };
        };
        const [marketData, historicalPrices, activityTypes, configuredAccountTypes] = await Promise.all([
            MarketDataService.getPrice(symbol),
            MarketDataService.getHistoricalPrices(symbol),
            prisma.activityType.findMany(),
            typeof prismaAnyInit.accountType?.findMany === 'function'
                ? prismaAnyInit.accountType.findMany()
                : Promise.resolve([]),
        ]);
        const taxStatusMap = buildTaxStatusMap(Array.isArray(configuredAccountTypes) ? configuredAccountTypes : []);

        // Auto-update name if we have a better one from market data (unrestricted editors/admins only)
        if (canPersistMetadata && scope.unrestricted && marketData?.name && marketData.name !== investment.name) {
            await prisma.investment.update({
                where: { id: investment.id },
                data: { name: marketData.name }
            });
            investment.name = marketData.name;
        }

        // 3. Calculate Stats (Per-account cost basis + split scoping matching /api/portfolio)
        let totalFees = 0;
        const accountState: Record<string, {
            id: string;
            accountId: string | null;
            quantity: number;
            costBasis: number;
            value: number;
            name: string;
            type: string;
            platformName: string;
        }> = {};
        const appliedSplits = new Set<string>();

        const behaviorMap = buildBehaviorMap(activityTypes);

        let firstBuyDate: Date | null = null;
        let totalDividends = 0;
        let totalDripAmount = 0;
        let dripCount = 0;
        const dripSharesByAccount: Record<string, number> = {};
        const rawActivities: PortfolioActivityLike[] = [];

        for (const activity of investment.activities) {
            rawActivities.push({
                type: activity.type,
                date: activity.date,
                quantity: activity.quantity,
                price: activity.price,
                fee: activity.fee,
                accountId: activity.accountId
            });

            const behavior =
                behaviorMap.get(activity.type) ||
                behaviorMap.get(normalizeActivityType(activity.type)) ||
                'NEUTRAL';
            const absQty = Math.abs(activity.quantity);
            const amount = absQty * activity.price;
            const fee = activity.fee || 0;
            totalFees += fee;

            if (behavior === 'SPLIT') {
                const multiplier = absQty;
                if (multiplier > 0) {
                    const dayKey = toValidIsoDay(activity.date);
                    if (!dayKey) continue;
                    if (activity.accountId) {
                        for (const [key, acc] of Object.entries(accountState)) {
                            if (acc.accountId === activity.accountId && acc.quantity > 0) {
                                const dedupKey = `${dayKey}:${key}:${multiplier}`;
                                if (!appliedSplits.has(dedupKey)) {
                                    appliedSplits.add(dedupKey);
                                    acc.quantity *= multiplier;
                                    if (dripSharesByAccount[key]) {
                                        dripSharesByAccount[key] *= multiplier;
                                    }
                                }
                            }
                        }
                    } else {
                        const hasUnassigned = Object.values(accountState).some(acc => !acc.accountId && acc.quantity > 0);
                        for (const [key, acc] of Object.entries(accountState)) {
                            if (hasUnassigned && acc.accountId) continue;
                            if (acc.quantity > 0) {
                                const dedupKey = `${dayKey}:${key}:${multiplier}`;
                                if (!appliedSplits.has(dedupKey)) {
                                    appliedSplits.add(dedupKey);
                                    acc.quantity *= multiplier;
                                    if (dripSharesByAccount[key]) {
                                        dripSharesByAccount[key] *= multiplier;
                                    }
                                }
                            }
                        }
                    }
                }
                continue;
            }

            const platformName = activity.platform?.name || 'Unknown';
            const accKey = activity.account
                ? `${activity.account.id}:${platformName}`
                : `__unassigned__:${platformName}`;

            if (!accountState[accKey] && (behavior === 'ADD' || behavior === 'REMOVE')) {
                accountState[accKey] = {
                    id: accKey,
                    accountId: activity.accountId || null,
                    quantity: 0,
                    costBasis: 0,
                    value: 0,
                    name: activity.account?.name || 'Unassigned',
                    type: activity.account?.type || 'Unassigned',
                    platformName
                };
            }

            if (behavior === 'ADD') {
                const acc = accountState[accKey];
                acc.quantity += absQty;
                acc.costBasis += amount + fee;
                if (activity.type === 'DRIP') {
                    totalDripAmount += amount + fee;
                    dripCount += 1;
                    dripSharesByAccount[accKey] = (dripSharesByAccount[accKey] || 0) + absQty;
                }
                if (!firstBuyDate || new Date(activity.date) < firstBuyDate) {
                    firstBuyDate = new Date(activity.date);
                }
            } else if (behavior === 'REMOVE') {
                const acc = accountState[accKey];
                const proportion = acc.quantity > 0 ? Math.min(1, absQty / acc.quantity) : 0;
                const costToRemove = acc.costBasis * proportion;
                acc.quantity = Math.max(0, acc.quantity - absQty);
                if (acc.quantity < 1e-9) acc.quantity = 0;
                acc.costBasis = acc.quantity === 0 ? 0 : Math.max(0, acc.costBasis - costToRemove);
            } else if (activity.type === 'DIVIDEND') {
                totalDividends += Math.max(0, amount - fee);
            }
        }

        let totalQuantity = 0;
        let totalCost = 0;
        const price = marketData?.price || 0;

        Object.values(accountState).forEach(acc => {
            if (acc.quantity <= ACTIVE_QUANTITY_EPSILON) {
                acc.quantity = 0;
                acc.costBasis = 0;
                acc.value = 0;
            } else {
                acc.value = acc.quantity * price;
                totalQuantity += acc.quantity;
                totalCost += acc.costBasis;
            }
        });

        if (totalQuantity <= ACTIVE_QUANTITY_EPSILON) {
            totalQuantity = 0;
            totalCost = 0;
        }

        const value = totalQuantity > 0 ? totalQuantity * price : 0;
        const avgPrice = totalQuantity > 0 ? totalCost / totalQuantity : 0;
        const absoluteReturn = value - totalCost;
        const percentReturn = totalCost > 0 ? (absoluteReturn / totalCost) * 100 : 0;

        // Investment Age
        let investmentAge = 'N/A';
        if (firstBuyDate) {
            const diffTime = Math.abs(new Date().getTime() - firstBuyDate.getTime());
            const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
            if (diffDays > 365) {
                investmentAge = `${(diffDays / 365).toFixed(1)} Years`;
            } else {
                investmentAge = `${diffDays} Days`;
            }
        }

        // Calculate Average Price History (matching post-split chart scale & including fees)
        const avgPriceHistory: Record<string, number> = {};
        const sortedActivities = [...investment.activities].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

        const historicalDates = Object.keys(historicalPrices)
            .filter(key => parseIsoDateParts(key) !== null)
            .sort();

        if (historicalDates.length > 0) {
            const histAccounts = new Map<string, { accountId: string | null; qty: number; cost: number }>();
            const histAppliedAccountSplits = new Set<string>();
            const histAppliedCorporateSplits = new Set<string>();
            let activityIndex = 0;
            let currentCumSplit = 1;

            for (const dateStr of historicalDates) {
                while (activityIndex < sortedActivities.length) {
                    const activity = sortedActivities[activityIndex];
                    const activityDateStr = toValidIsoDay(activity.date);
                    if (!activityDateStr) {
                        activityIndex++;
                        continue;
                    }

                    if (activityDateStr > dateStr) break;

                    const behavior =
                        behaviorMap.get(activity.type) ||
                        behaviorMap.get(normalizeActivityType(activity.type)) ||
                        'NEUTRAL';
                    const absQty = Math.abs(activity.quantity);
                    const amount = absQty * activity.price;
                    const fee = activity.fee || 0;
                    const accKey = activity.accountId || '__unassigned__';

                    if (behavior === 'ADD') {
                        const acc = histAccounts.get(accKey) || { accountId: activity.accountId || null, qty: 0, cost: 0 };
                        acc.qty += absQty;
                        acc.cost += amount + fee;
                        histAccounts.set(accKey, acc);
                    } else if (behavior === 'REMOVE') {
                        const acc = histAccounts.get(accKey);
                        if (acc && acc.qty > 0) {
                            const proportion = Math.min(1, absQty / acc.qty);
                            acc.cost = Math.max(0, acc.cost - acc.cost * proportion);
                            acc.qty = Math.max(0, acc.qty - absQty);
                            if (acc.qty < 1e-9) {
                                acc.qty = 0;
                                acc.cost = 0;
                            }
                        }
                    } else if (behavior === 'SPLIT' && absQty > 0) {
                        if (activity.accountId) {
                            const acc = histAccounts.get(activity.accountId);
                            const splitAccKey = `${activityDateStr}:${activity.accountId}:${absQty}`;
                            if (acc && acc.qty > 0 && !histAppliedAccountSplits.has(splitAccKey)) {
                                histAppliedAccountSplits.add(splitAccKey);
                                acc.qty *= absQty;
                            }
                        } else {
                            const unassigned = histAccounts.get('__unassigned__');
                            if (unassigned && unassigned.qty > 0) {
                                const splitKey = `${activityDateStr}:__unassigned__:${absQty}`;
                                if (!histAppliedAccountSplits.has(splitKey)) {
                                    histAppliedAccountSplits.add(splitKey);
                                    unassigned.qty *= absQty;
                                }
                            } else {
                                const splitKey = `${activityDateStr}:__global__:${absQty}`;
                                if (!histAppliedAccountSplits.has(splitKey)) {
                                    histAppliedAccountSplits.add(splitKey);
                                    for (const acc of histAccounts.values()) {
                                        acc.qty *= absQty;
                                    }
                                }
                            }
                        }

                        const corpKey = `${activityDateStr}:${absQty}`;
                        if (!histAppliedCorporateSplits.has(corpKey)) {
                            histAppliedCorporateSplits.add(corpKey);
                            currentCumSplit *= absQty;
                        }
                    }

                    activityIndex++;
                }

                let dayQty = 0;
                let dayCost = 0;
                for (const acc of histAccounts.values()) {
                    if (acc.qty > ACTIVE_QUANTITY_EPSILON) {
                        dayQty += acc.qty;
                        dayCost += acc.cost;
                    }
                }

                avgPriceHistory[dateStr] = dayQty > ACTIVE_QUANTITY_EPSILON
                    ? (dayCost / dayQty) * currentCumSplit
                    : 0;
            }

            if (currentCumSplit !== 1) {
                for (const dateStr in avgPriceHistory) {
                    avgPriceHistory[dateStr] /= currentCumSplit;
                }
            }
        }

        // Local activity dividend fallback when Yahoo Finance omits ETF dividend metrics
        const startOfToday = new Date();
        startOfToday.setUTCHours(0, 0, 0, 0);
        const hasMarketDividendRate = Boolean(marketData?.dividendRate && marketData.dividendRate > 0);
        const activityDivEvents = !hasMarketDividendRate && rawActivities.length > 0
            ? buildPerShareDividendEventsFromActivities(rawActivities, behaviorMap)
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
            : (localDivEstimate?.annualizedRate || localDivEstimate?.trailingAnnualRate);
        const effectiveDividendYield = (marketData?.dividendYield && marketData.dividendYield > 0)
            ? marketData.dividendYield
            : (effectiveDividendRate && price > 0 ? effectiveDividendRate / price : undefined);

        const totalDripShares = Object.values(dripSharesByAccount).reduce((sum, q) => sum + q, 0);
        const positionHistory = buildSymbolPositionHistory(
            historicalPrices,
            investment.activities,
            behaviorMap,
            price
        );

        const nativeCurrency = (marketData?.currency || investment.currencyCode || 'USD').trim().toUpperCase();
        const displayCurrency = requestedCurrency || nativeCurrency;
        const fxCurrencySet = new Set<string>([nativeCurrency, displayCurrency]);
        for (const act of investment.activities) {
            if (act.currency) fxCurrencySet.add(String(act.currency).trim().toUpperCase());
        }
        const fxCurrencies = Array.from(fxCurrencySet).filter(Boolean);
        const spotFromToUsdByCurrency: Record<string, number> = { USD: 1 };
        const spotUsdToCurrency: Record<string, number> = { USD: 1 };
        await Promise.all(
            fxCurrencies.map(async (cur) => {
                if (cur === 'USD') return;
                try {
                    const r = await MarketDataService.getExchangeRate(cur, 'USD');
                    const safeRate = r && r > 0 ? r : 1;
                    spotFromToUsdByCurrency[cur] = safeRate;
                    spotUsdToCurrency[cur] = 1 / safeRate;
                } catch {
                    spotFromToUsdByCurrency[cur] = 1;
                    spotUsdToCurrency[cur] = 1;
                }
            })
        );
        const fxLookup = await loadHistoricalUsdFxLookup(prisma as any, fxCurrencies, spotUsdToCurrency);
        const currentPricesBySymbol = new Map<string, { price: number; currency: string }>([
            [symbol, { price, currency: nativeCurrency }],
        ]);
        const spotUsdToDisplay = displayCurrency === 'USD' ? 1 : (spotUsdToCurrency[displayCurrency] || 1);
        const currentRatesByCurrency = new Map<string, number>();
        for (const cur of fxCurrencies) {
            currentRatesByCurrency.set(
                cur,
                cur === displayCurrency ? 1.0 : (spotFromToUsdByCurrency[cur] || 1) * spotUsdToDisplay
            );
        }

        const accountMetaById = new Map<string, TaxLotAccountMeta>();
        for (const a of investment.activities) {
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
                currency: acc.currency || nativeCurrency,
                taxStatus: classifyAccountTaxStatus(acc.type || 'Unassigned', taxStatusMap, acc.currency || nativeCurrency),
                costBasisMethodOverride: acc.costBasisMethodOverride || null,
                ownerships: ownerships.length > 0 ? ownerships : undefined,
            });
        }

        const taxReplay = replayTaxLotsAndCostBasis({
            activities: investment.activities.map((a) => ({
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
                    currency: (a.account as any).currency || nativeCurrency,
                    taxStatus: classifyAccountTaxStatus((a.account as any).type || 'Unassigned', taxStatusMap, (a.account as any).currency || nativeCurrency),
                    costBasisMethodOverride: (a.account as any).costBasisMethodOverride || null,
                } : null,
                investment: {
                    symbol: investment.symbol,
                    currencyCode: investment.currencyCode,
                },
                fxRateToUsd: (a as any).fxRateToUsd ?? null,
                fxRateSource: (a as any).fxRateSource ?? null,
                lotSelection: (a as any).lotSelection ?? null,
            })),
            displayCurrency,
            fxLookup,
            currentPricesBySymbol,
            spotUsdToDisplay,
            spotFromToUsdByCurrency,
            currentRatesByCurrency,
            behaviorMap,
            accountMetaById,
            asOfDate: new Date(),
        });

        const symbolTax = taxReplay.bySymbol.get(symbol);
        const marketPriceDisplay = price * (currentRatesByCurrency.get(nativeCurrency) ?? 1);
        const fxAttribution = {
            displayCurrency,
            primaryMethod: symbolTax?.primaryMethod ?? 'CRA_ACB',
            costBasisDisplay: symbolTax?.costBasisDisplay ?? totalCost,
            currentValueDisplay: symbolTax?.currentValueDisplay ?? value,
            marketPriceDisplay,
            localGain: symbolTax?.localGainDisplay ?? absoluteReturn,
            fxGain: symbolTax?.fxGainDisplay ?? 0,
            totalGain: symbolTax?.totalGainDisplay ?? absoluteReturn,
            localReturn: symbolTax?.localGainDisplay ?? absoluteReturn,
            fxReturn: symbolTax?.fxGainDisplay ?? 0,
            totalReturn: symbolTax?.totalGainDisplay ?? absoluteReturn,
            realizedGain: symbolTax?.realizedGainDisplay ?? 0,
            realizedLocalGain: symbolTax?.realizedLocalGainDisplay ?? 0,
            realizedFxGain: symbolTax?.realizedFxGainDisplay ?? 0,
            avgAcqFxToDisplay: symbolTax?.avgAcqFxToDisplay ?? 1,
            openLotCount: symbolTax?.openLotCount ?? 0,
        };

        // Strip nested Owner PII/config records from raw activities serialized to clients
        const sanitizedActivities = investment.activities.map((act) => {
            if (!act.account || !('ownerships' in act.account)) return act;
            const accountCopy = { ...(act.account as Record<string, unknown>) };
            delete accountCopy.ownerships;
            return { ...act, account: accountCopy };
        });

        const filterTaxRowsByOwner = <T extends { ownerId?: string | null }>(rows: T[]): T[] =>
            scope.unrestricted
                ? rows
                : rows.filter((r) => Boolean(r.ownerId && scope.allowedOwnerIds?.has(r.ownerId)));

        return NextResponse.json({
            symbol,
            name: investment.name,
            investmentType: investment.type,
            investment: {
                id: investment.id,
                symbol: investment.symbol,
                name: investment.name,
                type: investment.type,
                currencyCode: investment.currencyCode,
            },
            currency: nativeCurrency,
            displayCurrency,
            stats: {
                quantity: totalQuantity,
                avgPrice,
                marketPrice: price,
                totalInvestment: totalCost,
                costBasisDisplay: fxAttribution.costBasisDisplay,
                primaryMethod: fxAttribution.primaryMethod,
                openLotCount: fxAttribution.openLotCount,
                currentValue: value,
                absoluteReturn,
                percentReturn,
                totalFees,
                totalDividends,
                totalDripAmount,
                dripCount,
                totalDripShares,
                investmentAge,
                activityCount: investment.activities.length,
                fiftyTwoWeekHigh: marketData?.fiftyTwoWeekHigh,
                fiftyTwoWeekLow: marketData?.fiftyTwoWeekLow,
                sector: marketData?.sector,
                country: marketData?.country,
                sectorAllocations: (marketData as any)?.sectorAllocations,
                countryAllocations: (marketData as any)?.countryAllocations,
                topHoldings: (marketData as any)?.topHoldings,
                dividendRate: effectiveDividendRate,
                dividendYield: effectiveDividendYield
            },
            allocation: {
                accounts: Object.values(accountState).filter(a => a.quantity > ACTIVE_QUANTITY_EPSILON)
            },
            openLots: filterTaxRowsByOwner(symbolTax?.openLots ?? []),
            realizedDisposals: filterTaxRowsByOwner(symbolTax?.realizedDisposals ?? []),
            negativeAcbGains: filterTaxRowsByOwner(symbolTax?.negativeAcbGains ?? []),
            acbAuditEvents: filterTaxRowsByOwner(symbolTax?.acbAuditEvents ?? []),
            fxAttribution,
            activities: sanitizedActivities,
            historical: historicalPrices,
            avgPriceHistory,
            positionHistory
        });

    } catch (error) {
        console.error('Error fetching analysis data:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
