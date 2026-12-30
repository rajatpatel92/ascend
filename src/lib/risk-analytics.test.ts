import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateRiskAnalytics } from './risk-analytics.ts';

function generateWeekdays(startIso: string, count: number): string[] {
    const out: string[] = [];
    const cur = new Date(`${startIso}T00:00:00.000Z`);
    while (out.length < count) {
        const day = cur.getUTCDay();
        if (day !== 0 && day !== 6) {
            out.push(cur.toISOString().slice(0, 10));
        }
        cur.setUTCDate(cur.getUTCDate() + 1);
    }
    return out;
}

function seriesFromReturns(dates: string[], returns: number[], startVal = 100): Array<{ date: string; val: number }> {
    const out = [{ date: dates[0], val: startVal }];
    let v = startVal;
    for (let i = 0; i < returns.length; i += 1) {
        v *= 1 + returns[i];
        out.push({ date: dates[i + 1], val: v });
    }
    return out;
}

test('calculateRiskAnalytics computes exact beta = 1.0 and alpha = 0 when portfolio equals benchmark', () => {
    const dates = generateWeekdays('2026-01-05', 30);
    const rb = dates.slice(1).map((_, i) => (i % 2 === 0 ? 0.012 : -0.007));
    const port = seriesFromReturns(dates, rb, 100).map((p) => ({ date: p.date, nav: p.val }));
    const bench = seriesFromReturns(dates, rb, 100).map((b) => ({ date: b.date, normalized: b.val }));

    const res = calculateRiskAnalytics(port, bench, 4.0);
    assert.equal(res.metrics.observations, rb.length);
    assert.equal(res.metrics.beta, 1);
    assert.equal(res.metrics.jensensAlphaPct, 0);
    assert.equal(res.metrics.sharpeRatio, res.metrics.benchmarkSharpeRatio);
    assert.equal(res.metrics.sortinoRatio, res.metrics.benchmarkSortinoRatio);
    assert.equal(res.metrics.volatilityPct, res.metrics.benchmarkVolatilityPct);
    assert.equal(res.metrics.upCapturePct, 100);
    assert.equal(res.metrics.downCapturePct, 100);
});

test('calculateRiskAnalytics computes leveraged beta = 1.5 and positive alpha cleanly', () => {
    const dates = generateWeekdays('2026-01-05', 25);
    const rb = dates.slice(1).map((_, i) => (i % 3 === 0 ? -0.01 : 0.015));
    const dailyAlpha = 0.0005;
    const rp = rb.map((r) => 1.5 * r + dailyAlpha);
    const port = seriesFromReturns(dates, rp, 100).map((p) => ({ date: p.date, nav: p.val }));
    const bench = seriesFromReturns(dates, rb, 100).map((b) => ({ date: b.date, normalized: b.val }));

    const res = calculateRiskAnalytics(port, bench, 0);
    assert.equal(res.metrics.beta, 1.5);
    // alpha = dailyAlpha * 252 * 100 = 12.6%
    assert.ok(res.metrics.jensensAlphaPct !== null);
    assert.ok(Math.abs(res.metrics.jensensAlphaPct - 12.6) < 0.05);
    assert.ok((res.metrics.upCapturePct ?? 0) > 140);
});

test('calculateRiskAnalytics ignores flat weekend padding when computing volatility', () => {
    const weekdays = generateWeekdays('2026-01-05', 20);
    const rb = weekdays.slice(1).map((_, i) => (i % 2 === 0 ? 0.01 : -0.01));
    const basePort = seriesFromReturns(weekdays, rb, 100);

    // Build calendar-day series with flat Saturday/Sunday entries
    const calPort: Array<{ date: string; nav: number }> = [];
    const calBench: Array<{ date: string; normalized: number }> = [];
    const byDate = new Map(basePort.map((p) => [p.date, p.val]));
    const cur = new Date(`${weekdays[0]}T00:00:00.000Z`);
    const end = new Date(`${weekdays[weekdays.length - 1]}T00:00:00.000Z`);
    let lastVal = 100;
    while (cur <= end) {
        const iso = cur.toISOString().slice(0, 10);
        const match = byDate.get(iso);
        if (match !== undefined) lastVal = match;
        calPort.push({ date: iso, nav: lastVal });
        calBench.push({ date: iso, normalized: lastVal });
        cur.setUTCDate(cur.getUTCDate() + 1);
    }

    const weekdayOnly = calculateRiskAnalytics(
        basePort.map((p) => ({ date: p.date, nav: p.val })),
        basePort.map((p) => ({ date: p.date, normalized: p.val })),
        3.0
    );
    const calendarWithWeekends = calculateRiskAnalytics(calPort, calBench, 3.0);

    assert.equal(calendarWithWeekends.metrics.observations, weekdayOnly.metrics.observations);
    assert.equal(calendarWithWeekends.metrics.volatilityPct, weekdayOnly.metrics.volatilityPct);
    assert.equal(calendarWithWeekends.metrics.sharpeRatio, weekdayOnly.metrics.sharpeRatio);
    assert.equal(calendarWithWeekends.drawdownSeries.length, calPort.length);
});

