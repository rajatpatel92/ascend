/* eslint-disable @typescript-eslint/no-explicit-any */
import { prisma } from './prisma.ts';
import { apiThrottler, yahooFinance } from './market-data.ts';
import { isAmfiSymbol } from './amfi.ts';
import { isKnownUlipYahooSymbol, isUlipSymbol } from './ulip.ts';
import { invalidatePortfolioMutationCaches } from './cache-invalidation.ts';
import { isDemoMode } from './demo-mode.ts';

export class SplitService {
    /**
     * Detects and applies missing stock splits for a given symbol (or all if not provided).
     * @param targetSymbol Optional symbol to check. If null, checks all investments.
     */
    static async detectAndApply(targetSymbol?: string) {
        if (isDemoMode()) {
            console.log('[SplitService] DEMO_MODE=true: skipping external split detection.');
            return;
        }
        console.log(`[SplitService] Starting detection... Target: ${targetSymbol || 'ALL'}`);

        // 1. Get Investments
        const whereClause = targetSymbol ? { symbol: targetSymbol } : {};
        const investments = await prisma.investment.findMany({
            where: whereClause,
            include: {
                activities: {
                    orderBy: { date: 'asc' }
                }
            }
        });

        // Ensure STOCK_SPLIT type exists
        const splitType = await prisma.activityType.findUnique({ where: { name: 'STOCK_SPLIT' } });
        if (!splitType) {
            console.error('[SplitService] STOCK_SPLIT activity type not found.');
            return;
        }

        // Filter investments with activities (excluding AMFI/ULIP funds, which do not split) and prepare split fetch promises in parallel
        const activeInvestments = investments.filter(
            inv => inv.activities.length > 0 && !isAmfiSymbol(inv.symbol) && !isUlipSymbol(inv.symbol) && !isKnownUlipYahooSymbol(inv.symbol)
        );

        const fetchSplitPromises = activeInvestments.map(async (inv) => {
            const symbol = inv.symbol;
            const firstActivityDate = inv.activities[0].date;
            const queryOptions = {
                period1: firstActivityDate,
                events: 'split' as const
            };

            let splits: any[] = [];
            try {
                const result = await apiThrottler.add(() => yahooFinance.chart(symbol, queryOptions)) as any;
                if (result?.events?.splits) {
                    const rawSplits = result.events.splits;
                    splits = Array.isArray(rawSplits) ? rawSplits : Object.values(rawSplits);
                }
            } catch (err: any) {
                console.warn(`[SplitService] Failed to fetch splits for ${symbol}: ${err.message}`);
            }

            return { inv, splits };
        });

        const results = await Promise.all(fetchSplitPromises);
        let appliedAny = false;

        for (const { inv, splits } of results) {
            if (splits.length === 0) continue;

            const symbol = inv.symbol;

            for (const split of splits) {
                const splitDate = new Date(split.date);
                const numerator = Number(split?.numerator);
                const denominator = Number(split?.denominator);
                if (Number.isNaN(splitDate.getTime()) || !Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
                    continue;
                }
                const ratio = numerator / denominator;
                if (!Number.isFinite(ratio) || ratio <= 0) {
                    continue;
                }
                const now = new Date();

                // 1. Ignore Future Splits
                if (splitDate > now) {
                    console.warn(`[SplitService] Warning: Found future split for ${symbol} on ${splitDate.toISOString()}. Ignoring.`);
                    continue;
                }

                // 2. Ignore Noise/Phantom Splits (ratios very close to 1.0, e.g. 0.99 or 1.01)
                // Real splits are usually significant (at least 3:2 or 2:3). We use a safe range of 0.90-1.10 to filter noise.
                if (ratio > 0.90 && ratio < 1.10) {
                    console.warn(`[SplitService] Warning: Found phantom split (ratio ${ratio}) for ${symbol} on ${splitDate.toISOString()}. Ignoring.`);
                    continue;
                }

                // Existing split rows matching this split date (supports both STOCK_SPLIT and legacy SPLIT types)
                const existingSameDateSplits = inv.activities.filter(a =>
                    (a.type === 'STOCK_SPLIT' || a.type === 'SPLIT') &&
                    Math.abs(new Date(a.date).getTime() - splitDate.getTime()) < 24 * 60 * 60 * 1000
                );

                // If a global/unassigned split exists alongside no unassigned-only splits or all accounts already have a split, skip
                const hasGlobalSplit = existingSameDateSplits.some(a => !a.accountId);
                const existingSplitAccountIds = new Set(
                    existingSameDateSplits.map(a => a.accountId).filter((id): id is string => Boolean(id))
                );

                // Identify affected accounts (those with activity BEFORE split)
                const relevantAccounts = new Set<string>();
                let hasUnassigned = false; // "Unassigned" account

                inv.activities.forEach(a => {
                    if (a.type === 'STOCK_SPLIT' || a.type === 'SPLIT') return;
                    if (new Date(a.date) < splitDate) {
                        if (a.accountId) {
                            if (!existingSplitAccountIds.has(a.accountId) && !hasGlobalSplit) {
                                relevantAccounts.add(a.accountId);
                            }
                        } else if (!hasGlobalSplit) {
                            hasUnassigned = true;
                        }
                    }
                });

                if (relevantAccounts.size === 0 && !hasUnassigned) {
                    continue;
                }

                console.log(`[SplitService] Found Missing Split for ${symbol}: ${splitDate.toISOString().split('T')[0]} (Ratio ${ratio})`);

                // Prepare activities for batch insertion
                const activitiesToCreate = SplitService.prepareSplitActivities(
                    inv.id,
                    inv.currencyCode,
                    splitDate,
                    ratio,
                    relevantAccounts,
                    hasUnassigned
                );

                if (activitiesToCreate.length > 0) {
                    await prisma.activity.createMany({
                        data: activitiesToCreate
                    });
                    appliedAny = true;

                    // Restore granular logging
                    relevantAccounts.forEach(accountId => {
                        console.log(`[SplitService] Applied split to Account ${accountId}`);
                    });
                    if (hasUnassigned) {
                        console.log(`[SplitService] Applied split to Unassigned Account`);
                    }
                    console.log(`[SplitService] Batched ${activitiesToCreate.length} split activities for ${symbol}`);
                }
            }
        }
        if (appliedAny) {
            invalidatePortfolioMutationCaches();
        }
        console.log('[SplitService] Detection complete.');
    }

    /**
     * Prepares activity data for STOCK_SPLIT across multiple accounts.
     * Extracted for testability and to avoid N+1 queries.
     */
    static prepareSplitActivities(
        investmentId: string,
        currencyCode: string,
        date: Date,
        ratio: number,
        relevantAccounts: Set<string>,
        hasUnassigned: boolean
    ) {
        const activities: any[] = Array.from(relevantAccounts).map(accountId => ({
            investmentId,
            type: 'STOCK_SPLIT',
            date,
            quantity: ratio,
            price: 0,
            currency: currencyCode,
            accountId
        }));

        if (hasUnassigned) {
            activities.push({
                investmentId,
                type: 'STOCK_SPLIT',
                date,
                quantity: ratio,
                price: 0,
                currency: currencyCode,
                accountId: null
            });
        }

        return activities;
    }
}
