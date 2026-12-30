import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAccountCashBalances, summarizeTrackedCashDisplay } from './cash-ledger.ts';

test('HOLDINGS_ONLY accounts never track or emit negative cash', () => {
    const res = computeAccountCashBalances(
        [{ id: 'legacy-1', name: 'Legacy', currency: 'CAD', cashTrackingMode: 'HOLDINGS_ONLY' }],
        [
            { id: 'b1', accountId: 'legacy-1', investmentId: 'inv-1', type: 'BUY', date: '2025-01-01', quantity: 10, price: 100, currency: 'CAD' },
        ]
    );
    const entry = res.get('legacy-1')!;
    assert.equal(entry.tracked, false);
    assert.deepStrictEqual(entry.balancesByCurrency, {});
});

test('CASH_TRACKED replays anchor, trades, ROC, pure cash flows, FX_CONVERSION, and paired vs standalone DRIP guard', () => {
    const res = computeAccountCashBalances(
        [
            {
                id: 'acc-1',
                name: 'IBKR',
                currency: 'CAD',
                cashTrackingMode: 'CASH_TRACKED',
                cashAnchorDate: '2025-01-01',
                cashAnchorBalances: { CAD: 5000, USD: 100 },
            },
        ],
        [
            // Strictly before anchor date => ignored
            { id: 'old-buy', accountId: 'acc-1', investmentId: 'inv-1', type: 'BUY', date: '2024-12-31', quantity: 99, price: 100, currency: 'CAD' },
            // DEPOSIT + BUY
            { id: 'dep-1', accountId: 'acc-1', investmentId: null, type: 'DEPOSIT', date: '2025-01-02', quantity: 1000, price: 1, fee: 0, currency: 'CAD' },
            { id: 'buy-1', accountId: 'acc-1', investmentId: 'inv-1', type: 'BUY', date: '2025-01-03', quantity: 10, price: 100, fee: 5, currency: 'CAD' },
            // Paired DIVIDEND (+100) + DRIP (-95) => +5 residual cash!
            { id: 'div-1', accountId: 'acc-1', investmentId: 'inv-1', type: 'DIVIDEND', date: '2025-02-01', quantity: 10, price: 10, fee: 0, currency: 'CAD' },
            { id: 'drip-paired', accountId: 'acc-1', investmentId: 'inv-1', type: 'DRIP', date: '2025-02-03', quantity: 1, price: 95, fee: 0, currency: 'CAD' },
            // Standalone DRIP (no matching DIVIDEND within [-1, +5] days) => 0 cash impact!
            { id: 'drip-solo', accountId: 'acc-1', investmentId: 'inv-1', type: 'DRIP', date: '2025-05-01', quantity: 2, price: 100, fee: 0, currency: 'CAD' },
            // RETURN_OF_CAPITAL (+50), ACCOUNT_FEE (-15), TAX_WITHHELD (-10), INTEREST (+20)
            { id: 'roc-1', accountId: 'acc-1', investmentId: 'inv-1', type: 'RETURN_OF_CAPITAL', date: '2025-06-01', quantity: 1, price: 50, fee: 0, currency: 'CAD' },
            { id: 'fee-1', accountId: 'acc-1', investmentId: null, type: 'ACCOUNT_FEE', date: '2025-06-02', quantity: 15, price: 1, fee: 0, currency: 'CAD' },
            { id: 'tax-1', accountId: 'acc-1', investmentId: null, type: 'TAX_WITHHELD', date: '2025-06-03', quantity: 10, price: 1, fee: 0, currency: 'CAD' },
            { id: 'int-1', accountId: 'acc-1', investmentId: null, type: 'INTEREST', date: '2025-06-04', quantity: 20, price: 1, fee: 0, currency: 'CAD' },
            // FX_CONVERSION: -1400 CAD, +1000 USD
            {
                id: 'fx-1',
                accountId: 'acc-1',
                investmentId: null,
                type: 'FX_CONVERSION',
                date: '2025-06-05',
                quantity: 1400,
                price: 1,
                fee: 2,
                currency: 'CAD',
                meta: { toCurrency: 'USD', toAmount: 1000 },
            },
        ]
    );

    const entry = res.get('acc-1')!;
    assert.equal(entry.tracked, true);
    // CAD: 5000 + 1000 - 1005 + 100 - 95 + 0 + 50 - 15 - 10 + 20 - 1402 = 3643
    assert.equal(entry.balancesByCurrency.CAD, 3643);
    // USD: 100 + 1000 = 1100
    assert.equal(entry.balancesByCurrency.USD, 1100);

    const summary = summarizeTrackedCashDisplay(res, (amt, cur) => (cur === 'USD' ? amt * 1.4 : amt));
    assert.equal(summary.totalCashDisplay, 3643 + 1100 * 1.4);
    assert.equal(summary.positiveIdleCashDisplay, 3643 + 1100 * 1.4);
});

