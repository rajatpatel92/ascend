import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { MarketDataService } from '@/lib/market-data';
import { PortfolioAnalytics } from '@/lib/portfolio-analytics';
import { requireAuth } from '@/lib/api-auth';
import { checkDemoRateLimit } from '@/lib/demo-mode';
import {
    buildTaxStatusMap,
    computeOwnerContributionUsage,
    normalizeTaxStatus,
    toUtcDateKey,
    type AccountForContribution,
    type AccountTypeTaxConfig,
    type ContributionLimitRecord
} from '@/lib/contribution-limits';
import { classifyAccountTaxStatus, type EligibleAccountInfo } from '@/lib/rebalance-extensions';
import {
    assertAccountAccess,
    buildAccountOwnerWhere,
    buildActivityOwnerWhere,
    filterActivitiesByOwnerScope,
    resolveAccessibleOwnerScope,
    resolveProfileScopeKey,
} from '@/lib/household-scope';
import {
    computeAccountCashBalances,
    summarizeTrackedCashDisplay,
} from '@/lib/cash-ledger';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import {
    VALID_EQUITY_GRANT_TYPES,
    buildUnvestedEquityConstituents,
    sanitizeVestSchedule,
    summarizeUnvestedEquityBySymbol,
    type EquityGrantRecord,
    type EquityGrantType,
    type UnvestedEmployerExposureRow,
} from '@/lib/equity-comp';
import type { HoldingsLookThroughConstituent } from '@/lib/holdings-look-through';

const SUPPORTED_CURRENCY_CODES = new Set(SUPPORTED_CURRENCIES.map((c) => c.code));

export const dynamic = 'force-dynamic';

const QUANTITY_EPSILON = 0.00001;

interface OwnershipShareRow {
    ownerId: string;
    ownershipPercent: number;
    owner?: { id?: string; name?: string | null } | null;
}

interface ActivityWithRelations {
    id?: string;
    investmentId?: string | null;
    type: string;
    quantity: number;
    price: number;
    fee?: number;
    currency?: string;
    date: Date;
    meta?: unknown;
    accountId: string | null;
    investment: { symbol: string; name?: string | null; type: string; currencyCode?: string; currency?: string } | null;
    account: {
        id?: string;
        name: string;
        displayName?: string | null;
        type: string;
        currency?: string;
        isActive: boolean;
        cashTrackingMode?: string | null;
        cashAnchorDate?: Date | string | null;
        cashAnchorBalances?: unknown;
        ownerships?: OwnershipShareRow[];
    } | null;
    platform?: { name: string } | null;
}

interface RawAccountTypeRow {
    id?: string;
    name: string;
    currency?: string;
    taxStatus?: string | null;
    contributionLimits?: Array<{
        id?: string;
        taxYear: number;
        limitAmount: number;
        windowStart: Date | string;
        windowEnd: Date | string;
    }>;
}

