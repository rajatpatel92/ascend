import test from 'node:test';
import assert from 'node:assert';
import { buildBehaviorMap } from './activity-helpers.ts';
import {
    canonicalizeSymbolInput,
    computeSymbolHoldings,
    formatQuantityForInput,
    isSellActivityType,
    parseStrictActivityDate,
    parseStrictNumber,
    requiresExistingHolding,
    resolveHoldingAutofill,
    validateHoldingForActivity,
    validateLedgerNoOversell,
} from './symbol-holdings.ts';

test('requiresExistingHolding & isSellActivityType', () => {
    assert.strictEqual(requiresExistingHolding('SELL'), true);
    assert.strictEqual(requiresExistingHolding('sell'), true);
    assert.strictEqual(requiresExistingHolding('DIVIDEND'), true);
    assert.strictEqual(requiresExistingHolding('Cash Dividend'), true);
    assert.strictEqual(requiresExistingHolding('DRIP'), true);
    assert.strictEqual(requiresExistingHolding('Dividend Reinvest'), true);
    assert.strictEqual(requiresExistingHolding('BUY'), false);
    assert.strictEqual(requiresExistingHolding('TRANSFER_IN'), false);
    assert.strictEqual(requiresExistingHolding('STOCK_SPLIT'), false);

    assert.strictEqual(isSellActivityType('SELL'), true);
    assert.strictEqual(isSellActivityType('sell'), true);
    assert.strictEqual(isSellActivityType('BUY'), false);
});

test('canonicalizeSymbolInput normalizes AMFI, ULIP, and standard symbols to uppercase', () => {
    assert.strictEqual(canonicalizeSymbolInput('  aapl  '), 'AAPL');
    assert.strictEqual(canonicalizeSymbolInput('vfv.to'), 'VFV.TO');
    assert.strictEqual(canonicalizeSymbolInput('120716.amfi'), '120716.AMFI');
    assert.strictEqual(canonicalizeSymbolInput('120716.AMFI'), '120716.AMFI');
    assert.strictEqual(canonicalizeSymbolInput('ulif001010101absli123'), 'ULIF001010101ABSLI123.ULIP');
    assert.strictEqual(canonicalizeSymbolInput('   '), '');
    assert.strictEqual(canonicalizeSymbolInput(null), '');
});

test('parseStrictNumber and parseStrictActivityDate reject booleans, arrays, raw numbers, and out-of-range dates', () => {
    assert.strictEqual(parseStrictNumber(10), 10);
    assert.strictEqual(parseStrictNumber(' 42.5 '), 42.5);
    assert.strictEqual(parseStrictNumber(true), null);
    assert.strictEqual(parseStrictNumber(false), null);
    assert.strictEqual(parseStrictNumber([5]), null);
    assert.strictEqual(parseStrictNumber('10px'), null);
    assert.strictEqual(parseStrictNumber('NaN'), null);
    assert.strictEqual(parseStrictNumber('Infinity'), null);
    assert.strictEqual(parseStrictNumber(''), null);

    assert.ok(parseStrictActivityDate('2026-05-10') instanceof Date);
    assert.strictEqual(parseStrictActivityDate(123456), null);
    assert.strictEqual(parseStrictActivityDate('123456'), null);
    assert.strictEqual(parseStrictActivityDate('0001-01-01'), null);
    assert.strictEqual(parseStrictActivityDate('9999-01-01'), null);
    assert.strictEqual(parseStrictActivityDate('not-a-date'), null);
});

test('formatQuantityForInput floors at 8 decimals and strips floating-point dust', () => {
    assert.strictEqual(formatQuantityForInput(0), '');
    assert.strictEqual(formatQuantityForInput(0.000001), '');
    assert.strictEqual(formatQuantityForInput(10), '10');
    assert.strictEqual(formatQuantityForInput(0.1 + 0.2), '0.3');
    assert.strictEqual(formatQuantityForInput(12.3456789123), '12.34567891');
    assert.strictEqual(formatQuantityForInput(0.000012349), '0.00001234');
});

