/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { extractAmfiSchemeCode, formatAmfiSymbol } from '@/lib/amfi';
import { extractUlipSfinCode, formatUlipSymbol } from '@/lib/ulip';
import { MarketDataService } from '@/lib/market-data';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { normalizeActivityType } from '@/lib/activity-helpers';
import { assertAccountAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { canonicalizeSymbolInput } from '@/lib/symbol-holdings';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
    validateMaxStringLength,
} from '@/lib/demo-mode';

const IMPORT_WRITE_LOCK_ID = 72839107;

export async function POST(req: NextRequest) {
    const authResult = await requireAuth(req, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(req, 'activities-import-execute', 10, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const demo = isDemoMode();
        const bounded = await readDemoBoundedJson<{ activities?: unknown }>(
            req,
            DEMO_MAX_BODY_BYTES
        );
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { activities } = body;

        if (!Array.isArray(activities) || activities.length === 0) {
            return NextResponse.json({ error: 'No activities provided' }, { status: 400 });
        }

        const maxRows = demo
            ? DEMO_ENTITY_LIMITS.maxImportRowsDemo
            : DEMO_ENTITY_LIMITS.maxImportRowsProd;
        if (activities.length > maxRows) {
            return NextResponse.json(
                { error: `Import exceeds maximum of ${maxRows} activities per request.` },
                { status: 400 }
            );
        }

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        if (!scope.unrestricted) {
            const requestedAccountIds = Array.from(
                new Set(
                    activities
                        .map((a: any) => (typeof a?.accountId === 'string' && a.accountId.trim() ? a.accountId.trim() : null))
                )
            );
            if (requestedAccountIds.some((id) => !id)) {
                return NextResponse.json(
                    { error: 'Forbidden: restricted users must specify a permitted account for every imported row.' },
                    { status: 403 }
                );
            }
            const validIds = requestedAccountIds.filter((id): id is string => Boolean(id));
            const targetAccounts = await prisma.account.findMany({
                where: { id: { in: validIds } },
                select: {
                    id: true,
                    ownerships: { select: { ownerId: true, ownershipPercent: true } },
                },
            });
            if (
                targetAccounts.length !== validIds.length ||
                targetAccounts.some((acc) => !assertAccountAccess(acc, scope, 'WRITE'))
            ) {
                return NextResponse.json(
                    { error: 'Forbidden: you do not have manage access to one or more target accounts.' },
                    { status: 403 }
                );
            }
        }

        // 1. Identify unique symbols and ensure Investments exist
        const uniqueSymbols = new Set<string>();
        const normalizedActivities = activities.map((a: any) => {
            const trimmedSymbol = String(a?.Symbol ?? '').trim();
            const amfiCode = trimmedSymbol ? extractAmfiSchemeCode(trimmedSymbol) : null;
            const ulipSfin = !amfiCode && trimmedSymbol ? extractUlipSfinCode(trimmedSymbol) : null;
            const canonicalSymbol = amfiCode
                ? formatAmfiSymbol(amfiCode)
                : ulipSfin
                  ? formatUlipSymbol(ulipSfin)
                  : canonicalizeSymbolInput(trimmedSymbol) || trimmedSymbol.toUpperCase();
            return {
                ...a,
                Symbol: canonicalSymbol,
                Currency: a?.Currency ? String(a.Currency).trim().toUpperCase() : a?.Currency,
            };
        });
        normalizedActivities.forEach((a: any) => uniqueSymbols.add(a.Symbol));

        if (demo) {
            if (uniqueSymbols.size > DEMO_ENTITY_LIMITS.maxImportSymbolsDemo) {
                return NextResponse.json(
                    { error: `Demo mode limits imports to ${DEMO_ENTITY_LIMITS.maxImportSymbolsDemo} unique symbols per request.` },
                    { status: 400 }
                );
            }
            for (const row of normalizedActivities) {
                if (
                    !validateMaxStringLength(row.Symbol, 32) ||
                    !validateMaxStringLength(row.Name) ||
                    !validateMaxStringLength(row['Investment Type']) ||
                    !validateMaxStringLength(row.Type) ||
                    !validateMaxStringLength(row.Currency, 16)
                ) {
                    return NextResponse.json(
                        { error: `Imported fields must be at most ${DEMO_ENTITY_LIMITS.maxStringLength} characters.` },
                        { status: 400 }
                    );
                }
            }
            const [activityCount, investmentCount, cachedRows] = await Promise.all([
                prisma.activity.count(),
                prisma.investment.count(),
                prisma.marketDataCache.findMany({
                    where: { symbol: { in: Array.from(uniqueSymbols) }, price: { gt: 0 } },
                    select: { symbol: true },
                }),
            ]);
            if (activityCount + normalizedActivities.length > DEMO_ENTITY_LIMITS.maxActivities) {
                return demoLimitResponse('activities', DEMO_ENTITY_LIMITS.maxActivities);
            }
            const cachedSet = new Set(cachedRows.map((c) => c.symbol));
            const unsupported = Array.from(uniqueSymbols).filter((s) => !cachedSet.has(s));
            if (unsupported.length > 0) {
                return NextResponse.json(
                    {
                        error: `In demo mode, only pre-loaded catalog symbols can be imported. Unsupported: ${unsupported.slice(0, 5).join(', ')}`,
                    },
                    { status: 400 }
                );
            }
            const existingCountForBatch = await prisma.investment.count({
                where: { symbol: { in: Array.from(uniqueSymbols) } },
            });
            const newCount = uniqueSymbols.size - existingCountForBatch;
            if (investmentCount + newCount > DEMO_ENTITY_LIMITS.maxInvestments) {
                return demoLimitResponse('investments', DEMO_ENTITY_LIMITS.maxInvestments);
            }
        }

        const existingInvestments = await prisma.investment.findMany({
            where: {
                symbol: { in: Array.from(uniqueSymbols) }
            }
        });

        const existingSymbolMap = new Map(existingInvestments.map(i => [i.symbol, i]));

        // Prepare new investments in parallel
        const newInvestmentPromises = [];
        for (const symbol of uniqueSymbols) {
            if (existingSymbolMap.has(symbol)) continue;

            newInvestmentPromises.push((async () => {
                // Find the first activity with this symbol to get metadata
                const activity = normalizedActivities.find((a: any) => a.Symbol === symbol);

                let name = activity.Name;
                let type = activity['Investment Type'];
                let currency = activity.Currency;

                // Fetch metadata if missing OR to verify native currency
                try {
                    if (!name) {
                        const searchResults = await MarketDataService.searchSymbols(symbol);
                        const match = searchResults.find(r => r.symbol === symbol) || searchResults[0];
                        if (match) {
                            name = match.name;
                            type = type || (match.type === 'ETF' || match.type === 'MUTUALFUND' ? 'EQUITY' : (match.type === 'CRYPTOCURRENCY' ? 'CRYPTO' : 'EQUITY'));
                        }
                    }

                    const priceData = await MarketDataService.getPrice(symbol);
                    if (priceData && priceData.currency) {
                        currency = priceData.currency;
                    }
                } catch (err) {
                    console.error(`Failed to fetch metadata for ${symbol}`, err);
                }

                return {
                    symbol: symbol,
                    name: name || symbol,
                    type: type || 'EQUITY',
                    currencyCode: currency || 'USD'
                };
            })());
        }

        const newInvestments = await Promise.all(newInvestmentPromises);

        // Ensure currencies exist and bulk create missing investments (demo-locked inside tx)
        const txSetup = await prisma.$transaction(async (tx) => {
            if (demo) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${IMPORT_WRITE_LOCK_ID})`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const [curActCount, curInvCount] = await Promise.all([
                    tx.activity.count(),
                    tx.investment.count(),
                ]);
                if (curActCount + normalizedActivities.length > DEMO_ENTITY_LIMITS.maxActivities) {
                    return { ok: false as const, response: demoLimitResponse('activities', DEMO_ENTITY_LIMITS.maxActivities) };
                }
                if (curInvCount + newInvestments.length > DEMO_ENTITY_LIMITS.maxInvestments) {
                    return { ok: false as const, response: demoLimitResponse('investments', DEMO_ENTITY_LIMITS.maxInvestments) };
                }
            }

            if (newInvestments.length > 0) {
                const uniqueCurrencies = Array.from(new Set(newInvestments.map(inv => inv.currencyCode)));
                await tx.currency.createMany({
                    data: uniqueCurrencies.map(code => ({
                        code,
                        rateToBase: 1.0
                    })),
                    skipDuplicates: true
                });

                await tx.investment.createMany({
                    data: newInvestments.map(inv => ({
                        symbol: inv.symbol,
                        name: inv.name,
                        type: inv.type,
                        currencyCode: inv.currencyCode
                    })),
                    skipDuplicates: true
                });
            }

            const allInvestments = await tx.investment.findMany({
                where: {
                    symbol: { in: Array.from(uniqueSymbols) }
                }
            });
            return { ok: true as const, allInvestments };
        });

        if (!txSetup.ok) return txSetup.response;
        const investmentMap = new Map(txSetup.allInvestments.map(i => [i.symbol, i]));

        // 2. Pre-process Activities (Currency Conversion)
        console.log('Pre-processing activities for currency conversion...');

        const fxRateRequests = new Map<string, { from: string; to: string; date: Date }>();

        for (const activity of normalizedActivities) {
            const investment = investmentMap.get(activity.Symbol);
            if (!investment) throw new Error(`Investment not found for ${activity.Symbol}`);

            const actCurrency = activity.Currency || investment.currencyCode;
            if (actCurrency !== investment.currencyCode) {
                const dateObj = new Date(activity.parsedDate);
                const dateKey = dateObj.toISOString().split('T')[0];
                const key = `${actCurrency}_${investment.currencyCode}_${dateKey}`;

                if (!fxRateRequests.has(key)) {
                    fxRateRequests.set(key, { from: actCurrency, to: investment.currencyCode, date: dateObj });
                }
            }
        }

        const fxRateMap = new Map<string, number | null>();
        await Promise.all(
            Array.from(fxRateRequests.entries()).map(async ([key, req]) => {
                try {
                    const rate = await MarketDataService.getHistoricalExchangeRate(req.from, req.to, req.date);
                    fxRateMap.set(key, rate);
                } catch (e) {
                    console.error(`Error converting currency for ${key}:`, e);
                    fxRateMap.set(key, null);
                }
            })
        );

        const processedActivities = normalizedActivities.map((activity: any) => {
            const investment = investmentMap.get(activity.Symbol);
            if (!investment) throw new Error(`Investment not found for ${activity.Symbol}`);

            let finalCurrency = activity.Currency || investment.currencyCode;
            let finalPrice = activity.parsedPrice;
            let finalFee = activity.parsedFee;
            const finalQuantity = activity.parsedQuantity;

            if (finalCurrency !== investment.currencyCode) {
                const dateObj = new Date(activity.parsedDate);
                const dateKey = dateObj.toISOString().split('T')[0];
                const key = `${finalCurrency}_${investment.currencyCode}_${dateKey}`;
                const rate = fxRateMap.get(key);

                if (rate) {
                    console.log(`Conversion Rate (${finalCurrency}->${investment.currencyCode}) on ${activity.parsedDate}: ${rate}`);
                    finalPrice = finalPrice * rate;
                    finalFee = finalFee * rate;
                    finalCurrency = investment.currencyCode;
                } else {
                    console.warn(`Could not find exchange rate for ${finalCurrency}->${investment.currencyCode} on ${activity.parsedDate}. Keeping original currency.`);
                }
            }

            return {
                date: new Date(activity.parsedDate),
                type: normalizeActivityType(activity.Type),
                quantity: finalQuantity,
                price: finalPrice,
                fee: finalFee,
                currency: finalCurrency,
                investmentId: investment.id,
                accountId: activity.accountId || null,
                platformId: activity.platformId || null
            };
        });

        // 3. Create Activities atomically with final demo cap check
        const createdResult = await prisma.$transaction(async (tx) => {
            if (demo) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${IMPORT_WRITE_LOCK_ID})`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const currentCount = await tx.activity.count();
                if (currentCount + processedActivities.length > DEMO_ENTITY_LIMITS.maxActivities) {
                    return { ok: false as const, response: demoLimitResponse('activities', DEMO_ENTITY_LIMITS.maxActivities) };
                }
            }
            const res = await tx.activity.createMany({
                data: processedActivities
            });
            return { ok: true as const, count: res.count };
        });

        if (!createdResult.ok) return createdResult.response;
        invalidatePortfolioMutationCaches();

        // 3. Trigger Market Data Refresh (strict no-op in demo mode)
        try {
            console.log(`Prefetching market data for ${uniqueSymbols.size} symbols...`);
            await MarketDataService.refreshMarketData(Array.from(uniqueSymbols));

            console.log(`Checking for missing splits for ${uniqueSymbols.size} symbols...`);
            const { SplitService } = await import('@/lib/split-detector');
            await Promise.all(Array.from(uniqueSymbols).map(symbol =>
                SplitService.detectAndApply(symbol)
            ));
        } catch (error) {
            console.error('Error post-processing import:', error);
        }

        return NextResponse.json({
            success: true,
            count: createdResult.count
        });

    } catch (error) {
        console.error('Import execution error:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
