import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { MarketDataService } from '@/lib/market-data';
import { PortfolioAnalytics } from '@/lib/portfolio-analytics';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import { classifyAccountTaxStatus } from '@/lib/rebalance-extensions';
import { buildTaxStatusMap, normalizeTaxStatus } from '@/lib/contribution-limits';
import { calculatePortfolioHoldingsLookThrough, type HoldingsLookThroughConstituent } from '@/lib/holdings-look-through';
import {
    VALID_COMPOUNDING_MODES,
    VALID_FIXED_INCOME_TYPES,
    evaluateFixedIncomeInstrument,
    type CompoundingMode,
    type FixedIncomeType,
} from '@/lib/fixed-income';
import {
    VALID_EQUITY_GRANT_TYPES,
    buildQuarterlyWaterfall,
    sanitizeVestSchedule,
    type EquityGrantRecord,
    type EquityGrantType,
} from '@/lib/equity-comp';
import {
    VALID_DRAWDOWN_ORDERS,
    VALID_FIRE_GUARDRAILS,
    VALID_FIRE_JURISDICTIONS,
    VALID_FIRE_REGIMES,
    VALID_FIRE_SIM_MODES,
    runFireMonteCarlo,
    type FireGuardrailStrategy,
    type FireJurisdiction,
    type FireRegime,
    type FireSimMode,
    type LifecycleCashflowEvent,
    type TaxContainerBalances,
    type TaxDrawdownOrder,
} from '@/lib/fire-montecarlo';
import { sanitizeLifecycleCashflows } from '@/lib/fire-profiles';
import {
    buildActivityOwnerWhere,
    filterActivitiesByOwnerScope,
    pickOwnerIdParam,
    resolveAccessibleOwnerScope,
    resolveProfileScopeKey,
} from '@/lib/household-scope';
import { checkDemoRateLimit, readDemoBoundedJson } from '@/lib/demo-mode';
import type { UnderlyingHoldingEntry } from '@/lib/issuers/types';

export const dynamic = 'force-dynamic';

const SUPPORTED_CURRENCY_CODES = new Set(SUPPORTED_CURRENCIES.map((c) => c.code));

