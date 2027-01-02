import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { checkDemoRateLimit } from '@/lib/demo-mode';
import { assertAccountAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { buildTaxStatusMap } from '@/lib/contribution-limits';
import { classifyAccountTaxStatus } from '@/lib/rebalance-extensions';
import { buildBehaviorMap } from '@/lib/activity-helpers';
import { buildHistoricalUsdFxLookupFromRows, resolveHistoricalFxRateFromSeries } from '@/lib/fx-historical';
import {
    replayTaxLotsAndCostBasis,
    type CostBasisMethod,
    type TaxLotAccountMeta,
    type TaxLotActivityInput,
} from '@/lib/tax-lots';
import {
    normalizeJurisdiction,
    scanHouseholdWashAndSuperficialEvents,
    type AccountTaxStatus,
    type TaxAlphaActivityRecord,
    type TaxAlphaOwnerMeta,
    type TaxAlphaPriceQuote,
} from '@/lib/tax-alpha';
import {
    VALID_TAX_PACK_JURISDICTIONS,
    buildCanadaTaxPack,
    buildIndiaTaxPack,
    buildTaxPackCsvExport,
    buildUsTaxPack,
    type T1135ActivityInput,
    type TaxPackDividendInput,
    type TaxPackJurisdiction,
    type TaxPackSymbolMeta,
} from '@/lib/tax-packs';

export const dynamic = 'force-dynamic';

function jurisdictionCurrency(jur: TaxPackJurisdiction): string {
    if (jur === 'US') return 'USD';
    if (jur === 'IN') return 'INR';
    return 'CAD';
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'tax-packs-read', 45, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const rawJur = (searchParams.get('jurisdiction') || 'CA').trim().toUpperCase();
        if (!(VALID_TAX_PACK_JURISDICTIONS as readonly string[]).includes(rawJur)) {
            return NextResponse.json({ error: 'jurisdiction must be CA, US, or IN.' }, { status: 400 });
        }
        const jurisdiction = rawJur as TaxPackJurisdiction;
        const displayCurrency = jurisdictionCurrency(jurisdiction);

        const defaultYear = new Date().getUTCFullYear() - 1;
        const rawYear = searchParams.get('taxYear');
        const taxYear =
            rawYear !== null && rawYear.trim() !== '' ? Number.parseInt(rawYear, 10) : defaultYear;
        if (!Number.isInteger(taxYear) || taxYear < 1990 || taxYear > new Date().getUTCFullYear() + 1) {
            return NextResponse.json({ error: 'Invalid taxYear parameter.' }, { status: 400 });
        }

        const format = (searchParams.get('format') || 'json').trim().toLowerCase();
        if (format !== 'json' && format !== 'csv') {
            return NextResponse.json({ error: 'format must be json or csv.' }, { status: 400 });
        }

        const requestedOwnerId = searchParams.get('ownerId')?.trim() || null;
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);

        const [ownersRaw, accountTypesRaw, activityTypesRaw, accountsRaw, activitiesRaw, proxyPairsRaw] =
            await Promise.all([
                prisma.owner.findMany({ orderBy: { name: 'asc' } }),
                prisma.accountType.findMany(),
                prisma.activityType.findMany(),
                prisma.account.findMany({
                    include: {
                        platform: { select: { name: true } },
                        ownerships: { include: { owner: true } },
                    },
                }),
                prisma.activity.findMany({
                    where: { investmentId: { not: null } },
                    include: {
                        investment: { select: { symbol: true, name: true, type: true, currencyCode: true } },
                        platform: { select: { name: true } },
                        account: {
                            include: {
                                ownerships: { include: { owner: true } },
                            },
                        },
                    },
                    orderBy: { date: 'asc' },
                }),
                prisma.taxProxyPair.findMany({
                    orderBy: [{ jurisdiction: 'asc' }, { sourceSymbol: 'asc' }],
                }),
            ]);

        const accessibleOwners = scope.unrestricted
            ? ownersRaw
            : ownersRaw.filter((o) => scope.allowedOwnerIds?.has(o.id));

        if (!scope.unrestricted && accessibleOwners.length === 0) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }
        if (requestedOwnerId && !accessibleOwners.some((o) => o.id === requestedOwnerId)) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const taxStatusMap = buildTaxStatusMap(accountTypesRaw);
        const behaviorMap = buildBehaviorMap(activityTypesRaw);

        const ownersById = new Map<string, TaxAlphaOwnerMeta>();
        for (const o of accessibleOwners) {
            ownersById.set(o.id, {
                id: o.id,
                name: o.name,
                taxJurisdiction: normalizeJurisdiction(o.taxJurisdiction),
                costBasisMethod: (o.costBasisMethod as CostBasisMethod) || 'CRA_ACB',
                marginalTaxRate: o.marginalTaxRate ?? null,
                capitalGainsInclusion: o.capitalGainsInclusion ?? null,
            });
        }

        const accessibleAccountIds: Set<string> | null = scope.unrestricted
            ? null
            : new Set(accountsRaw.filter((a) => assertAccountAccess(a, scope, 'READ')).map((a) => a.id));

        const accountTaxStatusById = new Map<string, AccountTaxStatus>();
        const accountMetaById = new Map<string, TaxLotAccountMeta>();
        const currencies = new Set<string>(['USD', 'CAD', displayCurrency]);
        let registeredAccountCount = 0;

        for (const acc of accountsRaw) {
            const cur = (acc.currency || 'USD').toUpperCase();
            currencies.add(cur);
            const status = classifyAccountTaxStatus(acc.type, taxStatusMap, cur);
            accountTaxStatusById.set(acc.id, status);
            if (
                (accessibleAccountIds === null || accessibleAccountIds.has(acc.id)) &&
                (status === 'TAX_FREE' || status === 'TAX_DEFERRED')
            ) {
                registeredAccountCount += 1;
            }
            accountMetaById.set(acc.id, {
                id: acc.id,
                name: acc.name,
                displayName: acc.displayName,
                type: acc.type,
                currency: cur,
                taxStatus: status,
                costBasisMethodOverride: acc.costBasisMethodOverride,
                ownerships: acc.ownerships.map((ow) => ({
                    ownerId: ow.ownerId,
                    ownerName: ow.owner.name,
                    ownershipPercent: ow.ownershipPercent,
                    costBasisMethod: ow.owner.costBasisMethod,
                    taxJurisdiction: ow.owner.taxJurisdiction,
                })),
            });
        }

        const symbols = new Set<string>();
        for (const a of activitiesRaw) {
            if (a.investment?.symbol) symbols.add(a.investment.symbol.toUpperCase());
            if (a.currency) currencies.add(a.currency.toUpperCase());
            if (a.investment?.currencyCode) currencies.add(a.investment.currencyCode.toUpperCase());
        }

        const fxSymbols = Array.from(currencies)
            .filter((c) => c !== 'USD')
            .map((c) => `${c}=X`);
        const allCacheSymbols = Array.from(new Set([...symbols, ...fxSymbols]));

        const cacheRows =
            allCacheSymbols.length > 0
                ? await prisma.marketDataCache.findMany({
                      where: { symbol: { in: allCacheSymbols } },
                      select: {
                          symbol: true,
                          price: true,
                          currency: true,
                          history: true,
                          dividendYield: true,
                          exDividendDate: true,
                          fundDomicile: true,
                          country: true,
                          countryAllocations: true,
                      },
                  })
                : [];

        const cacheBySymbol = new Map<string, (typeof cacheRows)[number]>();
        for (const r of cacheRows) cacheBySymbol.set(r.symbol.toUpperCase(), r);

        const spotUsdToCurrency: Record<string, number> = { USD: 1 };
        for (const c of currencies) {
            if (c === 'USD') continue;
            const row = cacheBySymbol.get(`${c}=X`);
            if (row && row.price > 0) spotUsdToCurrency[c] = row.price;
        }
        const fxLookup = buildHistoricalUsdFxLookupFromRows(
            Array.from(currencies),
            cacheRows.filter((r) => r.symbol.endsWith('=X')),
            spotUsdToCurrency
        );
        const spotUsdToDisplay = spotUsdToCurrency[displayCurrency] || 1;
        const spotUsdToCad = spotUsdToCurrency.CAD || 1;
        const spotFromToUsdByCurrency: Record<string, number> = { USD: 1 };
        const currentRatesByCurrency = new Map<string, number>([[displayCurrency, 1]]);
        for (const c of currencies) {
            if (c === 'USD') {
                currentRatesByCurrency.set('USD', spotUsdToDisplay);
                continue;
            }
            const usdToC = spotUsdToCurrency[c] || 1;
            spotFromToUsdByCurrency[c] = usdToC > 0 ? 1 / usdToC : 1;
            currentRatesByCurrency.set(c, usdToC > 0 ? spotUsdToDisplay / usdToC : 1);
        }

        const quotesBySymbol = new Map<string, TaxAlphaPriceQuote>();
        const currentPricesBySymbol = new Map<string, { price: number; currency: string }>();
        const symbolMetaBySymbol = new Map<string, TaxPackSymbolMeta>();

        for (const sym of symbols) {
            const row = cacheBySymbol.get(sym);
            if (row && row.price > 0) {
                const cur = (row.currency || 'USD').toUpperCase();
                currentPricesBySymbol.set(sym, { price: row.price, currency: cur });
                quotesBySymbol.set(sym, {
                    price: row.price,
                    currency: cur,
                    rateToDisplay: currentRatesByCurrency.get(cur) || 1,
                    dividendYield: row.dividendYield ?? null,
                    exDividendDate: row.exDividendDate ?? null,
                    fundDomicile: row.fundDomicile ?? null,
                    countryAllocations: row.countryAllocations ?? null,
                });
            }
            symbolMetaBySymbol.set(sym, {
                symbol: sym,
                currency: row?.currency?.toUpperCase() ?? null,
                fundDomicile: row?.fundDomicile ?? null,
                country: row?.country ?? null,
            });
        }
        for (const a of activitiesRaw) {
            if (!a.investment?.symbol) continue;
            const sym = a.investment.symbol.toUpperCase();
            const existingMeta = symbolMetaBySymbol.get(sym);
            if (existingMeta) {
                if (!existingMeta.investmentType) existingMeta.investmentType = a.investment.type;
                if (!existingMeta.name) existingMeta.name = a.investment.name;
                if (!existingMeta.currency) existingMeta.currency = a.investment.currencyCode?.toUpperCase() ?? null;
            }
        }

        const taxLotInputs: TaxLotActivityInput[] = activitiesRaw
            .filter((a) => Boolean(a.investment?.symbol))
            .map((a) => ({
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
                account: a.accountId ? accountMetaById.get(a.accountId) || null : null,
                investment: a.investment
                    ? { symbol: a.investment.symbol, currencyCode: a.investment.currencyCode }
                    : null,
                fxRateToUsd: a.fxRateToUsd,
                fxRateSource: a.fxRateSource,
                lotSelection: a.lotSelection,
            }));

        const replay = replayTaxLotsAndCostBasis({
            activities: taxLotInputs,
            displayCurrency,
            fxLookup,
            currentPricesBySymbol,
            spotUsdToDisplay,
            spotFromToUsdByCurrency,
            currentRatesByCurrency,
            behaviorMap,
            accountMetaById,
            defaultCostBasisMethod:
                jurisdiction === 'US' ? 'FIFO' : jurisdiction === 'IN' ? 'INDIA_FIFO' : 'CRA_ACB',
        });

        const accessibleDisposals = replay.realizedDisposals.filter((d) => {
            if (accessibleAccountIds !== null && (!d.accountId || !accessibleAccountIds.has(d.accountId))) {
                return false;
            }
            if (requestedOwnerId && d.ownerId !== requestedOwnerId) return false;
            return true;
        });

        const allHouseholdAlphaRecords: TaxAlphaActivityRecord[] = activitiesRaw
            .filter((a) => Boolean(a.investment?.symbol))
            .map((a) => ({
                id: a.id,
                type: a.type,
                date: a.date,
                quantity: a.quantity,
                price: a.price,
                currency: a.currency,
                accountId: a.accountId,
                accountLabel: a.account?.displayName || (a.account ? `${a.account.name} ${a.account.type}` : 'Unassigned'),
                symbol: a.investment!.symbol.toUpperCase(),
                taxStatus: a.accountId ? accountTaxStatusById.get(a.accountId) || 'TAXABLE' : 'TAXABLE',
            }));

        const historicalDripSymbols = new Set(
            activitiesRaw
                .filter((a) => a.type.toUpperCase() === 'DRIP' && a.investment?.symbol)
                .map((a) => a.investment!.symbol.toUpperCase())
        );

        const washCheck = scanHouseholdWashAndSuperficialEvents({
            realizedDisposals: accessibleDisposals,
            allHouseholdActivities: allHouseholdAlphaRecords,
            accountTaxStatusById,
            accessibleAccountIds,
            quotesBySymbol,
            proxyPairs: proxyPairsRaw,
            historicalDripSymbols,
            ownerJurisdiction: jurisdiction,
        });

        // Build trade-date FX helper for CAD T1135 cost basis and selling outlays/dividends
        const toDateFxRate = (date: Date, fromCur: string, toCur: string, storedToUsd?: number | null): number => {
            const from = (fromCur || 'USD').toUpperCase();
            const to = toCur.toUpperCase();
            if (from === to) return 1;
            const dateKey = date.toISOString().slice(0, 10);
            const fromSeries = from === 'USD' ? undefined : fxLookup.usdToCurrency.get(from);
            const usdToFrom =
                from === 'USD'
                    ? 1
                    : resolveHistoricalFxRateFromSeries(fromSeries, dateKey, spotUsdToCurrency[from] || 1);
            const fromToUsd =
                from === 'USD'
                    ? 1
                    : storedToUsd && storedToUsd > 0
                      ? storedToUsd
                      : usdToFrom > 0
                        ? 1 / usdToFrom
                        : 1;
            const toSeries = to === 'USD' ? undefined : fxLookup.usdToCurrency.get(to);
            const usdToTarget =
                to === 'USD'
                    ? 1
                    : resolveHistoricalFxRateFromSeries(
                          toSeries,
                          dateKey,
                          to === 'CAD' ? spotUsdToCad : spotUsdToDisplay
                      );
            return fromToUsd * usdToTarget;
        };

        const feesByActivityId = new Map<string, number>();
        const dividends: TaxPackDividendInput[] = [];
        const t1135Activities: T1135ActivityInput[] = [];

        for (const a of activitiesRaw) {
            if (!a.investment?.symbol) continue;
            if (accessibleAccountIds !== null && (!a.accountId || !accessibleAccountIds.has(a.accountId))) {
                continue;
            }
            let ownerFactor = 1;
            if (requestedOwnerId) {
                const match = a.account?.ownerships?.find(
                    (ow) => ow.ownerId === requestedOwnerId && Number(ow.ownershipPercent) > 0
                );
                if (!match) continue;
                ownerFactor = Number(match.ownershipPercent) / 100;
            }

            const dateKey = a.date.toISOString().slice(0, 10);
            const upperSym = a.investment.symbol.toUpperCase();
            const upperType = a.type.toUpperCase();
            const rateDisplay = toDateFxRate(a.date, a.currency, displayCurrency, a.fxRateToUsd);
            const rateCad = toDateFxRate(a.date, a.currency, 'CAD', a.fxRateToUsd);
            const scaledQty = upperType === 'STOCK_SPLIT' || upperType === 'SPLIT' ? Math.abs(a.quantity) : Math.abs(a.quantity) * ownerFactor;
            const scaledFee = Math.max(0, (a.fee || 0) * ownerFactor);

            if (upperType === 'SELL' || upperType === 'REMOVE') {
                feesByActivityId.set(a.id, scaledFee * rateDisplay);
            }
            if (upperType === 'DIVIDEND' || upperType === 'DRIP') {
                dividends.push({
                    id: a.id,
                    date: dateKey,
                    symbol: upperSym,
                    accountId: a.accountId,
                    amountDisplay: scaledQty * Math.max(0, a.price) * rateDisplay,
                });
            }
            t1135Activities.push({
                id: a.id,
                date: dateKey,
                type: upperType,
                symbol: upperSym,
                accountId: a.accountId,
                quantity: scaledQty,
                costBasisDeltaCad: (scaledQty * Math.max(0, a.price) + scaledFee) * rateCad,
                proceedsCad: Math.max(0, scaledQty * Math.max(0, a.price) - scaledFee) * rateCad,
            });
        }

        const selectedOwnerMeta = requestedOwnerId ? ownersById.get(requestedOwnerId) : undefined;
        const pack =
            jurisdiction === 'CA'
                ? buildCanadaTaxPack({
                      taxYear,
                      currency: displayCurrency,
                      realizedDisposals: accessibleDisposals,
                      washConflicts: washCheck.conflicts,
                      accountTaxStatusById,
                      symbolMetaBySymbol,
                      t1135Activities,
                      dividends,
                      feesByActivityId,
                      inclusionRatePct: selectedOwnerMeta?.capitalGainsInclusion ?? null,
                      registeredAccountCount,
                  })
                : jurisdiction === 'US'
                  ? buildUsTaxPack({
                        taxYear,
                        currency: displayCurrency,
                        realizedDisposals: accessibleDisposals,
                        washConflicts: washCheck.conflicts,
                        accountTaxStatusById,
                    })
                  : buildIndiaTaxPack({
                        taxYear,
                        currency: displayCurrency,
                        realizedDisposals: accessibleDisposals,
                        accountTaxStatusById,
                        symbolMetaBySymbol,
                        dividends,
                    });

        if (format === 'csv') {
            const { filename, csv } = buildTaxPackCsvExport(pack);
            return new Response(csv, {
                status: 200,
                headers: {
                    'Content-Type': 'text/csv; charset=utf-8',
                    'Content-Disposition': `attachment; filename="${filename}"`,
                    'X-Content-Type-Options': 'nosniff',
                    'Cache-Control': 'no-store',
                },
            });
        }

        return NextResponse.json({
            ...pack,
            ownerId: requestedOwnerId,
            accessibleOwners: accessibleOwners.map((o) => ({
                id: o.id,
                name: o.name,
                taxJurisdiction: o.taxJurisdiction,
            })),
            generatedAt: new Date().toISOString(),
        });
    } catch (error) {
        console.error('Error generating tax pack:', error);
        return NextResponse.json({ error: 'Failed to generate tax filing pack.' }, { status: 500 });
    }
}
