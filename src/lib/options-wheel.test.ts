import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildAssignmentActivity,
    buildOptionImportHash,
    computeRollNetCredit,
    evaluateOptionContract,
    summarizeOptionsPortfolio,
    type OptionContractRecord,
} from './options-wheel.ts';

const baseContract: OptionContractRecord = {
    id: 'opt-1',
    ownerId: 'o1',
    accountId: 'acc-1',
    underlyingSymbol: 'MSFT',
    optionType: 'PUT',
    side: 'SHORT',
    strikePrice: 400,
    expiryDate: '2027-02-19',
    contracts: 2,
    multiplier: 100,
    openPremium: 6.5,
    openFees: 12,
    closePremium: null,
    closeFees: 0,
    status: 'OPEN',
    openedAt: '2027-01-01',
    closedAt: null,
    currency: 'USD',
};

test('evaluateOptionContract calculates DTE, moneyness, collateral, and annualized wheel yield', () => {
    const asOf = new Date('2027-01-11T00:00:00.000Z');
    // OTM Safe short put (spot 445 vs strike 400)
    const otm = evaluateOptionContract(baseContract, 445, asOf);
    assert.equal(otm.shares, 200);
    assert.equal(otm.dte, 39);
    assert.equal(otm.daysHeld, 10);
    assert.equal(otm.moneyness, 'OTM Safe');
    assert.equal(otm.collateralNative, 80000);
    assert.equal(otm.openTotalPremiumNative, 1300);
    assert.equal(otm.netCreditNative, 1288);
    assert.ok(Math.abs(otm.annualizedYieldPct - (1288 / 80000) * (365 / 10) * 100) < 1e-6);

    // Near ATM short put (spot 408 vs strike 400 -> +2%)
    const atm = evaluateOptionContract(baseContract, 408, asOf);
    assert.equal(atm.moneyness, 'Near ATM');

    // ITM Assignment Risk short put (spot 390 vs strike 400)
    const itm = evaluateOptionContract(baseContract, 390, asOf);
    assert.equal(itm.moneyness, 'ITM Assignment Risk');
    assert.equal(itm.isItm, true);

    // Long call ITM Profitable
    const longCall = evaluateOptionContract({ ...baseContract, side: 'LONG', optionType: 'CALL' }, 420, asOf);
    assert.equal(longCall.moneyness, 'ITM Profitable');
    assert.equal(longCall.collateralNative, 1312); // premium + fees at risk
});

test('buildAssignmentActivity implements CRA IT-479R / IRS Pub. 550 cost-basis folding for all 4 combinations', () => {
    // 1. SHORT PUT: BUY at strike - openPremium + fees/shares
    const shortPut = buildAssignmentActivity({ ...baseContract, side: 'SHORT', optionType: 'PUT' });
    assert.equal(shortPut.activityType, 'BUY');
    assert.equal(shortPut.quantity, 200);
    // 400 - 6.50 + 12/200 = 393.56
    assert.ok(Math.abs(shortPut.effectivePricePerShare - 393.56) < 1e-6);
    assert.equal(shortPut.importHash, buildOptionImportHash('opt-1', 'ASSIGN'));

    // 2. SHORT CALL: SELL at strike + openPremium - fees/shares
    const shortCall = buildAssignmentActivity({ ...baseContract, side: 'SHORT', optionType: 'CALL' });
    assert.equal(shortCall.activityType, 'SELL');
    // 400 + 6.50 - 0.06 = 406.44
    assert.ok(Math.abs(shortCall.effectivePricePerShare - 406.44) < 1e-6);

    // 3. LONG PUT: SELL at strike - openPremium - fees/shares
    const longPut = buildAssignmentActivity({ ...baseContract, side: 'LONG', optionType: 'PUT' });
    assert.equal(longPut.activityType, 'SELL');
    // 400 - 6.50 - 0.06 = 393.44
    assert.ok(Math.abs(longPut.effectivePricePerShare - 393.44) < 1e-6);

    // 4. LONG CALL: BUY at strike + openPremium + fees/shares
    const longCall = buildAssignmentActivity({ ...baseContract, side: 'LONG', optionType: 'CALL' });
    assert.equal(longCall.activityType, 'BUY');
    // 400 + 6.50 + 0.06 = 406.56
    assert.ok(Math.abs(longCall.effectivePricePerShare - 406.56) < 1e-6);
});

