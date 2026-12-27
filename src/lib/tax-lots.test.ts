import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHistoricalUsdFxLookupFromRows } from './fx-historical.ts';
import { replayTaxLotsAndCostBasis } from './tax-lots.ts';

function approxEqual(actual: number, expected: number, eps = 0.01, msg?: string) {
    assert.ok(
        Math.abs(actual - expected) <= eps,
        `${msg ? msg + ': ' : ''}expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`
    );
}

test('Trade-date FX eliminates spot-FX distortion and satisfies local + fx === total gain invariant', () => {
    const fxLookup = buildHistoricalUsdFxLookupFromRows(['CAD'], [
        {
            symbol: 'CAD=X',
            price: 1.43,
            history: {
                '2021-06-01': 1.25,
                '2026-12-27': 1.43,
            },
        },
    ]);

    const res = replayTaxLotsAndCostBasis({
        activities: [
            {
                id: 'buy-1',
                type: 'BUY',
                date: '2021-06-01',
                quantity: 100,
                price: 100,
                fee: 0,
                currency: 'USD',
                accountId: 'acc-taxable',
                account: { id: 'acc-taxable', name: 'Alex', type: 'Non-Registered', currency: 'USD', taxStatus: 'TAXABLE' },
                investment: { symbol: 'AAPL', currencyCode: 'USD' },
            },
        ],
        displayCurrency: 'CAD',
        fxLookup,
        currentPricesBySymbol: new Map([['AAPL', { price: 100, currency: 'USD' }]]),
        spotUsdToDisplay: 1.43,
        asOfDate: '2026-12-27',
    });

    const aapl = res.bySymbol.get('AAPL')!;
    // Cost basis in CAD MUST be 10,000 * 1.25 = 12,500 (NOT spot 14,300!)
    approxEqual(aapl.costBasisDisplay, 12500, 0.01, 'historical CAD cost basis');
    approxEqual(aapl.currentValueDisplay, 14300, 0.01, 'current CAD value');
    approxEqual(aapl.localGainDisplay, 0, 0.01, 'local price flat -> 0 local gain');
    approxEqual(aapl.fxGainDisplay, 1800, 0.01, 'pure FX gain of C$1,800');
    approxEqual(aapl.localGainDisplay + aapl.fxGainDisplay, aapl.totalGainDisplay, 1e-6);
});