test('calculateRiskAnalytics Sortino does not penalize upside spikes', () => {
    const dates = generateWeekdays('2026-01-05', 10);
    const steadyDown = [-0.002, 0.01, -0.002, 0.01, -0.002, 0.01, -0.002, 0.01, 0.01];
    const hugeUpsideSpike = [-0.002, 0.01, -0.002, 0.01, -0.002, 0.08, -0.002, 0.01, 0.01];
    const benchR = steadyDown;

    const r1 = calculateRiskAnalytics(
        seriesFromReturns(dates, steadyDown).map((p) => ({ date: p.date, nav: p.val })),
        seriesFromReturns(dates, benchR).map((b) => ({ date: b.date, normalized: b.val })),
        0
    );
    const r2 = calculateRiskAnalytics(
        seriesFromReturns(dates, hugeUpsideSpike).map((p) => ({ date: p.date, nav: p.val })),
        seriesFromReturns(dates, benchR).map((b) => ({ date: b.date, normalized: b.val })),
        0
    );

    assert.ok((r2.metrics.sortinoRatio ?? 0) > (r1.metrics.sortinoRatio ?? 0));
    assert.ok((r2.metrics.volatilityPct ?? 0) > (r1.metrics.volatilityPct ?? 0));
});

test('calculateRiskAnalytics tracks drawdown peak, trough, recoveryDays, and Calmar ratio', () => {
    const port = [
        { date: '2026-01-05', nav: 100 }, // Mon peak
        { date: '2026-01-09', nav: 90 },  // Fri (-10%)
        { date: '2026-01-12', nav: 80 },  // Mon trough (-20%)
        { date: '2026-01-14', nav: 92 },  // Wed
        { date: '2026-01-16', nav: 100 }, // Fri recovery (4 weekdays after Mon trough: Tue,Wed,Thu,Fri)
        { date: '2026-01-23', nav: 105 }, // Fri (+5% over 18 calendar days)
    ];
    const bench = port.map((p) => ({ date: p.date, normalized: 100 }));

    const res = calculateRiskAnalytics(port, bench, 2.0);
    assert.equal(res.metrics.portfolioDrawdown.maxDrawdownPct, -20);
    assert.equal(res.metrics.portfolioDrawdown.peakDate, '2026-01-05');
    assert.equal(res.metrics.portfolioDrawdown.troughDate, '2026-01-12');
    assert.equal(res.metrics.portfolioDrawdown.recoveryDate, '2026-01-16');
    assert.equal(res.metrics.portfolioDrawdown.recoveryDays, 4);
    assert.equal(res.metrics.portfolioDrawdown.currentDrawdownPct, 0);
    assert.ok(res.metrics.calmarRatio !== null && res.metrics.calmarRatio > 0);
});

test('calculateRiskAnalytics returns nulls safely on < 2 points, flat series, and unrecovered drawdowns', () => {
    const single = calculateRiskAnalytics(
        [{ date: '2026-01-05', nav: 100 }],
        [{ date: '2026-01-05', normalized: 100 }]
    );
    assert.equal(single.metrics.observations, 0);
    assert.equal(single.metrics.sharpeRatio, null);
    assert.equal(single.metrics.beta, null);
    assert.equal(single.metrics.calmarRatio, null);

    const flat = calculateRiskAnalytics(
        [
            { date: '2026-01-05', nav: 100 },
            { date: '2026-01-06', nav: 100 },
            { date: '2026-01-07', nav: 100 },
        ],
        [
            { date: '2026-01-05', normalized: 100 },
            { date: '2026-01-06', normalized: 100 },
            { date: '2026-01-07', normalized: 100 },
        ],
        0
    );
    assert.equal(flat.metrics.volatilityPct, 0);
    assert.equal(flat.metrics.sharpeRatio, null);
    assert.equal(flat.metrics.sortinoRatio, null);
    assert.equal(flat.metrics.beta, null);

    const flatWithRf = calculateRiskAnalytics(
        [
            { date: '2026-01-05', nav: 100 },
            { date: '2026-01-06', nav: 100 },
            { date: '2026-01-07', nav: 100 },
        ],
        [
            { date: '2026-01-05', normalized: 100 },
            { date: '2026-01-06', normalized: 100 },
            { date: '2026-01-07', normalized: 100 },
        ],
        4.25
    );
    assert.ok(flatWithRf.metrics.sortinoRatio !== null && flatWithRf.metrics.sortinoRatio < 0);

    const unrecovered = calculateRiskAnalytics(
        [
            { date: '2026-01-05', nav: 100 },
            { date: '2026-01-06', nav: 90 },
            { date: '2026-01-07', nav: 88 },
        ],
        [
            { date: '2026-01-05', normalized: 100 },
            { date: '2026-01-06', normalized: 95 },
            { date: '2026-01-07', normalized: 96 },
        ]
    );
    assert.equal(unrecovered.metrics.portfolioDrawdown.recoveryDate, null);
    assert.equal(unrecovered.metrics.portfolioDrawdown.recoveryDays, null);
    assert.equal(unrecovered.metrics.portfolioDrawdown.currentDrawdownPct, -12);
});
