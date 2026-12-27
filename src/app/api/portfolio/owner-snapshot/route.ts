import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { ACTIVE_QUANTITY_EPSILON } from '@/lib/activity-helpers';
import { getCacheVersions } from '@/lib/cache-invalidation';
import { MarketDataService } from '@/lib/market-data';
import { PortfolioAnalytics } from '@/lib/portfolio-analytics';
import {
    assertAccountAccess,
    buildAccountOwnerWhere,
    buildActivityOwnerWhere,
    filterActivitiesByOwnerScope,
    resolveAccessibleOwnerScope,
} from '@/lib/household-scope';
import { computeAccountCashBalances, type CashLedgerAccountInput } from '@/lib/cash-ledger';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import {
    buildPeriodSnapshotFromDailyPerformance,
    buildUserDisplayMap,
    downsampleSparklinePoints,
    groupActivitiesByOwner,
    parseSnapshotRange,
    resolveOwnerName,
    type OwnerSnapshotEntry,
    type OwnerSnapshotResponse,
    type SnapshotPoint,
} from '@/lib/owner-snapshot';
import { checkDemoRateLimit } from '@/lib/demo-mode';

const SUPPORTED_CURRENCY_CODES = new Set(SUPPORTED_CURRENCIES.map((c) => c.code));

export const dynamic = 'force-dynamic';

interface SnapshotCacheEntry {
    timestamp: number;
    data: OwnerSnapshotResponse;
}

interface ScopedAccountRow extends CashLedgerAccountInput {
    id: string;
    name: string;
    displayName?: string | null;
    type: string;
    currency: string;
    isActive?: boolean;
    ownerships?: Array<{
        ownerId: string;
        ownershipPercent: number;
        owner?: { id?: string; name?: string | null } | null;
    }>;
}

const CACHE_TTL_MS = 2 * 60 * 1000;
const MAX_CACHE_ENTRIES = 24;