test('CRA_ACB pools identical property across same-owner taxable accounts, isolates TFSA/RRSP, and handles ROC negative ACB (s.40(3))', () => {
    const fxLookup = buildHistoricalUsdFxLookupFromRows(['CAD'], [
        { symbol: 'CAD=X', price: 1.40, history: { '2024-01-01': 1.40 } },
    ]);

    const res = replayTaxLotsAndCostBasis({
        activities: [
            // Taxable Account 1: Buy 100 @ 10 = $1000
            {
                id: 't1',
                type: 'BUY',
                date: '2024-01-10',
                quantity: 100,
                price: 10,
                fee: 0,
                currency: 'CAD',
                accountId: 'tax-1',
                account: {
                    id: 'tax-1',
                    name: 'Alex',
                    type: 'Non-Registered',
                    currency: 'CAD',
                    taxStatus: 'TAXABLE',
                    ownerships: [{ ownerId: 'alex', ownerName: 'Alex', ownershipPercent: 100, costBasisMethod: 'CRA_ACB' }],
                },
                investment: { symbol: 'XEQT.TO', currencyCode: 'CAD' },
            },
            // Taxable Account 2: Buy 100 @ 20 = $2000 -> pooled ACB = $3000 / 200 = $15/share!
            {
                id: 't2',
                type: 'BUY',
                date: '2024-02-10',
                quantity: 100,
                price: 20,
                fee: 0,
                currency: 'CAD',
                accountId: 'tax-2',
                account: {
                    id: 'tax-2',
                    name: 'Alex',
                    type: 'Margin',
                    currency: 'CAD',
                    taxStatus: 'TAXABLE',
                    ownerships: [{ ownerId: 'alex', ownerName: 'Alex', ownershipPercent: 100, costBasisMethod: 'CRA_ACB' }],
                },
                investment: { symbol: 'XEQT.TO', currencyCode: 'CAD' },
            },
            // TFSA Account: Buy 100 @ 50 -> MUST NOT pollute taxable ACB pool!
            {
                id: 'tfsa-1',
                type: 'BUY',
                date: '2024-02-15',
                quantity: 100,
                price: 50,
                fee: 0,
                currency: 'CAD',
                accountId: 'tfsa-acc',
                account: {
                    id: 'tfsa-acc',
                    name: 'Alex',
                    type: 'TFSA',
                    currency: 'CAD',
                    taxStatus: 'TAX_FREE',
                    ownerships: [{ ownerId: 'alex', ownerName: 'Alex', ownershipPercent: 100, costBasisMethod: 'CRA_ACB' }],
                },
                investment: { symbol: 'XEQT.TO', currencyCode: 'CAD' },
            },
            // Phantom dist in Taxable Account 1: +$200 ACB, qty unchanged -> pool ACB = $3200
            {
                id: 'pd-1',
                type: 'PHANTOM_DIST',
                date: '2024-03-01',
                quantity: 1,
                price: 200,
                fee: 0,
                currency: 'CAD',
                accountId: 'tax-1',
                account: {
                    id: 'tax-1',
                    name: 'Alex',
                    type: 'Non-Registered',
                    currency: 'CAD',
                    taxStatus: 'TAXABLE',
                    ownerships: [{ ownerId: 'alex', ownerName: 'Alex', ownershipPercent: 100, costBasisMethod: 'CRA_ACB' }],
                },
                investment: { symbol: 'XEQT.TO', currencyCode: 'CAD' },
            },
            // Sell 100 shares from Taxable Account 1 @ $25 -> uses pooled avg cost $16 ($3200/200), gain = $900!
            {
                id: 's1',
                type: 'SELL',
                date: '2024-04-01',
                quantity: 100,
                price: 25,
                fee: 0,
                currency: 'CAD',
                accountId: 'tax-1',
                account: {
                    id: 'tax-1',
                    name: 'Alex',
                    type: 'Non-Registered',
                    currency: 'CAD',
                    taxStatus: 'TAXABLE',
                    ownerships: [{ ownerId: 'alex', ownerName: 'Alex', ownershipPercent: 100, costBasisMethod: 'CRA_ACB' }],
                },
                investment: { symbol: 'XEQT.TO', currencyCode: 'CAD' },
            },
            // Return of Capital of $2000 on remaining taxable ACB of $1600 -> triggers $400 s.40(3) capital gain, ACB clamped to $0!
            {
                id: 'roc-1',
                type: 'RETURN_OF_CAPITAL',
                date: '2024-05-01',
                quantity: 1,
                price: 2000,
                fee: 0,
                currency: 'CAD',
                accountId: 'tax-2',
                account: {
                    id: 'tax-2',
                    name: 'Alex',
                    type: 'Margin',
                    currency: 'CAD',
                    taxStatus: 'TAXABLE',
                    ownerships: [{ ownerId: 'alex', ownerName: 'Alex', ownershipPercent: 100, costBasisMethod: 'CRA_ACB' }],
                },
                investment: { symbol: 'XEQT.TO', currencyCode: 'CAD' },
            },
        ],
        displayCurrency: 'CAD',
        fxLookup,
        currentPricesBySymbol: new Map([['XEQT.TO', { price: 30, currency: 'CAD' }]]),
        asOfDate: '2025-01-01',
    });

    const xeqt = res.bySymbol.get('XEQT.TO')!;
    assert.equal(res.realizedDisposals.length, 2);
    approxEqual(res.realizedDisposals[0].costBasisRemovedDisplay, 1600, 0.01, 'pooled ACB removed');
    approxEqual(res.realizedDisposals[0].totalRealizedGainDisplay, 900, 0.01, 'realized gain using pooled ACB');
    assert.equal(res.negativeAcbGains.length, 1);
    approxEqual(res.negativeAcbGains[0].excessRocDisplay, 400, 0.01, 'CRA s.40(3) excess ROC gain');
    // Remaining cost basis = $0 (taxable pool) + $5000 (isolated TFSA)
    approxEqual(xeqt.costBasisDisplay, 5000, 0.01, 'TFSA cost basis stays isolated');
    approxEqual(xeqt.quantity, 200, 0.001);
});