test('computeRollNetCredit computes net credit and net debit accurately', () => {
    // Roll 2x short puts: close @ $2.00 + $4 fee = -$404, open next month @ $4.50 - $4 fee = +$896 -> +$492 credit
    const creditRoll = computeRollNetCredit(
        { side: 'SHORT', contracts: 2, multiplier: 100 },
        2.0,
        4,
        { side: 'SHORT', contracts: 2, multiplier: 100, openPremium: 4.5, openFees: 4 }
    );
    assert.equal(creditRoll.isNetCredit, true);
    assert.equal(creditRoll.netCreditNative, 492);

    // Debit roll
    const debitRoll = computeRollNetCredit(
        { side: 'SHORT', contracts: 1, multiplier: 100 },
        5.0,
        2,
        { side: 'SHORT', contracts: 1, multiplier: 100, openPremium: 3.0, openFees: 2 }
    );
    assert.equal(debitRoll.isNetCredit, false);
    assert.equal(debitRoll.netCreditNative, -204);
});

test('summarizeOptionsPortfolio tracks YTD realized premium (excluding ASSIGNED), collateral, and win rate', () => {
    const asOf = new Date('2027-02-01T00:00:00.000Z');
    const contracts: OptionContractRecord[] = [
        { ...baseContract, id: 'c-open', status: 'OPEN' },
        {
            ...baseContract,
            id: 'c-exp',
            status: 'EXPIRED',
            openedAt: '2027-01-02',
            closedAt: '2027-01-16',
            contracts: 1,
            openPremium: 3.0,
            openFees: 2,
        },
        {
            ...baseContract,
            id: 'c-close',
            status: 'CLOSED',
            openedAt: '2027-01-02',
            closedAt: '2027-01-20',
            contracts: 1,
            openPremium: 4.0,
            openFees: 2,
            closePremium: 1.0,
            closeFees: 2,
        },
        {
            ...baseContract,
            id: 'c-assign',
            status: 'ASSIGNED',
            openedAt: '2027-01-02',
            closedAt: '2027-01-25',
            contracts: 1,
            openPremium: 5.0,
            openFees: 2,
        },
        {
            ...baseContract,
            id: 'c-last-year',
            status: 'EXPIRED',
            openedAt: '2026-11-01',
            closedAt: '2026-12-18',
            contracts: 1,
            openPremium: 2.0,
            openFees: 1,
        },
    ];

    const evaluated = contracts.map((record) => {
        const evaluation = evaluateOptionContract(record, 445, asOf);
        return {
            record,
            evaluation,
            realizedPnlDisplay: evaluation.realizedPnlNative,
            collateralDisplay: evaluation.collateralNative,
        };
    });

    const summary = summarizeOptionsPortfolio(evaluated, asOf);
    assert.equal(summary.openCount, 1);
    assert.equal(summary.openShortPutCount, 1);
    assert.equal(summary.openCollateralDisplay, 80000);
    // YTD realized = (300-2) + (400-2-100-2) = 298 + 296 = 594 (excludes ASSIGNED and 2026!)
    assert.equal(summary.ytdRealizedPremiumDisplay, 594);
    // Closed short legs = 4 (c-exp, c-close, c-assign, c-last-year), expired worthless = 2 -> 50%
    assert.equal(summary.closedShortCount, 4);
    assert.equal(summary.expiredWorthlessCount, 2);
    assert.equal(summary.winRatePct, 50);
    assert.equal(summary.assignedCount, 1);
});
