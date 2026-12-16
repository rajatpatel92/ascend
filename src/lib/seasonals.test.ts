import test from 'node:test';
import assert from 'node:assert';
import {
    AVERAGE_SERIES_KEY,
    buildChartRows,
    buildSeasonalDataset,
    canonicalDayOfYear,
    computeAverageSeries,
    computeNiceYAxisDomain,
    computeTableSummaries,
    getDefaultSliderRange,
    getSeriesColor,
    parseIsoDateParts,
    resolveBadgeCollisions,
    type EvolutionInputPoint,
} from './seasonals.ts';

function buildDailySeries(
    startIso: string,
    endIso: string,
    stepFn: (dateIso: string, idx: number, prev: EvolutionInputPoint | null) => EvolutionInputPoint
): EvolutionInputPoint[] {
    const startParts = parseIsoDateParts(startIso)!;
    const endParts = parseIsoDateParts(endIso)!;
    const startMs = Date.UTC(startParts.year, startParts.monthIndex, startParts.day);
    const endMs = Date.UTC(endParts.year, endParts.monthIndex, endParts.day);
    const out: EvolutionInputPoint[] = [];
    let idx = 0;
    for (let ms = startMs; ms <= endMs; ms += 86400000) {
        const d = new Date(ms);
        const iso = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
        const prev = out.length > 0 ? out[out.length - 1] : null;
        out.push(stepFn(iso, idx, prev));
        idx += 1;
    }
    return out;
}