test('CASH_TRACKED debits security-linked TAX_WITHHELD and ACCOUNT_FEE (e.g. IBKR withholding tax)', () => {
    const res = computeAccountCashBalances(
        [{ id: 'ibkr-1', name: 'IBKR', currency: 'USD', cashTrackingMode: 'CASH_TRACKED', cashAnchorBalances: { USD: 1000 } }],
        [
            { id: 'd1', accountId: 'ibkr-1', investmentId: 'voo', type: 'DIVIDEND', date: '2025-03-01', quantity: 1, price: 100, fee: 0, currency: 'USD' },
            { id: 'w1', accountId: 'ibkr-1', investmentId: 'voo', type: 'TAX_WITHHELD', date: '2025-03-01', quantity: 15, price: 1, fee: 0, currency: 'USD' },
            { id: 'f1', accountId: 'ibkr-1', investmentId: 'voo', type: 'ACCOUNT_FEE', date: '2025-03-02', quantity: 2, price: 1, fee: 0, currency: 'USD' },
        ]
    );
    assert.equal(res.get('ibkr-1')!.balancesByCurrency.USD, 1083);
});

test('CASH_TRACKED handles offset timestamps, closest same-currency DRIP pairing, linked INTEREST, and un-clamped ADR fees', () => {
    const res = computeAccountCashBalances(
        [
            {
                id: 'acc-edge',
                name: 'Edge',
                currency: 'USD',
                cashTrackingMode: 'CASH_TRACKED',
                cashAnchorDate: '2025-04-01T00:00:00Z',
                cashAnchorBalances: { USD: 500, CAD: 100 },
            },
        ],
        [
            // Offset timestamp strictly equal to 2025-04-01T03:00:00Z => ON anchor day (included)
            { id: 'int-linked', accountId: 'acc-edge', investmentId: 'bil', type: 'INTEREST', date: '2025-03-31T22:00:00-05:00', quantity: 1, price: 10, fee: 0, currency: 'USD' },
            // Invalid date excluded when anchorDate is set
            { id: 'bad-date', accountId: 'acc-edge', investmentId: null, type: 'DEPOSIT', date: 'not-a-date', quantity: 999, price: 1, fee: 0, currency: 'USD' },
            // Two dividends (Day 10 CAD, Day 10 USD, Day 12 USD); DRIP on Day 12 USD must pair with Day 12 USD (not Day 10 USD or Day 10 CAD)
            { id: 'div-cad', accountId: 'acc-edge', investmentId: 'etf', type: 'DIVIDEND', date: '2025-04-10', quantity: 1, price: 50, fee: 0, currency: 'CAD' },
            { id: 'div-usd-1', accountId: 'acc-edge', investmentId: 'etf', type: 'DIVIDEND', date: '2025-04-10', quantity: 1, price: 20, fee: 0, currency: 'USD' },
            { id: 'div-usd-2', accountId: 'acc-edge', investmentId: 'etf', type: 'DIVIDEND', date: '2025-04-12', quantity: 1, price: 30, fee: 0, currency: 'USD' },
            { id: 'drip-usd-1', accountId: 'acc-edge', investmentId: 'etf', type: 'DRIP', date: '2025-04-12', quantity: 1, price: 30, fee: 0, currency: 'USD' },
            { id: 'drip-usd-2', accountId: 'acc-edge', investmentId: 'etf', type: 'DRIP', date: '2025-04-12', quantity: 1, price: 20, fee: 0, currency: 'USD' },
            // Third DRIP has no remaining USD dividend (CAD dividend must NOT pair) => 0 cash debit
            { id: 'drip-usd-3', accountId: 'acc-edge', investmentId: 'etf', type: 'DRIP', date: '2025-04-12', quantity: 1, price: 50, fee: 0, currency: 'USD' },
            // Un-clamped ADR fee exceeding dividend: +2 - 5 = -3 net cash impact
            { id: 'div-adr', accountId: 'acc-edge', investmentId: 'adr', type: 'DIVIDEND', date: '2025-04-20', quantity: 1, price: 2, fee: 5, currency: 'USD' },
        ]
    );
    const entry = res.get('acc-edge')!;
    // USD: 500 + 10 + 20 + 30 - 30 - 20 + 0 - 3 = 507
    assert.equal(entry.balancesByCurrency.USD, 507);
    // CAD: 100 + 50 = 150
    assert.equal(entry.balancesByCurrency.CAD, 150);
});
