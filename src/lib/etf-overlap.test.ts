import test from 'node:test';
import assert from 'node:assert/strict';
import {
    analyzeEtfOverlapAndFees,
    calculateCompoundedFeeDrag,
} from './etf-overlap.ts';

test('calculateCompoundedFeeDrag matches analytical 10-year formula', () => {
    const expected = 100_000 * (Math.pow(1.07, 10) - Math.pow(1.065, 10));
    const actual = calculateCompoundedFeeDrag(100_000, 0.005, 0.07, 10);
    assert.ok(Math.abs(actual - expected) < 0.01);
    assert.equal(calculateCompoundedFeeDrag(0, 0.005, 0.07, 10), 0);
});

test('analyzeEtfOverlapAndFees clusters by ISIN/ticker, preserves dual-class separation, and flags consolidation hints', () => {
    const res = analyzeEtfOverlapAndFees(
        [
            {
                symbol: 'SPY',
                name: 'SPDR S&P 500',
                type: 'ETF',
                value: 50_000,
                expenseRatio: 0.0009,
                topHoldings: [
                    { name: 'Apple Inc', ticker: 'AAPL', isin: 'US0378331005', weight: 0.30, assetClass: 'EQUITY' },
                    { name: 'Microsoft Corp', ticker: 'MSFT', isin: 'US5949181045', weight: 0.30, assetClass: 'EQUITY' },
                    { name: 'Alphabet Inc Class A', ticker: 'GOOGL', weight: 0.20, assetClass: 'EQUITY' },
                ],
            },
            {
                symbol: 'HIGHFEE',
                name: 'Expensive S&P Fund',
                type: 'MUTUALFUND',
                value: 50_000,
                expenseRatio: 0.0099, // 90 bps more expensive!
                topHoldings: [
                    { name: 'Apple Incorporated', isin: 'US0378331005', weight: 0.25, assetClass: 'EQUITY' },
                    { name: 'Microsoft Corporation', ticker: 'MSFT', weight: 0.25, assetClass: 'EQUITY' },
                    { name: 'Alphabet Inc Class C', ticker: 'GOOG', weight: 0.20, assetClass: 'EQUITY' },
                ],
            },
            {
                symbol: 'NVDA',
                name: 'NVIDIA',
                type: 'EQUITY',
                value: 100_000,
                expenseRatio: 0,
            },
        ],
        { expectedReturnPct: 7 }
    );

    assert.equal(res.matrixSymbols.length, 2);
    // Overlap = min(30,25) + min(30,25) = 50% (GOOGL and GOOG must NOT merge!)
    assert.ok(Math.abs(res.matrix[0][1] - 50) < 0.01, `Expected 50% overlap, got ${res.matrix[0][1]}`);
    assert.equal(res.pairs[0].sharedCount, 2);

    // Weighted Fund MER = (50k * 0.09% + 50k * 0.99%) / 100k = 0.54%
    assert.ok(Math.abs(res.summary.weightedFundMerPct - 0.54) < 0.001);
    // Blended Portfolio MER = 540 / 200k = 0.27%
    assert.ok(Math.abs(res.summary.blendedPortfolioMerPct - 0.27) < 0.001);
    assert.ok(Math.abs(res.summary.annualFeeDrag - 540) < 0.01);

    assert.equal(res.consolidationHints.length, 1);
    assert.equal(res.consolidationHints[0].keepSymbol, 'SPY');
    assert.equal(res.consolidationHints[0].reduceSymbol, 'HIGHFEE');
    assert.equal(res.consolidationHints[0].merDiffBps, 90);
    assert.ok(Math.abs(res.consolidationHints[0].estimatedAnnualSavings - 450) < 0.01);
});