test('computeSymbolHoldings computes per-account holdings, splits, same-day ordering, and excludeActivityId', () => {
    const behaviorMap = buildBehaviorMap();
    const activities = [
        { id: 'a1', type: 'BUY', date: '2024-01-01', quantity: 5, accountId: 'acc-1', platformId: 'plat-1' },
        { id: 'a2', type: 'BUY', date: '2024-01-02', quantity: 3, accountId: 'acc-2', platformId: 'plat-2' },
        { id: 'a3', type: 'STOCK_SPLIT', date: '2024-06-10', quantity: 2, accountId: 'acc-1' },
        { id: 'a4', type: 'STOCK_SPLIT', date: '2024-06-10', quantity: 2, accountId: 'acc-2' },
        { id: 'a5', type: 'SELL', date: '2024-07-01', quantity: 3, accountId: 'acc-2', platformId: 'plat-2' },
    ];

    const holdings = computeSymbolHoldings(activities, behaviorMap);
    assert.strictEqual(holdings.quantity, 13);
    assert.strictEqual(holdings.unassignedQuantity, 0);
    assert.deepStrictEqual(holdings.byAccount, [
        { accountId: 'acc-1', platformId: 'plat-1', quantity: 10 },
        { accountId: 'acc-2', platformId: 'plat-2', quantity: 3 },
    ]);

    const excluded = computeSymbolHoldings(activities, behaviorMap, { excludeActivityId: 'a5' });
    assert.strictEqual(excluded.quantity, 16);
    assert.deepStrictEqual(excluded.byAccount, [
        { accountId: 'acc-1', platformId: 'plat-1', quantity: 10 },
        { accountId: 'acc-2', platformId: 'plat-2', quantity: 6 },
    ]);

    // Same-day SELL returned before BUY should still resolve ADD before REMOVE
    const sameDayHoldings = computeSymbolHoldings(
        [
            { id: 's1', type: 'SELL', date: '2024-05-01', quantity: 10, accountId: 'acc-1' },
            { id: 'b1', type: 'BUY', date: '2024-05-01', quantity: 10, accountId: 'acc-1' },
        ],
        behaviorMap
    );
    assert.strictEqual(sameDayHoldings.quantity, 0);

    // Same-day account split + global split with same ratio should not double-multiply acc-1
    const splitDedupHoldings = computeSymbolHoldings(
        [
            { id: 'b1', type: 'BUY', date: '2024-01-01', quantity: 5, accountId: 'acc-1' },
            { id: 'b2', type: 'BUY', date: '2024-01-01', quantity: 3, accountId: 'acc-2' },
            { id: 'sp1', type: 'STOCK_SPLIT', date: '2024-06-10', quantity: 2, accountId: 'acc-1' },
            { id: 'sp2', type: 'STOCK_SPLIT', date: '2024-06-10', quantity: 2, accountId: null },
        ],
        behaviorMap
    );
    assert.strictEqual(splitDedupHoldings.quantity, 16);
});

test('computeSymbolHoldings clamps exited positions with float dust to 0', () => {
    const behaviorMap = buildBehaviorMap();
    const holdings = computeSymbolHoldings(
        [
            { type: 'BUY', quantity: 0.1, accountId: 'acc-1' },
            { type: 'BUY', quantity: 0.2, accountId: 'acc-1' },
            { type: 'SELL', quantity: 0.3, accountId: 'acc-1' },
        ],
        behaviorMap
    );
    assert.strictEqual(holdings.quantity, 0);
    assert.deepStrictEqual(holdings.byAccount, []);
});