export async function GET(request: NextRequest) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'rebalancer-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const rawCurrency = searchParams.get('currency');
        const targetCurrency = rawCurrency ? rawCurrency.trim().toUpperCase() : 'USD';
        if (!SUPPORTED_CURRENCY_CODES.has(targetCurrency)) {
            return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
        }
        const investmentTypes = searchParams.get('investmentTypes')?.split(',').map(s => s.trim()).filter(Boolean) || [];
        const accountTypesFilter = searchParams.get('accountTypes')?.split(',').map(s => s.trim()).filter(Boolean) || [];
        const excludeSymbols = searchParams.get('excludeSymbols')?.split(',').map(s => s.trim().toUpperCase()).filter(Boolean) || [];

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const resolvedTargetScope = resolveProfileScopeKey(searchParams.get('ownerId'), scope, 'READ');
        if (!resolvedTargetScope.ok) {
            return NextResponse.json({ error: resolvedTargetScope.error }, { status: resolvedTargetScope.status });
        }
        const accountOwnerWhere = buildAccountOwnerWhere(scope);
        const activityOwnerWhere = buildActivityOwnerWhere(scope);

        // 1. Fetch Targets, Configured Account Types (with Tax Status & Limits), and Active Accounts
        const [rawTargets, configuredAccountTypesRaw, activeAccountsRaw] = await Promise.all([
            prisma.targetAllocation.findMany({ where: { scopeKey: resolvedTargetScope.scopeKey } }),
            prisma.accountType
                ? prisma.accountType.findMany({
                    include: {
                        contributionLimits: {
                            orderBy: { taxYear: 'desc' }
                        }
                    }
                })
                : Promise.resolve([] as RawAccountTypeRow[]),
            prisma.account?.findMany
                ? prisma.account.findMany({
                    where: {
                        isActive: true,
                        ...(accountOwnerWhere ? accountOwnerWhere : {}),
                    },
                    include: {
                        platform: true,
                        ownerships: {
                            include: {
                                owner: { select: { id: true, name: true } }
                            }
                        }
                    },
                    orderBy: { name: 'asc' }
                })
                : Promise.resolve([] as Array<{
                    id: string;
                    name: string;
                    displayName?: string | null;
                    type: string;
                    currency?: string;
                    isActive?: boolean;
                    cashTrackingMode?: string | null;
                    cashAnchorDate?: Date | string | null;
                    cashAnchorBalances?: unknown;
                    ownerships?: OwnershipShareRow[];
                    platform?: { name: string } | null;
                }>)
        ]);

        const configuredAccountTypes: RawAccountTypeRow[] = Array.isArray(configuredAccountTypesRaw)
            ? configuredAccountTypesRaw
            : [];

        const accountTypeConfigs: AccountTypeTaxConfig[] = configuredAccountTypes.map((at) => {
            const currency = (at.currency || 'USD').toUpperCase();
            const resolvedTax = at.taxStatus
                ? normalizeTaxStatus(at.taxStatus, classifyAccountTaxStatus(at.name))
                : classifyAccountTaxStatus(at.name);
            const limits: ContributionLimitRecord[] = Array.isArray(at.contributionLimits)
                ? at.contributionLimits.map((l) => ({
                    id: l.id,
                    taxYear: l.taxYear,
                    limitAmount: l.limitAmount,
                    windowStart: toUtcDateKey(l.windowStart),
                    windowEnd: toUtcDateKey(l.windowEnd)
                }))
                : [];
            return {
                id: at.id,
                name: at.name,
                currency,
                taxStatus: resolvedTax,
                contributionLimits: limits
            };
        });

        const taxStatusMap = buildTaxStatusMap(accountTypeConfigs);

        let targets = rawTargets;
        if (excludeSymbols.length > 0) {
            targets = targets.filter(t => !excludeSymbols.includes(t.symbol.toUpperCase()));
        }
        const targetMap = new Map(targets.map(t => [t.symbol, t]));

        // 2. Fetch Holdings Chronologically (explicit select projection for efficiency)
        const activeFilterWhere = {
            OR: [
                { accountId: null },
                { account: { isActive: true } }
            ]
        };
        const rawAllActivities = (await prisma.activity.findMany({
            where: activityOwnerWhere
                ? { AND: [activeFilterWhere, activityOwnerWhere] } as never
                : activeFilterWhere,
            select: {
                id: true,
                investmentId: true,
                type: true,
                quantity: true,
                price: true,
                fee: true,
                currency: true,
                date: true,
                meta: true,
                accountId: true,
                investment: {
                    select: {
                        symbol: true,
                        name: true,
                        type: true,
                        currencyCode: true
                    }
                },
                account: {
                    select: {
                        id: true,
                        name: true,
                        displayName: true,
                        type: true,
                        currency: true,
                        isActive: true,
                        cashTrackingMode: true,
                        cashAnchorDate: true,
                        cashAnchorBalances: true,
                        ownerships: {
                            select: {
                                ownerId: true,
                                ownershipPercent: true,
                                owner: { select: { id: true, name: true } }
                            }
                        }
                    }
                },
                platform: {
                    select: {
                        name: true
                    }
                }
            },
            orderBy: { date: 'asc' }
        })) as unknown as ActivityWithRelations[];

        const accessibleActivities = filterActivitiesByOwnerScope(rawAllActivities, scope);
        const targetOwnerId = resolvedTargetScope.ownerId;

        const getOwnerShareFactor = (
            acc: { ownerships?: OwnershipShareRow[] | null } | null | undefined,
            ownerId: string | null
        ): number => {
            if (!ownerId) return 1;
            if (!acc?.ownerships || acc.ownerships.length === 0) return 0;
            const match = acc.ownerships.find(
                (o) => o && o.ownerId === ownerId && Number.isFinite(Number(o.ownershipPercent)) && Number(o.ownershipPercent) > 0
            );
            return match ? Number(match.ownershipPercent) / 100 : 0;
        };

        const isSplitActivity = (type: string): boolean => {
            const upper = String(type || '').trim().toUpperCase();
            return upper === 'SPLIT' || upper === 'STOCK_SPLIT';
        };

        const allActivitiesUnscaled = targetOwnerId
            ? accessibleActivities.filter((a) => getOwnerShareFactor(a.account, targetOwnerId) > 0)
            : accessibleActivities;

        const allActivities = targetOwnerId
            ? allActivitiesUnscaled.map((a) => {
                  const factor = getOwnerShareFactor(a.account, targetOwnerId);
                  if (Math.abs(factor - 1) < 1e-6 || isSplitActivity(a.type)) return a;
                  return {
                      ...a,
                      quantity: a.quantity * factor,
                      fee: a.fee != null ? a.fee * factor : a.fee,
                  };
              })
            : allActivitiesUnscaled;

        // Preserve unassigned (accountId: null) activities when all configured account types are selected
        // or when 'Unassigned' is explicitly requested.
        const allConfiguredAccTypes = new Set(accountTypeConfigs.map(a => a.name));
        const isAllAccountTypesSelected =
            allConfiguredAccTypes.size > 0 &&
            Array.from(allConfiguredAccTypes).every(name => accountTypesFilter.includes(name));
        const includeUnassigned =
            accountTypesFilter.length === 0 ||
            isAllAccountTypesSelected ||
            accountTypesFilter.includes('Unassigned');

        // Scope accounts for contribution-limit tracking and auto-spill routing
        // IMPORTANT: Contribution usage uses ALL activities for in-scope accounts (NOT filtered by
        // investmentTypes or excludeSymbols), because excluded holdings still consume yearly room.
        const scopedAccountActivities = accountTypesFilter.length > 0
            ? allActivities.filter(a => (a.account ? accountTypesFilter.includes(a.account.type) : includeUnassigned))
            : allActivities;
        const scopedAccountActivitiesUnscaled = accountTypesFilter.length > 0
            ? allActivitiesUnscaled.filter(a => (a.account ? accountTypesFilter.includes(a.account.type) : includeUnassigned))
            : allActivitiesUnscaled;

        const scopedActiveAccountsRaw = (Array.isArray(activeAccountsRaw) ? activeAccountsRaw : []).filter(
            (acc) =>
                (scope.unrestricted || assertAccountAccess(acc, scope, 'READ')) &&
                (!targetOwnerId || getOwnerShareFactor(acc, targetOwnerId) > 0)
        );

        let eligibleAccounts: AccountForContribution[] = scopedActiveAccountsRaw.map((acc) => ({
            id: acc.id,
            name: acc.name,
            type: acc.type,
            currency: (acc.currency || 'USD').toUpperCase(),
            isActive: acc.isActive !== false,
            platform: acc.platform ?? null,
            ownerships: acc.ownerships ?? null,
        }));

        // If prisma.account.findMany was not populated (e.g., partial test mock), derive accounts from activities
        if (eligibleAccounts.length === 0 && scopedAccountActivitiesUnscaled.length > 0) {
            const seen = new Map<string, AccountForContribution>();
            for (const a of scopedAccountActivitiesUnscaled) {
                if (a.accountId && a.account && !seen.has(a.accountId)) {
                    seen.set(a.accountId, {
                        id: a.accountId,
                        name: a.account.name,
                        type: a.account.type,
                        currency: (a.account.currency || targetCurrency).toUpperCase(),
                        isActive: a.account.isActive !== false,
                        platform: a.platform ?? null,
                        ownerships: a.account.ownerships ?? null,
                    });
                }
            }
            eligibleAccounts = Array.from(seen.values());
        }

        if (accountTypesFilter.length > 0) {
            eligibleAccounts = eligibleAccounts.filter((acc) => accountTypesFilter.includes(acc.type));
        }

        // Apply full filter set for portfolio holdings/rebalance targets (exclude pure cash rows)
        let activities = scopedAccountActivities.filter(
            (a): a is ActivityWithRelations & { investment: NonNullable<ActivityWithRelations['investment']> } =>
                Boolean(a.investment && a.investment.symbol)
        );
        if (investmentTypes.length > 0) {
            activities = activities.filter(a => investmentTypes.includes(a.investment.type));
        }
        if (excludeSymbols.length > 0) {
            activities = activities.filter(a => !excludeSymbols.includes(a.investment.symbol.toUpperCase()));
        }

        const holdings = PortfolioAnalytics.computeHoldingsState(activities as never);

        // Compute per-account holdings breakdown & symbol -> investmentType/name maps chronologically
        const symbolTypeMap = new Map<string, string>();
        const symbolNameMap = new Map<string, string>();
        const perAccountMap = new Map<string, Map<string, {
            accountId: string | null;
            accountName: string;
            accountType: string;
            accountCurrency: string;
            platformName: string;
            quantity: number;
        }>>();
        const appliedPerAccountSplits = new Set<string>();

        for (const a of activities) {
            const sym = a.investment.symbol;
            if (a.investment.type && !symbolTypeMap.has(sym)) {
                symbolTypeMap.set(sym, a.investment.type);
            }
            if (a.investment.name && !symbolNameMap.has(sym)) {
                symbolNameMap.set(sym, a.investment.name);
            }

            let symAccounts = perAccountMap.get(sym);
            if (!symAccounts) {
                symAccounts = new Map();
                perAccountMap.set(sym, symAccounts);
            }

            const absQty = Math.abs(a.quantity);
            if (a.type === 'STOCK_SPLIT' || a.type === 'SPLIT') {
                if (Number.isFinite(absQty) && absQty > 0) {
                    const dayKey = a.date ? new Date(a.date).toISOString().split('T')[0] : 'undated';
                    const entries = Array.from(symAccounts.entries());
                    if (a.accountId) {
                        for (const [key, entry] of entries) {
                            if (entry.accountId === a.accountId && entry.quantity > 0) {
                                const dedupKey = `${dayKey}:${sym}:${key}:${absQty}`;
                                if (!appliedPerAccountSplits.has(dedupKey)) {
                                    appliedPerAccountSplits.add(dedupKey);
                                    entry.quantity *= absQty;
                                }
                            }
                        }
                    } else {
                        const hasUnassigned = entries.some(([, entry]) => !entry.accountId && entry.quantity > 0);
                        for (const [key, entry] of entries) {
                            if (hasUnassigned && entry.accountId) continue;
                            if (entry.quantity > 0) {
                                const dedupKey = `${dayKey}:${sym}:${key}:${absQty}`;
                                if (!appliedPerAccountSplits.has(dedupKey)) {
                                    appliedPerAccountSplits.add(dedupKey);
                                    entry.quantity *= absQty;
                                }
                            }
                        }
                    }
                }
                continue;
            }

            const accountName = a.account?.name || 'Unassigned';
            const accountType = a.account?.type || 'Unassigned';
            const accountCurrency = (a.account?.currency || 'USD').toUpperCase();
            const platformName = a.platform?.name || 'Direct';
            const accKey = `${a.accountId || 'unassigned'}:${accountName}:${accountType}:${platformName}`;

            let accEntry = symAccounts.get(accKey);
            if (!accEntry) {
                accEntry = {
                    accountId: a.accountId ?? null,
                    accountName,
                    accountType,
                    accountCurrency,
                    platformName,
                    quantity: 0
                };
                symAccounts.set(accKey, accEntry);
            }

            if (a.type === 'BUY' || a.type === 'DRIP' || a.type === 'DEPOSIT' || a.type === 'TRANSFER_IN' || a.type === 'ADD') {
                accEntry.quantity += absQty;
            } else if (a.type === 'SELL' || a.type === 'WITHDRAWAL' || a.type === 'TRANSFER_OUT' || a.type === 'REMOVE') {
                accEntry.quantity = Math.max(0, accEntry.quantity - absQty);
                if (accEntry.quantity < 1e-9) accEntry.quantity = 0;
            }
        }

        // Fill investment types & names for target-only symbols not currently in filtered activities
        const missingTypeSymbols = targets.map(t => t.symbol).filter(s => !symbolTypeMap.has(s) || !symbolNameMap.has(s));
        if (missingTypeSymbols.length > 0 && prisma.investment?.findMany) {
            const invRecords = await prisma.investment.findMany({
                where: { symbol: { in: missingTypeSymbols } },
                select: { symbol: true, name: true, type: true }
            });
            invRecords.forEach(inv => {
                if (inv.type && !symbolTypeMap.has(inv.symbol)) symbolTypeMap.set(inv.symbol, inv.type);
                if (inv.name && !symbolNameMap.has(inv.symbol)) symbolNameMap.set(inv.symbol, inv.name);
            });
        }

        // 3. Fetch Prices & FX Rates (including currencies from accounts, account types, and activities)
        const normalizedTargetCurrency = targetCurrency.toUpperCase();
        const holdingDetails = [];

        const allSymbolsSet = new Set<string>();
        Object.keys(holdings).forEach(s => holdings[s] > QUANTITY_EPSILON && allSymbolsSet.add(s));
        targets.forEach(t => allSymbolsSet.add(t.symbol));
        const allSymbols = Array.from(allSymbolsSet);

        const prices = await Promise.all(allSymbols.map(async sym => {
            try {
                const marketData = await MarketDataService.getPrice(sym, { includeHoldings: false });
                return {
                    symbol: sym,
                    resolvedSymbol: marketData?.symbol || sym,
                    price: marketData?.price || 0,
                    currency: (marketData?.currency || 'USD').toUpperCase(),
                    sector: marketData?.sector ?? null,
                    country: marketData?.country ?? null,
                    sectorAllocations: marketData?.sectorAllocations ?? null,
                    countryAllocations: marketData?.countryAllocations ?? null,
                    expenseRatio: typeof marketData?.expenseRatio === 'number' ? marketData.expenseRatio : null,
                    fundDomicile: marketData?.fundDomicile ?? null,
                };
            } catch {
                return {
                    symbol: sym,
                    resolvedSymbol: sym,
                    price: 0,
                    currency: 'USD',
                    sector: null,
                    country: null,
                    sectorAllocations: null,
                    countryAllocations: null,
                    expenseRatio: null,
                    fundDomicile: null,
                };
            }
        }));

        const cashAccountsForRebalancer = scopedActiveAccountsRaw
            .filter((acc) => accountTypesFilter.length === 0 || accountTypesFilter.includes(acc.type))
            .map((acc) => ({ ...acc, currency: (acc.currency || 'USD').toUpperCase() }));
        const rawCashMap = computeAccountCashBalances(cashAccountsForRebalancer, scopedAccountActivitiesUnscaled);
        const cashMap = new Map(
            Array.from(rawCashMap.entries()).map(([accId, entry]) => {
                if (!targetOwnerId || !entry.tracked) return [accId, entry] as const;
                const accMeta = cashAccountsForRebalancer.find((a) => a.id === accId);
                const factor = getOwnerShareFactor(accMeta, targetOwnerId);
                if (Math.abs(factor - 1) < 1e-6) return [accId, entry] as const;
                const scaledBalances: Record<string, number> = {};
                for (const [cur, amt] of Object.entries(entry.balancesByCurrency)) {
                    scaledBalances[cur] = amt * factor;
                }
                return [accId, { ...entry, balancesByCurrency: scaledBalances }] as const;
            })
        );

        const allRelevantCurrencies = new Set<string>();
        prices.forEach(p => allRelevantCurrencies.add(p.currency));
        accountTypeConfigs.forEach(at => allRelevantCurrencies.add(at.currency));
        eligibleAccounts.forEach(acc => allRelevantCurrencies.add(acc.currency));
        for (const entry of cashMap.values()) {
            if (!entry.tracked) continue;
            for (const [cur, amt] of Object.entries(entry.balancesByCurrency)) {
                if (Math.abs(amt) > 1e-6) allRelevantCurrencies.add(cur.toUpperCase());
            }
        }
        scopedAccountActivities.forEach(a => {
            if (a.currency) allRelevantCurrencies.add(a.currency.toUpperCase());
            if (a.investment?.currencyCode) allRelevantCurrencies.add(a.investment.currencyCode.toUpperCase());
            if (a.investment?.currency) allRelevantCurrencies.add(a.investment.currency.toUpperCase());
        });

        const uniqueCurrencies = Array.from(allRelevantCurrencies).filter(c => c && c !== normalizedTargetCurrency);
        const needsUsdTarget = uniqueCurrencies.some(c => c !== 'USD') && normalizedTargetCurrency !== 'USD';
        const fetchedUsdToTarget = needsUsdTarget
            ? await MarketDataService.getExchangeRate('USD', normalizedTargetCurrency)
            : null;
        const usdToTargetRate = fetchedUsdToTarget && fetchedUsdToTarget > 0 ? fetchedUsdToTarget : null;

        const rateToTargetMap = new Map<string, number>();
        rateToTargetMap.set(normalizedTargetCurrency, 1);
        const fxWarnings: string[] = [];

        if (needsUsdTarget && usdToTargetRate) {
            rateToTargetMap.set('USD', usdToTargetRate);
        }

        await Promise.all(uniqueCurrencies.map(async (assetCurr) => {
            if (rateToTargetMap.has(assetCurr)) return;
            if (assetCurr === 'USD') {
                const r = await MarketDataService.getExchangeRate('USD', normalizedTargetCurrency);
                if (r && r > 0) {
                    rateToTargetMap.set(assetCurr, r);
                } else {
                    fxWarnings.push(`USD -> ${normalizedTargetCurrency}`);
                    rateToTargetMap.set(assetCurr, 1);
                }
            } else if (normalizedTargetCurrency === 'USD') {
                const r = await MarketDataService.getExchangeRate(assetCurr, 'USD');
                if (r && r > 0) {
                    rateToTargetMap.set(assetCurr, r);
                } else {
                    fxWarnings.push(`${assetCurr} -> USD`);
                    rateToTargetMap.set(assetCurr, 1);
                }
            } else {
                const toUsd = await MarketDataService.getExchangeRate(assetCurr, 'USD');
                if (toUsd && toUsd > 0 && usdToTargetRate) {
                    rateToTargetMap.set(assetCurr, toUsd * usdToTargetRate);
                } else {
                    const direct = await MarketDataService.getExchangeRate(assetCurr, normalizedTargetCurrency);
                    if (direct && direct > 0) {
                        rateToTargetMap.set(assetCurr, direct);
                    } else {
                        fxWarnings.push(`${assetCurr} -> ${normalizedTargetCurrency}`);
                        rateToTargetMap.set(assetCurr, 1);
                    }
                }
            }
        }));

        const convertCurrency = (amount: number, fromCurr: string, toCurr: string): number => {
            const from = (fromCurr || 'USD').toUpperCase();
            const to = (toCurr || 'USD').toUpperCase();
            if (from === to) return amount;
            const fromToTarget = rateToTargetMap.get(from) || 1;
            const toToTarget = rateToTargetMap.get(to) || 1;
            return toToTarget > 0 ? (amount * fromToTarget) / toToTarget : amount;
        };

        let totalValue = 0;
        for (const pd of prices) {
            const qty = holdings[pd.symbol] || 0;
            const rateToTarget = pd.currency === normalizedTargetCurrency ? 1 : (rateToTargetMap.get(pd.currency) || 1);
            const priceInTargetCurrency = pd.price * rateToTarget;
            const currentValue = qty * priceInTargetCurrency;
            totalValue += currentValue;

            holdingDetails.push({
                symbol: pd.symbol,
                resolvedSymbol: pd.resolvedSymbol,
                quantity: qty,
                price: pd.price,
                assetCurrency: pd.currency,
                priceInTargetCurrency,
                currentValue,
                sector: pd.sector,
                country: pd.country,
                sectorAllocations: pd.sectorAllocations,
                countryAllocations: pd.countryAllocations,
                expenseRatio: pd.expenseRatio,
                fundDomicile: pd.fundDomicile,
            });
        }

        // Batch-fetch look-through & fee metadata in a single query (zero N+1)
        const lookupSymbols = Array.from(
            new Set(
                [...allSymbols, ...prices.map((p) => p.resolvedSymbol)].filter(Boolean)
            )
        );
        const metadataBySymbol = new Map<string, {
            sector: string | null;
            country: string | null;
            sectorAllocations: unknown;
            countryAllocations: unknown;
            topHoldings: unknown;
            expenseRatio: number | null;
            fundDomicile: string | null;
        }>();
        if (lookupSymbols.length > 0 && typeof prisma.marketDataCache?.findMany === 'function') {
            const metaRows = await prisma.marketDataCache.findMany({
                where: { symbol: { in: lookupSymbols } },
                select: {
                    symbol: true,
                    sector: true,
                    country: true,
                    sectorAllocations: true,
                    countryAllocations: true,
                    topHoldings: true,
                    expenseRatio: true,
                    fundDomicile: true,
                },
            });
            for (const row of metaRows) {
                const entry = {
                    sector: row.sector ?? null,
                    country: row.country ?? null,
                    sectorAllocations: row.sectorAllocations ?? null,
                    countryAllocations: row.countryAllocations ?? null,
                    topHoldings: row.topHoldings ?? null,
                    expenseRatio: typeof row.expenseRatio === 'number' ? row.expenseRatio : null,
                    fundDomicile: row.fundDomicile ?? null,
                };
                metadataBySymbol.set(row.symbol, entry);
                metadataBySymbol.set(row.symbol.toUpperCase(), entry);
            }
        }

        // 4. Calculate Drift & Account Breakdown (with DB-resolved taxStatus)
        const rebalanceData = holdingDetails.map(h => {
            const currentValue = h.currentValue;
            const currentPercent = totalValue > 0 ? (currentValue / totalValue) * 100 : 0;
            const target = targetMap.get(h.symbol);
            const targetPercent = target ? target.targetPercentage : 0;
            const glidePathPercent = target ? target.yearlyDriftAdjustment : null;
            const lastAdjustmentDate = target?.lastAdjustmentDate
                ? new Date(target.lastAdjustmentDate).toISOString()
                : null;
            const createdAt = target?.createdAt
                ? new Date(target.createdAt).toISOString()
                : null;

            const driftPercent = currentPercent - targetPercent;
            const targetValue = (targetPercent / 100) * totalValue;
            const driftValue = currentValue - targetValue;

            let actionText = 'HOLD';
            let actionShares = 0;

            const priceInTargetCurrency = h.priceInTargetCurrency;

            if (Math.abs(driftValue) > 0.01 && priceInTargetCurrency > 0) {
                actionShares = Math.abs(driftValue) / priceInTargetCurrency;
                if (driftValue > 0) actionText = 'SELL';
                if (driftValue < 0) actionText = 'BUY';
            }

            const symAccounts = perAccountMap.get(h.symbol);
            const accounts = symAccounts
                ? Array.from(symAccounts.values())
                    .filter(a => a.quantity > QUANTITY_EPSILON)
                    .map(a => ({
                        accountId: a.accountId,
                        accountName: a.accountName,
                        accountType: a.accountType,
                        accountCurrency: a.accountCurrency,
                        taxStatus: classifyAccountTaxStatus(a.accountType, taxStatusMap, a.accountCurrency),
                        platformName: a.platformName,
                        quantity: a.quantity,
                        value: a.quantity * priceInTargetCurrency
                    }))
                    .sort((a, b) => b.value - a.value)
                : [];

            const meta =
                metadataBySymbol.get(h.resolvedSymbol) ??
                metadataBySymbol.get(h.symbol) ??
                metadataBySymbol.get(h.symbol.toUpperCase());
            const hasNonEmptyAlloc = (val: unknown): boolean =>
                Array.isArray(val) ? val.length > 0 : Boolean(val && typeof val === 'object' && Object.keys(val as Record<string, unknown>).length > 0);
            const sectorAllocations = hasNonEmptyAlloc(h.sectorAllocations)
                ? h.sectorAllocations
                : (meta?.sectorAllocations ?? null);
            const countryAllocations = hasNonEmptyAlloc(h.countryAllocations)
                ? h.countryAllocations
                : (meta?.countryAllocations ?? null);

            return {
                symbol: h.symbol,
                name: symbolNameMap.get(h.symbol) ?? null,
                investmentType: symbolTypeMap.get(h.symbol) || 'Uncategorized',
                currentPercent,
                targetPercent,
                glidePathPercent,
                lastAdjustmentDate,
                createdAt,
                driftPercent,
                currentValue,
                targetValue,
                driftValue,
                action: actionText,
                actionShares,
                assetPrice: h.price,
                assetCurrency: h.assetCurrency,
                priceInTargetCurrency,
                accounts,
                sector: h.sector ?? meta?.sector ?? null,
                country: h.country ?? meta?.country ?? null,
                sectorAllocations,
                countryAllocations,
                topHoldings: meta?.topHoldings ?? null,
                expenseRatio: h.expenseRatio ?? meta?.expenseRatio ?? null,
                fundDomicile: h.fundDomicile ?? meta?.fundDomicile ?? null,
            };
        });

        rebalanceData.sort((a, b) => a.driftPercent - b.driftPercent);

        // 5. Compute Per-Owner Yearly Contribution Room Usage & Eligible Accounts Payload
        const rawContributionRoom = computeOwnerContributionUsage({
            activities: scopedAccountActivitiesUnscaled,
            accounts: eligibleAccounts,
            accountTypeConfigs,
            convertToCurrency: convertCurrency,
            displayCurrency: normalizedTargetCurrency,
            asOfDate: new Date(),
            taxStatusFallback: (type, curr) => classifyAccountTaxStatus(type, taxStatusMap, curr)
        });
        const allowedBucketOwnerKeys = targetOwnerId
            ? new Set([targetOwnerId.trim().toUpperCase()])
            : !scope.unrestricted
              ? new Set(Array.from(scope.allowedOwnerIds || []).map((id) => id.trim().toUpperCase()))
              : null;
        const contributionRoom = allowedBucketOwnerKeys
            ? rawContributionRoom.filter((bucket) => {
                  const sepIdx = bucket.bucketKey.indexOf('::');
                  const keyPrefix = sepIdx >= 0 ? bucket.bucketKey.slice(0, sepIdx) : bucket.bucketKey;
                  return allowedBucketOwnerKeys.has(keyPrefix);
              })
            : rawContributionRoom;

        const eligibleAccountsPayload: EligibleAccountInfo[] = eligibleAccounts.map((acc) => ({
            id: acc.id,
            name: acc.name,
            type: acc.type,
            currency: acc.currency,
            platformName: acc.platform?.name || 'Direct',
            taxStatus: classifyAccountTaxStatus(acc.type, taxStatusMap, acc.currency)
        }));

        const cashSummary = summarizeTrackedCashDisplay(
            cashMap,
            (amount, fromCur) => convertCurrency(amount, fromCur, normalizedTargetCurrency)
        );

        const idleCashByAccount = eligibleAccountsPayload
            .map((acc) => {
                const entry = cashMap.get(acc.id);
                if (!entry || !entry.tracked) return null;
                const nativeBalances: Record<string, number> = {};
                let cashDisplay = 0;
                for (const [cur, amt] of Object.entries(entry.balancesByCurrency)) {
                    const num = Number(amt) || 0;
                    if (Math.abs(num) > 0.0001) {
                        nativeBalances[cur.toUpperCase()] = Math.round(num * 100) / 100;
                        cashDisplay += convertCurrency(num, cur, normalizedTargetCurrency);
                    }
                }
                if (cashDisplay <= 0.01) return null;
                return {
                    accountId: acc.id,
                    accountName: acc.name,
                    accountType: acc.type,
                    platformName: acc.platformName,
                    taxStatus: acc.taxStatus,
                    cashDisplay: Math.round(cashDisplay * 100) / 100,
                    nativeBalances,
                };
            })
            .filter((item): item is NonNullable<typeof item> => item !== null)
            .sort((a, b) => b.cashDisplay - a.cashDisplay);

        const includeUnvestedEquity =
            searchParams.get('includeUnvestedEquity') === 'true' || searchParams.get('includeUnvestedEquity') === '1';

        let unvestedBySymbol: UnvestedEmployerExposureRow[] = [];
        let unvestedConstituents: HoldingsLookThroughConstituent[] = [];

        if (includeUnvestedEquity && typeof prisma.equityGrant?.findMany === 'function') {
            const grantWhere: Record<string, unknown> = {};
            if (targetOwnerId) {
                grantWhere.ownerId = targetOwnerId;
            } else if (!scope.unrestricted) {
                grantWhere.ownerId = { in: Array.from(scope.allowedOwnerIds || []) };
            }
            const grantRows = await prisma.equityGrant.findMany({
                where: grantWhere,
                select: {
                    id: true,
                    ownerId: true,
                    accountId: true,
                    symbol: true,
                    grantType: true,
                    grantName: true,
                    grantDate: true,
                    totalShares: true,
                    vestedShares: true,
                    strikePrice: true,
                    esppDiscountPct: true,
                    offeringStartPrice: true,
                    withholdingTaxPct: true,
                    vestSchedule: true,
                    currency: true,
                    notes: true,
                },
            });

            if (grantRows.length > 0) {
                const grantPriceBySymbol: Record<string, number> = {};
                const grantPriceCurrencyBySymbol: Record<string, string> = {};
                for (const pd of prices) {
                    if (pd.price > 0) {
                        const sym = pd.symbol.toUpperCase();
                        grantPriceBySymbol[sym] = pd.price;
                        grantPriceCurrencyBySymbol[sym] = pd.currency.toUpperCase();
                    }
                }
                const missingGrantSymbols = Array.from(
                    new Set(
                        grantRows
                            .map((g) => g.symbol.trim().toUpperCase())
                            .filter((sym) => sym && !(grantPriceBySymbol[sym] > 0))
                    )
                );
                if (missingGrantSymbols.length > 0) {
                    if (typeof prisma.marketDataCache?.findMany === 'function') {
                        const cached = await prisma.marketDataCache.findMany({
                            where: { symbol: { in: missingGrantSymbols } },
                            select: { symbol: true, price: true, currency: true },
                        });
                        for (const c of cached) {
                            if (typeof c.price === 'number' && Number.isFinite(c.price) && c.price > 0) {
                                const sym = c.symbol.toUpperCase();
                                grantPriceBySymbol[sym] = c.price;
                                if (c.currency) {
                                    grantPriceCurrencyBySymbol[sym] = c.currency.toUpperCase();
                                }
                            }
                        }
                    }
                    const stillMissing = missingGrantSymbols.filter((sym) => !(grantPriceBySymbol[sym] > 0));
                    if (stillMissing.length > 0) {
                        await Promise.all(
                            stillMissing.map(async (sym) => {
                                try {
                                    const md = await MarketDataService.getPrice(sym, { includeHoldings: false });
                                    if (md && typeof md.price === 'number' && Number.isFinite(md.price) && md.price > 0) {
                                        grantPriceBySymbol[sym] = md.price;
                                        if (md.currency) {
                                            grantPriceCurrencyBySymbol[sym] = md.currency.toUpperCase();
                                        }
                                    }
                                } catch {
                                    // Leave missing price at 0
                                }
                            })
                        );
                    }
                }

                const missingGrantCurrencies = Array.from(
                    new Set(
                        [
                            ...grantRows.map((g) => g.currency.trim().toUpperCase()),
                            ...Object.values(grantPriceCurrencyBySymbol),
                        ].filter((cur) => cur && !rateToTargetMap.has(cur))
                    )
                );
                await Promise.all(
                    missingGrantCurrencies.map(async (cur) => {
                        try {
                            const r = await MarketDataService.getExchangeRate(cur, normalizedTargetCurrency);
                            if (r && r > 0) {
                                rateToTargetMap.set(cur, r);
                            } else {
                                fxWarnings.push(`${cur} -> ${normalizedTargetCurrency}`);
                                rateToTargetMap.set(cur, 1);
                            }
                        } catch {
                            fxWarnings.push(`${cur} -> ${normalizedTargetCurrency}`);
                            rateToTargetMap.set(cur, 1);
                        }
                    })
                );

                // Normalize market spot price per grant so two grants sharing a symbol across currencies never collide
                const grantPriceByGrantId: Record<string, number> = {};
                for (const g of grantRows) {
                    const sym = g.symbol.toUpperCase();
                    const gCur = g.currency.toUpperCase();
                    const pCur = grantPriceCurrencyBySymbol[sym];
                    const rawPrice = grantPriceBySymbol[sym] ?? 0;
                    grantPriceByGrantId[g.id] =
                        rawPrice > 0 && pCur && pCur !== gCur
                            ? convertCurrency(rawPrice, pCur, gCur)
                            : rawPrice;
                }

                const grantRecords: EquityGrantRecord[] = grantRows.map((g) => {
                    const upperType = String(g.grantType || 'RSU').trim().toUpperCase();
                    const grantType: EquityGrantType = (VALID_EQUITY_GRANT_TYPES as readonly string[]).includes(upperType)
                        ? (upperType as EquityGrantType)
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

                const fxGrantToTarget = (amount: number, cur: string) =>
                    convertCurrency(amount, cur, normalizedTargetCurrency);
                unvestedBySymbol = summarizeUnvestedEquityBySymbol(
                    grantRecords,
                    grantPriceBySymbol,
                    fxGrantToTarget,
                    grantPriceByGrantId
                );
                unvestedConstituents = buildUnvestedEquityConstituents(
                    grantRecords,
                    grantPriceBySymbol,
                    fxGrantToTarget,
                    normalizedTargetCurrency,
                    grantPriceByGrantId
                );
            }
        }

        const unvestedEmployerEquity = {
            enabled: includeUnvestedEquity,
            totalValue: unvestedBySymbol.reduce((s, r) => s + r.valueInTargetCurrency, 0),
            bySymbol: unvestedBySymbol,
            constituents: unvestedConstituents,
        };

        return NextResponse.json({
            totalValue,
            currency: normalizedTargetCurrency,
            data: rebalanceData,
            accountTypes: accountTypeConfigs,
            eligibleAccounts: eligibleAccountsPayload,
            contributionRoom,
            cashSummary,
            idleCashByAccount,
            fxWarnings,
            unvestedEmployerEquity
        });
    } catch (error: unknown) {
        console.error('Rebalancer API Error:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
