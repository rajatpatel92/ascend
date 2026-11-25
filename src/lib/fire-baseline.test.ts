import test from 'node:test';
import assert from 'node:assert/strict';
import {
    calculateFilteredFireBaseline,
    type FirePortfolioSnapshot
} from './fire-baseline.ts';

const SAMPLE_PORTFOLIO: FirePortfolioSnapshot = {
    totalValue: 154039,
    constituents: [
        {
            symbol: 'XEQT.TO',
            type: 'ETF',
            quantity: 1000,
            price: 30,
            conversionRate: 1,
            accountsBreakdown: {
                'TFSA:TFSA:Questrade': { accountType: 'TFSA', quantity: 600, valueNative: 18000 },
                'RRSP:RRSP:Questrade': { accountType: 'RRSP', quantity: 400, valueNative: 12000 }
            }
        },
        {
            symbol: 'AAPL',
            type: 'EQUITY',
            quantity: 200,
            price: 200,
            conversionRate: 1.4,
            accountsBreakdown: {
                'RRSP:RRSP:IBKR': { accountType: 'RRSP', quantity: 150, valueNative: 30000 },
                'Margin:Taxable:IBKR': { accountType: 'Taxable', quantity: 50, valueNative: 10000 }
            }
        },
        {
            symbol: 'CAD-CASH',
            type: 'CASH',
            quantity: 68039,
            price: 1,
            conversionRate: 1,
            accountsBreakdown: {
                'Savings:Savings:EQ': { accountType: 'Savings', quantity: 68039, valueNative: 68039 }
            }
        },
        {
            symbol: 'SOLD.TO',
            type: 'EQUITY',
            quantity: 0,
            price: 50,
            conversionRate: 1,
            accountsBreakdown: {
                'TFSA:TFSA:Questrade': { accountType: 'TFSA', quantity: 0, valueNative: 0 }
            }
        }
    ]
};

test('calculateFilteredFireBaseline returns full totalValue when filters are null', () => {
    assert.equal(calculateFilteredFireBaseline(SAMPLE_PORTFOLIO, null), 154039);
    assert.equal(calculateFilteredFireBaseline(null, null), 0);
});

test('calculateFilteredFireBaseline sums matching investment and account types with FX conversion', () => {
    const allSelected = calculateFilteredFireBaseline(SAMPLE_PORTFOLIO, {
        accountTypes: ['TFSA', 'RRSP', 'Taxable', 'Savings'],
        investmentTypes: ['ETF', 'EQUITY', 'CASH']
    });
    assert.equal(allSelected, 154039);

    // Exclude CASH and Savings
    const investedOnly = calculateFilteredFireBaseline(SAMPLE_PORTFOLIO, {
        accountTypes: ['TFSA', 'RRSP', 'Taxable'],
        investmentTypes: ['ETF', 'EQUITY']
    });
    // 18000 + 12000 + (30000 * 1.4) + (10000 * 1.4) = 30000 + 42000 + 14000 = 86000
    assert.equal(investedOnly, 86000);

    // Only RRSP account type
    const rrspOnly = calculateFilteredFireBaseline(SAMPLE_PORTFOLIO, {
        accountTypes: ['RRSP'],
        investmentTypes: ['ETF', 'EQUITY', 'CASH']
    });
    // 12000 + (30000 * 1.4) = 54000
    assert.equal(rrspOnly, 54000);
});

test('calculateFilteredFireBaseline returns 0 when either filter category is empty', () => {
    assert.equal(
        calculateFilteredFireBaseline(SAMPLE_PORTFOLIO, {
            accountTypes: [],
            investmentTypes: ['ETF', 'EQUITY']
        }),
        0
    );
    assert.equal(
        calculateFilteredFireBaseline(SAMPLE_PORTFOLIO, {
            accountTypes: ['TFSA', 'RRSP'],
            investmentTypes: []
        }),
        0
    );
});

test('calculateFilteredFireBaseline falls back to quantity * price when valueNative is omitted', () => {
    const snapshot: FirePortfolioSnapshot = {
        totalValue: 5000,
        constituents: [
            {
                symbol: 'VOO',
                type: 'ETF',
                quantity: 10,
                price: 500,
                conversionRate: 1,
                accountsBreakdown: {
                    'TFSA:TFSA:WS': { accountType: 'TFSA', quantity: 10 }
                }
            }
        ]
    };

    assert.equal(
        calculateFilteredFireBaseline(snapshot, {
            accountTypes: ['TFSA'],
            investmentTypes: ['ETF']
        }),
        5000
    );
});

test('calculateFilteredFireBaseline skips dust account quantities and excludes unassigned accounts unless explicitly allowed', () => {
    const snapshot: FirePortfolioSnapshot = {
        totalValue: 1000,
        constituents: [
            {
                symbol: 'VTI',
                type: 'ETF',
                quantity: 10,
                price: 100,
                conversionRate: 1,
                accountsBreakdown: {
                    'Unassigned:Unassigned:Broker': { accountType: null, quantity: 6, valueNative: 600 },
                    'TFSA:TFSA:Broker': { accountType: 'TFSA', quantity: 0.000001, valueNative: 0.0001 },
                    'RRSP:RRSP:Broker': { accountType: 'RRSP', quantity: 4, valueNative: 400 }
                }
            }
        ]
    };

    assert.equal(
        calculateFilteredFireBaseline(snapshot, {
            accountTypes: ['TFSA', 'RRSP'],
            investmentTypes: ['ETF']
        }),
        400
    );

    assert.equal(
        calculateFilteredFireBaseline(snapshot, {
            accountTypes: ['Unassigned'],
            investmentTypes: ['ETF']
        }),
        600
    );
});
