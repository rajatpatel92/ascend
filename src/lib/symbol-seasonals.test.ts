import test from 'node:test';
import assert from 'node:assert';
import {
    AVERAGE_MARKET_SERIES_KEY,
    AVERAGE_YOURS_SERIES_KEY,
    MARKET_SERIES_PREFIX,
    YOURS_SERIES_PREFIX,
    buildPairedChartRows,
    buildSymbolPositionHistory,
    buildSymbolSeasonalComparison,
    computeActivityImpactSummary,
    getPeriodsForMode,
    getSymbolDefaultSliderRange,
    normalizeSymbolComparisonMode,
    normalizeSymbolSeasonalMetric,
    type SymbolActivityInput,
} from './symbol-seasonals.ts';
import {
    canonicalDayOfYear,
    computeNiceYAxisDomain,
    computeTableSummaries,
    parseIsoDateParts,
    type SeasonalSeries,
} from './seasonals.ts';

function buildPriceMap(
    startIso: string,
    endIso: string,
    priceFn: (iso: string, idx: number) => number
): Record<string, number> {
    const s = parseIsoDateParts(startIso)!;
    const e = parseIsoDateParts(endIso)!;
    const startMs = Date.UTC(s.year, s.monthIndex, s.day);
    const endMs = Date.UTC(e.year, e.monthIndex, e.day);
    const map: Record<string, number> = {};
    let idx = 0;
    for (let ms = startMs; ms <= endMs; ms += 86400000) {
        const d = new Date(ms);
        const day = d.getUTCDay();
        if (day === 0 || day === 6) continue; // weekdays only like market closes
        const iso = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
            d.getUTCDate()
        ).padStart(2, '0')}`;
        map[iso] = priceFn(iso, idx);
        idx += 1;
    }
    return map;
}

test('symbol-seasonals engine', async (t) => {
    await t.test('buy-and-hold identity matches Market % exactly with 0% Timing Alpha across period and sub-periods', () => {
        const prices: Record<string, number> = {
            '2024-12-31': 100,
            '2025-01-31': 110, // Jan: +10%
            '2025-02-28': 104.5, // Feb: -5%
            '2025-03-31': 125.4, // Mar: +20%, YTD: +25.4%
            // Period shorthand keys that MarketDataService.processHistory attaches must be ignored
            '1W': 999,
            '1M': 999,
            '1Y': 999,
            YTD: 999,
        };
        const activities: SymbolActivityInput[] = [
            { type: 'BUY', date: '2024-12-15', quantity: 10, price: 95, accountId: 'acc-1' },
        ];

        const ds = buildSymbolSeasonalComparison({
            historicalPrices: prices,
            activities,
            range: '1Y',
            mode: 'compare',
            metric: 'return_pct',
        });

        const comparePeriods = getPeriodsForMode(ds.periods, 'compare');
        assert.strictEqual(comparePeriods.length, 2); // 2024 & 2025
        const p2025 = comparePeriods[1];
        assert.strictEqual(p2025.label, '2025');
        assert.ok(Math.abs((p2025.marketReturnPct ?? 0) - 25.4) < 1e-6);
        assert.ok(Math.abs((p2025.yoursReturnPct ?? 0) - 25.4) < 1e-6);
        assert.ok(Math.abs((p2025.timingAlphaPct ?? 99) - 0) < 1e-6);

        // Monthly sub-returns match Market monthly returns exactly
        assert.ok(Math.abs((p2025.marketSubPeriodValues[0] ?? 0) - 10) < 1e-6);
        assert.ok(Math.abs((p2025.yoursSubPeriodValues[0] ?? 0) - 10) < 1e-6);
        assert.ok(Math.abs((p2025.marketSubPeriodValues[1] ?? 0) - -5) < 1e-6);
        assert.ok(Math.abs((p2025.yoursSubPeriodValues[1] ?? 0) - -5) < 1e-6);
        assert.ok(Math.abs((p2025.marketSubPeriodValues[2] ?? 0) - 20) < 1e-6);
        assert.ok(Math.abs((p2025.yoursSubPeriodValues[2] ?? 0) - 20) < 1e-6);
        assert.strictEqual(p2025.yoursSubPeriodValues[3], null);
        assert.strictEqual(p2025.alphaSubPeriodValues[3], null);
    });

    await t.test('buy-the-dip beats Market (positive Timing Alpha) while buy-the-top lags Market', () => {
        // Dip scenario: enter 2025 with 10 shares @ $100 ($1,000), drops to $80 in Apr,
        // add 40 shares @ $80 (+$3,200, PeakCapital = $4,200), recovers to $100 (Market = 0%).
        const dipPrices: Record<string, number> = {
            '2024-12-31': 100,
            '2025-04-15': 80,
            '2025-12-31': 100,
        };
        const dipActivities: SymbolActivityInput[] = [
            { type: 'BUY', date: '2024-12-10', quantity: 10, price: 100, accountId: 'acc-1' },
            { type: 'BUY', date: '2025-04-15', quantity: 40, price: 80, accountId: 'acc-1' },
        ];

        const dipDs = buildSymbolSeasonalComparison({
            historicalPrices: dipPrices,
            activities: dipActivities,
            range: '1Y',
            mode: 'compare',
            metric: 'return_pct',
        });
        const dip2025 = dipDs.periods.find((p) => p.label === '2025')!;
        assert.ok(Math.abs((dip2025.marketReturnPct ?? 99) - 0) < 1e-6);
        // Profit = +$800 on PeakCapital $4,200 -> +19.0476%
        const expectedDipPct = (800 / 4200) * 100;
        assert.ok(Math.abs((dip2025.yoursReturnPct ?? 0) - expectedDipPct) < 1e-6);
        assert.ok(Math.abs((dip2025.timingAlphaPct ?? 0) - expectedDipPct) < 1e-6);

        // Top / FOMO scenario: rallies to $120 in Apr, add 40 shares @ $120 (+$4,800, PeakCapital = $5,800),
        // drops back to $100 (Market = 0%). Profit = -$800 / $5,800 = -13.7931%
        const topPrices: Record<string, number> = {
            '2024-12-31': 100,
            '2025-04-15': 120,
            '2025-12-31': 100,
        };
        const topActivities: SymbolActivityInput[] = [
            { type: 'BUY', date: '2024-12-10', quantity: 10, price: 100, accountId: 'acc-1' },
            { type: 'BUY', date: '2025-04-15', quantity: 40, price: 120, accountId: 'acc-1' },
        ];

        const topDs = buildSymbolSeasonalComparison({
            historicalPrices: topPrices,
            activities: topActivities,
            range: '1Y',
            mode: 'compare',
            metric: 'return_pct',
        });
        const top2025 = topDs.periods.find((p) => p.label === '2025')!;
        const expectedTopPct = (-800 / 5800) * 100;
        assert.ok(Math.abs((top2025.yoursReturnPct ?? 0) - expectedTopPct) < 1e-6);
        assert.ok((top2025.timingAlphaPct ?? 0) < -13.7);
    });

    await t.test('full exit locks in realized profit flat through year-end while Market crashes', () => {
        const prices: Record<string, number> = {
            '2024-12-31': 100,
            '2025-07-01': 130,
            '2025-12-31': 80,
        };
        const activities: SymbolActivityInput[] = [
            { type: 'BUY', date: '2024-12-01', quantity: 10, price: 100, accountId: 'acc-1' },
            { type: 'SELL', date: '2025-07-01', quantity: 10, price: 130, fee: 10, accountId: 'acc-1' },
        ];

        const ds = buildSymbolSeasonalComparison({
            historicalPrices: prices,
            activities,
            range: '1Y',
            mode: 'compare',
            metric: 'return_pct',
        });
        const p2025 = ds.periods.find((p) => p.label === '2025')!;
        // Proceeds = 1300 - 10 fee = 1290 -> PL = +290 on $1,000 PeakCapital = +29%
        assert.ok(Math.abs((p2025.yoursReturnPct ?? 0) - 29) < 1e-6);
        assert.ok(Math.abs((p2025.marketReturnPct ?? 0) - -20) < 1e-6);
        assert.ok(Math.abs((p2025.timingAlphaPct ?? 0) - 49) < 1e-6);
        assert.ok(Math.abs((p2025.periodPL ?? 0) - 290) < 1e-6);

        // Position should show flat 29% point on 2025-12-31 too (didn't drop to 0 or follow crash)
        const decPoint = p2025.yoursSeries!.points.find((pt) => pt.date === '2025-12-31');
        assert.ok(decPoint && Math.abs(decPoint.val - 29) < 1e-6);
    });

    await t.test('handles pre-split buys, multi-account STOCK_SPLIT deduplication, and multi-account TRANSFER seamlessly', () => {
        // Yahoo Finance historicalPrices are split-adjusted backwards (pre-split 1000 appears as 100).
        // User buys 5 shares in acc-1 and 5 shares in acc-2 @ $1000 on 2024-02-01 ($10,000 total cost),
        // transfers acc-2's 5 shares into acc-1 on 2024-04-01, then undergoes a 10:1 split on 2024-06-10.
        const prices: Record<string, number> = {
            '2024-02-01': 100, // Equivalent to $1,000 pre-split
            '2024-04-01': 110, // Equivalent to $1,100 pre-split (+10%)
            '2024-06-10': 120, // Post-split close ($1,200 pre-split equivalent, +20%)
            '2024-12-31': 130, // +30%
        };
        const activities: SymbolActivityInput[] = [
            { type: 'BUY', date: '2024-02-01', quantity: 5, price: 1000, accountId: 'acc-1' },
            { type: 'BUY', date: '2024-02-01', quantity: 5, price: 1000, accountId: 'acc-2' },
            // Transfer from acc-2 to acc-1 with zero price in brokerage export
            { type: 'TRANSFER_OUT', date: '2024-04-01', quantity: 5, price: 0, accountId: 'acc-2' },
            { type: 'TRANSFER_IN', date: '2024-04-01', quantity: 5, price: 0, accountId: 'acc-1' },
            // Global split row PLUS redundant account split row on same day should NOT double-multiply
            { type: 'STOCK_SPLIT', date: '2024-06-10', quantity: 10, price: 0, accountId: 'acc-1' },
            { type: 'SPLIT', date: '2024-06-10', quantity: 10, price: 0, accountId: null },
        ];

        const posHistory = buildSymbolPositionHistory(prices, activities);
        assert.strictEqual(posHistory.length, 4);

        // Feb 1: 10 pre-split shares = 100 post-split equivalent shares * $100 = $10,000 (0% P/L)
        assert.strictEqual(posHistory[0].shares, 100);
        assert.strictEqual(posHistory[0].marketValue, 10000);
        assert.strictEqual(posHistory[0].totalPL, 0);

        // Apr 1 transfer across accounts leaves external inflows = $10,000 and shares = 100 -> $11,000 value, +$1,000 PL
        assert.strictEqual(posHistory[1].shares, 100);
        assert.strictEqual(posHistory[1].cumExternalInflows, 10000);
        assert.strictEqual(posHistory[1].totalPL, 1000);

        // Jun 10 split keeps post-split equivalent shares smoothly at 100 (NOT 1,000 or 10,000!)
        assert.strictEqual(posHistory[2].shares, 100);
        assert.strictEqual(posHistory[2].marketValue, 12000);
        assert.strictEqual(posHistory[2].totalPL, 2000);

        const ds = buildSymbolSeasonalComparison({
            historicalPrices: prices,
            positionHistory: posHistory,
            range: '1Y',
            mode: 'compare',
            metric: 'return_pct',
        });
        assert.ok(Math.abs((ds.periods[0].yoursReturnPct ?? 0) - 30) < 1e-6);
        assert.ok(Math.abs((ds.periods[0].marketReturnPct ?? 0) - 30) < 1e-6);
    });

    await t.test('handles DRIP vs cash dividends accurately without double-counting capital inflows', () => {
        const prices: Record<string, number> = {
            '2024-12-31': 100,
            '2025-03-15': 100,
            '2025-06-15': 100,
            '2025-12-31': 100, // Market flat at 0%
        };
        const activities: SymbolActivityInput[] = [
            { type: 'BUY', date: '2024-12-20', quantity: 10, price: 100, accountId: 'acc-1' },
            // $50 cash dividend paid into acc-1 and immediately reinvested via DRIP (0.5 shares @ $100)
            { type: 'DIVIDEND', date: '2025-03-15', quantity: 10, price: 5, accountId: 'acc-1' },
            { type: 'DRIP', date: '2025-03-15', quantity: 0.5, price: 100, accountId: 'acc-1' },
            // Another $52.50 cash dividend kept as cash (not reinvested)
            { type: 'DIVIDEND', date: '2025-06-15', quantity: 10.5, price: 5, accountId: 'acc-1' },
        ];

        const posHistory = buildSymbolPositionHistory(prices, activities);
        const last = posHistory[posHistory.length - 1];
        // Shares = 10.5 ($1,050 MV), external inflows remained $1,000, unreinvested div cash = $52.50
        assert.ok(Math.abs(last.shares - 10.5) < 1e-8);
        assert.ok(Math.abs(last.cumExternalInflows - 1000) < 1e-6);
        assert.ok(Math.abs(last.cumDividends - 102.5) < 1e-6);
        assert.ok(Math.abs(last.cumDividendsReinvested - 50) < 1e-6);
        assert.ok(Math.abs(last.totalPL - 102.5) < 1e-6);

        const ds = buildSymbolSeasonalComparison({
            historicalPrices: prices,
            positionHistory: posHistory,
            range: '1Y',
            mode: 'compare',
            metric: 'return_pct',
        });
        const p2025 = ds.periods.find((p) => p.label === '2025')!;
        // Market stayed 0%; Position earned +10.25% total return from dividends + DRIP compounding
        assert.ok(Math.abs((p2025.marketReturnPct ?? 99) - 0) < 1e-6);
        assert.ok(Math.abs((p2025.yoursReturnPct ?? 0) - 10.25) < 1e-6);
        assert.ok(Math.abs((p2025.timingAlphaPct ?? 0) - 10.25) < 1e-6);
        assert.ok(Math.abs(p2025.periodDividends - 102.5) < 1e-6);
    });

    await t.test('mid-year entry begins at actual entry slot without anchoring back to Jan 1', () => {
        const prices: Record<string, number> = {
            '2024-12-31': 100,
            '2025-05-01': 90, // Market YTD -10% on entry day
            '2025-12-31': 108, // Market YTD +8%, +20% from May 1
        };
        const activities: SymbolActivityInput[] = [
            // Enter mid-year at $90 per share ($900)
            { type: 'BUY', date: '2025-05-01', quantity: 10, price: 90, accountId: 'acc-1' },
        ];

        const ds = buildSymbolSeasonalComparison({
            historicalPrices: prices,
            activities,
            range: '1Y',
            mode: 'compare',
            metric: 'return_pct',
        });

        const comparePeriods = getPeriodsForMode(ds.periods, 'compare');
        assert.strictEqual(comparePeriods.length, 1); // 2024 had no position -> filtered out in Compare!
        const p2025 = comparePeriods[0];
        assert.strictEqual(p2025.yoursSeries!.firstSlot, canonicalDayOfYear(4, 1));
        assert.ok(Math.abs(p2025.yoursSeries!.points[0].val - 0) < 1e-6);
        assert.ok(Math.abs((p2025.yoursReturnPct ?? 0) - 20) < 1e-6);
        assert.ok(Math.abs((p2025.marketReturnPct ?? 0) - 8) < 1e-6);
        assert.ok(Math.abs((p2025.timingAlphaPct ?? 0) - 12) < 1e-6);

        // Alpha curve starts on May 1 at 0 - (-10) = +10%, finishes Dec 31 at +12%
        assert.strictEqual(p2025.alphaSeries!.firstSlot, canonicalDayOfYear(4, 1));
        assert.ok(Math.abs(p2025.alphaSeries!.points[0].val - 10) < 1e-6);
        assert.ok(Math.abs(p2025.alphaSeries!.finalVal - 12) < 1e-6);
    });

    await t.test('supports full 20-year Market history across all 9 ranges, Compare/Market/Yours pairing, averages, and impact summary', () => {
        const prices = buildPriceMap('2007-01-01', '2026-12-16', (iso, idx) => {
            const p = parseIsoDateParts(iso)!;
            return 50 + (p.year - 2007) * 5 + (idx % 20) * 0.1;
        });
        const activities: SymbolActivityInput[] = [
            { type: 'BUY', date: '2023-01-05', quantity: 10, price: 130, accountId: 'acc-1' },
            { type: 'BUY', date: '2024-06-03', quantity: 10, price: 135, accountId: 'acc-1' },
        ];

        const ranges = ['1M', '3M', '6M', 'YTD', '1Y', '2Y', '3Y', '5Y', 'ALL'] as const;
        for (const r of ranges) {
            const dsMarket = buildSymbolSeasonalComparison({
                historicalPrices: prices,
                activities,
                range: r,
                mode: 'market',
                metric: 'return_pct',
            });
            assert.ok(dsMarket.periods.length > 0, `expected market periods for ${r}`);

            const dsCompare = buildSymbolSeasonalComparison({
                historicalPrices: prices,
                activities,
                range: r,
                mode: 'compare',
                metric: 'return_pct',
            });
            const compareActive = getPeriodsForMode(dsCompare.periods, 'compare');
            assert.ok(compareActive.length > 0, `expected compare periods for ${r}`);
            assert.ok(compareActive.length <= dsMarket.periods.length);
        }

        const ds1Y = buildSymbolSeasonalComparison({
            historicalPrices: prices,
            activities,
            range: '1Y',
            mode: 'compare',
            metric: 'return_pct',
        });
        const marketAll = getPeriodsForMode(ds1Y.periods, 'market');
        const compareActive = getPeriodsForMode(ds1Y.periods, 'compare');

        // 20 years in market history (2007..2026), 4 years in compare (2023..2026)
        assert.strictEqual(marketAll.length, 20);
        assert.strictEqual(compareActive.length, 4);

        // Slider defaults: last 3 in compare, last 6 in market, full range in 2Y/3Y/5Y/ALL
        assert.deepStrictEqual(getSymbolDefaultSliderRange(4, '1Y', 'compare'), [1, 3]);
        assert.deepStrictEqual(getSymbolDefaultSliderRange(20, '1Y', 'market'), [14, 19]);
        assert.deepStrictEqual(getSymbolDefaultSliderRange(20, '1Y', 'yours'), [14, 19]);
        assert.deepStrictEqual(getSymbolDefaultSliderRange(20, '5Y', 'market'), [0, 19]);
        assert.deepStrictEqual(getSymbolDefaultSliderRange(20, 'ALL', 'compare'), [0, 19]);

        // Paired rows build solid + dashed keys plus separate Average (Yours) & Average (Market)
        const visible3 = compareActive.slice(1); // 2024, 2025, 2026 (2 completed + 1 current)
        const paired = buildPairedChartRows(visible3, {
            dataset: ds1Y,
            includeAverage: true,
        });
        assert.ok(paired.rows.length > 0);
        assert.ok(paired.averageYours !== null);
        assert.ok(paired.averageMarket !== null);
        assert.strictEqual(paired.averageYours!.poolSize, 2);
        assert.strictEqual(paired.averageMarket!.poolSize, 2);

        const sampleRow = paired.rows[paired.rows.length - 1];
        assert.ok(`${YOURS_SERIES_PREFIX}2026` in sampleRow);
        assert.ok(`${MARKET_SERIES_PREFIX}2026` in sampleRow);
        const completedRow = paired.rows.find(
            (r) => typeof r[AVERAGE_YOURS_SERIES_KEY] === 'number'
        );
        assert.ok(completedRow);
        assert.strictEqual(typeof completedRow[AVERAGE_MARKET_SERIES_KEY], 'number');

        const impact = computeActivityImpactSummary(visible3);
        assert.strictEqual(impact.comparablePeriodCount, 3);
        assert.ok(impact.avgMarketReturn !== null && Number.isFinite(impact.avgMarketReturn));
        assert.ok(impact.avgYoursReturn !== null && Number.isFinite(impact.avgYoursReturn));
        assert.ok(impact.avgTimingAlpha !== null && Number.isFinite(impact.avgTimingAlpha));
    });

    await t.test('sanitizes NaN, Infinity, invalid dates, empty histories, and metric normalization', () => {
        const empty = buildSymbolPositionHistory({}, []);
        assert.deepStrictEqual(empty, []);

        const noisyPos = buildSymbolPositionHistory(
            {
                'bad-key': 100,
                '2025-02-29': 100, // invalid leap date
                '2025-01-02': Number.NaN,
                '2025-01-03': -5,
                '2025-01-06': 100,
                '2025-01-07': 105,
            },
            [
                { type: 'BUY', date: 'invalid-date', quantity: 10, price: 100 },
                { type: 'BUY', date: '2025-01-06', quantity: Number.NaN, price: 100 },
                { type: 'BUY', date: '2025-01-06', quantity: 5, price: 100, fee: -99 },
            ]
        );
        assert.strictEqual(noisyPos.length, 2);
        assert.strictEqual(noisyPos[0].shares, 5);
        assert.strictEqual(noisyPos[1].marketValue, 525);
        assert.strictEqual(noisyPos[1].totalPL, 25);

        assert.strictEqual(normalizeSymbolComparisonMode('unknown'), 'compare');
        assert.strictEqual(normalizeSymbolComparisonMode('yours'), 'yours');
        assert.strictEqual(normalizeSymbolSeasonalMetric('compare', 'pl'), 'return_pct');
        assert.strictEqual(normalizeSymbolSeasonalMetric('compare', 'timing_alpha'), 'timing_alpha');
        assert.strictEqual(normalizeSymbolSeasonalMetric('market', 'price_change'), 'price_change');
        assert.strictEqual(normalizeSymbolSeasonalMetric('yours', 'net_value'), 'net_value');
    });

    await t.test('full exit in Period 1 followed by flat re-entry in Period 2 yields 0% on first active sub-period', () => {
        const prices: Record<string, number> = {
            '2024-01-02': 100,
            '2024-03-15': 120,
            '2024-12-31': 125,
            '2025-01-31': 125,
            '2025-02-03': 130,
            '2025-02-28': 130,
            '2025-03-31': 143,
        };
        const activities: SymbolActivityInput[] = [
            { type: 'BUY', date: '2024-01-02', quantity: 10, price: 100, accountId: 'acc-1' },
            { type: 'SELL', date: '2024-03-15', quantity: 10, price: 120, accountId: 'acc-1' },
            { type: 'BUY', date: '2025-02-03', quantity: 10, price: 130, accountId: 'acc-1' },
        ];

        const ds = buildSymbolSeasonalComparison({
            historicalPrices: prices,
            activities,
            range: '1Y',
            mode: 'compare',
            metric: 'return_pct',
        });
        const p2025 = ds.periods.find((p) => p.label === '2025')!;
        assert.strictEqual(p2025.yoursSubPeriodValues[0], null);
        assert.ok(p2025.yoursSubPeriodValues[1] !== null);
        assert.ok(Math.abs(p2025.yoursSubPeriodValues[1]!) < 1e-6);
        assert.ok(Math.abs((p2025.yoursSubPeriodValues[2] ?? 0) - 10) < 1e-6);
    });

    await t.test('same-day BUY+SELL, weekend BUY+SELL, and prior profits respect capital floor (+10%)', () => {
        // Same-day round-trip: +$100 profit on $1,000 outlay -> +10%
        const sameDayDs = buildSymbolSeasonalComparison({
            historicalPrices: {
                '2024-12-31': 100,
                '2025-01-05': 100,
                '2025-01-06': 100,
                '2025-01-07': 100,
            },
            activities: [
                { type: 'BUY', date: '2025-01-06', quantity: 10, price: 100, accountId: 'acc-1' },
                { type: 'SELL', date: '2025-01-06', quantity: 10, price: 110, accountId: 'acc-1' },
            ],
            range: '1Y',
            mode: 'compare',
            metric: 'return_pct',
        });
        const sameDay2025 = sameDayDs.periods.find((p) => p.label === '2025')!;
        assert.ok(Math.abs((sameDay2025.yoursReturnPct ?? 0) - 10) < 1e-6);

        // Weekend BUY (Sat) + SELL (Sun) between Friday and Monday market closes
        const weekendDs = buildSymbolSeasonalComparison({
            historicalPrices: {
                '2024-12-31': 100,
                '2025-01-10': 100,
                '2025-01-13': 100,
            },
            activities: [
                { type: 'BUY', date: '2025-01-11', quantity: 10, price: 100, accountId: 'acc-1' },
                { type: 'SELL', date: '2025-01-12', quantity: 10, price: 110, accountId: 'acc-1' },
            ],
            range: '1Y',
            mode: 'compare',
            metric: 'return_pct',
        });
        const weekend2025 = weekendDs.periods.find((p) => p.label === '2025')!;
        assert.ok(Math.abs((weekend2025.yoursReturnPct ?? 0) - 10) < 1e-6);

        // Prior period $500 profit must not shrink Period 2 $1,000 re-entry capital floor
        const reentryDs = buildSymbolSeasonalComparison({
            historicalPrices: {
                '2024-01-02': 100,
                '2024-06-03': 150,
                '2024-12-31': 150,
                '2025-01-02': 100,
                '2025-12-31': 120,
            },
            activities: [
                { type: 'BUY', date: '2024-01-02', quantity: 10, price: 100, accountId: 'acc-1' },
                { type: 'SELL', date: '2024-06-03', quantity: 10, price: 150, accountId: 'acc-1' },
                { type: 'BUY', date: '2025-01-02', quantity: 10, price: 100, accountId: 'acc-1' },
            ],
            range: '1Y',
            mode: 'compare',
            metric: 'return_pct',
        });
        const reentry2025 = reentryDs.periods.find((p) => p.label === '2025')!;
        assert.ok(Math.abs((reentry2025.yoursReturnPct ?? 0) - 20) < 1e-6);
    });

    await t.test('prior-period unreinvested dividend deployed next period counts in PeakCapitalAtRisk', () => {
        const prices: Record<string, number> = {
            '2024-01-02': 100,
            '2024-06-03': 100,
            '2024-12-31': 100,
            '2025-01-02': 100,
            '2025-12-31': 110,
        };
        for (const nextType of ['BUY', 'DRIP'] as const) {
            const ds = buildSymbolSeasonalComparison({
                historicalPrices: prices,
                activities: [
                    { type: 'BUY', date: '2024-01-02', quantity: 10, price: 100, accountId: 'acc-1' },
                    { type: 'DIVIDEND', date: '2024-06-03', quantity: 10, price: 10, accountId: 'acc-1' },
                    { type: nextType, date: '2025-01-02', quantity: 1, price: 100, accountId: 'acc-1' },
                ],
                range: '1Y',
                mode: 'compare',
                metric: 'return_pct',
            });
            const p2025 = ds.periods.find((p) => p.label === '2025')!;
            // 11 shares gain +$10 each = +$110 on $1,100 peak capital at risk -> +10%
            assert.ok(
                Math.abs((p2025.yoursReturnPct ?? 0) - 10) < 1e-6,
                `expected +10% for ${nextType}, got ${p2025.yoursReturnPct}`
            );
        }
    });

    await t.test('DIVIDEND with quantity === 0 yields $0 and trailing same-day BUY uses currentPrice', () => {
        const divZeroPos = buildSymbolPositionHistory(
            {
                '2025-01-02': 100,
                '2025-06-02': 100,
            },
            [
                { type: 'BUY', date: '2025-01-02', quantity: 10, price: 100 },
                { type: 'DIVIDEND', date: '2025-06-02', quantity: 0, price: 2.5 },
            ]
        );
        assert.strictEqual(divZeroPos[divZeroPos.length - 1].cumDividends, 0);
        assert.strictEqual(divZeroPos[divZeroPos.length - 1].totalPL, 0);

        const trailingPos = buildSymbolPositionHistory(
            {
                '2025-05-01': 100,
            },
            [{ type: 'BUY', date: '2025-05-02', quantity: 10, price: 100 }],
            undefined,
            110
        );
        assert.strictEqual(trailingPos.length, 1);
        assert.strictEqual(trailingPos[0].date, '2025-05-02');
        assert.strictEqual(trailingPos[0].marketPrice, 110);
        assert.strictEqual(trailingPos[0].marketValue, 1100);
        assert.strictEqual(trailingPos[0].totalPL, 100);
    });

    await t.test('pure buy-and-hold yields 0 Timing Alpha and 0% Beat Market win rate', () => {
        const prices: Record<string, number> = {
            '2023-12-29': 100,
            '2024-06-03': 110,
            '2024-12-31': 120,
            '2025-06-02': 132,
            '2025-12-31': 144,
        };
        const activities: SymbolActivityInput[] = [
            { type: 'BUY', date: '2023-12-29', quantity: 10, price: 100, accountId: 'acc-1' },
        ];
        const ds = buildSymbolSeasonalComparison({
            historicalPrices: prices,
            activities,
            range: '1Y',
            mode: 'compare',
            metric: 'timing_alpha',
        });
        const alphaPeriods = getPeriodsForMode(ds.periods, 'compare').filter((p) => p.alphaSeries);
        assert.ok(alphaPeriods.length >= 2);
        for (const p of alphaPeriods) {
            assert.ok(Math.abs(p.timingAlphaPct ?? 99) < 1e-9);
        }
        const summaries = computeTableSummaries(
            alphaPeriods.map((p) => p.alphaSeries!),
            ds.tableCols
        );
        assert.strictEqual(summaries.total.winRate, 0);
        assert.ok(Math.abs(summaries.total.average ?? 99) < 1e-9);
    });

    await t.test('computeNiceYAxisDomain respects custom minSpan for small dollar ranges', () => {
        const pts = [
            { slot: 0, val: 0, date: '2025-01-02' },
            { slot: 10, val: 0.4, date: '2025-01-12' },
        ];
        const pointMap = new Map(pts.map((p) => [p.slot, p]));
        const smallSeries: SeasonalSeries = {
            key: 'small',
            label: '2025',
            isCurrent: false,
            points: pts,
            pointMap,
            firstSlot: 0,
            finalSlot: 10,
            finalVal: 0.4,
            subReturns: { 0: 0.4 },
        };
        const domain = computeNiceYAxisDomain([smallSeries], null, 'valueDelta', { minSpan: 0.5 });
        assert.ok(domain.yMax >= 0.4);
        assert.ok(domain.yMin <= 0);
        assert.ok(domain.yMax - domain.yMin <= 1.5);
    });

    await t.test('strictly rejects malformed timestamps, out-of-range years, and NaN external positionHistory', () => {
        const pos = buildSymbolPositionHistory(
            {
                '2024-02-01': 100,
                '2024-02-02': 105,
                '2024-02-05': 110,
            },
            [
                { type: 'BUY', date: '2024-02-01Tinvalid', quantity: 10, price: 100 },
                { type: 'BUY', date: '1850-01-01', quantity: 10, price: 100 },
                // Midnight UTC-5 pushes into Feb 2 UTC
                { type: 'BUY', date: '2024-02-01T23:00:00-05:00', quantity: 10, price: 105 },
            ]
        );
        // Should start on 2024-02-02 UTC and skip 2024-02-01Tinvalid & 1850-01-01
        assert.strictEqual(pos.length, 2);
        assert.strictEqual(pos[0].date, '2024-02-02');
        assert.strictEqual(pos[0].shares, 10);

        const malformedExternal = [
            {
                date: '2024-02-01Tinvalid',
                marketPrice: 100,
                shares: 10,
                marketValue: 1000,
                cumExternalInflows: 1000,
                cumProceedsOut: 0,
                cumDividends: 0,
                cumDividendsReinvested: 0,
                totalPL: 0,
            },
            {
                date: '2024-02-02',
                marketPrice: Number.NaN,
                shares: Number.POSITIVE_INFINITY,
                marketValue: Number.NaN,
                cumExternalInflows: 1000,
                cumProceedsOut: 0,
                cumDividends: 0,
                cumDividendsReinvested: 0,
                totalPL: Number.NaN,
            },
            {
                date: '2024-02-05',
                marketPrice: 110,
                shares: 10,
                marketValue: 1100,
                cumExternalInflows: 1000,
                cumProceedsOut: 0,
                cumDividends: 0,
                cumDividendsReinvested: 0,
                totalPL: 100,
            },
        ];

        const ds = buildSymbolSeasonalComparison({
            historicalPrices: { '2024-02-02': 105, '2024-02-05': 110 },
            positionHistory: malformedExternal as unknown as ReturnType<typeof buildSymbolPositionHistory>,
            range: '1M',
            mode: 'compare',
            metric: 'return_pct',
        });
        assert.ok(ds.periods.length > 0);
        assert.ok(
            ds.periods.every((p) => (p.yoursSeries?.points ?? []).every((pt) => Number.isFinite(pt.val)))
        );

        const dsEmptyHist = buildSymbolSeasonalComparison({
            historicalPrices: {},
            positionHistory: malformedExternal as unknown as ReturnType<typeof buildSymbolPositionHistory>,
            range: '1M',
            mode: 'compare',
            metric: 'return_pct',
        });
        assert.strictEqual(dsEmptyHist.latestDate, '2024-02-05');

        const dsBadKeys = buildSymbolSeasonalComparison({
            historicalPrices: {
                '2024-02-01Tinvalid': 100,
                '1850-01-01': 100,
                '2024-02-02': 105,
                '2024-02-05': 110,
            },
            positionHistory: malformedExternal as unknown as ReturnType<typeof buildSymbolPositionHistory>,
            range: '1M',
            mode: 'compare',
            metric: 'return_pct',
        });
        assert.ok(dsBadKeys.periods.every((p) => !p.label.includes('1850')));
        assert.strictEqual(dsBadKeys.latestDate, '2024-02-05');
    });

    await t.test('trailing currentPrice position point merges into buildSymbolSeasonalComparison when historicalPrices is non-empty', () => {
        const ds = buildSymbolSeasonalComparison({
            historicalPrices: { '2025-05-01': 100 },
            activities: [{ type: 'BUY', date: '2025-05-02', quantity: 10, price: 100 }],
            currentPrice: 110,
            range: '1Y',
            mode: 'compare',
            metric: 'return_pct',
        });
        assert.strictEqual(ds.hasAnyPosition, true);
        assert.strictEqual(ds.latestDate, '2025-05-02');
        const p2025 = ds.periods.find((p) => p.label === '2025');
        assert.ok(p2025);
        assert.ok(Math.abs((p2025.yoursReturnPct ?? 0) - 10) < 1e-6);
    });

    await t.test('computeActivityImpactSummary clamps floating-point dust on avgTimingAlpha to exact 0', () => {
        const prices: Record<string, number> = {
            '2023-01-02': 100,
            '2023-12-29': 113.333333,
            '2024-12-31': 127.777777,
            '2025-12-31': 143.111111,
        };
        const ds = buildSymbolSeasonalComparison({
            historicalPrices: prices,
            activities: [{ type: 'BUY', date: '2023-01-02', quantity: 10, price: 100 }],
            range: '1Y',
            mode: 'compare',
            metric: 'return_pct',
        });
        const comparePeriods = getPeriodsForMode(ds.periods, 'compare');
        const summary = computeActivityImpactSummary(comparePeriods);
        assert.strictEqual(summary.comparablePeriodCount, 3);
        assert.ok(Object.is(summary.avgTimingAlpha, 0));
    });
});