test('validateHoldingForActivity enforces portfolio, account, over-sell, and chronological checks', () => {
    const behaviorMap = buildBehaviorMap();
    const emptyHoldings = { quantity: 0, byAccount: [], unassignedQuantity: 0 };
    const heldInAcc1 = {
        quantity: 25,
        byAccount: [{ accountId: 'acc-1', platformId: 'plat-1', quantity: 25 }],
        unassignedQuantity: 0,
    };

    for (const type of ['SELL', 'DIVIDEND', 'DRIP']) {
        const noPortfolio = validateHoldingForActivity({
            symbol: 'AAPL',
            type,
            accountId: 'acc-1',
            holdings: emptyHoldings,
        });
        assert.strictEqual(noPortfolio.valid, false);
        assert.strictEqual(noPortfolio.code, 'NOT_HELD_IN_PORTFOLIO');

        const wrongAccount = validateHoldingForActivity({
            symbol: 'AAPL',
            type,
            accountId: 'acc-2',
            holdings: heldInAcc1,
        });
        assert.strictEqual(wrongAccount.valid, false);
        assert.strictEqual(wrongAccount.code, 'NOT_HELD_IN_ACCOUNT');

        const noAccountSelected = validateHoldingForActivity({
            symbol: 'AAPL',
            type,
            accountId: '',
            holdings: heldInAcc1,
        });
        assert.strictEqual(noAccountSelected.valid, false);
        assert.strictEqual(noAccountSelected.code, 'NOT_HELD_IN_ACCOUNT');
    }

    // Over-sell check
    const oversell = validateHoldingForActivity({
        symbol: 'AAPL',
        type: 'SELL',
        accountId: 'acc-1',
        holdings: heldInAcc1,
        quantity: 30,
    });
    assert.strictEqual(oversell.valid, false);
    assert.strictEqual(oversell.code, 'EXCEEDS_HELD_QUANTITY');

    // Backdated SELL before acquisition date
    const activities = [
        { id: 'b1', type: 'BUY', date: '2026-06-01', quantity: 25, accountId: 'acc-1' },
    ];
    const backdatedSell = validateHoldingForActivity({
        symbol: 'AAPL',
        type: 'SELL',
        accountId: 'acc-1',
        holdings: heldInAcc1,
        quantity: 10,
        date: '2026-01-01',
        activities,
        behaviorMap,
    });
    assert.strictEqual(backdatedSell.valid, false);
    assert.strictEqual(backdatedSell.code, 'SELL_BEFORE_HOLDING');

    // Backdated DIVIDEND before acquisition date
    const backdatedDiv = validateHoldingForActivity({
        symbol: 'AAPL',
        type: 'DIVIDEND',
        accountId: 'acc-1',
        holdings: heldInAcc1,
        date: '2026-01-01',
        activities,
        behaviorMap,
    });
    assert.strictEqual(backdatedDiv.valid, false);
    assert.strictEqual(backdatedDiv.code, 'NOT_HELD_IN_ACCOUNT');

    // Valid SELL on or after acquisition date
    const validSell = validateHoldingForActivity({
        symbol: 'AAPL',
        type: 'SELL',
        accountId: 'acc-1',
        holdings: heldInAcc1,
        quantity: 25,
        date: '2026-06-01',
        activities,
        behaviorMap,
    });
    assert.strictEqual(validSell.valid, true);

    const buyEmpty = validateHoldingForActivity({
        symbol: 'MSFT',
        type: 'BUY',
        accountId: 'acc-1',
        holdings: emptyHoldings,
    });
    assert.strictEqual(buyEmpty.valid, true);
});

