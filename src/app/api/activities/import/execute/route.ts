/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { extractAmfiSchemeCode, formatAmfiSymbol } from '@/lib/amfi';
import { extractUlipSfinCode, formatUlipSymbol } from '@/lib/ulip';
import { MarketDataService } from '@/lib/market-data';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { normalizeActivityType, PURE_CASH_ACTIVITY_TYPES } from '@/lib/activity-helpers';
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
const MAX_PROD_IMPORT_BYTES = 10 * 1024 * 1024; // 10 MB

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
            demo ? DEMO_MAX_BODY_BYTES : MAX_PROD_IMPORT_BYTES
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

        // Skip rows explicitly flagged as duplicates by validate step
        const actionableRows = activities.filter((a: any) => !a?.isDuplicate);
        if (actionableRows.length === 0) {
            return NextResponse.json({
                success: true,
                count: 0,
                skippedDuplicates: activities.length,
            });
        }

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        if (!scope.unrestricted) {
            const requestedAccountIds = Array.from(
                new Set(
                    actionableRows.map((a: any) =>
                        typeof a?.accountId === 'string' && a.accountId.trim() ? a.accountId.trim() : null
                    )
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

        // 1. Identify unique symbols (skip pure-cash rows where Symbol is empty/null)
        const uniqueSymbols = new Set<string>();
        const normalizedActivities = actionableRows.map((a: any) => {
            const normalizedType = normalizeActivityType(String(a?.Type ?? ''));
            const trimmedSymbol = String(a?.Symbol ?? '').trim();
            const isPureCash = Boolean(a?.isCashEntry) || (!trimmedSymbol && PURE_CASH_ACTIVITY_TYPES.has(normalizedType));

            if (isPureCash) {
                return {
                    ...a,
                    Type: normalizedType,
                    Symbol: null,
                    isCashEntry: true,
                    Currency: a?.Currency ? String(a.Currency).trim().toUpperCase() : 'USD',
                };
            }

            const amfiCode = trimmedSymbol ? extractAmfiSchemeCode(trimmedSymbol) : null;
            const ulipSfin = !amfiCode && trimmedSymbol ? extractUlipSfinCode(trimmedSymbol) : null;
            const canonicalSymbol = amfiCode
                ? formatAmfiSymbol(amfiCode)
                : ulipSfin
                  ? formatUlipSymbol(ulipSfin)
                  : canonicalizeSymbolInput(trimmedSymbol) || trimmedSymbol.toUpperCase();
            return {
                ...a,
                Type: normalizedType,
                Symbol: canonicalSymbol,
                isCashEntry: false,
                Currency: a?.Currency ? String(a.Currency).trim().toUpperCase() : a?.Currency,
            };
        });
        normalizedActivities.forEach((a: any) => {
            if (a.Symbol && !a.isCashEntry) uniqueSymbols.add(a.Symbol);
        });

        if (demo) {
            if (uniqueSymbols.size > DEMO_ENTITY_LIMITS.maxImportSymbolsDemo) {
                return NextResponse.json(
                    { error: `Demo mode limits imports to ${DEMO_ENTITY_LIMITS.maxImportSymbolsDemo} unique symbols per request.` },
                    { status: 400 }
                );
            }
            for (const row of normalizedActivities) {
                if (
                    (row.Symbol && !validateMaxStringLength(row.Symbol, 32)) ||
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
                uniqueSymbols.size > 0
                    ? prisma.marketDataCache.findMany({
                          where: { symbol: { in: Array.from(uniqueSymbols) }, price: { gt: 0 } },
                          select: { symbol: true },
                      })
                    : Promise.resolve([]),
            ]);
            if (activityCount + normalizedActivities.length > DEMO_ENTITY_LIMITS.maxActivities) {
                return demoLimitResponse('activities', DEMO_ENTITY_LIMITS.maxActivities);
            }
            if (uniqueSymbols.size > 0) {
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
        }

        const existingInvestments = uniqueSymbols.size > 0
            ? await prisma.investment.findMany({ where: { symbol: { in: Array.from(uniqueSymbols) } } })
            : [];

        const existingSymbolMap = new Map(existingInvestments.map((i) => [i.symbol, i]));

        const newInvestmentPromises = [];
        for (const symbol of uniqueSymbols) {
            if (existingSymbolMap.has(symbol)) continue;

            newInvestmentPromises.push((async () => {
                const activity = normalizedActivities.find((a: any) => a.Symbol === symbol);
                let name = activity?.Name;
                let type = activity?.['Investment Type'];
                let currency = activity?.Currency;

                try {
                    if (!name) {
                        const searchResults = await MarketDataService.searchSymbols(symbol);
                        const match = searchResults.find((r) => r.symbol === symbol) || searchResults[0];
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
                    symbol,
                    name: name || symbol,
                    type: type || 'EQUITY',
                    currencyCode: currency || 'USD',
                };
            })());
        }

        const newInvestments = await Promise.all(newInvestmentPromises);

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
                const uniqueCurrencies = Array.from(new Set(newInvestments.map((inv) => inv.currencyCode)));
                await tx.currency.createMany({
                    data: uniqueCurrencies.map((code) => ({ code, rateToBase: 1.0 })),
                    skipDuplicates: true,
                });

                await tx.investment.createMany({
                    data: newInvestments.map((inv) => ({
                        symbol: inv.symbol,
                        name: inv.name,
                        type: inv.type,
                        currencyCode: inv.currencyCode,
                    })),
                    skipDuplicates: true,
                });
            }

            const allInvestments = uniqueSymbols.size > 0
                ? await tx.investment.findMany({ where: { symbol: { in: Array.from(uniqueSymbols) } } })
                : [];
            return { ok: true as const, allInvestments };
        });

        if (!txSetup.ok) return txSetup.response;
        const investmentMap = new Map(txSetup.allInvestments.map((i) => [i.symbol, i]));

        // 2. Pre-process historical FX for trade-date USD attribution
        for (const activity of normalizedActivities) {
            const dateObj = new Date(activity.parsedDate || activity.Date);
            if (Number.isNaN(dateObj.getTime())) {
                return NextResponse.json({ error: 'One or more imported rows contain an invalid date.' }, { status: 400 });
            }
            const qty = Number(activity.parsedQuantity ?? activity.Quantity);
            const price = Number(activity.parsedPrice ?? activity.Price);
            const fee = Number(activity.parsedFee ?? activity.Fee ?? 0);
            if (!Number.isFinite(qty) || qty < 0 || !Number.isFinite(price) || price < 0 || !Number.isFinite(fee) || fee < 0) {
                return NextResponse.json({ error: 'Imported quantity, price, and fee must be non-negative finite numbers.' }, { status: 400 });
            }
        }

        const fxRateRequests = new Map<string, { from: string; to: string; date: Date }>();
        for (const activity of normalizedActivities) {
            const actCurrency = String(activity.Currency || 'USD').toUpperCase();
            const dateObj = new Date(activity.parsedDate || activity.Date);
            if (Number.isNaN(dateObj.getTime())) continue;
            const dateKey = dateObj.toISOString().split('T')[0];

            if (!activity.isCashEntry && activity.Symbol) {
                const investment = investmentMap.get(activity.Symbol);
                if (investment && actCurrency !== investment.currencyCode) {
                    const key = `${actCurrency}_${investment.currencyCode}_${dateKey}`;
                    if (!fxRateRequests.has(key)) {
                        fxRateRequests.set(key, { from: actCurrency, to: investment.currencyCode, date: dateObj });
                    }
                }
            }
            if (actCurrency !== 'USD' && !(Number.isFinite(Number(activity.fxRateToUsd)) && Number(activity.fxRateToUsd) > 0)) {
                const key = `${actCurrency}_USD_${dateKey}`;
                if (!fxRateRequests.has(key)) {
                    fxRateRequests.set(key, { from: actCurrency, to: 'USD', date: dateObj });
                }
            }
        }

        const fxRateMap = new Map<string, number | null>();
        await Promise.all(
            Array.from(fxRateRequests.entries()).map(async ([key, reqItem]) => {
                try {
                    const rate = await MarketDataService.getHistoricalExchangeRate(reqItem.from, reqItem.to, reqItem.date);
                    fxRateMap.set(key, rate);
                } catch (e) {
                    console.error(`Error converting currency for ${key}:`, e);
                    fxRateMap.set(key, null);
                }
            })
        );

        const processedActivities = normalizedActivities.map((activity: any) => {
            const dateObj = new Date(activity.parsedDate || activity.Date);
            const dateKey = !Number.isNaN(dateObj.getTime()) ? dateObj.toISOString().split('T')[0] : '';
            const origCurrency = String(activity.Currency || 'USD').toUpperCase();
            let finalCurrency = origCurrency;
            let finalPrice = Number(activity.parsedPrice ?? activity.Price) || 0;
            let finalFee = Number(activity.parsedFee ?? activity.Fee) || 0;
            const finalQuantity = Number(activity.parsedQuantity ?? activity.Quantity) || 0;

            let investmentId: string | null = null;
            if (!activity.isCashEntry && activity.Symbol) {
                const investment = investmentMap.get(activity.Symbol);
                if (!investment) throw new Error(`Investment not found for ${activity.Symbol}`);
                investmentId = investment.id;

                if (finalCurrency !== investment.currencyCode && dateKey) {
                    const rate = fxRateMap.get(`${finalCurrency}_${investment.currencyCode}_${dateKey}`);
                    if (rate && rate > 0) {
                        finalPrice *= rate;
                        finalFee *= rate;
                        finalCurrency = investment.currencyCode;
                    }
                }
            }

            const explicitUsdRate = Number(activity.fxRateToUsd);
            const fxRateToUsd =
                finalCurrency === 'USD'
                    ? 1
                    : Number.isFinite(explicitUsdRate) && explicitUsdRate > 0
                      ? explicitUsdRate
                      : dateKey
                        ? (fxRateMap.get(`${finalCurrency}_USD_${dateKey}`) ?? null)
                        : null;
            const explicitAccRate = Number(activity.fxRateToAccount);
            const fxRateToAccount = Number.isFinite(explicitAccRate) && explicitAccRate > 0 ? explicitAccRate : null;
            const fxRateSource =
                typeof activity.fxRateSource === 'string' && ['AUTO', 'MANUAL', 'BROKER'].includes(activity.fxRateSource)
                    ? activity.fxRateSource
                    : fxRateToUsd !== null
                      ? 'AUTO'
                      : null;

            return {
                date: dateObj,
                type: normalizeActivityType(activity.Type),
                quantity: finalQuantity,
                price: finalPrice,
                fee: finalFee,
                currency: finalCurrency,
                investmentId,
                accountId: activity.accountId || null,
                platformId: activity.platformId || null,
                fxRateToUsd,
                fxRateToAccount,
                fxRateSource,
                importHash: typeof activity.importHash === 'string' && activity.importHash.trim() ? activity.importHash.trim() : null,
                externalRef: typeof activity.externalRef === 'string' && activity.externalRef.trim() ? activity.externalRef.trim().slice(0, 128) : null,
                notes: typeof activity.notes === 'string' && activity.notes.trim() ? activity.notes.trim().slice(0, 500) : null,
                ...(activity.meta && typeof activity.meta === 'object' && !Array.isArray(activity.meta) ? { meta: activity.meta } : {}),
            };
        });

        // 3. Create Activities atomically with skipDuplicates: true for SHA-256 importHash idempotency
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
                data: processedActivities,
                skipDuplicates: true,
            });
            return { ok: true as const, count: res.count };
        });

        if (!createdResult.ok) return createdResult.response;
        invalidatePortfolioMutationCaches();

        // 4. Refresh market data & splits (strict no-op in demo mode)
        if (uniqueSymbols.size > 0) {
            try {
                await MarketDataService.refreshMarketData(Array.from(uniqueSymbols));
                const { SplitService } = await import('@/lib/split-detector');
                await Promise.all(Array.from(uniqueSymbols).map((symbol) => SplitService.detectAndApply(symbol)));
            } catch (error) {
                console.error('Error post-processing import:', error);
            }
        }

        const skippedDuplicates =
            (activities.length - actionableRows.length) +
            Math.max(0, processedActivities.length - createdResult.count);

        return NextResponse.json({
            success: true,
            count: createdResult.count,
            skippedDuplicates,
        });
    } catch (error) {
        console.error('Import execution error:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
