import test from 'node:test';
import assert from 'node:assert/strict';
import {
    solveLookThroughRebalance,
    evaluateSingleStockConcentration,
    applyConcentrationGuard,
    extractTickerExposureVector,
    UNATTRIBUTED_BUCKET,
} from './look-through-rebalancer.ts';

test('solveLookThroughRebalance converges in BUY_ONLY mode and preserves cash sum', () => {
    const res = solveLookThroughRebalance({
        holdings: [
            {
                symbol: 'VOO',
                investmentType: 'ETF',
                currentValue: 8000,
                priceInTargetCurrency: 500,
                countryAllocations: [{ name: 'United States', weight: 100 }],
            },
            {
                symbol: 'XIC.TO',
                investmentType: 'ETF',
                currentValue: 1000,
                priceInTargetCurrency: 40,
                countryAllocations: [{ name: 'Canada', weight: 100 }],
            },
            {
                symbol: 'XEF.TO',
                investmentType: 'ETF',
                currentValue: 1000,
                priceInTargetCurrency: 35,
                countryAllocations: [{ name: 'Japan', weight: 40 }, { name: 'United Kingdom', weight: 60 }],
            },
        ],
        dimension: 'LOOKTHROUGH_GEO',
        targetBuckets: [
            { bucket: 'United States', targetPercentage: 50 },
            { bucket: 'Canada', targetPercentage: 25 },
            { bucket: 'International Developed', targetPercentage: 25 },
            { bucket: 'India & Emerging', targetPercentage: 0 },
        ],
        cashToInvest: 6000,
        mode: 'BUY_ONLY',
        wholeShares: false,
    });

    const totalBuy = res.tradeRows.filter((r) => r.action === 'BUY').reduce((s, r) => s + r.tradeValue, 0);
    const totalSell = res.tradeRows.filter((r) => r.action === 'SELL').reduce((s, r) => s + r.tradeValue, 0);
    assert.equal(totalSell, 0, 'BUY_ONLY must never propose sells');
    assert.ok(Math.abs(totalBuy - 6000) < 1, `Expected ~$6000 bought, got ${totalBuy}`);

    const usRow = res.bucketRows.find((b) => b.bucket === 'United States');
    const caRow = res.bucketRows.find((b) => b.bucket === 'Canada');
    const intlRow = res.bucketRows.find((b) => b.bucket === 'International Developed');
    assert.ok(usRow && Math.abs(usRow.projectedPct - 50) < 0.2, `US projected ${usRow?.projectedPct}`);
    assert.ok(caRow && Math.abs(caRow.projectedPct - 25) < 0.2, `CA projected ${caRow?.projectedPct}`);
    assert.ok(intlRow && Math.abs(intlRow.projectedPct - 25) < 0.2, `Intl projected ${intlRow?.projectedPct}`);
});

test('solveLookThroughRebalance converges in FULL mode without violating non-negativity', () => {
    const res = solveLookThroughRebalance({
        holdings: [
            {
                symbol: 'US_EQ',
                investmentType: 'ETF',
                currentValue: 9000,
                priceInTargetCurrency: 100,
                sectorAllocations: [{ name: 'Technology', weight: 1 }],
            },
            {
                symbol: 'FIN_EQ',
                investmentType: 'ETF',
                currentValue: 1000,
                priceInTargetCurrency: 100,
                sectorAllocations: [{ name: 'Financial Services', weight: 1 }],
            },
        ],
        dimension: 'LOOKTHROUGH_SECTOR',
        targetBuckets: [
            { bucket: 'Technology', targetPercentage: 60 },
            { bucket: 'Financial Services', targetPercentage: 40 },
        ],
        cashToInvest: 0,
        mode: 'FULL',
        wholeShares: false,
    });

    const us = res.tradeRows.find((r) => r.symbol === 'US_EQ');
    const fin = res.tradeRows.find((r) => r.symbol === 'FIN_EQ');
    assert.equal(us?.action, 'SELL');
    assert.equal(fin?.action, 'BUY');
    assert.ok(Math.abs((us?.tradeValue ?? 0) - 3000) < 2);
    assert.ok(Math.abs((fin?.tradeValue ?? 0) - 3000) < 2);
});

test('extractTickerExposureVector isolates missing metadata into Unattributed', () => {
    const vec = extractTickerExposureVector(
        {
            symbol: 'MYSTERY.TO',
            investmentType: 'ETF',
            currentValue: 5000,
            priceInTargetCurrency: 50,
        },
        'LOOKTHROUGH_GEO'
    );
    assert.deepEqual(vec, { [UNATTRIBUTED_BUCKET]: 1 });
});

test('concentration guard preserves dual-class shares and blocks breaching buys until overridden', () => {
    const constituents = [
        { symbol: 'NVDA', name: 'NVIDIA Corp', type: 'EQUITY', value: 6000 },
        { symbol: 'GOOG', name: 'Alphabet Inc Class C', type: 'EQUITY', value: 4000 },
        { symbol: 'GOOGL', name: 'Alphabet Inc Class A', type: 'EQUITY', value: 4000 },
        {
            symbol: 'QQQ',
            name: 'Invesco QQQ',
            type: 'ETF',
            value: 36000,
            topHoldings: [
                { name: 'NVIDIA Corp', ticker: 'NVDA', weight: 0.08, assetClass: 'EQUITY' as const },
            ],
        },
    ];
    // Total portfolio = 50,000. NVDA = 6000 + 2880 = 8880 (17.76%). GOOG = 8%, GOOGL = 8% (kept separate!).
    const report = evaluateSingleStockConcentration(constituents, 10);
    assert.equal(report.breaches.length, 1);
    assert.equal(report.breaches[0].ticker, 'NVDA');
    assert.ok(report.breaches[0].totalPct > 17);

    const holdingsBySymbol = {
        QQQ: constituents[3].topHoldings,
    };

    const guarded = applyConcentrationGuard(
        [
            { symbol: 'NVDA', effectiveAction: 'BUY' as const, tradeValue: 1000, tradeShares: 10 },
            { symbol: 'QQQ', effectiveAction: 'BUY' as const, tradeValue: 2000, tradeShares: 4 },
            { symbol: 'MSFT', effectiveAction: 'BUY' as const, tradeValue: 1000, tradeShares: 2 },
        ],
        report,
        holdingsBySymbol,
        new Set(['NVDA']) // Override NVDA only
    );

    assert.equal(guarded[0].concentrationCapped, false);
    assert.equal(guarded[0].effectiveAction, 'BUY');
    assert.equal(guarded[1].concentrationCapped, true);
    assert.equal(guarded[1].effectiveAction, 'HOLD');
    assert.equal(guarded[2].concentrationCapped, false);
    assert.equal(guarded[2].effectiveAction, 'BUY');
});
