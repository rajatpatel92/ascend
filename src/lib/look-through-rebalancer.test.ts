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

test('extractTickerExposureVector and solveLookThroughRebalance parse canonical Ascend AllocationWeightEntry[] payloads', () => {
    const holdings = [
        {
            symbol: 'XEQT.TO',
            name: 'iShares Core Equity ETF Portfolio',
            investmentType: 'ETF',
            currentValue: 69964.49,
            priceInTargetCurrency: 44.79,
            countryAllocations: [
                { 'United States': 0.4584 },
                { Canada: 0.2512 },
                { Japan: 0.056 },
                { 'United Kingdom': 0.034 },
                { 'United Arab Emirates': 0.01 },
                { 'Czech Republic': 0.005 },
                { Luxembourg: 0.005 },
                { India: 0.02 },
                { Germany: 0.1604 },
            ],
            sectorAllocations: [
                { Technology: 0.22 },
                { 'Financial Services': 0.2 },
                { Industrials: 0.14 },
                { 'Consumer Cyclical': 0.1 },
                { Healthcare: 0.09 },
                { Energy: 0.07 },
                { 'Basic Materials': 0.06 },
                { 'Communication Services': 0.05 },
                { 'Consumer Defensive': 0.04 },
                { Utilities: 0.02 },
                { 'Real Estate': 0.01 },
            ],
        },
        {
            symbol: 'TEC.TO',
            name: 'TD Global Technology Leaders Index ETF',
            investmentType: 'ETF',
            currentValue: 9793.48,
            priceInTargetCurrency: 59.05,
            countryAllocations: [
                { 'United States': 0.8946 },
                { Japan: 0.04 },
                { Netherlands: 0.0354 },
                { 'United Kingdom': 0.03 },
            ],
            sectorAllocations: [{ Technology: 0.993 }],
        },
        {
            symbol: 'ZEA.TO',
            name: 'BMO MSCI EAFE Index ETF',
            investmentType: 'ETF',
            currentValue: 8855.9,
            priceInTargetCurrency: 30.81,
            countryAllocations: [
                { Japan: 0.22 },
                { 'United Kingdom': 0.14 },
                { France: 0.11 },
                { Switzerland: 0.09 },
                { Germany: 0.44 },
            ],
            sectorAllocations: [
                { 'Financial Services': 0.22 },
                { Industrials: 0.18 },
                { Healthcare: 0.13 },
                { Technology: 0.1 },
                { 'Consumer Cyclical': 0.1 },
                { 'Consumer Defensive': 0.08 },
                { 'Basic Materials': 0.06 },
                { Energy: 0.05 },
                { 'Communication Services': 0.04 },
                { Utilities: 0.03 },
                { 'Real Estate': 0.01 },
            ],
        },
        {
            symbol: 'ZEM.TO',
            name: 'BMO MSCI Emerging Markets Index ETF',
            investmentType: 'ETF',
            currentValue: 2718.57,
            priceInTargetCurrency: 29.74,
            countryAllocations: [
                { China: 0.27 },
                { Taiwan: 0.2 },
                { India: 0.19 },
                { 'South Korea': 0.12 },
                { Brazil: 0.05 },
                { 'United States': 0.0088 },
                { 'South Africa': 0.1612 },
            ],
            sectorAllocations: [
                { Technology: 0.25 },
                { 'Financial Services': 0.22 },
                { 'Consumer Cyclical': 0.13 },
                { 'Communication Services': 0.09 },
                { Industrials: 0.07 },
                { 'Basic Materials': 0.06 },
                { Energy: 0.05 },
                { 'Consumer Defensive': 0.05 },
                { Healthcare: 0.04 },
                { Utilities: 0.03 },
                { 'Real Estate': 0.01 },
            ],
        },
    ];

    const geoRes = solveLookThroughRebalance({
        holdings,
        dimension: 'LOOKTHROUGH_GEO',
        targetBuckets: [],
        cashToInvest: 5000,
        mode: 'BUY_ONLY',
        wholeShares: false,
    });

    assert.ok(geoRes.totalUnattributedPct < 0.1, `Expected ~0% unattributed geo, got ${geoRes.totalUnattributedPct}`);
    assert.equal(geoRes.cashDeployed, 0, 'Empty targetBuckets must propose 0 trades');
    assert.ok(geoRes.tradeRows.every((t) => t.action === 'HOLD'));
    assert.ok(geoRes.bucketRows.every((b) => b.driftPct === 0), 'Empty targetBuckets must show 0 drift');

    const usRow = geoRes.bucketRows.find((b) => b.bucket === 'United States');
    const caRow = geoRes.bucketRows.find((b) => b.bucket === 'Canada');
    const intlRow = geoRes.bucketRows.find((b) => b.bucket === 'International Developed');
    const emRow = geoRes.bucketRows.find((b) => b.bucket === 'India & Emerging');
    assert.ok(usRow && usRow.currentPct > 44 && usRow.currentPct < 46, `Unexpected US pct: ${usRow?.currentPct}`);
    assert.ok(caRow && caRow.currentPct > 18 && caRow.currentPct < 21, `Unexpected CA pct: ${caRow?.currentPct}`);
    assert.ok(intlRow && intlRow.currentPct > 28 && intlRow.currentPct < 32, `Unexpected Intl pct: ${intlRow?.currentPct}`);
    assert.ok(emRow && emRow.currentPct > 5 && emRow.currentPct < 7, `Unexpected EM pct: ${emRow?.currentPct}`);

    const sectorRes = solveLookThroughRebalance({
        holdings,
        dimension: 'LOOKTHROUGH_SECTOR',
        targetBuckets: [],
        cashToInvest: 0,
        mode: 'BUY_ONLY',
        wholeShares: false,
    });
    assert.ok(sectorRes.totalUnattributedPct < 0.1, `Expected ~0% unattributed sector, got ${sectorRes.totalUnattributedPct}`);
    const techRow = sectorRes.bucketRows.find((b) => b.bucket === 'Technology');
    assert.ok(techRow && techRow.currentPct > 28 && techRow.currentPct < 32, `Unexpected Tech pct: ${techRow?.currentPct}`);

    // Verify safe fallbacks: single-country ETF name & direct equity currency (not ETF currency)
    assert.deepEqual(
        extractTickerExposureVector(
            {
                symbol: 'VFV.TO',
                name: 'Vanguard S&P 500 Index ETF',
                investmentType: 'ETF',
                currentValue: 1000,
                priceInTargetCurrency: 100,
                assetCurrency: 'CAD',
            },
            'LOOKTHROUGH_GEO'
        ),
        { 'United States': 1 }
    );
    assert.deepEqual(
        extractTickerExposureVector(
            {
                symbol: 'AAPL',
                investmentType: 'EQUITY',
                currentValue: 1000,
                priceInTargetCurrency: 200,
                assetCurrency: 'USD',
            },
            'LOOKTHROUGH_GEO'
        ),
        { 'United States': 1 }
    );
    assert.deepEqual(
        extractTickerExposureVector(
            {
                symbol: 'MYSTERY.TO',
                name: 'Global Multi-Strategy Fund',
                investmentType: 'ETF',
                currentValue: 1000,
                priceInTargetCurrency: 50,
                assetCurrency: 'CAD',
            },
            'LOOKTHROUGH_GEO'
        ),
        { [UNATTRIBUTED_BUCKET]: 1 }
    );
});