test('US FIFO, HIFO, LIFO, SPEC_ID and holding-period clocks compute exact gains', () => {
    const fxLookup = buildHistoricalUsdFxLookupFromRows([], []);
    const makeActivities = (method: string, lotSelection?: unknown) => [
        {
            id: 'lot-old',
            type: 'BUY',
            date: '2023-01-01',
            quantity: 10,
            price: 100,
            currency: 'USD',
            accountId: 'us-1',
            account: {
                id: 'us-1',
                name: 'Alex',
                type: 'Brokerage',
                currency: 'USD',
                taxStatus: 'TAXABLE',
                costBasisMethodOverride: method,
            },
            investment: { symbol: 'MSFT', currencyCode: 'USD' },
        },
        {
            id: 'lot-high',
            type: 'BUY',
            date: '2024-06-01',
            quantity: 10,
            price: 200,
            currency: 'USD',
            accountId: 'us-1',
            account: {
                id: 'us-1',
                name: 'Alex',
                type: 'Brokerage',
                currency: 'USD',
                taxStatus: 'TAXABLE',
                costBasisMethodOverride: method,
            },
            investment: { symbol: 'MSFT', currencyCode: 'USD' },
        },
        {
            id: 'sell-1',
            type: 'SELL',
            date: '2024-09-01',
            quantity: 10,
            price: 250,
            currency: 'USD',
            accountId: 'us-1',
            lotSelection,
            account: {
                id: 'us-1',
                name: 'Alex',
                type: 'Brokerage',
                currency: 'USD',
                taxStatus: 'TAXABLE',
                costBasisMethodOverride: method,
            },
            investment: { symbol: 'MSFT', currencyCode: 'USD' },
        },
    ];

    const fifo = replayTaxLotsAndCostBasis({ activities: makeActivities('FIFO'), displayCurrency: 'USD', fxLookup });
    approxEqual(fifo.realizedDisposals[0].totalRealizedGainDisplay, 1500, 0.01);
    assert.equal(fifo.realizedDisposals[0].holdingTerm, 'LONG_TERM');

    const hifo = replayTaxLotsAndCostBasis({ activities: makeActivities('HIFO'), displayCurrency: 'USD', fxLookup });
    approxEqual(hifo.realizedDisposals[0].totalRealizedGainDisplay, 500, 0.01);
    assert.equal(hifo.realizedDisposals[0].holdingTerm, 'SHORT_TERM');

    const lifo = replayTaxLotsAndCostBasis({ activities: makeActivities('LIFO'), displayCurrency: 'USD', fxLookup });
    approxEqual(lifo.realizedDisposals[0].totalRealizedGainDisplay, 500, 0.01);
    assert.equal(lifo.realizedDisposals[0].holdingTerm, 'SHORT_TERM');

    // SPEC_ID selecting 5 shares from old lot (LT, cost $500) + 5 from high lot (ST, cost $1000) -> MIXED
    const spec = replayTaxLotsAndCostBasis({
        activities: makeActivities('SPEC_ID', [
            { lotId: 'lot-old', quantity: 5 },
            { lotId: 'lot-high', quantity: 5 },
        ]),
        displayCurrency: 'USD',
        fxLookup,
    });
    assert.equal(spec.realizedDisposals[0].holdingTerm, 'MIXED');
    approxEqual(spec.realizedDisposals[0].longTermGainDisplay, 750, 0.01);
    approxEqual(spec.realizedDisposals[0].shortTermGainDisplay, 250, 0.01);
});

