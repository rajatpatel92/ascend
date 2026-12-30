import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { checkDemoRateLimit } from '@/lib/demo-mode';
import { assertAccountAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { buildTaxStatusMap } from '@/lib/contribution-limits';
import { classifyAccountTaxStatus } from '@/lib/rebalance-extensions';
import { buildBehaviorMap } from '@/lib/activity-helpers';
import { buildHistoricalUsdFxLookupFromRows } from '@/lib/fx-historical';
import {
    replayTaxLotsAndCostBasis,
    type CostBasisMethod,
    type TaxLotAccountMeta,
    type TaxLotActivityInput,
} from '@/lib/tax-lots';
import {
    auditAssetLocationAndFwt,
    normalizeJurisdiction,
    scanHouseholdWashAndSuperficialEvents,
    scanTaxLossCandidates,
    type AccountTaxStatus,
    type AssetLocationHoldingInput,
    type TaxAlphaActivityRecord,
    type TaxAlphaOwnerMeta,
    type TaxAlphaPriceQuote,
} from '@/lib/tax-alpha';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';

export const dynamic = 'force-dynamic';
const SUPPORTED_CURRENCY_CODES = new Set(SUPPORTED_CURRENCIES.map((c) => c.code));

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'tax-alpha-read', 45, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const rawCurrency = searchParams.get('currency')?.trim().toUpperCase() || 'CAD';
        if (!SUPPORTED_CURRENCY_CODES.has(rawCurrency)) {
            return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
        }
        const displayCurrency = rawCurrency;
        const requestedOwnerId = searchParams.get('ownerId')?.trim() || null;
        const rawMinLoss = Number(searchParams.get('minLoss') ?? 250);
        const minLossDisplay = Number.isFinite(rawMinLoss) && rawMinLoss >= 0 ? Math.min(rawMinLoss, 1_000_000) : 250;
        const rawTaxRate = searchParams.get('taxRate');
        const taxRateOverridePct =
            rawTaxRate !== null && rawTaxRate.trim() !== '' && Number.isFinite(Number(rawTaxRate))
                ? Math.max(0, Math.min(100, Number(rawTaxRate)))
                : null;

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

        const taxStatusMap = buildTaxStatusMap(accountTypesRaw);
        const behaviorMap = buildBehaviorMap(activityTypesRaw);

        // Determine accessible owners & accounts (strict fail-closed RBAC)
        const accessibleOwners = scope.unrestricted
            ? ownersRaw
            : ownersRaw.filter((o) => scope.allowedOwnerIds?.has(o.id));

        if (requestedOwnerId && !accessibleOwners.some((o) => o.id === requestedOwnerId)) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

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
        const accountLabelById = new Map<string, string>();
        const currencies = new Set<string>(['USD', displayCurrency]);

        for (const acc of accountsRaw) {
            const cur = (acc.currency || 'USD').toUpperCase();
            currencies.add(cur);
            const status = classifyAccountTaxStatus(acc.type, taxStatusMap, cur);
            accountTaxStatusById.set(acc.id, status);
            const label = acc.displayName || `${acc.name} ${acc.type}`;
            accountLabelById.set(acc.id, label);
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
                          countryAllocations: true,
                      },
                  })
                : [];

        const cacheBySymbol = new Map<string, (typeof cacheRows)[number]>();
        for (const r of cacheRows) {
            cacheBySymbol.set(r.symbol.toUpperCase(), r);
        }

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
        for (const sym of symbols) {
            const row = cacheBySymbol.get(sym);
            if (!row || row.price <= 0) continue;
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
            defaultCostBasisMethod: 'CRA_ACB',
        });

        const historicalDripSymbols = new Set<string>();
        const allHouseholdActivities: TaxAlphaActivityRecord[] = [];
        for (const a of activitiesRaw) {
            if (!a.investment?.symbol) continue;
            const sym = a.investment.symbol.toUpperCase();
            const upperType = String(a.type || '').trim().toUpperCase();
            if (upperType === 'DRIP') historicalDripSymbols.add(sym);
            allHouseholdActivities.push({
                id: a.id,
                date: a.date,
                type: upperType,
                symbol: sym,
                quantity: a.quantity,
                accountId: a.accountId,
                accountLabel: a.accountId ? accountLabelById.get(a.accountId) || 'Account' : 'Unassigned',
                taxStatus: a.accountId ? accountTaxStatusById.get(a.accountId) || 'TAXABLE' : 'TAXABLE',
            });
        }

        // Filter open lots strictly to accessible accounts & selected owner before exposing candidates
        const visibleOpenLots = replay.openLots.filter((lot) => {
            if (accessibleAccountIds !== null && (!lot.accountId || !accessibleAccountIds.has(lot.accountId))) {
                return false;
            }
            if (requestedOwnerId && lot.ownerId !== requestedOwnerId) {
                return false;
            }
            return true;
        });

        // Scope proxy pairs visible to caller (global defaults + accessible owner pairs)
        const visibleProxyPairs = proxyPairsRaw.filter(
            (p) => !p.ownerId || ownersById.has(p.ownerId)
        );

        const primaryOwner = requestedOwnerId
            ? ownersById.get(requestedOwnerId)
            : Array.from(ownersById.values())[0];
        const primaryJurisdiction = primaryOwner?.taxJurisdiction ?? 'CA';

        const candidates = scanTaxLossCandidates({
            openLots: visibleOpenLots,
            ownersById,
            quotesBySymbol,
            proxyPairs: visibleProxyPairs,
            historicalDripSymbols,
            minLossDisplay,
            taxRateOverridePct,
        });

        const visibleSymbols: Set<string> | null =
            accessibleAccountIds === null
                ? null
                : (() => {
                      const set = new Set<string>();
                      for (const lot of visibleOpenLots) {
                          set.add(lot.symbol.toUpperCase());
                      }
                      for (const a of activitiesRaw) {
                          if (a.accountId && accessibleAccountIds.has(a.accountId) && a.investment?.symbol) {
                              set.add(a.investment.symbol.toUpperCase());
                          }
                      }
                      return set;
                  })();

        const washReport = scanHouseholdWashAndSuperficialEvents({
            realizedDisposals: replay.realizedDisposals,
            allHouseholdActivities,
            accountTaxStatusById,
            accessibleAccountIds,
            visibleSymbols,
            quotesBySymbol,
            proxyPairs: visibleProxyPairs,
            historicalDripSymbols,
            ownerJurisdiction: primaryJurisdiction,
        });

        const currentYearPrefix = `${new Date().getUTCFullYear()}-`;
        const ytdRealizedGainDisplay = replay.realizedDisposals
            .filter((d) => {
                if (!d.date.startsWith(currentYearPrefix)) return false;
                if (accessibleAccountIds !== null && (!d.accountId || !accessibleAccountIds.has(d.accountId))) {
                    return false;
                }
                if (requestedOwnerId && d.ownerId !== requestedOwnerId) return false;
                const status = d.accountId ? accountTaxStatusById.get(d.accountId) : 'TAXABLE';
                return (status || 'TAXABLE') === 'TAXABLE';
            })
            .reduce((s, d) => s + d.totalRealizedGainDisplay, 0);

        // Aggregate holdings by (accountId, symbol) for Asset Location & FWT Auditor
        const holdingMap = new Map<string, AssetLocationHoldingInput>();
        const invTypeBySymbol = new Map<string, string>();
        const invNameBySymbol = new Map<string, string>();
        for (const a of activitiesRaw) {
            if (a.investment?.symbol) {
                const sym = a.investment.symbol.toUpperCase();
                if (!invTypeBySymbol.has(sym)) invTypeBySymbol.set(sym, a.investment.type || 'EQUITY');
                if (!invNameBySymbol.has(sym) && a.investment.name) invNameBySymbol.set(sym, a.investment.name);
            }
        }
        for (const lot of visibleOpenLots) {
            if (lot.remainingQuantity <= 1e-8) continue;
            const quote = quotesBySymbol.get(lot.symbol.toUpperCase());
            if (!quote || quote.price <= 0) continue;
            const accId = lot.accountId || 'unassigned';
            const key = `${accId}::${lot.symbol.toUpperCase()}`;
            const valDisplay = lot.remainingQuantity * quote.price * quote.rateToDisplay;
            const existing = holdingMap.get(key);
            if (existing) {
                existing.valueDisplay += valDisplay;
            } else {
                const accMeta = lot.accountId ? accountMetaById.get(lot.accountId) : undefined;
                const ownerMeta = ownersById.get(lot.ownerId);
                holdingMap.set(key, {
                    symbol: lot.symbol.toUpperCase(),
                    name: invNameBySymbol.get(lot.symbol.toUpperCase()) || lot.symbol,
                    investmentType: invTypeBySymbol.get(lot.symbol.toUpperCase()) || 'ETF',
                    accountId: lot.accountId,
                    accountLabel: lot.accountLabel,
                    accountType: accMeta?.type || 'Margin',
                    taxStatus: (lot.taxBucket as AccountTaxStatus) || 'TAXABLE',
                    ownerJurisdiction: ownerMeta?.taxJurisdiction || primaryJurisdiction,
                    valueDisplay: valDisplay,
                    dividendYield: typeof quote.dividendYield === 'number' ? quote.dividendYield : 0,
                    fundDomicile: quote.fundDomicile ?? null,
                    countryAllocations: quote.countryAllocations ?? null,
                });
            }
        }

        const assetLocation = auditAssetLocationAndFwt(Array.from(holdingMap.values()));

        return NextResponse.json({
            currency: displayCurrency,
            selectedOwnerId: requestedOwnerId,
            primaryJurisdiction,
            owners: Array.from(ownersById.values()),
            ytdRealizedGainDisplay: Math.round(ytdRealizedGainDisplay * 100) / 100,
            candidates,
            washConflicts: washReport.conflicts,
            activeCooldowns: washReport.activeCooldowns,
            dripHazards: washReport.dripHazards,
            assetLocation,
        });
    } catch (error) {
        console.error('Tax Alpha API Error:', error);
        return NextResponse.json({ error: 'Failed to compute tax alpha analytics.' }, { status: 500 });
    }
}
