import test from 'node:test';
import assert from 'node:assert/strict';
import {
    backfillMissingActivityFxRates,
    buildHistoricalUsdFxLookupFromRows,
    resolveHistoricalFxRateFromSeries,
    resolveHistoricalPairRate,
} from './fx-historical.ts';

test('resolveHistoricalFxRateFromSeries binary-searches exact, prior, earliest, and fallback dates', () => {
    const series = {
        sortedDates: ['2024-01-02', '2024-01-05', '2024-06-15'],
        rates: {
            '2024-01-02': 1.32,
            '2024-01-05': 1.34,
            '2024-06-15': 1.37,
        },
        spotRate: 1.43,
    };

    assert.equal(resolveHistoricalFxRateFromSeries(series, '2024-01-05'), 1.34);
    assert.equal(resolveHistoricalFxRateFromSeries(series, '2024-01-07'), 1.34);
    assert.equal(resolveHistoricalFxRateFromSeries(series, '2024-01-04'), 1.32);
    assert.equal(resolveHistoricalFxRateFromSeries(series, '2023-05-01'), 1.32);
    assert.equal(resolveHistoricalFxRateFromSeries(series, '2025-01-01'), 1.37);
    assert.equal(resolveHistoricalFxRateFromSeries(undefined, '2024-01-05', 1.25), 1.25);
});

test('buildHistoricalUsdFxLookupFromRows prioritizes shorthand CUR=X over explicit and inverted pairs', () => {
    const lookup = buildHistoricalUsdFxLookupFromRows(
        ['CAD', 'INR', 'USD'],
        [
            { symbol: 'CADUSD=X', price: 0.70, history: { '2024-01-02': 0.75, '2024-01-03': 0.74 } },
            { symbol: 'USDCAD=X', price: 1.40, history: { '2024-01-03': 1.36 } },
            { symbol: 'CAD=X', price: 1.42, history: { '2024-01-03': 1.35 } },
            { symbol: 'INR=X', price: 84.5, history: { '2024-01-02': 83.2 } },
        ]
    );

    const cad = lookup.usdToCurrency.get('CAD');
    assert.ok(cad);
    assert.equal(cad.spotRate, 1.42);
    assert.equal(cad.rates['2024-01-03'], 1.35);
    assert.ok(Math.abs(cad.rates['2024-01-02'] - 1 / 0.75) < 1e-6);
    assert.equal(lookup.usdToCurrency.has('USD'), false);
});

test('resolveHistoricalPairRate returns exact 1.0 when currencies match and respects persisted rate', () => {
    const lookup = buildHistoricalUsdFxLookupFromRows(
        ['CAD', 'EUR'],
        [
            { symbol: 'CAD=X', price: 1.43, history: { '2024-01-10': 1.34 } },
            { symbol: 'EUR=X', price: 0.96, history: { '2024-01-10': 0.91 } },
        ]
    );

    // Same currency invariant: zero round-trip FX drift
    assert.equal(resolveHistoricalPairRate('CAD', 'CAD', '2024-01-10', lookup, { persistedFromToUsd: 0.77 }), 1.0);
    assert.equal(resolveHistoricalPairRate('USD', 'USD', '2024-01-10', lookup), 1.0);

    // Persisted rate overrides cache on EUR -> USD leg
    assert.equal(resolveHistoricalPairRate('EUR', 'USD', '2024-01-10', lookup, { persistedFromToUsd: 1.12 }), 1.12);

    // Triangulated EUR -> CAD using persisted EUR->USD (1.10) * historical USD->CAD (1.34)
    const eurToCad = resolveHistoricalPairRate('EUR', 'CAD', '2024-01-10', lookup, { persistedFromToUsd: 1.10 });
    assert.ok(Math.abs(eurToCad - 1.10 * 1.34) < 1e-9);
});

test('backfillMissingActivityFxRates is a strict no-op in DEMO_MODE and skips MANUAL/BROKER rows', async () => {
    const originalDemo = process.env.DEMO_MODE;
    const calls: unknown[] = [];
    const mockPrisma = {
        activity: {
            updateMany: async (args: unknown) => {
                calls.push(args);
                return { count: 1 };
            },
        },
    };
    const lookup = buildHistoricalUsdFxLookupFromRows(['CAD'], [
        { symbol: 'CAD=X', price: 1.40, history: { '2024-01-10': 1.34 } },
    ]);
    const rows = [
        { id: 'a1', currency: 'CAD', date: '2024-01-10', fxRateToUsd: null, fxRateSource: null },
        { id: 'a2', currency: 'CAD', date: '2024-01-10', fxRateToUsd: null, fxRateSource: 'MANUAL' },
        { id: 'a3', currency: 'CAD', date: '2024-01-10', fxRateToUsd: 0.75, fxRateSource: 'AUTO' },
    ];

    try {
        process.env.DEMO_MODE = 'true';
        const demoCount = await backfillMissingActivityFxRates(mockPrisma, rows, lookup);
        assert.equal(demoCount, 0);
        assert.equal(calls.length, 0);

        delete process.env.DEMO_MODE;
        const prodCount = await backfillMissingActivityFxRates(mockPrisma, rows, lookup, 50, { force: true });
        assert.equal(prodCount, 1);
        assert.equal(calls.length, 1);

        // Cooldown prevents repeated hot-path write storms
        const cooldownCount = await backfillMissingActivityFxRates(mockPrisma, rows, lookup, 50, { cooldownMs: 60_000 });
        assert.equal(cooldownCount, 0);

        // Skips AUTO with null rate, respects count: 0, and refuses ancient (>7d) fallbacks
        const edgeRows = [
            { id: 'auto-null', currency: 'CAD', date: '2024-01-10', fxRateToUsd: null, fxRateSource: 'AUTO' },
            { id: 'ancient', currency: 'CAD', date: '2024-06-01', fxRateToUsd: null, fxRateSource: null },
            { id: 'raced', currency: 'CAD', date: '2024-01-10', fxRateToUsd: null, fxRateSource: null },
        ];
        const edgeCalls: unknown[] = [];
        const edgePrisma = {
            activity: {
                updateMany: async (args: unknown) => {
                    edgeCalls.push(args);
                    return { count: 0 };
                },
            },
        };
        const edgeCount = await backfillMissingActivityFxRates(edgePrisma, edgeRows, lookup, 50, { force: true });
        assert.equal(edgeCount, 0, 'Should not increment updated when updateMany returns count: 0');
        assert.equal(edgeCalls.length, 1, 'Should skip AUTO and ancient (>7d) dates');
    } finally {
        if (originalDemo === undefined) delete process.env.DEMO_MODE;
        else process.env.DEMO_MODE = originalDemo;
    }
});