test('seasonals engine', async (t) => {
    await t.test('parses strict ISO dates without timezone shift and aligns leap/non-leap years canonically', () => {
        assert.deepStrictEqual(parseIsoDateParts('2024-02-29'), { year: 2024, monthIndex: 1, day: 29 });
        assert.strictEqual(parseIsoDateParts('2023-02-29'), null); // 2023 is not a leap year
        assert.strictEqual(parseIsoDateParts('2024-04-31'), null);
        assert.strictEqual(parseIsoDateParts('not-a-date'), null);

        // Feb 28 = 58, Feb 29 = 59, Mar 1 = 60 in both leap and non-leap years
        assert.strictEqual(canonicalDayOfYear(1, 28), 58);
        assert.strictEqual(canonicalDayOfYear(1, 29), 59);
        assert.strictEqual(canonicalDayOfYear(2, 1), 60);
    });

    await t.test('1Y and ALL group by calendar year with prior-day baseline for TWR vs Value Growth vs Value Change', () => {
        // 2024 ends at nav=120, value=12000; 2025-01-01 gets +5000 deposit (nav stays 120, value jumps to 17000),
        // then market grows +10% (nav=132, value=18700).
        const history: EvolutionInputPoint[] = [
            { date: '2024-01-01', value: 10000, invested: 10000, nav: 100 },
            { date: '2024-12-31', value: 12000, invested: 10000, nav: 120 },
            { date: '2025-01-01', value: 17000, invested: 15000, nav: 120 },
            { date: '2025-06-15', value: 18700, invested: 15000, nav: 132 },
        ];

        const twrDataset = buildSeasonalDataset(history, '1Y', 'twr');
        assert.strictEqual(twrDataset.series.length, 2);
        const s2024 = twrDataset.series[0];
        const s2025 = twrDataset.series[1];
        assert.strictEqual(s2024.label, '2024');
        assert.strictEqual(s2024.isCurrent, false);
        assert.ok(Math.abs(s2024.finalVal - 20) < 1e-6);

        assert.strictEqual(s2025.label, '2025');
        assert.strictEqual(s2025.isCurrent, true);
        // Deposit on 2025-01-01 should yield 0% TWR on Jan 1, and +10% TWR on Jun 15
        assert.ok(Math.abs(s2025.points[0].val - 0) < 1e-6);
        assert.ok(Math.abs(s2025.finalVal - 10) < 1e-6);

        // Value Growth % measures portfolio size change relative to 2024-12-31 ($12,000 -> $18,700 = +55.833%)
        const valPctDataset = buildSeasonalDataset(history, '1Y', 'valuePct');
        assert.ok(Math.abs(valPctDataset.series[1].finalVal - ((18700 / 12000 - 1) * 100)) < 1e-6);

        // Value Change measures dollar delta relative to 2024-12-31 ($18,700 - $12,000 = +$6,700)
        const valDeltaDataset = buildSeasonalDataset(history, '1Y', 'valueDelta');
        assert.ok(Math.abs(valDeltaDataset.series[1].finalVal - 6700) < 1e-6);
    });

    await t.test('handles mid-year inception and zero-value/zero-nav re-entry safely without NaN or Infinity', () => {
        const history: EvolutionInputPoint[] = [
            { date: '2023-12-31', value: 0, invested: 0, nav: 0 },
            { date: '2024-03-15', value: 0, invested: 0, nav: 0 },
            { date: '2024-07-01', value: 5000, invested: 5000, nav: 100 },
            { date: '2024-12-31', value: 5500, invested: 5000, nav: 110 },
        ];

        const twr = buildSeasonalDataset(history, '1Y', 'twr');
        assert.strictEqual(twr.series.length, 1);
        assert.strictEqual(twr.series[0].key, '2024');
        assert.strictEqual(twr.series[0].firstSlot, canonicalDayOfYear(6, 1));
        assert.ok(Math.abs(twr.series[0].points[0].val - 0) < 1e-6);
        assert.ok(Math.abs(twr.series[0].finalVal - 10) < 1e-6);

        const valPct = buildSeasonalDataset(history, '1Y', 'valuePct');
        assert.strictEqual(valPct.series.length, 1);
        assert.ok(Math.abs(valPct.series[0].finalVal - 10) < 1e-6);
    });

    await t.test('YTD clips prior years to the latest portfolio month and day', () => {
        const history = buildDailySeries('2023-01-01', '2025-06-15', (iso, idx) => ({
            date: iso,
            value: 10000 + idx * 10,
            invested: 10000,
            nav: 100 + idx * 0.1,
        }));

        const ytd = buildSeasonalDataset(history, 'YTD', 'twr');
        const cutoffSlot = canonicalDayOfYear(5, 15);
        assert.strictEqual(ytd.maxSlot, cutoffSlot);
        assert.strictEqual(ytd.tableCols.length, 6); // Jan..Jun
        for (const ser of ytd.series) {
            assert.ok(ser.finalSlot <= cutoffSlot);
        }
    });

    await t.test('1M, 3M, 6M and multi-year 2Y/3Y/5Y ranges bucket cycles accurately', () => {
        const history = buildDailySeries('2021-01-01', '2026-12-16', (iso, idx) => ({
            date: iso,
            value: 50000 + idx * 25,
            invested: 50000,
            nav: 100 * Math.pow(1.00025, idx),
        }));

        const ds1M = buildSeasonalDataset(history, '1M', 'twr');
        assert.strictEqual(ds1M.series.length, 72); // 6 years * 12 months
        assert.strictEqual(ds1M.series[ds1M.series.length - 1].key, '2026-12');
        assert.strictEqual(ds1M.series[ds1M.series.length - 1].isCurrent, true);
        assert.strictEqual(ds1M.tableCols.length, 5);

        const ds3M = buildSeasonalDataset(history, '3M', 'twr');
        assert.strictEqual(ds3M.series.length, 24); // 6 years * 4 quarters
        assert.strictEqual(ds3M.series[ds3M.series.length - 1].key, '2026-Q4');
        assert.strictEqual(ds3M.tableCols.length, 3);

        const ds6M = buildSeasonalDataset(history, '6M', 'twr');
        assert.strictEqual(ds6M.series.length, 12); // 6 years * 2 halves
        assert.strictEqual(ds6M.series[ds6M.series.length - 1].key, '2026-H2');
        assert.strictEqual(ds6M.tableCols.length, 6);

        const ds2Y = buildSeasonalDataset(history, '2Y', 'twr');
        assert.deepStrictEqual(
            ds2Y.series.map(s => s.key),
            ['2021-2022', '2023-2024', '2025-2026']
        );
        assert.strictEqual(ds2Y.series[2].isCurrent, true);
        assert.strictEqual(ds2Y.tableCols.length, 2);

        const ds3Y = buildSeasonalDataset(history, '3Y', 'twr');
        assert.deepStrictEqual(
            ds3Y.series.map(s => s.key),
            ['2021-2023', '2024-2026']
        );
        assert.strictEqual(ds3Y.tableCols.length, 3);

        const ds5Y = buildSeasonalDataset(history, '5Y', 'twr');
        assert.deepStrictEqual(
            ds5Y.series.map(s => s.key),
            ['2017-2021', '2022-2026']
        );
        assert.strictEqual(ds5Y.tableCols.length, 5);

        // Multi-year downsampling keeps chart rows compact while preserving exact firstSlot and finalSlot
        const avg2Y = computeAverageSeries(ds2Y.series);
        const rows2Y = buildChartRows(ds2Y.series, avg2Y, ds2Y);
        assert.ok(rows2Y.length <= 420);
        for (const ser of ds2Y.series) {
            const firstRow = rows2Y.find(r => r.slot === ser.firstSlot);
            const finalRow = rows2Y.find(r => r.slot === ser.finalSlot);
            assert.ok(firstRow && typeof firstRow[ser.key] === 'number');
            assert.ok(finalRow && typeof finalRow[ser.key] === 'number');
        }
    });

    await t.test('computes average over completed periods only when >= 2 completed exist and avoids Feb 29 spike', () => {
        const history = buildDailySeries('2023-12-31', '2026-03-10', (iso) => {
            const parts = parseIsoDateParts(iso)!;
            // 2023-12-31: 100 -> 2024: +10% (110) -> 2025: +20% (132) -> 2026: -30% (92.4)
            let nav = 100;
            if (parts.year === 2024) nav = 110;
            if (parts.year === 2025) nav = 132;
            if (parts.year === 2026) nav = 92.4;
            return { date: iso, value: nav * 100, invested: 10000, nav };
        });

        const ds = buildSeasonalDataset(history, '1Y', 'twr');
        // Exclude 2023 single-day seed (2023-12-31) to mirror 2024, 2025, 2026
        const activeYears = ds.series.slice(1);
        assert.strictEqual(computeAverageSeries([activeYears[0]]), null);

        const avg = computeAverageSeries(activeYears);
        assert.ok(avg);
        // Should average only 2024 (+10%) and 2025 (+20%) => 15%, excluding 2026 live (-30%)
        assert.strictEqual(avg.poolSize, 2);
        assert.strictEqual(avg.label, 'Avg (2)');
        assert.ok(Math.abs(avg.finalVal - 15) < 1e-6);

        // Feb 29 (slot 59) should remain smooth (~15%) rather than spiking to 2024's +10%
        const feb29Val = avg.pointMap.get(59);
        assert.ok(feb29Val !== undefined && Math.abs(feb29Val - 15) < 1e-6);

        // When only 1 completed + 1 current exist, average includes both and stops at current.finalSlot
        const avgTwo = computeAverageSeries([activeYears[1], activeYears[2]]);
        assert.ok(avgTwo);
        assert.strictEqual(avgTwo.poolSize, 2);
        assert.strictEqual(avgTwo.label, 'Avg');
        assert.strictEqual(avgTwo.finalSlot, activeYears[2].finalSlot);
        assert.ok(Math.abs(avgTwo.finalVal - (-5)) < 1e-6);
    });

    await t.test('computes standalone monthly returns and accurate Average / Win Rate table summaries', () => {
        const history: EvolutionInputPoint[] = [
            { date: '2024-12-31', value: 10000, invested: 10000, nav: 100 },
            { date: '2025-01-31', value: 10200, invested: 10000, nav: 102 }, // Jan: +2%
            { date: '2025-02-28', value: 10506, invested: 10000, nav: 105.06 }, // Feb: +3%
            { date: '2025-03-31', value: 9980.7, invested: 10000, nav: 99.807 }, // Mar: -5%
        ];
        const ds = buildSeasonalDataset(history, '1Y', 'twr');
        const s2025 = ds.series[1];
        assert.ok(Math.abs((s2025.subReturns[0] ?? 0) - 2) < 1e-6);
        assert.ok(Math.abs((s2025.subReturns[1] ?? 0) - 3) < 1e-6);
        assert.ok(Math.abs((s2025.subReturns[2] ?? 0) - (-5)) < 1e-6);
        assert.strictEqual(s2025.subReturns[3], null);

        const summaries = computeTableSummaries(ds.series, ds.tableCols);
        assert.ok(Math.abs((summaries.byColumn[0].average ?? 0) - 2) < 1e-6);
        assert.strictEqual(summaries.byColumn[0].winRate, 100);
        assert.strictEqual(summaries.byColumn[2].winRate, 0);
    });

    await t.test('resolves right-axis badge collisions cleanly and keeps Y-axis zero-anchored', () => {
        const resolved = resolveBadgeCollisions(
            [
                { key: 'a', label: '2021', valText: '+30%', color: '#facc15', rawY: 100, isCurrent: false },
                { key: 'b', label: '2023', valText: '+29%', color: '#22d3ee', rawY: 102, isCurrent: false },
                { key: 'c', label: '2024', valText: '+28%', color: '#fb923c', rawY: 104, isCurrent: false },
                { key: 'd', label: '2022', valText: '-20%', color: '#f43f5e', rawY: 295, isCurrent: false },
            ],
            20,
            300,
            22
        );
        assert.strictEqual(resolved.length, 4);
        for (let i = 1; i < resolved.length; i++) {
            assert.ok(resolved[i].y - resolved[i - 1].y >= 21.999);
        }
        assert.ok(resolved[0].y >= 20 && resolved[resolved.length - 1].y <= 300);

        // Empty input returns []
        assert.deepStrictEqual(resolveBadgeCollisions([], 20, 300, 22), []);

        // Y-axis domain always contains 0 even for strictly negative or strictly positive series
        const negHistory: EvolutionInputPoint[] = [
            { date: '2025-01-01', value: 10000, invested: 10000, nav: 100 },
            { date: '2025-06-01', value: 8000, invested: 10000, nav: 80 },
        ];
        const negDs = buildSeasonalDataset(negHistory, '1Y', 'twr');
        const domain = computeNiceYAxisDomain(negDs.series, null, 'twr');
        assert.ok(domain.yMin < -20);
        assert.ok(domain.yMax >= 0);
        assert.ok(domain.ticks.includes(0));
    });

    await t.test('provides clean default slider ranges and theme-polarity colors', () => {
        assert.deepStrictEqual(getDefaultSliderRange(10, '1Y'), [4, 9]);
        assert.deepStrictEqual(getDefaultSliderRange(10, 'ALL'), [0, 9]);
        assert.deepStrictEqual(getDefaultSliderRange(3, '2Y'), [0, 2]);
        assert.deepStrictEqual(getDefaultSliderRange(0, '1Y'), [0, 0]);

        assert.strictEqual(getSeriesColor({ isCurrent: true }, 0, 'dark', '#3b82f6'), '#3b82f6');
        assert.notStrictEqual(getSeriesColor({ isCurrent: false }, 0, 'dark', '#3b82f6'), '#3b82f6');
        assert.notStrictEqual(
            getSeriesColor({ isCurrent: false }, 0, 'dark', '#3b82f6'),
            getSeriesColor({ isCurrent: false }, 0, 'light', '#2563eb')
        );
        assert.strictEqual(AVERAGE_SERIES_KEY, '__SEASONAL_AVG__');
    });

    await t.test('fills interior Feb 29 and downsampled boundary gaps without extending outside active windows', () => {
        const history: EvolutionInputPoint[] = [
            // 2024 leap year with Feb 29
            { date: '2024-02-28', value: 10500, invested: 10000, nav: 105 },
            { date: '2024-02-29', value: 10600, invested: 10000, nav: 106 },
            { date: '2024-03-01', value: 10700, invested: 10000, nav: 107 },
            // 2025 non-leap year starting mid-year (Jul 1) after prior-year Dec 31
            { date: '2024-12-31', value: 11000, invested: 10000, nav: 110 },
            { date: '2025-02-28', value: 12100, invested: 10000, nav: 121 }, // +10%
            { date: '2025-03-01', value: 12320, invested: 10000, nav: 123.2 }, // +12%
            // 2026 live year ending Jan 15
            { date: '2025-12-31', value: 13000, invested: 10000, nav: 130 },
            { date: '2026-01-15', value: 13650, invested: 10000, nav: 136.5 }, // +5%
        ];

        const ds = buildSeasonalDataset(history, '1Y', 'twr');
        const rows = buildChartRows(ds.series, null, ds);

        // Slot 59 = Feb 29: 2024 has exact Feb 29, 2025 carries forward Feb 28 (+10%), 2026 is past finalSlot so null
        const feb29Row = rows.find(r => r.slot === 59);
        assert.ok(feb29Row);
        assert.strictEqual(typeof feb29Row['2024'], 'number');
        assert.ok(Math.abs((feb29Row['2025'] as number) - 10) < 1e-6);
        assert.strictEqual(feb29Row['2026'], null);

        // Slot 0 = Jan 1: 2024 started Feb 28 (slot 58), so slot 0 must stay null for 2024
        const jan1Row = rows.find(r => r.slot === 0);
        if (jan1Row) {
            assert.strictEqual(jan1Row['2024'], null);
        }

        // In 2Y mode (downsampled stride > 1), every active series retains finite values at shared boundary slots
        const daily2Y = buildDailySeries('2023-01-01', '2026-04-10', (iso, idx) => ({
            date: iso,
            value: 10000 + idx * 10,
            invested: 10000,
            nav: 100 + idx * 0.1,
        }));
        const ds2Y = buildSeasonalDataset(daily2Y, '2Y', 'twr');
        const rows2Y = buildChartRows(ds2Y.series, null, ds2Y);
        const curFinalRow = rows2Y.find(r => r.slot === ds2Y.series[1].finalSlot);
        assert.ok(curFinalRow);
        assert.strictEqual(typeof curFinalRow[ds2Y.series[0].key], 'number');
        assert.strictEqual(typeof curFinalRow[ds2Y.series[1].key], 'number');
    });

    await t.test('holds completed shorter-month closes across Days 29-31 and caps crowded badge lists cleanly', async () => {
        // Jan (+10%), Feb (+20%), Mar (live, ending Mar 10)
        const history = buildDailySeries('2024-12-31', '2025-03-10', (iso) => {
            const p = parseIsoDateParts(iso)!;
            let nav = 100;
            if (p.year === 2025 && p.monthIndex === 0) nav = 110; // Jan +10%
            if (p.year === 2025 && p.monthIndex === 1) nav = 132; // Feb +20% over Jan
            if (p.year === 2025 && p.monthIndex === 2) nav = 132; // Mar 0%
            return { date: iso, value: nav * 100, invested: 10000, nav };
        });

        const ds1M = buildSeasonalDataset(history, '1M', 'twr');
        const activeMonths = ds1M.series.slice(1); // Jan '25, Feb '25, Mar '25
        const avg1M = computeAverageSeries(activeMonths);
        assert.ok(avg1M);
        // Jan (+10%) and Feb (+20%) are completed; on Day 31 (slot 30), Feb holds +20% so Avg stays +15% without jumping to +10%
        assert.strictEqual(avg1M.finalSlot, 30);
        assert.ok(Math.abs(avg1M.finalVal - 15) < 1e-6);

        // Badge budget prioritizes current, AVG, hovered, extremes, and prevents overlap
        const { selectBadgesWithinBudget } = await import('./seasonals.ts');
        const manyBadges = Array.from({ length: 24 }, (_, i) => ({
            key: `m-${i}`,
            label: `M${i}`,
            valText: `${i}%`,
            color: '#22c55e',
            rawY: 24 + i * 10,
            isCurrent: i === 23,
        }));
        manyBadges.push({
            key: AVERAGE_SERIES_KEY,
            label: 'AVG',
            valText: '12%',
            color: '#ffffff',
            rawY: 140,
            isCurrent: false,
        });
        const budgeted = selectBadgesWithinBudget(manyBadges, 14, 'm-2');
        assert.strictEqual(budgeted.items.length, 14);
        assert.strictEqual(budgeted.hiddenCount, 11);
        const keys = new Set(budgeted.items.map(b => b.key));
        assert.ok(keys.has('m-23'));
        assert.ok(keys.has(AVERAGE_SERIES_KEY));
        assert.ok(keys.has('m-2'));
        assert.ok(keys.has('m-0'));
    });
});