test('evaluateSingleStockConcentration folds unvested employer equity without double-counting direct shares', () => {
    const constituents = [
        { symbol: 'MSFT', name: 'Microsoft Corporation', type: 'EQUITY', value: 4200 },
        {
            symbol: 'QQQ',
            name: 'Invesco QQQ',
            type: 'ETF',
            value: 95800,
            topHoldings: [{ name: 'Microsoft Corp', ticker: 'MSFT', weight: 0.03, assetClass: 'EQUITY' as const }],
        },
    ];
    // Without unvested: MSFT = 4200 + 2874 = 7074 / 100000 = 7.074% (below 7.5%)
    const baseReport = evaluateSingleStockConcentration(constituents, 7.5);
    assert.equal(baseReport.breaches.length, 0);

    // With unvested MSFT RSUs of $8,000: total portfolio = 108,000, MSFT = 15,074 (13.96% > 7.5%)
    const withUnvested = evaluateSingleStockConcentration(constituents, 7.5, {
        includeUnvestedEquity: true,
        unvestedConstituents: [{ symbol: 'MSFT', name: 'MSFT (Unvested Equity)', type: 'EQUITY', value: 8000 }],
    });
    assert.equal(withUnvested.includeUnvestedEquity, true);
    assert.equal(withUnvested.totalUnvestedValue, 8000);
    assert.equal(withUnvested.breaches.length, 1);
    assert.equal(withUnvested.breaches[0].directValue, 4200);
    assert.ok(Math.abs(withUnvested.breaches[0].lookThroughValue - 2874) < 1e-4);
    assert.equal(withUnvested.breaches[0].unvestedValue, 8000);
    assert.ok(withUnvested.breaches[0].totalPct > 13.9 && withUnvested.breaches[0].totalPct < 14.0);
});


