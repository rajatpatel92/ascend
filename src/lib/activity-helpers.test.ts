import test from 'node:test';
import assert from 'node:assert';
import {
    buildBehaviorMap,
    isCashLedgerActivityType,
    isDripAlias,
    isSecurityActivity,
    isSplitActivityType,
    normalizeActivityType,
    resolveActivityBehavior,
} from './activity-helpers.ts';

test('buildBehaviorMap maps DRIP to ADD by default', () => {
    const map = buildBehaviorMap([
        { name: 'BUY', behavior: 'ADD' },
        { name: 'SELL', behavior: 'REMOVE' }
    ]);

    assert.strictEqual(map.get('BUY'), 'ADD');
    assert.strictEqual(map.get('DRIP'), 'ADD');
    assert.strictEqual(map.get('SELL'), 'REMOVE');
    assert.strictEqual(map.get('DIVIDEND'), 'NEUTRAL');
    assert.strictEqual(map.get('TRANSFER_IN'), 'ADD');
    assert.strictEqual(map.get('TRANSFER_OUT'), 'REMOVE');
    assert.strictEqual(map.get('RETURN_OF_CAPITAL'), 'ROC');
    assert.strictEqual(map.get('PHANTOM_DIST'), 'PHANTOM_DIST');
    assert.strictEqual(map.get('ACCOUNT_FEE'), 'CASH_OUT');
    assert.strictEqual(map.get('TAX_WITHHELD'), 'CASH_OUT');
    assert.strictEqual(map.get('FX_CONVERSION'), 'FX_CONVERSION');
});

test('normalizeActivityType maps common brokerage DRIP aliases to DRIP', () => {
    assert.strictEqual(normalizeActivityType('DRIP'), 'DRIP');
    assert.strictEqual(normalizeActivityType('drip'), 'DRIP');
    assert.strictEqual(normalizeActivityType('reinvest'), 'DRIP');
    assert.strictEqual(normalizeActivityType('Reinvestment'), 'DRIP');
    assert.strictEqual(normalizeActivityType('DIVIDEND REINVEST'), 'DRIP');
    assert.strictEqual(normalizeActivityType('dividend_reinvestment'), 'DRIP');
    assert.strictEqual(normalizeActivityType('DIV-REINVEST'), 'DRIP');
    assert.strictEqual(normalizeActivityType('  reinvested  dividend '), 'DRIP');

    assert.strictEqual(isDripAlias('REINVEST'), true);
    assert.strictEqual(isDripAlias('Dividend_Reinvestment'), true);
    assert.strictEqual(isDripAlias('DRIP'), false);
    assert.strictEqual(isDripAlias('BUY'), false);
});

test('normalizeActivityType handles standard and Wave 1 tax/cash aliases safely', () => {
    assert.strictEqual(normalizeActivityType('div'), 'DIVIDEND');
    assert.strictEqual(normalizeActivityType('stock split'), 'STOCK_SPLIT');
    assert.strictEqual(normalizeActivityType('transfer-in'), 'TRANSFER_IN');
    assert.strictEqual(normalizeActivityType('transfer_out'), 'TRANSFER_OUT');
    assert.strictEqual(normalizeActivityType('roc'), 'RETURN_OF_CAPITAL');
    assert.strictEqual(normalizeActivityType('return of capital'), 'RETURN_OF_CAPITAL');
    assert.strictEqual(normalizeActivityType('phantom distribution'), 'PHANTOM_DIST');
    assert.strictEqual(normalizeActivityType('reinvested capital gain'), 'PHANTOM_DIST');
    assert.strictEqual(normalizeActivityType('withholding tax'), 'TAX_WITHHELD');
    assert.strictEqual(normalizeActivityType('non-resident tax'), 'TAX_WITHHELD');
    assert.strictEqual(normalizeActivityType('nrt'), 'TAX_WITHHELD');
    assert.strictEqual(normalizeActivityType('management fee'), 'ACCOUNT_FEE');
    assert.strictEqual(normalizeActivityType('forex'), 'FX_CONVERSION');
    assert.strictEqual(normalizeActivityType(' buy '), 'BUY');
    assert.strictEqual(normalizeActivityType('CUSTOM_TYPE'), 'CUSTOM_TYPE');
    assert.strictEqual(normalizeActivityType(''), '');
    assert.strictEqual(normalizeActivityType(null), '');
});

test('isSplitActivityType identifies SPLIT and STOCK_SPLIT variants safely', () => {
    assert.strictEqual(isSplitActivityType('STOCK_SPLIT'), true);
    assert.strictEqual(isSplitActivityType('SPLIT'), true);
    assert.strictEqual(isSplitActivityType('stock split'), true);
    assert.strictEqual(isSplitActivityType('stock-split'), true);
    assert.strictEqual(isSplitActivityType('BUY'), false);
    assert.strictEqual(isSplitActivityType(''), false);
    assert.strictEqual(isSplitActivityType(null), false);
    assert.strictEqual(isSplitActivityType(undefined), false);
});

test('Wave 1 cash ledger helpers and isSecurityActivity narrow accurately', () => {
    const map = buildBehaviorMap([]);

    assert.strictEqual(isCashLedgerActivityType('DEPOSIT'), true);
    assert.strictEqual(isCashLedgerActivityType('TAX_WITHHELD'), true);
    assert.strictEqual(isCashLedgerActivityType('FX_CONVERSION'), true);
    assert.strictEqual(isCashLedgerActivityType('BUY'), false);

    assert.strictEqual(
        isSecurityActivity({ investmentId: 'inv-1', investment: { symbol: 'XEQT.TO' } }),
        true
    );
    assert.strictEqual(isSecurityActivity({ investmentId: null, investment: null }), false);
    assert.strictEqual(isSecurityActivity({ investmentId: 'inv-1', investment: null }), false);

    assert.strictEqual(resolveActivityBehavior({ type: 'DEPOSIT', investmentId: null }, map), 'CASH_IN');
    assert.strictEqual(
        resolveActivityBehavior({ type: 'DEPOSIT', investmentId: 'inv-1', investment: { symbol: 'CASH' } }, map),
        'ADD'
    );
    assert.strictEqual(resolveActivityBehavior({ type: 'WITHDRAWAL', investmentId: null }, map), 'CASH_OUT');
    assert.strictEqual(resolveActivityBehavior({ type: 'INTEREST', investmentId: null }, map), 'CASH_IN');
    assert.strictEqual(resolveActivityBehavior({ type: 'RETURN_OF_CAPITAL', investmentId: 'inv-1' }, map), 'ROC');
    assert.strictEqual(resolveActivityBehavior({ type: 'PHANTOM_DIST', investmentId: 'inv-1' }, map), 'PHANTOM_DIST');
});