test('INDIA_FIFO applies splits without altering basis and Joint 50/50 ownership splits pools cleanly', () => {
    const fxLookup = buildHistoricalUsdFxLookupFromRows([], []);
    const res = replayTaxLotsAndCostBasis({
        activities: [
            {
                id: 'in-1',
                type: 'BUY',
                date: '2023-01-01',
                quantity: 10,
                price: 1000,
                currency: 'INR',
                accountId: 'demat-1',
                account: {
                    id: 'demat-1',
                    name: 'Joint',
                    type: 'Demat',
                    currency: 'INR',
                    taxStatus: 'TAXABLE',
                    costBasisMethodOverride: 'INDIA_FIFO',
                    ownerships: [
                        { ownerId: 'alex', ownerName: 'Alex', ownershipPercent: 50, costBasisMethod: 'INDIA_FIFO' },
                        { ownerId: 'jordan', ownerName: 'Jordan', ownershipPercent: 50, costBasisMethod: 'INDIA_FIFO' },
                    ],
                },
                investment: { symbol: 'INFY.NS', currencyCode: 'INR' },
            },
            {
                id: 'split-1',
                type: 'STOCK_SPLIT',
                date: '2023-06-01',
                quantity: 2,
                price: 0,
                currency: 'INR',
                accountId: 'demat-1',
                account: {
                    id: 'demat-1',
                    name: 'Joint',
                    type: 'Demat',
                    currency: 'INR',
                    taxStatus: 'TAXABLE',
                    costBasisMethodOverride: 'INDIA_FIFO',
                    ownerships: [
                        { ownerId: 'alex', ownerName: 'Alex', ownershipPercent: 50, costBasisMethod: 'INDIA_FIFO' },
                        { ownerId: 'jordan', ownerName: 'Jordan', ownershipPercent: 50, costBasisMethod: 'INDIA_FIFO' },
                    ],
                },
                investment: { symbol: 'INFY.NS', currencyCode: 'INR' },
            },
        ],
        displayCurrency: 'INR',
        fxLookup,
        asOfDate: '2024-06-02',
    });

    const infy = res.bySymbol.get('INFY.NS')!;
    approxEqual(infy.quantity, 20, 0.001, '10 shares * 2:1 split split 50/50 = 10 each = 20 total');
    approxEqual(infy.costBasisDisplay, 10000, 0.01, 'split preserves total cost basis');
    assert.equal(infy.openLots.length, 2);
    assert.equal(infy.openLots[0].holdingTerm, 'LONG_TERM');
});

