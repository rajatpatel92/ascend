import test from 'node:test';
import assert from 'node:assert';
import { calculatePortfolioCAGR } from './cagr.ts';

test('calculatePortfolioCAGR - calculates positive and negative multi-year CAGR accurately', () => {
    const now = new Date('2026-12-03T12:00:00.000Z');
    const threeYearsAgo = new Date(now.getTime() - 3 * 365.25 * 24 * 60 * 60 * 1000);
    const twoYearsAgo = new Date(now.getTime() - 2 * 365.25 * 24 * 60 * 60 * 1000);

    // +50% over 3 years => (1.5)^(1/3) - 1 ≈ 0.144714
    const positive = calculatePortfolioCAGR({
        totalCostBasis: 100_000,
        totalGrowth: 50_000,
        firstBuyDate: threeYearsAgo,
        now,
    });
    assert.ok(positive !== null);
    assert.ok(Math.abs(positive - (Math.pow(1.5, 1 / 3) - 1)) < 1e-9);

    // -20% over 2 years => (0.8)^(1/2) - 1 ≈ -0.105573
    const negative = calculatePortfolioCAGR({
        totalCostBasis: 100_000,
        totalGrowth: -20_000,
        firstBuyDate: twoYearsAgo,
        now,
    });
    assert.ok(negative !== null);
    assert.ok(Math.abs(negative - (Math.pow(0.8, 1 / 2) - 1)) < 1e-9);

    // 0% growth => 0
    const flat = calculatePortfolioCAGR({
        totalCostBasis: 50_000,
        totalGrowth: 0,
        firstBuyDate: twoYearsAgo,
        now,
    });
    assert.strictEqual(flat, 0);
});

test('calculatePortfolioCAGR - returns null for <1Y portfolios and invalid/edge inputs', () => {
    const now = new Date('2026-12-03T12:00:00.000Z');
    const sixMonthsAgo = new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000);
    const twoYearsAgo = new Date(now.getTime() - 2 * 365.25 * 24 * 60 * 60 * 1000);

    // Younger than 1 year
    assert.strictEqual(
        calculatePortfolioCAGR({
            totalCostBasis: 10_000,
            totalGrowth: 1_000,
            firstBuyDate: sixMonthsAgo,
            now,
        }),
        null
    );

    // Zero or negative cost basis
    assert.strictEqual(
        calculatePortfolioCAGR({
            totalCostBasis: 0,
            totalGrowth: 1_000,
            firstBuyDate: twoYearsAgo,
            now,
        }),
        null
    );

    // Missing or invalid inception date
    assert.strictEqual(
        calculatePortfolioCAGR({
            totalCostBasis: 10_000,
            totalGrowth: 1_000,
            firstBuyDate: null,
            now,
        }),
        null
    );
    assert.strictEqual(
        calculatePortfolioCAGR({
            totalCostBasis: 10_000,
            totalGrowth: 1_000,
            firstBuyDate: 'not-a-date',
            now,
        }),
        null
    );

    // 100% or greater loss (ending ratio <= 0)
    assert.strictEqual(
        calculatePortfolioCAGR({
            totalCostBasis: 10_000,
            totalGrowth: -10_000,
            firstBuyDate: twoYearsAgo,
            now,
        }),
        null
    );
});
