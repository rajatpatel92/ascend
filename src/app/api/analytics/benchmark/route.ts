import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { PortfolioAnalytics } from '@/lib/portfolio-analytics';
import { MarketDataService } from '@/lib/market-data';
import { requireAuth } from '@/lib/api-auth';
import { resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { checkDemoRateLimit, isDemoMode, readDemoBoundedJson } from '@/lib/demo-mode';
import { calculateRiskAnalytics } from '@/lib/risk-analytics';
import {
    buildBrinsonBucketsFromHoldingsAndCache,
    resolveBenchmarkProxySpecs,
    type BrinsonCacheMeta,
    type BrinsonHoldingInput,
} from '@/lib/brinson-attribution';

export const dynamic = 'force-dynamic';

const DEFAULT_FALLBACK_RF_PCT = 4.25;

function parseBenchmarkComponents(raw: unknown): Array<{ symbol: string; weight: number }> | null {
    if (!Array.isArray(raw) || raw.length < 2) return null;
    const out: Array<{ symbol: string; weight: number }> = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as { symbol?: unknown; weight?: unknown };
        const sym = typeof rec.symbol === 'string' ? rec.symbol.trim().toUpperCase() : '';
        const w = Number(rec.weight);
        if (sym && Number.isFinite(w) && w > 0) {
            out.push({ symbol: sym, weight: w });
        }
    }
    return out.length >= 2 ? out : null;
}