test('Same-day TRANSFER_OUT -> TRANSFER_IN preserves cost basis, trade-date FX, and holding period even with price 0', () => {
    const fxLookup = buildHistoricalUsdFxLookupFromRows(['CAD'], [
        { symbol: 'CAD=X', price: 1.43, history: { '2021-03-01': 1.25, '2026-12-27': 1.43 } },
    ]);

    const res = replayTaxLotsAndCostBasis({
        activities: [
            {
                id: 'buy-2021',
                type: 'BUY',
                date: '2021-03-01',
                quantity: 10,
                price: 100,
                currency: 'USD',
                accountId: 'acc-1',
                account: { id: 'acc-1', name: 'Alex', type: 'Non-Registered', currency: 'USD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'FIFO' },
                investment: { symbol: 'MSFT', currencyCode: 'USD' },
            },
            // Intentionally place TRANSFER_IN before TRANSFER_OUT in input order on same day with price 0
            {
                id: 'tin-1',
                type: 'TRANSFER_IN',
                date: '2026-12-27',
                quantity: 10,
                price: 0,
                currency: 'USD',
                accountId: 'acc-2',
                account: { id: 'acc-2', name: 'Alex', type: 'Non-Registered', currency: 'USD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'FIFO' },
                investment: { symbol: 'MSFT', currencyCode: 'USD' },
            },
            {
                id: 'tout-1',
                type: 'TRANSFER_OUT',
                date: '2026-12-27',
                quantity: 10,
                price: 400,
                currency: 'USD',
                accountId: 'acc-1',
                account: { id: 'acc-1', name: 'Alex', type: 'Non-Registered', currency: 'USD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'FIFO' },
                investment: { symbol: 'MSFT', currencyCode: 'USD' },
            },
        ],
        displayCurrency: 'CAD',
        fxLookup,
        currentPricesBySymbol: new Map([['MSFT', { price: 400, currency: 'USD' }]]),
        asOfDate: '2026-12-27',
    });

    const msft = res.bySymbol.get('MSFT')!;
    approxEqual(msft.quantity, 10, 1e-6);
    approxEqual(msft.costBasisNative, 1000, 0.01);
    approxEqual(msft.costBasisDisplay, 1250, 0.01, 'Original 2021 FX 1.25 preserved across in-kind transfer');
    assert.equal(msft.realizedDisposals.length, 0, 'In-kind transfer realizes no gain');
    assert.equal(msft.openLots[0].acquiredDate, '2021-03-01', 'Original holding date preserved');
    assert.equal(msft.openLots[0].holdingTerm, 'LONG_TERM');
    assert.ok(msft.acbAuditEvents.some((e) => e.type === 'TRANSFER_OUT'));
    assert.ok(msft.acbAuditEvents.some((e) => e.type === 'TRANSFER_IN'));
});

test('SPEC_ID deterministic lotIds survive backdated BUYs and do not halve Joint 50/50 exact lot selections', () => {
    const fxLookup = buildHistoricalUsdFxLookupFromRows([], []);
    const jointAcc = {
        id: 'joint-us',
        name: 'Joint',
        type: 'Brokerage',
        currency: 'USD',
        taxStatus: 'TAXABLE',
        costBasisMethodOverride: 'SPEC_ID',
        ownerships: [
            { ownerId: 'alex', ownerName: 'Alex', ownershipPercent: 50, costBasisMethod: 'SPEC_ID' },
            { ownerId: 'jordan', ownerName: 'Jordan', ownershipPercent: 50, costBasisMethod: 'SPEC_ID' },
        ],
    };

    const res = replayTaxLotsAndCostBasis({
        activities: [
            // Backdated earlier BUY should NOT shift lot-target's deterministic lotId
            { id: 'buy-early', type: 'BUY', date: '2022-01-01', quantity: 10, price: 50, currency: 'USD', accountId: 'joint-us', account: jointAcc, investment: { symbol: 'NVDA', currencyCode: 'USD' } },
            { id: 'lot-target', type: 'BUY', date: '2023-06-01', quantity: 10, price: 200, currency: 'USD', accountId: 'joint-us', account: jointAcc, investment: { symbol: 'NVDA', currencyCode: 'USD' } },
            {
                id: 'sell-spec',
                type: 'SELL',
                date: '2024-07-01',
                quantity: 10,
                price: 250,
                currency: 'USD',
                accountId: 'joint-us',
                account: jointAcc,
                investment: { symbol: 'NVDA', currencyCode: 'USD' },
                lotSelection: [
                    { lotId: 'lot-target:alex', quantity: 5 },
                    { lotId: 'lot-target:jordan', quantity: 5 },
                ],
            },
        ],
        displayCurrency: 'USD',
        fxLookup,
        asOfDate: '2024-07-02',
    });

    const nvda = res.bySymbol.get('NVDA')!;
    // Each owner sold 5 sh of the $200 lot (NOT 2.5 + 2.5 FIFO!) => cost basis removed = $2000, realized gain = $500
    approxEqual(nvda.realizedGainDisplay, 500, 0.01);
    approxEqual(nvda.costBasisDisplay, 500, 0.01, 'Only the $50/sh early lot remains');
});

test('ROC water-fills uneven lots, classifies non-CRA excess ROC properly, logs sheltered ROC, and deduplicates global+account splits', () => {
    const fxLookup = buildHistoricalUsdFxLookupFromRows(['CAD'], [
        { symbol: 'CAD=X', price: 1.4, history: { '2024-01-01': 1.4, '2025-02-01': 1.4 } },
    ]);

    const res = replayTaxLotsAndCostBasis({
        activities: [
            { id: 'b1', type: 'BUY', date: '2024-01-01', quantity: 10, price: 10, currency: 'USD', accountId: 'us-1', account: { id: 'us-1', name: 'Alex', type: 'Brokerage', currency: 'USD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'FIFO' }, investment: { symbol: 'DIV', currencyCode: 'USD' } },
            { id: 'b2', type: 'BUY', date: '2024-02-01', quantity: 10, price: 100, currency: 'USD', accountId: 'us-1', account: { id: 'us-1', name: 'Alex', type: 'Brokerage', currency: 'USD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'FIFO' }, investment: { symbol: 'DIV', currencyCode: 'USD' } },
            { id: 'roc-1', type: 'RETURN_OF_CAPITAL', date: '2024-06-01', quantity: 1, price: 400, currency: 'USD', accountId: 'us-1', account: { id: 'us-1', name: 'Alex', type: 'Brokerage', currency: 'USD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'FIFO' }, investment: { symbol: 'DIV', currencyCode: 'USD' } },
            // Excess ROC beyond remaining basis triggers non-CRA gain (not CRA s.40(3) label)
            { id: 'roc-2', type: 'RETURN_OF_CAPITAL', date: '2025-02-01', quantity: 1, price: 800, currency: 'USD', accountId: 'us-1', account: { id: 'us-1', name: 'Alex', type: 'Brokerage', currency: 'USD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'FIFO' }, investment: { symbol: 'DIV', currencyCode: 'USD' } },
            // Sheltered account negative ROC must still emit RETURN_OF_CAPITAL audit event
            { id: 'tfsa-b', type: 'BUY', date: '2024-01-01', quantity: 1, price: 50, currency: 'CAD', accountId: 'tfsa-1', account: { id: 'tfsa-1', name: 'Alex', type: 'TFSA', currency: 'CAD', taxStatus: 'TAX_FREE' }, investment: { symbol: 'SHLT.TO', currencyCode: 'CAD' } },
            { id: 'tfsa-roc', type: 'RETURN_OF_CAPITAL', date: '2024-06-01', quantity: 1, price: 100, currency: 'CAD', accountId: 'tfsa-1', account: { id: 'tfsa-1', name: 'Alex', type: 'TFSA', currency: 'CAD', taxStatus: 'TAX_FREE' }, investment: { symbol: 'SHLT.TO', currencyCode: 'CAD' } },
            // Duplicate account + global split on same day must NOT compound ratio^2
            { id: 'sp-b', type: 'BUY', date: '2024-01-01', quantity: 5, price: 100, currency: 'USD', accountId: 'sp-acc', account: { id: 'sp-acc', name: 'Alex', type: 'Brokerage', currency: 'USD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'FIFO' }, investment: { symbol: 'SPLT', currencyCode: 'USD' } },
            { id: 'sp-1', type: 'STOCK_SPLIT', date: '2024-06-01', quantity: 2, price: 0, currency: 'USD', accountId: 'sp-acc', account: { id: 'sp-acc', name: 'Alex', type: 'Brokerage', currency: 'USD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'FIFO' }, investment: { symbol: 'SPLT', currencyCode: 'USD' } },
            { id: 'sp-2', type: 'STOCK_SPLIT', date: '2024-06-01', quantity: 2, price: 0, currency: 'USD', accountId: null, investment: { symbol: 'SPLT', currencyCode: 'USD' } },
        ],
        displayCurrency: 'USD',
        fxLookup,
        asOfDate: '2025-03-01',
    });

    const div = res.bySymbol.get('DIV')!;
    approxEqual(div.realizedGainDisplay, 100, 0.01, '1100 - 400 = 700, minus 800 ROC = 100 excess gain (no lot clamping drift)');
    assert.ok(!div.realizedDisposals[0].notes?.includes('CRA'), 'Non-CRA excess ROC uses neutral wording');

    const shlt = res.bySymbol.get('SHLT.TO')!;
    assert.equal(shlt.negativeAcbGains.length, 0);
    assert.equal(shlt.acbAuditEvents.filter((e) => e.type === 'RETURN_OF_CAPITAL').length, 1);

    const splt = res.bySymbol.get('SPLT')!;
    approxEqual(splt.quantity, 10, 1e-6, 'Account + global duplicate split applies once (5*2=10, not 20)');
});

test('Same-day TRANSFER_OUT -> TRANSFER_IN settles before SELL (M3) and exposes exact zero-ACB account cost map (M1)', () => {
    const fxLookup = buildHistoricalUsdFxLookupFromRows([], []);
    const res = replayTaxLotsAndCostBasis({
        activities: [
            { id: 'buy-a', type: 'BUY', date: '2023-01-01', quantity: 100, price: 20, currency: 'USD', accountId: 'acc-a', account: { id: 'acc-a', name: 'Alex', type: 'Brokerage', currency: 'USD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'FIFO' }, investment: { symbol: 'XOM', currencyCode: 'USD' } },
            { id: 'sell-b', type: 'SELL', date: '2025-05-01', quantity: 50, price: 30, currency: 'USD', accountId: 'acc-b', account: { id: 'acc-b', name: 'Alex', type: 'Brokerage', currency: 'USD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'FIFO' }, investment: { symbol: 'XOM', currencyCode: 'USD' } },
            { id: 'tin-b', type: 'TRANSFER_IN', date: '2025-05-01', quantity: 100, price: 0, currency: 'USD', accountId: 'acc-b', account: { id: 'acc-b', name: 'Alex', type: 'Brokerage', currency: 'USD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'FIFO' }, investment: { symbol: 'XOM', currencyCode: 'USD' } },
            { id: 'tout-a', type: 'TRANSFER_OUT', date: '2025-05-01', quantity: 100, price: 20, currency: 'USD', accountId: 'acc-a', account: { id: 'acc-a', name: 'Alex', type: 'Brokerage', currency: 'USD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'FIFO' }, investment: { symbol: 'XOM', currencyCode: 'USD' } },
            // CRA_ACB ROC zeroes pool basis cleanly
            { id: 'roc-buy', type: 'BUY', date: '2024-01-01', quantity: 10, price: 10, currency: 'CAD', accountId: 'ca-1', account: { id: 'ca-1', name: 'Alex', type: 'Non-Registered', currency: 'CAD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'CRA_ACB' }, investment: { symbol: 'ZROC.TO', currencyCode: 'CAD' } },
            { id: 'roc-all', type: 'RETURN_OF_CAPITAL', date: '2024-06-01', quantity: 1, price: 100, currency: 'CAD', accountId: 'ca-1', account: { id: 'ca-1', name: 'Alex', type: 'Non-Registered', currency: 'CAD', taxStatus: 'TAXABLE', costBasisMethodOverride: 'CRA_ACB' }, investment: { symbol: 'ZROC.TO', currencyCode: 'CAD' } },
        ],
        displayCurrency: 'USD',
        fxLookup,
        asOfDate: '2025-05-02',
    });

    const xom = res.bySymbol.get('XOM')!;
    approxEqual(xom.quantity, 50, 1e-6);
    approxEqual(xom.realizedGainDisplay, 500, 0.01, '50 * ($30 - $20) = $500 gain (NOT $1,500 zero-basis gain)');
    approxEqual(xom.costBasisDisplay, 1000, 0.01);

    const zrocCost = res.accountCostBySymbolAccount.get('ZROC.TO|ca-1');
    assert.ok(zrocCost);
    approxEqual(zrocCost.costBasisDisplay, 0, 1e-6, 'Zeroed ROC pool maps explicitly to 0 instead of falling back');
});