export async function POST(request: Request) {
    // RPC-style read-only simulation: READ-scope API keys are explicitly permitted
    const authResult = await requireAuth(request, {
        allowedRoles: ['ADMIN', 'EDITOR', 'VIEWER'],
        allowApiKey: true,
        requiredApiKeyScope: 'READ',
    });
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'fire-simulate', 45, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const bounded = await readDemoBoundedJson<Record<string, unknown>>(request, 64 * 1024);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const requestedOwnerId = pickOwnerIdParam(body.ownerId, searchParams.get('ownerId'));
        const resolvedScope = resolveProfileScopeKey(requestedOwnerId, scope, 'READ');
        if (!resolvedScope.ok) {
            return NextResponse.json({ error: resolvedScope.error }, { status: resolvedScope.status });
        }
        const targetOwnerId = resolvedScope.ownerId;

        const rawCurrency =
            typeof body.currency === 'string' && body.currency.trim()
                ? body.currency.trim().toUpperCase()
                : searchParams.get('currency')?.trim().toUpperCase() || 'CAD';
        if (!SUPPORTED_CURRENCY_CODES.has(rawCurrency)) {
            return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
        }
        const targetCurrency = rawCurrency;

        // 1. Live portfolio auto-calibration (scoped to caller/owner)
        const activityOwnerWhere = buildActivityOwnerWhere(scope);
        const activeFilterWhere = { OR: [{ accountId: null }, { account: { isActive: true } }] };

        const [accountTypesRaw, rawActivities, fixedIncomeRows, grantRows] = await Promise.all([
            prisma.accountType.findMany({ select: { name: true, currency: true, taxStatus: true } }),
            prisma.activity.findMany({
                where: activityOwnerWhere
                    ? ({ AND: [activeFilterWhere, activityOwnerWhere] } as never)
                    : activeFilterWhere,
                select: {
                    type: true,
                    quantity: true,
                    price: true,
                    fee: true,
                    currency: true,
                    date: true,
                    accountId: true,
                    investment: { select: { symbol: true, name: true, type: true, currencyCode: true } },
                    account: {
                        select: {
                            id: true,
                            type: true,
                            currency: true,
                            isActive: true,
                            ownerships: { select: { ownerId: true, ownershipPercent: true } },
                        },
                    },
                },
                orderBy: { date: 'asc' },
            }),
            prisma.fixedIncomeInstrument.findMany({
                where: {
                    isActive: true,
                    ...(targetOwnerId
                        ? { ownerId: targetOwnerId }
                        : !scope.unrestricted
                          ? { ownerId: { in: Array.from(scope.allowedOwnerIds || []) } }
                          : {}),
                },
                include: { account: { select: { type: true, currency: true } } },
            }),
            prisma.equityGrant.findMany({
                where: targetOwnerId
                    ? { ownerId: targetOwnerId }
                    : !scope.unrestricted
                      ? { ownerId: { in: Array.from(scope.allowedOwnerIds || []) } }
                      : {},
            }),
        ]);

        const taxStatusMap = buildTaxStatusMap(
            accountTypesRaw.map((at) => ({
                name: at.name,
                currency: (at.currency || 'USD').toUpperCase(),
                taxStatus: at.taxStatus
                    ? normalizeTaxStatus(at.taxStatus, classifyAccountTaxStatus(at.name))
                    : classifyAccountTaxStatus(at.name),
            }))
        );

        const accessibleActivities = filterActivitiesByOwnerScope(rawActivities, scope);
        const ownerFilteredActivities = targetOwnerId
            ? accessibleActivities
                  .map((a) => {
                      const share = a.account?.ownerships?.find(
                          (o) => o.ownerId === targetOwnerId && Number(o.ownershipPercent) > 0
                      );
                      if (!share) return null;
                      const factor = Number(share.ownershipPercent) / 100;
                      const isSplit = a.type.toUpperCase() === 'SPLIT' || a.type.toUpperCase() === 'STOCK_SPLIT';
                      return Math.abs(factor - 1) < 1e-6 || isSplit
                          ? a
                          : { ...a, quantity: a.quantity * factor, fee: a.fee != null ? a.fee * factor : a.fee };
                  })
                  .filter((a): a is NonNullable<typeof a> => a !== null)
            : accessibleActivities;

        const holdingActivities = ownerFilteredActivities.filter((a) => Boolean(a.investment?.symbol));

        // Track per-symbol share counts AND per-account share counts for tax-container split
        const qtyBySymbolAndTax = new Map<string, { taxable: number; taxDeferred: number; taxFree: number }>();
        const symbolMeta = new Map<string, { name: string; type: string; currency: string }>();
        for (const a of holdingActivities) {
            const sym = a.investment!.symbol.toUpperCase();
            if (!symbolMeta.has(sym)) {
                symbolMeta.set(sym, {
                    name: a.investment!.name || sym,
                    type: a.investment!.type || 'Equity',
                    currency: (a.investment!.currencyCode || a.currency || 'USD').toUpperCase(),
                });
            }
            const status = a.account
                ? classifyAccountTaxStatus(a.account.type, taxStatusMap, a.account.currency)
                : 'TAXABLE';
            const bucketKey = status === 'TAX_FREE' ? 'taxFree' : status === 'TAX_DEFERRED' ? 'taxDeferred' : 'taxable';
            let entry = qtyBySymbolAndTax.get(sym);
            if (!entry) {
                entry = { taxable: 0, taxDeferred: 0, taxFree: 0 };
                qtyBySymbolAndTax.set(sym, entry);
            }
            const upperType = a.type.toUpperCase();
            const absQty = Math.abs(a.quantity);
            if (upperType === 'STOCK_SPLIT' || upperType === 'SPLIT') {
                if (absQty > 0) {
                    entry.taxable *= absQty;
                    entry.taxDeferred *= absQty;
                    entry.taxFree *= absQty;
                }
            } else if (
                upperType === 'BUY' ||
                upperType === 'DRIP' ||
                upperType === 'DEPOSIT' ||
                upperType === 'TRANSFER_IN' ||
                upperType === 'ADD'
            ) {
                entry[bucketKey] += absQty;
            } else if (
                upperType === 'SELL' ||
                upperType === 'WITHDRAWAL' ||
                upperType === 'TRANSFER_OUT' ||
                upperType === 'REMOVE'
            ) {
                entry[bucketKey] = Math.max(0, entry[bucketKey] - absQty);
            }
        }

        const totalHoldings = PortfolioAnalytics.computeHoldingsState(holdingActivities as never);
        const allSymbols = Array.from(
            new Set([
                ...Object.keys(totalHoldings).filter((s) => totalHoldings[s] > 1e-5).map((s) => s.toUpperCase()),
                ...grantRows.map((g) => g.symbol.trim().toUpperCase()),
            ])
        );

        const priceBySymbol: Record<string, number> = {};
        const priceCurrencyBySymbol: Record<string, string> = {};
        const cacheMetaBySymbol = new Map<string, { topHoldings: unknown; sector: string | null; country: string | null }>();

        if (allSymbols.length > 0) {
            const cachedRows = await prisma.marketDataCache.findMany({
                where: { symbol: { in: allSymbols } },
                select: { symbol: true, price: true, currency: true, topHoldings: true, sector: true, country: true },
            });
            for (const c of cachedRows) {
                const sym = c.symbol.toUpperCase();
                if (typeof c.price === 'number' && Number.isFinite(c.price) && c.price > 0) {
                    priceBySymbol[sym] = c.price;
                    if (c.currency) priceCurrencyBySymbol[sym] = c.currency.toUpperCase();
                }
                cacheMetaBySymbol.set(sym, {
                    topHoldings: c.topHoldings ?? null,
                    sector: c.sector ?? null,
                    country: c.country ?? null,
                });
            }
            const missingSymbols = allSymbols.filter((s) => !(priceBySymbol[s] > 0));
            if (missingSymbols.length > 0) {
                await Promise.all(
                    missingSymbols.map(async (sym) => {
                        try {
                            const md = await MarketDataService.getPrice(sym, { includeHoldings: false });
                            if (md && typeof md.price === 'number' && Number.isFinite(md.price) && md.price > 0) {
                                priceBySymbol[sym] = md.price;
                                if (md.currency) priceCurrencyBySymbol[sym] = md.currency.toUpperCase();
                            }
                        } catch {
                            // Leave missing symbol price at 0
                        }
                    })
                );
            }
        }

        const fxCurrencies = Array.from(
            new Set(
                [
                    ...Object.values(priceCurrencyBySymbol),
                    ...fixedIncomeRows.map((f) => f.currency.toUpperCase()),
                    ...grantRows.map((g) => g.currency.toUpperCase()),
                ].filter((c) => c && c !== targetCurrency)
            )
        );
        const fxRatesToTarget: Record<string, number> = { [targetCurrency]: 1 };
        await Promise.all(
            fxCurrencies.map(async (cur) => {
                try {
                    const rate = await MarketDataService.getExchangeRate(cur, targetCurrency);
                    fxRatesToTarget[cur] = rate && rate > 0 ? rate : 1;
                } catch {
                    fxRatesToTarget[cur] = 1;
                }
            })
        );

        const fxToTarget = (amount: number, cur: string): number => {
            const c = (cur || targetCurrency).trim().toUpperCase();
            return c === targetCurrency ? amount : amount * (fxRatesToTarget[c] ?? 1);
        };
        const convertCurrency = (amount: number, fromCur: string, toCur: string): number => {
            const f = (fromCur || targetCurrency).trim().toUpperCase();
            const t = (toCur || targetCurrency).trim().toUpperCase();
            if (f === t) return amount;
            const fr = fxRatesToTarget[f] ?? 1;
            const tr = fxRatesToTarget[t] ?? 1;
            return tr > 0 ? (amount * fr) / tr : amount;
        };

        // Accumulate liquid portfolio tax containers and look-through constituents
        const autoContainers: TaxContainerBalances = { taxable: 0, taxDeferred: 0, taxFree: 0 };
        const constituents: HoldingsLookThroughConstituent[] = [];

        for (const [rawSym, qty] of Object.entries(totalHoldings)) {
            if (!(qty > 1e-5)) continue;
            const sym = rawSym.toUpperCase();
            const price = priceBySymbol[sym] ?? 0;
            if (!(price > 0)) continue;
            const meta = symbolMeta.get(sym);
            const pCur = priceCurrencyBySymbol[sym] ?? meta?.currency ?? targetCurrency;
            const unitDisplay = fxToTarget(price, pCur);
            const valueDisplay = qty * unitDisplay;

            const split = qtyBySymbolAndTax.get(sym);
            const splitSum = split ? split.taxable + split.taxDeferred + split.taxFree : 0;
            if (split && splitSum > 1e-5) {
                autoContainers.taxable += valueDisplay * (split.taxable / splitSum);
                autoContainers.taxDeferred += valueDisplay * (split.taxDeferred / splitSum);
                autoContainers.taxFree += valueDisplay * (split.taxFree / splitSum);
            } else {
                autoContainers.taxable += valueDisplay;
            }

            const cache = cacheMetaBySymbol.get(sym);
            constituents.push({
                symbol: sym,
                name: meta?.name ?? sym,
                type: meta?.type ?? 'Equity',
                value: valueDisplay,
                currency: targetCurrency,
                sector: cache?.sector ?? null,
                country: cache?.country ?? null,
                topHoldings: (cache?.topHoldings as UnderlyingHoldingEntry[] | null) ?? null,
            });
        }

        const asOfDate = new Date();
        let fixedIncomeTotalDisplay = 0;
        for (const fi of fixedIncomeRows) {
            const rawType = String(fi.instrumentType || 'GIC').trim().toUpperCase();
            const instrumentType: FixedIncomeType = (VALID_FIXED_INCOME_TYPES as readonly string[]).includes(rawType)
                ? (rawType as FixedIncomeType)
                : 'GIC';
            const rawComp = String(fi.compounding || 'ANNUAL').trim().toUpperCase();
            const compounding: CompoundingMode = (VALID_COMPOUNDING_MODES as readonly string[]).includes(rawComp)
                ? (rawComp as CompoundingMode)
                : 'ANNUAL';
            const evalRes = evaluateFixedIncomeInstrument(
                {
                    id: fi.id,
                    ownerId: fi.ownerId,
                    accountId: fi.accountId,
                    name: fi.name,
                    instrumentType,
                    issuer: fi.issuer,
                    currency: fi.currency.toUpperCase(),
                    principal: fi.principal,
                    faceValue: fi.faceValue,
                    couponRate: fi.couponRate,
                    compounding,
                    issueDate: fi.issueDate,
                    maturityDate: fi.maturityDate,
                    taxTag: fi.taxTag,
                    isActive: fi.isActive,
                    notes: fi.notes,
                    accountType: fi.account?.type ?? null,
                },
                asOfDate
            );
            if (evalRes.isMatured) continue;
            const valDisplay = fxToTarget(evalRes.cleanValueNative, fi.currency);
            fixedIncomeTotalDisplay += valDisplay;
            const taxStatus = fi.account
                ? classifyAccountTaxStatus(fi.account.type, taxStatusMap, fi.account.currency)
                : 'TAXABLE';
            if (taxStatus === 'TAX_FREE') autoContainers.taxFree += valDisplay;
            else if (taxStatus === 'TAX_DEFERRED') autoContainers.taxDeferred += valDisplay;
            else autoContainers.taxable += valDisplay;
        }

        const lookThrough = calculatePortfolioHoldingsLookThrough(constituents);
        const holdingsTotal = lookThrough.summary.totalPortfolioValue;
        const autoPortfolioTotal = autoContainers.taxable + autoContainers.taxDeferred + autoContainers.taxFree;
        const autoFixedIncome = lookThrough.summary.fixedIncomeAndCashValue + fixedIncomeTotalDisplay;
        const autoEquityValue = Math.max(0, holdingsTotal - lookThrough.summary.fixedIncomeAndCashValue);
        const autoEquityPct =
            autoPortfolioTotal > 0 ? Math.round(Math.min(100, Math.max(0, (autoEquityValue / autoPortfolioTotal) * 100))) : 75;

        // Build optional W3.1 RSU/ESPP annual post-tax windfalls from active EquityGrant rows
        const grantRecords: EquityGrantRecord[] = grantRows.map((g) => {
            const rawType = String(g.grantType || 'RSU').trim().toUpperCase();
            const grantType: EquityGrantType = (VALID_EQUITY_GRANT_TYPES as readonly string[]).includes(rawType)
                ? (rawType as EquityGrantType)
                : 'RSU';
            return {
                id: g.id,
                ownerId: g.ownerId,
                accountId: g.accountId,
                symbol: g.symbol.toUpperCase(),
                grantType,
                grantName: g.grantName,
                grantDate: g.grantDate.toISOString().slice(0, 10),
                totalShares: g.totalShares,
                vestedShares: g.vestedShares,
                strikePrice: g.strikePrice,
                esppDiscountPct: g.esppDiscountPct,
                offeringStartPrice: g.offeringStartPrice,
                withholdingTaxPct: g.withholdingTaxPct,
                vestSchedule: sanitizeVestSchedule(g.vestSchedule),
                currency: g.currency.toUpperCase(),
                notes: g.notes,
            };
        });
        const priceByGrantId: Record<string, number> = {};
        for (const rec of grantRecords) {
            const rawSpot = priceBySymbol[rec.symbol] ?? 0;
            const quoteCur = priceCurrencyBySymbol[rec.symbol] ?? rec.currency;
            priceByGrantId[rec.id] = rawSpot > 0 ? convertCurrency(rawSpot, quoteCur, rec.currency) : 0;
        }
        const waterfall = buildQuarterlyWaterfall(grantRecords, {
            priceBySymbol,
            priceByGrantId,
            fxToTarget,
            startDate: asOfDate,
            quarters: 16,
        });
        const rsuByYear = new Map<number, number>();
        for (const q of waterfall) {
            const yr = Number(q.quarterKey.slice(0, 4));
            const net = q.rsuNetValue + q.esppGainValue + q.optionSpreadNetValue;
            if (net > 1) {
                rsuByYear.set(yr, (rsuByYear.get(yr) || 0) + net);
            }
        }
        const rsuWindfallEvents: LifecycleCashflowEvent[] = Array.from(rsuByYear.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([yr, amount]) => ({
                id: `rsu-windfall-${yr}`,
                name: `RSU / Equity Vest Windfall (${yr})`,
                startYear: yr,
                endYear: yr,
                annualAmount: Math.round(amount),
                inflationAdjusted: true,
                enabled: true,
                source: 'RSU_WINDFALL',
            }));

        // 2. Parse optional user simulation overrides
        const startYear = asOfDate.getUTCFullYear();
        const mode: FireSimMode = (VALID_FIRE_SIM_MODES as readonly string[]).includes(String(body.mode))
            ? (body.mode as FireSimMode)
            : 'monte_carlo';
        const regime: FireRegime = (VALID_FIRE_REGIMES as readonly string[]).includes(String(body.regime))
            ? (body.regime as FireRegime)
            : 'bootstrap';
        const guardrail: FireGuardrailStrategy = (VALID_FIRE_GUARDRAILS as readonly string[]).includes(
            String(body.guardrail)
        )
            ? (body.guardrail as FireGuardrailStrategy)
            : 'GUYTON_KLINGER';
        const drawdownOrder: TaxDrawdownOrder = (VALID_DRAWDOWN_ORDERS as readonly string[]).includes(
            String(body.drawdownOrder)
        )
            ? (body.drawdownOrder as TaxDrawdownOrder)
            : 'TAXABLE_FIRST';
        const jurisdiction: FireJurisdiction = (VALID_FIRE_JURISDICTIONS as readonly string[]).includes(
            String(body.jurisdiction)
        )
            ? (body.jurisdiction as FireJurisdiction)
            : 'CA';

        const parseFinite = (v: unknown, fallback: number): number => {
            const n = Number(v);
            return Number.isFinite(n) ? n : fallback;
        };

        const startingBalance =
            body.startingBalance !== undefined && body.startingBalance !== null && body.startingBalance !== ''
                ? Math.max(0, parseFinite(body.startingBalance, autoPortfolioTotal))
                : Math.max(0, autoPortfolioTotal);

        const rawContainers =
            body.taxContainers && typeof body.taxContainers === 'object'
                ? (body.taxContainers as Record<string, unknown>)
                : null;
        const taxContainers: TaxContainerBalances = rawContainers
            ? {
                  taxable: Math.max(0, parseFinite(rawContainers.taxable, autoContainers.taxable)),
                  taxDeferred: Math.max(0, parseFinite(rawContainers.taxDeferred, autoContainers.taxDeferred)),
                  taxFree: Math.max(0, parseFinite(rawContainers.taxFree, autoContainers.taxFree)),
              }
            : autoContainers;

        const equityPct = Math.min(100, Math.max(0, parseFinite(body.equityPct, autoEquityPct)));
        const currentAge = Math.round(Math.min(95, Math.max(18, parseFinite(body.currentAge, 38))));
        const horizonAge = Math.round(Math.min(105, Math.max(currentAge + 1, parseFinite(body.horizonAge, 90))));
        const retireYear = Math.round(
            Math.min(startYear + (horizonAge - currentAge), Math.max(startYear, parseFinite(body.retireYear, startYear + 10)))
        );
        const monthlyContribution = Math.max(0, parseFinite(body.monthlyContribution, 2000));
        const monthlySpend = Math.max(0, parseFinite(body.monthlySpend, 5500));
        const expectedReturnPct =
            body.expectedReturnPct !== undefined ? parseFinite(body.expectedReturnPct, 7.0) : undefined;
        const inflationRatePct =
            body.inflationRatePct !== undefined ? parseFinite(body.inflationRatePct, 2.5) : undefined;
        const includeRsuWindfalls = Boolean(body.includeRsuWindfalls);

        const userCashflows = Array.isArray(body.lifecycleCashflows)
            ? sanitizeLifecycleCashflows(body.lifecycleCashflows)
            : [];
        const mergedCashflows = includeRsuWindfalls
            ? [...userCashflows.filter((c) => c.source !== 'RSU_WINDFALL'), ...rsuWindfallEvents]
            : userCashflows.filter((c) => c.source !== 'RSU_WINDFALL');

        const paths = Math.min(10000, Math.max(100, Math.round(parseFinite(body.paths, 10000))));
        const seed =
            body.seed !== undefined && Number.isFinite(Number(body.seed)) ? Math.round(Number(body.seed)) : 20270102;

        const simulation = runFireMonteCarlo({
            startingBalance,
            taxContainers,
            monthlyContribution,
            monthlySpend,
            equityPct,
            currentAge,
            retireYear,
            horizonAge,
            startYear,
            expectedReturnPct,
            inflationRatePct,
            mode,
            regime,
            guardrail,
            drawdownOrder,
            jurisdiction,
            lifecycleCashflows: mergedCashflows,
            paths,
            seed,
        });

        return NextResponse.json({
            currency: targetCurrency,
            calibration: {
                portfolioTotal: autoPortfolioTotal,
                equityValue: autoEquityValue,
                fixedIncomeAndCashValue: autoFixedIncome,
                fixedIncomeInstrumentsValue: fixedIncomeTotalDisplay,
                equityPct: autoEquityPct,
                fixedIncomePct: Math.max(0, 100 - autoEquityPct),
                taxContainers: autoContainers,
                rsuWindfallEvents,
            },
            input: {
                startingBalance,
                taxContainers,
                monthlyContribution,
                monthlySpend,
                equityPct,
                currentAge,
                retireYear,
                horizonAge,
                startYear,
                mode,
                regime,
                guardrail,
                drawdownOrder,
                jurisdiction,
                includeRsuWindfalls,
                lifecycleCashflows: mergedCashflows,
                paths,
                seed,
            },
            simulation,
        });
    } catch (error) {
        console.error('Error running FIRE simulation:', error);
        return NextResponse.json({ error: 'Failed to run FIRE simulation.' }, { status: 500 });
    }
}
