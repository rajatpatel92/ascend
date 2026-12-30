import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildBrinsonBucketsFromHoldingsAndCache,
    computeBrinsonFachlerAttribution,
    resolveBenchmarkProxySpecs,
} from './brinson-attribution.ts';

test('computeBrinsonFachlerAttribution reconciles Allocation + Selection + FX to active return', () => {
    const res = computeBrinsonFachlerAttribution({
        portfolioTotalReturnPct: 16.4,
        benchmarkTotalReturnPct: 13.2,
        buckets: [
            {
                bucket: 'Technology',
                portfolioWeight: 0.4,
                benchmarkWeight: 0.25,
                portfolioReturnPct: 24.0,
                benchmarkReturnPct: 20.0,
                fxReturnPct: 1.5,
            },
            {
                bucket: 'Financial Services',
                portfolioWeight: 0.3,
                benchmarkWeight: 0.35,
                portfolioReturnPct: 12.0,
                benchmarkReturnPct: 11.0,
                fxReturnPct: 0,
            },
            {
                bucket: 'Healthcare',
                portfolioWeight: 0.3,
                benchmarkWeight: 0.4,
                portfolioReturnPct: 10.67,
                benchmarkReturnPct: 10.88,
                fxReturnPct: 0.4,
            },
        ],
    });

    const active = res.portfolioReturnPct - res.benchmarkReturnPct;
    const sumEffects =
        res.totals.allocationPct + res.totals.selectionPct + res.totals.fxEffectPct;
    assert.ok(Math.abs(sumEffects - active) < 0.05, `Expected ${sumEffects} ≈ ${active}`);

    const tech = res.rows.find((r) => r.bucket === 'Technology');
    assert.ok(tech);
    // Overweight (+15%) in outperforming benchmark sector (20% > 13.2%) => positive allocation effect
    assert.ok(tech.allocationPct > 0);
    // Positive FX effect on Tech
    assert.ok(Math.abs(tech.fxEffectPct - 0.6) < 0.02);
});

test('resolveBenchmarkProxySpecs maps single indices and blended benchmarks transparently', () => {
    const single = resolveBenchmarkProxySpecs('^GSPC', null);
    assert.equal(single.isBlended, false);
    assert.equal(single.proxies[0].proxySymbol, 'SPY');
    assert.ok(single.label.includes('SPY'));

    const blend = resolveBenchmarkProxySpecs('BLEND:CCP', [
        { symbol: '^GSPTSE', weight: 30 },
        { symbol: '^GSPC', weight: 50 },
        { symbol: 'XBB.TO', weight: 20 },
    ]);
    assert.equal(blend.isBlended, true);
    assert.equal(blend.label, '30% XIC.TO + 50% SPY + 20% XBB.TO');
});

test('buildBrinsonBucketsFromHoldingsAndCache handles fallback profiles and empty holdings gracefully', () => {
    const empty = buildBrinsonBucketsFromHoldingsAndCache({
        holdings: [],
        benchmarkSymbol: '^GSPC',
        cacheBySymbol: new Map(),
        portfolioTotalReturnPct: 0,
        benchmarkTotalReturnPct: 10,
    });
    assert.equal(empty.sector.rows.length, 0);
    assert.equal(empty.geography.rows.length, 0);

    const populated = buildBrinsonBucketsFromHoldingsAndCache({
        holdings: [
            {
                symbol: 'MSFT',
                name: 'Microsoft Corp.',
                investmentType: 'EQUITY',
                marketValueTarget: 60000,
                currency: 'USD',
                periodReturnPct: 20,
                fxReturnPct: 2,
                sector: 'Technology',
                country: 'United States',
            },
            {
                symbol: 'RY.TO',
                name: 'Royal Bank of Canada',
                investmentType: 'EQUITY',
                marketValueTarget: 40000,
                currency: 'CAD',
                periodReturnPct: 10,
                fxReturnPct: 0,
                sector: 'Financial Services',
                country: 'Canada',
            },
        ],
        benchmarkSymbol: 'BLEND:NA',
        benchmarkComponents: [
            { symbol: '^GSPC', weight: 50 },
            { symbol: '^GSPTSE', weight: 50 },
        ],
        benchmarkComponentReturnsPct: {
            '^GSPC': 16,
            '^GSPTSE': 8,
        },
        cacheBySymbol: new Map(),
        portfolioTotalReturnPct: 16,
        benchmarkTotalReturnPct: 12,
    });

    assert.equal(populated.isBlended, true);
    assert.equal(populated.benchmarkProxyLabel, '50% SPY + 50% XIC.TO');
    assert.ok(populated.sector.rows.some((r) => r.bucket === 'Technology'));
    assert.ok(populated.geography.rows.some((r) => r.bucket === 'Canada'));
    assert.ok(Math.abs(populated.sector.totals.allocationPct) > 0.01, 'Allocation effect should be non-zero');
    const sumSec =
        populated.sector.totals.allocationPct +
        populated.sector.totals.selectionPct +
        populated.sector.totals.fxEffectPct;
    assert.ok(Math.abs(sumSec - 4) < 0.05);
});
