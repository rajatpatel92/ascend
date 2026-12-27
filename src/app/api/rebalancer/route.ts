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

export const dynamic = 'force-dynamic';

const QUANTITY_EPSILON = 0.00001;

interface ActivityWithRelations {
    type: string;
    quantity: number;
    price: number;
    fee?: number;
    currency?: string;
    date: Date;
    accountId: string | null;
    investment: { symbol: string; type: string; currencyCode?: string; currency?: string };
    account: { id?: string; name: string; type: string; currency?: string; isActive: boolean } | null;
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
        const targetCurrency = searchParams.get('currency') || 'USD';
        const investmentTypes = searchParams.get('investmentTypes')?.split(',').map(s => s.trim()).filter(Boolean) || [];
        const accountTypesFilter = searchParams.get('accountTypes')?.split(',').map(s => s.trim()).filter(Boolean) || [];
        const excludeSymbols = searchParams.get('excludeSymbols')?.split(',').map(s => s.trim().toUpperCase()).filter(Boolean) || [];

        // 1. Fetch Targets, Configured Account Types (with Tax Status & Limits), and Active Accounts
        const [rawTargets, configuredAccountTypesRaw, activeAccountsRaw] = await Promise.all([
            prisma.targetAllocation.findMany({ where: { scopeKey: 'global' } }),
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
                    where: { isActive: true },
                    include: { platform: true },
                    orderBy: { name: 'asc' }
                })
                : Promise.resolve([] as Array<{
                    id: string;
                    name: string;
                    type: string;
                    currency?: string;
                    isActive?: boolean;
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
        const allActivities = (await prisma.activity.findMany({
            where: {
                OR: [
                    { accountId: null },
                    { account: { isActive: true } }
                ]
            },
            select: {
                type: true,
                quantity: true,
                price: true,
                fee: true,
                currency: true,
                date: true,
                accountId: true,
                investment: {
                    select: {
                        symbol: true,
                        type: true,
                        currencyCode: true
                    }
                },
                account: {
                    select: {
                        id: true,
                        name: true,
                        type: true,
                        currency: true,
                        isActive: true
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

        let eligibleAccounts: AccountForContribution[] = Array.isArray(activeAccountsRaw)
            ? activeAccountsRaw.map((acc) => ({
                id: acc.id,
                name: acc.name,
                type: acc.type,
                currency: (acc.currency || 'USD').toUpperCase(),
                isActive: acc.isActive !== false,
                platform: acc.platform ?? null
            }))
            : [];

        // If prisma.account.findMany was not populated (e.g., partial test mock), derive accounts from activities
        if (eligibleAccounts.length === 0 && scopedAccountActivities.length > 0) {
            const seen = new Map<string, AccountForContribution>();
            for (const a of scopedAccountActivities) {
                if (a.accountId && a.account && !seen.has(a.accountId)) {
                    seen.set(a.accountId, {
                        id: a.accountId,
                        name: a.account.name,
                        type: a.account.type,
                        currency: (a.account.currency || 'USD').toUpperCase(),
                        isActive: a.account.isActive !== false,
                        platform: a.platform ?? null
                    });
                }
            }
            eligibleAccounts = Array.from(seen.values());
        }

        if (accountTypesFilter.length > 0) {
            eligibleAccounts = eligibleAccounts.filter((acc) => accountTypesFilter.includes(acc.type));
        }

        // Apply full filter set for portfolio holdings/rebalance targets (exclude pure cash rows)
        let activities = scopedAccountActivities.filter((a) => Boolean(a.investment && a.investment.symbol));
        if (investmentTypes.length > 0) {
            activities = activities.filter(a => investmentTypes.includes(a.investment.type));
        }
        if (excludeSymbols.length > 0) {
            activities = activities.filter(a => !excludeSymbols.includes(a.investment.symbol.toUpperCase()));
        }

        const holdings = PortfolioAnalytics.computeHoldingsState(activities as never);

        // Compute per-account holdings breakdown & symbol -> investmentType map chronologically
        const symbolTypeMap = new Map<string, string>();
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

        // Fill investment types for target-only symbols not currently in filtered activities
        const missingTypeSymbols = targets.map(t => t.symbol).filter(s => !symbolTypeMap.has(s));
        if (missingTypeSymbols.length > 0 && prisma.investment?.findMany) {
            const invRecords = await prisma.investment.findMany({
                where: { symbol: { in: missingTypeSymbols } },
                select: { symbol: true, type: true }
            });
            invRecords.forEach(inv => symbolTypeMap.set(inv.symbol, inv.type));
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
                return { symbol: sym, price: marketData?.price || 0, currency: (marketData?.currency || 'USD').toUpperCase() };
            } catch {
                return { symbol: sym, price: 0, currency: 'USD' };
            }
        }));

        const allRelevantCurrencies = new Set<string>();
        prices.forEach(p => allRelevantCurrencies.add(p.currency));
        accountTypeConfigs.forEach(at => allRelevantCurrencies.add(at.currency));
        eligibleAccounts.forEach(acc => allRelevantCurrencies.add(acc.currency));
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
                quantity: qty,
                price: pd.price,
                assetCurrency: pd.currency,
                priceInTargetCurrency,
                currentValue
            });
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

            return {
                symbol: h.symbol,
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
                accounts
            };
        });

        rebalanceData.sort((a, b) => a.driftPercent - b.driftPercent);

        // 5. Compute Per-Owner Yearly Contribution Room Usage & Eligible Accounts Payload
        const contributionRoom = computeOwnerContributionUsage({
            activities: scopedAccountActivities,
            accounts: eligibleAccounts,
            accountTypeConfigs,
            convertToCurrency: convertCurrency,
            displayCurrency: normalizedTargetCurrency,
            asOfDate: new Date(),
            taxStatusFallback: (type, curr) => classifyAccountTaxStatus(type, taxStatusMap, curr)
        });

        const eligibleAccountsPayload: EligibleAccountInfo[] = eligibleAccounts.map((acc) => ({
            id: acc.id,
            name: acc.name,
            type: acc.type,
            currency: acc.currency,
            platformName: acc.platform?.name || 'Direct',
            taxStatus: classifyAccountTaxStatus(acc.type, taxStatusMap, acc.currency)
        }));

        return NextResponse.json({
            totalValue,
            currency: normalizedTargetCurrency,
            data: rebalanceData,
            accountTypes: accountTypeConfigs,
            eligibleAccounts: eligibleAccountsPayload,
            contributionRoom,
            fxWarnings
        });
    } catch (error: unknown) {
        console.error('Rebalancer API Error:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
