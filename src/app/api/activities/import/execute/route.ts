/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { extractAmfiSchemeCode, formatAmfiSymbol } from '@/lib/amfi';
import { extractUlipSfinCode, formatUlipSymbol } from '@/lib/ulip';
import { MarketDataService } from '@/lib/market-data';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { normalizeActivityType } from '@/lib/activity-helpers';

export async function POST(req: NextRequest) {
    const authResult = await requireAuth(req, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }
    try {
        const body = await req.json();
        const { activities } = body;

        if (!Array.isArray(activities) || activities.length === 0) {
            return NextResponse.json({ error: 'No activities provided' }, { status: 400 });
        }

        // 1. Identify unique symbols and ensure Investments exist
        const uniqueSymbols = new Set<string>();
        const normalizedActivities = activities.map((a: any) => {
            const trimmedSymbol = String(a.Symbol ?? '').trim();
            const amfiCode = trimmedSymbol ? extractAmfiSchemeCode(trimmedSymbol) : null;
            const ulipSfin = !amfiCode && trimmedSymbol ? extractUlipSfinCode(trimmedSymbol) : null;
            return {
                ...a,
                Symbol: amfiCode
                    ? formatAmfiSymbol(amfiCode)
                    : ulipSfin
                      ? formatUlipSymbol(ulipSfin)
                      : trimmedSymbol,
                Currency: a.Currency ? String(a.Currency).trim().toUpperCase() : a.Currency,
            };
        });
        normalizedActivities.forEach((a: any) => uniqueSymbols.add(a.Symbol));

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
                // We always try to get the native currency to ensure we set up the Investment correctly
                // even if the user imported it with a different transaction currency (e.g. CAD for a US stock)
                try {
                    // 1. Get basic metadata (Name, Type)
                    if (!name) {
                        const searchResults = await MarketDataService.searchSymbols(symbol);
                        const match = searchResults.find(r => r.symbol === symbol) || searchResults[0];
                        if (match) {
                            name = match.name;
                            type = type || (match.type === 'ETF' || match.type === 'MUTUALFUND' ? 'EQUITY' : (match.type === 'CRYPTOCURRENCY' ? 'CRYPTO' : 'EQUITY'));
                        }
                    }

                    // 2. Get Native Currency (Crucial for conversion logic)
                    const priceData = await MarketDataService.getPrice(symbol);
                    if (priceData && priceData.currency) {
                        // If we found a native currency, use it!
                        // This overrides the activity currency for the Investment definition
                        currency = priceData.currency;
                    }
                } catch (err) {
                    console.error(`Failed to fetch metadata for ${symbol}`, err);
                }

                return {
                    symbol: symbol,
                    name: name || symbol, // Fallback to symbol
                    type: type || 'EQUITY', // Default
                    currencyCode: currency || 'USD' // Default
                };
            })());
        }

        const newInvestments = await Promise.all(newInvestmentPromises);

        // Ensure currencies exist and bulk create missing investments
        if (newInvestments.length > 0) {
            const uniqueCurrencies = Array.from(new Set(newInvestments.map(inv => inv.currencyCode)));
            await prisma.currency.createMany({
                data: uniqueCurrencies.map(code => ({
                    code,
                    rateToBase: 1.0
                })),
                skipDuplicates: true
            });

            await prisma.investment.createMany({
                data: newInvestments.map(inv => ({
                    symbol: inv.symbol,
                    name: inv.name,
                    type: inv.type,
                    currencyCode: inv.currencyCode
                })),
                skipDuplicates: true
            });
        }

        // Re-fetch all investments to get IDs
        const allInvestments = await prisma.investment.findMany({
            where: {
                symbol: { in: Array.from(uniqueSymbols) }
            }
        });
        const investmentMap = new Map(allInvestments.map(i => [i.symbol, i]));

        // 2. Pre-process Activities (Currency Conversion)
        console.log('Pre-processing activities for currency conversion...');

        // Group FX rate requests by currency pair and date to eliminate duplicate API/throttler calls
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

        // Batch pre-fetch all unique historical exchange rates in parallel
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

        // Synchronously map processed activities using pre-fetched rates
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

        // 3. Create Activities
        const createdResult = await prisma.activity.createMany({
            data: processedActivities
        });
        invalidatePortfolioMutationCaches();
        // 3. Trigger Market Data Refresh
        // Prefetch data so the UI is snappy when the user navigates away
        try {
            console.log(`Prefetching market data for ${uniqueSymbols.size} symbols...`);
            await MarketDataService.refreshMarketData(Array.from(uniqueSymbols));

            // 4. Auto-Detect Splits
            // We check only the imported symbols to save time
            console.log(`Checking for missing splits for ${uniqueSymbols.size} symbols...`);
            // We can run this in background or await it. 
            // Better to await so user knows it's done, but parallelize per symbol.
            // SplitService.detectAndApply checks history, so it's a bit heavy.
            // But for a few symbols it's fine.
            const { SplitService } = await import('@/lib/split-detector');
            await Promise.all(Array.from(uniqueSymbols).map(symbol =>
                SplitService.detectAndApply(symbol)
            ));

        } catch (error) {
            console.error('Error post-processing import:', error);
            // Don't fail the import if refresh/split check fails
        }

        return NextResponse.json({
            success: true,
            count: createdResult.count
        });

    } catch (error) {
        console.error('Import execution error:', error);
        return NextResponse.json({ error: 'Internal Server Error', details: String(error) }, { status: 500 });
    }
}