export async function POST(req: Request) {
    const authResult = await requireAuth(req, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(req, 'analytics-benchmark', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{
            timeRange?: string;
            benchmarkSymbol?: string;
            filters?: Record<string, unknown> | null;
            currency?: unknown;
            riskFreeRatePct?: unknown;
        }>(req, 64 * 1024);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { timeRange, benchmarkSymbol, filters, currency, riskFreeRatePct: rawRf } = body;
        const targetCurrency = typeof currency === 'string' && currency.trim() ? currency : 'CAD';
        const effectiveBenchmarkSymbol =
            typeof benchmarkSymbol === 'string' && benchmarkSymbol.trim()
                ? benchmarkSymbol.trim()
                : '^GSPC';

        let customRfPct: number | null = null;
        if (rawRf !== undefined && rawRf !== null && rawRf !== '') {
            const parsedRf = Number(rawRf);
            if (!Number.isFinite(parsedRf) || parsedRf < 0 || parsedRf > 25) {
                return NextResponse.json(
                    { error: 'riskFreeRatePct must be a number between 0 and 25.' },
                    { status: 400 }
                );
            }
            customRfPct = parsedRf;
        }

        // Build Filter Query
        const whereClause: Record<string, unknown> = {
            investment: { not: undefined } // Ensure linked investment
        };

        if (filters !== undefined && filters !== null) {
            if (typeof filters !== 'object' || Array.isArray(filters)) {
                return NextResponse.json({ error: 'Invalid filters object' }, { status: 400 });
            }
            const parseStringArray = (val: unknown): string[] | null => {
                if (val === undefined || val === null) return [];
                if (!Array.isArray(val) || val.length > 200) return null;
                if (!val.every((entry) => typeof entry === 'string' && entry.trim() && entry.length <= 128)) {
                    return null;
                }
                return val as string[];
            };
            const accountIds = parseStringArray(filters.accountIds);
            const accountTypes = parseStringArray(filters.accountTypes);
            const investmentTypes = parseStringArray(filters.investmentTypes);
            if (!accountIds || !accountTypes || !investmentTypes) {
                return NextResponse.json({ error: 'Invalid filter array' }, { status: 400 });
            }
            if (accountIds.length > 0) {
                whereClause.accountId = { in: accountIds };
            }
            if (accountTypes.length > 0) {
                whereClause.account = { type: { in: accountTypes } };
            }
            if (investmentTypes.length > 0) {
                whereClause.investment = {
                    type: { in: investmentTypes }
                };
            }
        }

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        if (!scope.unrestricted) {
            const ownerAccountFilter = {
                ownerships: {
                    some: {
                        ownerId: { in: Array.from(scope.allowedOwnerIds || []) },
                        ownershipPercent: { gt: 0 },
                    },
                },
            };
            whereClause.account = whereClause.account && typeof whereClause.account === 'object'
                ? { ...(whereClause.account as Record<string, unknown>), ...ownerAccountFilter }
                : ownerAccountFilter;
        }

        // Determine Start Date using UTC midnight so ISO date partitioning stays exact
        const now = new Date();
        let startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
        if (timeRange === 'ALL') {
            const firstActivity = await prisma.activity.findFirst({
                where: whereClause,
                orderBy: { date: 'asc' },
                select: { date: true }
            });
            if (firstActivity) {
                const d = new Date(firstActivity.date);
                startDate = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
            } else {
                startDate.setUTCFullYear(startDate.getUTCFullYear() - 1); // Default if no data
            }
        } else {
            switch (timeRange) {
                case '1M': startDate.setUTCMonth(startDate.getUTCMonth() - 1); break;
                case '6M': startDate.setUTCMonth(startDate.getUTCMonth() - 6); break;
                case 'YTD': startDate.setUTCMonth(0, 1); break;
                case '1Y': startDate.setUTCFullYear(startDate.getUTCFullYear() - 1); break;
                case '2Y': startDate.setUTCFullYear(startDate.getUTCFullYear() - 2); break;
                case '3Y': startDate.setUTCFullYear(startDate.getUTCFullYear() - 3); break;
                case '5Y': startDate.setUTCFullYear(startDate.getUTCFullYear() - 5); break;
                default: startDate.setUTCFullYear(startDate.getUTCFullYear() - 1);
            }
        }

        // Fetch Activities and Benchmark record in parallel
        const [activities, benchmarkRecord] = await Promise.all([
            prisma.activity.findMany({
                where: whereClause,
                include: {
                    investment: true,
                    account: true
                },
                orderBy: { date: 'asc' }
            }),
            prisma.benchmark.findUnique({
                where: { symbol: effectiveBenchmarkSymbol },
                select: { symbol: true, name: true, components: true }
            })
        ]);

        const benchmarkComponents = parseBenchmarkComponents(benchmarkRecord?.components);

        const formattedActivities = activities.map((a) => ({
            ...a,
            investment: a.investment
                ? { ...a.investment, currency: a.investment.currencyCode }
                : a.investment
        }));

        // Run Calculation
        const result = await PortfolioAnalytics.calculateComparisonHistory(
            formattedActivities as Parameters<typeof PortfolioAnalytics.calculateComparisonHistory>[0],
            effectiveBenchmarkSymbol,
            startDate,
            targetCurrency,
            { benchmarkComponents }
        );

        // Resolve Risk-Free Rate (zero egress in DEMO_MODE)
        let resolvedRfPct = DEFAULT_FALLBACK_RF_PCT;
        let rfSource: 'custom' | 'cached_irx' | 'live_irx' | 'fallback' = 'fallback';
        if (customRfPct !== null) {
            resolvedRfPct = customRfPct;
            rfSource = 'custom';
        } else {
            const cachedIrx = await prisma.marketDataCache.findUnique({
                where: { symbol: '^IRX' },
                select: { price: true }
            });
            if (cachedIrx && cachedIrx.price > 0 && cachedIrx.price <= 25) {
                resolvedRfPct = cachedIrx.price;
                rfSource = 'cached_irx';
            } else if (!isDemoMode()) {
                try {
                    const liveIrx = await MarketDataService.getPrice('^IRX', { includeHoldings: false });
                    if (liveIrx && liveIrx.price > 0 && liveIrx.price <= 25) {
                        resolvedRfPct = liveIrx.price;
                        rfSource = 'live_irx';
                    }
                } catch {
                    // Preserve fallback Rf when ^IRX lookup fails
                }
            }
        }

        const { metrics: riskMetrics, drawdownSeries } = calculateRiskAnalytics(
            result.portfolio,
            result.benchmark,
            resolvedRfPct
        );

        // Batch-fetch look-through metadata for active holdings + benchmark proxies (zero N+1)
        const proxySpec = resolveBenchmarkProxySpecs(effectiveBenchmarkSymbol, benchmarkComponents);
        const endHoldings = result.endHoldingsBySymbol || {};
        const holdingSymbols = Object.keys(endHoldings);
        const metaSymbols = Array.from(
            new Set([
                ...holdingSymbols.map((s) => s.toUpperCase()),
                ...proxySpec.proxies.map((p) => p.proxySymbol.toUpperCase()),
                ...proxySpec.proxies.map((p) => p.sourceSymbol.toUpperCase()),
            ])
        );

        const cacheRows =
            metaSymbols.length > 0
                ? await prisma.marketDataCache.findMany({
                      where: { symbol: { in: metaSymbols } },
                      select: {
                          symbol: true,
                          sector: true,
                          country: true,
                          sectorAllocations: true,
                          countryAllocations: true,
                      },
                  })
                : [];

        const cacheBySymbol = new Map<string, BrinsonCacheMeta>();
        for (const r of cacheRows) {
            cacheBySymbol.set(r.symbol.toUpperCase(), r);
        }

        const invMetaBySymbol = new Map<string, { name: string | null; type: string | null }>();
        for (const a of activities) {
            if (a.investment?.symbol) {
                const key = a.investment.symbol.toUpperCase();
                if (!invMetaBySymbol.has(key)) {
                    invMetaBySymbol.set(key, {
                        name: a.investment.name ?? null,
                        type: a.investment.type ?? null,
                    });
                }
            }
        }

        const brinsonHoldings: BrinsonHoldingInput[] = holdingSymbols.map((sym) => {
            const h = endHoldings[sym];
            const invMeta = invMetaBySymbol.get(sym.toUpperCase());
            const cached = cacheBySymbol.get(sym.toUpperCase());
            return {
                symbol: sym,
                name: invMeta?.name ?? sym,
                investmentType: invMeta?.type ?? 'EQUITY',
                marketValueTarget: h.marketValueTarget,
                currency: h.currency,
                periodReturnPct: h.periodReturnPct,
                fxReturnPct: h.fxReturnPct,
                sector: cached?.sector ?? null,
                country: cached?.country ?? null,
                sectorAllocations: cached?.sectorAllocations ?? null,
                countryAllocations: cached?.countryAllocations ?? null,
            };
        });

        const brinsonAttribution = buildBrinsonBucketsFromHoldingsAndCache({
            holdings: brinsonHoldings,
            benchmarkSymbol: effectiveBenchmarkSymbol,
            benchmarkComponents,
            benchmarkComponentReturnsPct: result.benchmarkComponentReturnsPct,
            cacheBySymbol,
            portfolioTotalReturnPct: result.summary.portfolioReturn,
            benchmarkTotalReturnPct: result.summary.benchmarkReturn,
        });

        return NextResponse.json({
            ...result,
            riskMetrics,
            drawdownSeries,
            brinsonAttribution,
            riskFreeRate: {
                ratePct: Math.round(resolvedRfPct * 100) / 100,
                source: rfSource,
            },
            benchmarkMeta: {
                symbol: effectiveBenchmarkSymbol,
                name: benchmarkRecord?.name || effectiveBenchmarkSymbol,
                components: benchmarkComponents,
            },
        });
    } catch (error) {
        console.error('Benchmark Analytics Error', error);
        return NextResponse.json({ error: 'Failed to calculate analytics' }, { status: 500 });
    }
}