function getSnapshotCache(): Map<string, SnapshotCacheEntry> {
    const g = globalThis as typeof globalThis & {
        _ownerSnapshotCache?: Map<string, SnapshotCacheEntry>;
    };
    if (!g._ownerSnapshotCache) {
        g._ownerSnapshotCache = new Map<string, SnapshotCacheEntry>();
    }
    return g._ownerSnapshotCache;
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(request, 'portfolio-owner-snapshot', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const range = parseSnapshotRange(searchParams.get('range'));
        const rawCurrency = searchParams.get('currency');
        const targetCurrency = rawCurrency ? rawCurrency.trim().toUpperCase() : 'CAD';
        if (!SUPPORTED_CURRENCY_CODES.has(targetCurrency)) {
            return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
        }
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const activityOwnerWhere = buildActivityOwnerWhere(scope);
        const accountOwnerWhere = buildAccountOwnerWhere(scope);

        const prismaAny = prisma as unknown as {
            account?: {
                findMany?: (args: unknown) => Promise<ScopedAccountRow[]>;
            };
        };

        const [rawAllActivities, users, rawAllAccounts] = await Promise.all([
            prisma.activity.findMany({
                ...(activityOwnerWhere ? { where: activityOwnerWhere as never } : {}),
                include: {
                    investment: true,
                    account: {
                        include: {
                            ownerships: {
                                include: {
                                    owner: {
                                        select: { id: true, name: true },
                                    },
                                },
                            },
                        },
                    },
                },
                orderBy: { date: 'asc' },
            }),
            prisma.user.findMany({
                select: {
                    username: true,
                    name: true,
                },
            }),
            typeof prismaAny.account?.findMany === 'function'
                ? prismaAny.account.findMany({
                      ...(accountOwnerWhere ? { where: accountOwnerWhere } : {}),
                      include: {
                          ownerships: {
                              include: {
                                  owner: { select: { id: true, name: true } },
                              },
                          },
                      },
                  })
                : Promise.resolve([] as ScopedAccountRow[]),
        ]);

        const allActivities = filterActivitiesByOwnerScope(rawAllActivities, scope);
        const scopedAccounts: ScopedAccountRow[] = (Array.isArray(rawAllAccounts) ? rawAllAccounts : []).filter(
            (acc) => scope.unrestricted || assertAccountAccess(acc, scope, 'READ')
        );
        const cashMap = computeAccountCashBalances(scopedAccounts, allActivities);
        const hasTrackedCashAccount = Array.from(cashMap.values()).some(
            (entry) => entry.tracked && Object.values(entry.balancesByCurrency).some((v) => Math.abs(v) > 0.01)
        );

        if (allActivities.length === 0 && !hasTrackedCashAccount) {
            const emptyResponse: OwnerSnapshotResponse = {
                range,
                currency: targetCurrency,
                updatedAt: new Date().toISOString(),
                total: { netWorth: 0, change: 0, changePercent: 0, points: [] },
                owners: [],
            };
            return NextResponse.json(emptyResponse);
        }

        const latestActTs = allActivities.reduce((max, a) => {
            const t = Math.max(
                new Date(a.date).getTime() || 0,
                new Date(a.updatedAt || 0).getTime() || 0
            );
            return t > max ? t : max;
        }, 0);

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

        const { marketDataVersion, portfolioMutationVersion } = getCacheVersions();
        const cacheKey = `${scope.scopeKey}_${range}_${targetCurrency}_${allActivities.length}_${latestActTs}_v${marketDataVersion}_${portfolioMutationVersion}_${cashKeyPart}`;
        const cache = getSnapshotCache();
        const cached = cache.get(cacheKey);
        if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
            return NextResponse.json(cached.data);
        }

        const mappedActivities = allActivities
            .filter(
                (a): a is typeof a & { investment: NonNullable<typeof a.investment> } =>
                    Boolean(a.investment && a.investmentId !== null)
            )
            .map((a) => ({
                ...a,
                investment: {
                    ...a.investment,
                    currency: a.investment.currencyCode,
                },
            }));

        const allOwnerGroups = groupActivitiesByOwner(mappedActivities, users);
        const ownerGroups = scope.unrestricted
            ? allOwnerGroups
            : allOwnerGroups.filter((g) => Boolean(scope.allowedOwnerIds?.has(g.ownerKey)));
        const userMap = buildUserDisplayMap(users);

        // Compute FX rates for any currencies present in tracked cash balances
        const cashCurrencies = new Set<string>();
        for (const entry of cashMap.values()) {
            if (!entry.tracked) continue;
            for (const [cur, amt] of Object.entries(entry.balancesByCurrency)) {
                if (Math.abs(amt) > 0.01 && cur !== 'USD') cashCurrencies.add(cur.toUpperCase());
            }
        }

        const fxWarningSet = new Set<string>();
        const cashRateToUsd = new Map<string, number>([['USD', 1]]);
        let cashUsdToTarget = 1;
        let cashUsdToTargetFetched = targetCurrency === 'USD';
        if (cashCurrencies.size > 0 || hasTrackedCashAccount) {
            await Promise.all([
                ...Array.from(cashCurrencies).map(async (cur) => {
                    try {
                        const rate = await MarketDataService.getExchangeRate(cur, 'USD');
                        if (rate && rate > 0) {
                            cashRateToUsd.set(cur, rate);
                        } else {
                            fxWarningSet.add(`${cur} -> USD`);
                            cashRateToUsd.set(cur, 1);
                        }
                    } catch {
                        fxWarningSet.add(`${cur} -> USD`);
                        cashRateToUsd.set(cur, 1);
                    }
                }),
                (async () => {
                    if (targetCurrency !== 'USD') {
                        cashUsdToTargetFetched = true;
                        try {
                            const rate = await MarketDataService.getExchangeRate('USD', targetCurrency);
                            if (rate && rate > 0) {
                                cashUsdToTarget = rate;
                            } else {
                                fxWarningSet.add(`USD -> ${targetCurrency}`);
                            }
                        } catch {
                            fxWarningSet.add(`USD -> ${targetCurrency}`);
                            cashUsdToTarget = 1;
                        }
                    }
                })(),
            ]);
        }

        const convertCashToTarget = (amount: number, fromCur: string): number => {
            const cur = (fromCur || 'USD').toUpperCase();
            if (cur === targetCurrency) return amount;
            return amount * (cashRateToUsd.get(cur) ?? 1) * cashUsdToTarget;
        };

        // Attribute tracked account cash pro-rata by beneficial ownership (restricted users only see allowed owners)
        const trackedCashByOwner = new Map<string, { name: string; cash: number }>();
        let totalTrackedCash = 0;
        for (const acc of scopedAccounts) {
            const cashResult = cashMap.get(acc.id);
            if (!cashResult || !cashResult.tracked) continue;
            let accCashTarget = 0;
            for (const [cur, amt] of Object.entries(cashResult.balancesByCurrency)) {
                if (Math.abs(amt) > 1e-6) {
                    accCashTarget += convertCashToTarget(amt, cur);
                }
            }
            if (Math.abs(accCashTarget) <= 0.01) continue;

            const ownerships = (acc.ownerships || []).filter(
                (o) => o && o.ownerId && Number.isFinite(Number(o.ownershipPercent)) && Number(o.ownershipPercent) > 0
            );
            if (ownerships.length > 0) {
                for (const o of ownerships) {
                    if (!scope.unrestricted && !scope.allowedOwnerIds?.has(o.ownerId)) continue;
                    const shareCash = accCashTarget * (Number(o.ownershipPercent) / 100);
                    totalTrackedCash += shareCash;
                    const name = o.owner?.name?.trim() || resolveOwnerName(acc.name, userMap);
                    const prev = trackedCashByOwner.get(o.ownerId) || { name, cash: 0 };
                    prev.cash += shareCash;
                    trackedCashByOwner.set(o.ownerId, prev);
                }
            } else if (scope.unrestricted) {
                totalTrackedCash += accCashTarget;
                const name = resolveOwnerName(acc.name, userMap);
                const ownerKey = name.toLowerCase();
                const prev = trackedCashByOwner.get(ownerKey) || { name, cash: 0 };
                prev.cash += accCashTarget;
                trackedCashByOwner.set(ownerKey, prev);
            }
        }

        const now = new Date();
        let owners: OwnerSnapshotEntry[] = [];
        let total = {
            netWorth: 0,
            change: 0,
            changePercent: 0,
            points: [] as SnapshotPoint[],
        };

        if (mappedActivities.length === 0) {
            // Pure cash-only household snapshot
            total = {
                netWorth: totalTrackedCash,
                change: 0,
                changePercent: 0,
                points: [],
            };
            owners = Array.from(trackedCashByOwner.entries())
                .filter(([, entry]) => Math.abs(entry.cash) > 0.01)
                .map(([id, entry]) => ({
                    id,
                    name: entry.name,
                    netWorth: entry.cash,
                    change: 0,
                    changePercent: 0,
                    points: [],
                }));
        } else if (range === '1D') {
            const ownerHoldingsList = ownerGroups.map((group) => ({
                group,
                holdings: PortfolioAnalytics.computeHoldingsState(group.activities),
            }));

            const symbolCurrencyMap = new Map<string, string>();
            for (const act of mappedActivities) {
                symbolCurrencyMap.set(act.investment.symbol, act.investment.currency || 'USD');
            }

            const activeSymbols = new Set<string>();
            for (const { holdings } of ownerHoldingsList) {
                for (const [sym, qty] of Object.entries(holdings)) {
                    if (qty > ACTIVE_QUANTITY_EPSILON) {
                        activeSymbols.add(sym);
                    }
                }
            }

            const quoteMap = new Map<
                string,
                { price: number; change: number; currency: string }
            >();
            const sourceCurrencies = new Set<string>();
            const nowMs = now.getTime();

            await Promise.all(
                Array.from(activeSymbols).map(async (sym) => {
                    try {
                        const q = await MarketDataService.getPrice(sym, { includeHoldings: false });
                        const price = q?.price || 0;
                        let change = q?.regularMarketChange || 0;
                        const quoteCurrency = (q?.currency || symbolCurrencyMap.get(sym) || 'USD').toUpperCase();

                        if (q?.regularMarketTime) {
                            const dataMs = new Date(q.regularMarketTime).getTime();
                            const diffHours = (nowMs - dataMs) / (1000 * 60 * 60);
                            if (diffHours > 24) {
                                change = 0;
                            }
                        }

                        quoteMap.set(sym, { price, change, currency: quoteCurrency });
                        if (quoteCurrency !== 'USD') {
                            sourceCurrencies.add(quoteCurrency);
                        }
                    } catch {
                        const fallbackCur = (symbolCurrencyMap.get(sym) || 'USD').toUpperCase();
                        quoteMap.set(sym, { price: 0, change: 0, currency: fallbackCur });
                    }
                })
            );

            const rateToUsdMap = new Map<string, number>(cashRateToUsd);
            let usdToTarget = cashUsdToTarget;

            const missingSourceCurrencies = Array.from(sourceCurrencies).filter((cur) => !rateToUsdMap.has(cur));
            await Promise.all([
                ...missingSourceCurrencies.map(async (cur) => {
                    try {
                        const rate = await MarketDataService.getExchangeRate(cur, 'USD');
                        if (rate && rate > 0) {
                            rateToUsdMap.set(cur, rate);
                        } else {
                            fxWarningSet.add(`${cur} -> USD`);
                            rateToUsdMap.set(cur, 1);
                        }
                    } catch {
                        fxWarningSet.add(`${cur} -> USD`);
                        rateToUsdMap.set(cur, 1);
                    }
                }),
                (async () => {
                    if (targetCurrency !== 'USD' && !cashUsdToTargetFetched) {
                        try {
                            const rate = await MarketDataService.getExchangeRate('USD', targetCurrency);
                            if (rate && rate > 0) {
                                usdToTarget = rate;
                            } else {
                                fxWarningSet.add(`USD -> ${targetCurrency}`);
                            }
                        } catch {
                            fxWarningSet.add(`USD -> ${targetCurrency}`);
                            usdToTarget = 1;
                        }
                    }
                })(),
            ]);

            const seenCashOwnerKeys = new Set<string>();
            const activeOwners = ownerHoldingsList
                .map(({ group, holdings }) => {
                    let netWorth = 0;
                    let change = 0;

                    for (const [sym, qty] of Object.entries(holdings)) {
                        if (qty <= ACTIVE_QUANTITY_EPSILON) continue;
                        const quote = quoteMap.get(sym);
                        if (!quote || quote.price <= 0) continue;

                        const conversionRate = (rateToUsdMap.get(quote.currency) ?? 1) * usdToTarget;
                        netWorth += qty * quote.price * conversionRate;
                        change += qty * quote.change * conversionRate;
                    }

                    const ownerCash = trackedCashByOwner.get(group.ownerKey)?.cash || 0;
                    seenCashOwnerKeys.add(group.ownerKey);
                    netWorth += ownerCash;

                    const prev = netWorth - change;
                    const changePercent = netWorth > 0 && prev > 0 ? (change / prev) * 100 : 0;

                    return {
                        group,
                        netWorth,
                        change,
                        changePercent,
                    };
                })
                .filter((o) => Math.abs(o.netWorth) > 0.01 || Math.abs(o.change) > 0.01);

            const totalNetWorth =
                activeOwners.reduce((sum, o) => sum + o.netWorth, 0) +
                Array.from(trackedCashByOwner.entries())
                    .filter(([k]) => !seenCashOwnerKeys.has(k))
                    .reduce((sum, [, v]) => sum + v.cash, 0);
            const totalChange = activeOwners.reduce((sum, o) => sum + o.change, 0);
            const prevTotal = totalNetWorth - totalChange;
            const totalChangePercent =
                totalNetWorth > 0 && prevTotal > 0 ? (totalChange / prevTotal) * 100 : 0;

            const buildBaselinePoints = (nw: number, delta: number): SnapshotPoint[] => {
                if (nw <= 0.01) return [];
                const prevDate = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
                return [
                    { date: prevDate, value: Math.max(0, nw - delta) },
                    { date: now.toISOString(), value: nw },
                ];
            };

            const [totalIntraday, ...ownerIntradayLists] = await Promise.all([
                activeOwners.length > 0
                    ? PortfolioAnalytics.calculateIntradayHistory(mappedActivities, targetCurrency).catch(() => [])
                    : Promise.resolve([]),
                ...activeOwners.map((o) =>
                    PortfolioAnalytics.calculateIntradayHistory(o.group.activities, targetCurrency).catch(() => [])
                ),
            ]);

            const normalizeIntraday = (
                raw: Array<{ date: string; marketValue: number }>,
                fallbackNw: number,
                fallbackDelta: number,
                cashOffset: number
            ): SnapshotPoint[] => {
                const mapped = raw.map((p) => ({ date: p.date, value: p.marketValue + cashOffset }));
                if (mapped.length >= 2) {
                    return downsampleSparklinePoints(mapped, 24);
                }
                return buildBaselinePoints(fallbackNw, fallbackDelta);
            };

            owners = activeOwners.map((o, idx) => ({
                id: o.group.ownerKey,
                name: o.group.name,
                netWorth: o.netWorth,
                change: o.change,
                changePercent: o.changePercent,
                points: normalizeIntraday(
                    ownerIntradayLists[idx] || [],
                    o.netWorth,
                    o.change,
                    trackedCashByOwner.get(o.group.ownerKey)?.cash || 0
                ),
            }));

            for (const [ownerKey, entry] of trackedCashByOwner.entries()) {
                if (!seenCashOwnerKeys.has(ownerKey) && Math.abs(entry.cash) > 0.01) {
                    owners.push({
                        id: ownerKey,
                        name: entry.name,
                        netWorth: entry.cash,
                        change: 0,
                        changePercent: 0,
                        points: [],
                    });
                }
            }

            total = {
                netWorth: totalNetWorth,
                change: totalChange,
                changePercent: totalChangePercent,
                points: normalizeIntraday(totalIntraday, totalNetWorth, totalChange, totalTrackedCash),
            };
        } else {
            const [totalResult, ...ownerResults] = await Promise.all([
                PortfolioAnalytics.calculateComparisonHistory(
                    mappedActivities,
                    '^GSPC',
                    new Date(mappedActivities[0].date),
                    targetCurrency,
                    { skipBenchmark: true }
                ),
                ...ownerGroups.map((group) =>
                    PortfolioAnalytics.calculateComparisonHistory(
                        group.activities,
                        '^GSPC',
                        new Date(group.activities[0].date),
                        targetCurrency,
                        { skipBenchmark: true }
                    )
                ),
            ]);

            const totalSnapshot = buildPeriodSnapshotFromDailyPerformance({
                dailyPerf: totalResult.portfolio,
                range,
                now,
            });

            // Keep multi-day historical sparklines strictly equity-based to avoid a last-point cash cliff
            total = {
                netWorth: totalSnapshot.netWorth + totalTrackedCash,
                change: totalSnapshot.change,
                changePercent: totalSnapshot.changePercent,
                points: totalSnapshot.points,
            };

            const seenCashOwnerKeys = new Set<string>();
            owners = ownerGroups
                .map((group, idx) => {
                    const snap = buildPeriodSnapshotFromDailyPerformance({
                        dailyPerf: ownerResults[idx]?.portfolio || [],
                        range,
                        now,
                    });
                    const ownerCash = trackedCashByOwner.get(group.ownerKey)?.cash || 0;
                    seenCashOwnerKeys.add(group.ownerKey);
                    return {
                        id: group.ownerKey,
                        name: group.name,
                        netWorth: snap.netWorth + ownerCash,
                        change: snap.change,
                        changePercent: snap.changePercent,
                        points: snap.points,
                        peakMarketValue: snap.peakMarketValue + Math.max(0, ownerCash),
                    };
                })
                .filter(
                    (o) =>
                        Math.abs(o.netWorth) > 0.01 ||
                        Math.abs(o.change) > 0.01 ||
                        o.peakMarketValue > 0.01
                )
                .map(({ peakMarketValue: _ignored, ...entry }) => {
                    void _ignored;
                    return entry;
                });

            for (const [ownerKey, entry] of trackedCashByOwner.entries()) {
                if (!seenCashOwnerKeys.has(ownerKey) && Math.abs(entry.cash) > 0.01) {
                    owners.push({
                        id: ownerKey,
                        name: entry.name,
                        netWorth: entry.cash,
                        change: 0,
                        changePercent: 0,
                        points: [],
                    });
                }
            }
        }

        owners.sort((a, b) => {
            const diff = b.netWorth - a.netWorth;
            if (Math.abs(diff) > 0.01) return diff;
            return a.name.localeCompare(b.name);
        });

        const fxWarnings = Array.from(fxWarningSet);
        if (fxWarnings.length > 0) {
            console.warn('Owner snapshot FX fallback warnings:', fxWarnings.join(', '));
        }

        const payload: OwnerSnapshotResponse = {
            range,
            currency: targetCurrency,
            updatedAt: now.toISOString(),
            total,
            owners,
            ...(fxWarnings.length > 0 ? { fxWarnings } : {}),
        };

        if (cache.size >= MAX_CACHE_ENTRIES) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey) cache.delete(oldestKey);
        }
        cache.set(cacheKey, { timestamp: Date.now(), data: payload });

        return NextResponse.json(payload);
    } catch (error) {
        console.error('Error generating owner net worth snapshot:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