test('validateLedgerNoOversell catches ADD edits that orphan or oversell downstream SELL/DIVIDEND rows', () => {
    const behaviorMap = buildBehaviorMap();
    const orphanedSell = validateLedgerNoOversell(
        [
            { id: 'b1', type: 'BUY', date: '2025-01-01', quantity: 2, accountId: 'acc-1' },
            { id: 's1', type: 'SELL', date: '2025-02-01', quantity: 10, accountId: 'acc-1' },
        ],
        behaviorMap,
        'AAPL'
    );
    assert.strictEqual(orphanedSell.valid, false);
    assert.strictEqual(orphanedSell.code, 'EXCEEDS_HELD_QUANTITY');

    const orphanedDiv = validateLedgerNoOversell(
        [
            { id: 'b1', type: 'BUY', date: '2025-01-01', quantity: 10, accountId: 'acc-2' },
            { id: 'd1', type: 'DIVIDEND', date: '2025-02-01', quantity: 10, accountId: 'acc-1' },
        ],
        behaviorMap,
        'AAPL',
        { targetAccountIds: new Set(['acc-1']) }
    );
    assert.strictEqual(orphanedDiv.valid, false);
    assert.strictEqual(orphanedDiv.code, 'NOT_HELD_IN_ACCOUNT');
});

test('resolveHoldingAutofill pre-selects single held account and fills quantity for SELL/DIVIDEND but not DRIP', () => {
    const singleAccountHoldings = {
        quantity: 12.5,
        byAccount: [
            { accountId: 'acc-1', platformId: 'plat-1', quantity: 12.5 },
            { accountId: 'acc-inactive', platformId: 'plat-1', quantity: 5 },
        ],
        unassignedQuantity: 0,
    };
    const selectable = [
        { id: 'acc-1', platformId: 'plat-1' },
        { id: 'acc-2', platformId: 'plat-2' },
    ];

    const sellSingle = resolveHoldingAutofill({
        type: 'SELL',
        accountId: '',
        holdings: singleAccountHoldings,
        selectableAccounts: selectable,
        allowAccountAutoSelect: true,
    });
    assert.deepStrictEqual(sellSingle.autoSelectAccount, { accountId: 'acc-1', platformId: 'plat-1' });
    assert.strictEqual(sellSingle.heldInAccount, 12.5);
    assert.strictEqual(sellSingle.suggestedQuantity, '12.5');

    const noAutoSelect = resolveHoldingAutofill({
        type: 'SELL',
        accountId: '',
        holdings: singleAccountHoldings,
        selectableAccounts: selectable,
        allowAccountAutoSelect: false,
    });
    assert.strictEqual(noAutoSelect.autoSelectAccount, null);
    assert.strictEqual(noAutoSelect.suggestedQuantity, null);

    const dripSingle = resolveHoldingAutofill({
        type: 'DRIP',
        accountId: '',
        holdings: singleAccountHoldings,
        selectableAccounts: selectable,
        allowAccountAutoSelect: true,
    });
    assert.deepStrictEqual(dripSingle.autoSelectAccount, { accountId: 'acc-1', platformId: 'plat-1' });
    assert.strictEqual(dripSingle.suggestedQuantity, null);

    const multiAccountHoldings = {
        quantity: 30,
        byAccount: [
            { accountId: 'acc-1', platformId: 'plat-1', quantity: 20 },
            { accountId: 'acc-2', platformId: 'plat-2', quantity: 10 },
        ],
        unassignedQuantity: 0,
    };

    const multiUnselected = resolveHoldingAutofill({
        type: 'SELL',
        accountId: '',
        holdings: multiAccountHoldings,
        selectableAccounts: selectable,
        allowAccountAutoSelect: true,
    });
    assert.strictEqual(multiUnselected.autoSelectAccount, null);
    assert.strictEqual(multiUnselected.suggestedQuantity, null);
    assert.strictEqual(multiUnselected.heldSelectableAccounts.length, 2);

    const multiSelectedAcc2 = resolveHoldingAutofill({
        type: 'SELL',
        accountId: 'acc-2',
        holdings: multiAccountHoldings,
        selectableAccounts: selectable,
        allowAccountAutoSelect: true,
    });
    assert.strictEqual(multiSelectedAcc2.autoSelectAccount, null);
    assert.strictEqual(multiSelectedAcc2.heldInAccount, 10);
    assert.strictEqual(multiSelectedAcc2.suggestedQuantity, '10');
});
