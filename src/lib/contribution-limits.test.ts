import test from 'node:test';
import assert from 'node:assert/strict';
import {
    computeOwnerContributionUsage,
    getPresetWindowDates,
    resolveActiveWindows,
    validateContributionLimitPayload,
    type AccountTypeTaxConfig
} from './contribution-limits.ts';

test('getPresetWindowDates generates calendar, RRSP, US IRA, and India FY windows', () => {
    assert.deepEqual(getPresetWindowDates(2026, 'CALENDAR'), { windowStart: '2026-01-01', windowEnd: '2026-12-31' });
    assert.deepEqual(getPresetWindowDates(2026, 'RRSP'), { windowStart: '2026-01-01', windowEnd: '2027-03-31' });
    assert.deepEqual(getPresetWindowDates(2026, 'US_IRA'), { windowStart: '2026-01-01', windowEnd: '2027-04-15' });
    assert.deepEqual(getPresetWindowDates(2026, 'INDIA_FY'), { windowStart: '2026-04-01', windowEnd: '2027-03-31' });
});

test('validateContributionLimitPayload rejects invalid years, negative amounts, and inverted windows', () => {
    assert.equal(validateContributionLimitPayload({
        taxYear: 1995, limitAmount: 7000, windowStart: '2026-01-01', windowEnd: '2026-12-31'
    }).ok, false);
    assert.equal(validateContributionLimitPayload({
        taxYear: 2026, limitAmount: -100, windowStart: '2026-01-01', windowEnd: '2026-12-31'
    }).ok, false);
    assert.equal(validateContributionLimitPayload({
        taxYear: 2026, limitAmount: '', windowStart: '2026-01-01', windowEnd: '2026-12-31'
    }).ok, false);
    assert.equal(validateContributionLimitPayload({
        taxYear: 2026, limitAmount: null, windowStart: '2026-01-01', windowEnd: '2026-12-31'
    }).ok, false);
    assert.equal(validateContributionLimitPayload({
        taxYear: 2026, limitAmount: false, windowStart: '2026-01-01', windowEnd: '2026-12-31'
    }).ok, false);
    assert.equal(validateContributionLimitPayload({
        taxYear: '2026abc', limitAmount: 7000, windowStart: '2026-01-01', windowEnd: '2026-12-31'
    }).ok, false);
    assert.equal(validateContributionLimitPayload({
        taxYear: 2026, limitAmount: 7000, windowStart: '2026-12-31', windowEnd: '2026-01-01'
    }).ok, false);

    const valid = validateContributionLimitPayload({
        taxYear: 2026, limitAmount: 32490, windowStart: '2026-01-01', windowEnd: '2027-03-31'
    });
    assert.equal(valid.ok, true);
    assert.equal(valid.data?.windowStartIso, '2026-01-01');
    assert.equal(valid.data?.windowEndIso, '2027-03-31');
});

test('WITHDRAWAL drains stale internal sell/dividend pools so future buys count as external contributions', () => {
    const accountTypeConfigs: AccountTypeTaxConfig[] = [
        {
            name: 'TFSA',
            currency: 'CAD',
            taxStatus: 'TAX_FREE',
            contributionLimits: [
                { taxYear: 2026, limitAmount: 7000, windowStart: '2026-01-01', windowEnd: '2026-12-31' }
            ]
        }
    ];
    const accounts = [{ id: 'tfsa-1', name: 'alex', type: 'TFSA', currency: 'CAD', isActive: true }];
    const activities = [
        // 2024: sell $10k then withdraw $10k -> sell pool must be drained to $0
        { type: 'SELL', quantity: 100, price: 100, fee: 0, currency: 'CAD', date: '2024-06-01', accountId: 'tfsa-1' },
        { type: 'WITHDRAWAL', quantity: 10000, price: 1, fee: 0, currency: 'CAD', date: '2024-06-10', accountId: 'tfsa-1' },
        // 2026: buy $5k -> must count as $5k used in 2026 (NOT shielded by drained 2024 sell!)
        { type: 'BUY', quantity: 50, price: 100, fee: 0, currency: 'CAD', date: '2026-03-01', accountId: 'tfsa-1' }
    ];

    const summaries = computeOwnerContributionUsage({
        activities,
        accounts,
        accountTypeConfigs,
        convertToCurrency: (amt) => amt,
        displayCurrency: 'CAD',
        asOfDate: '2026-05-01'
    });
    assert.equal(summaries[0].usedNative, 5000);
    assert.equal(summaries[0].remainingNative, 2000);
});

test('Multi-currency CAD and USD accounts sharing one AccountType config share a single canonical room bucket', () => {
    const accountTypeConfigs: AccountTypeTaxConfig[] = [
        {
            name: 'TFSA',
            currency: 'CAD',
            taxStatus: 'TAX_FREE',
            contributionLimits: [
                { taxYear: 2026, limitAmount: 7000, windowStart: '2026-01-01', windowEnd: '2026-12-31' }
            ]
        }
    ];
    const accounts = [
        { id: 'tfsa-cad', name: 'alex', type: 'TFSA', currency: 'CAD', isActive: true },
        { id: 'tfsa-usd', name: 'alex', type: 'TFSA', currency: 'USD', isActive: true }
    ];
    const activities = [
        { type: 'DEPOSIT', quantity: 3000, price: 1, fee: 0, currency: 'CAD', date: '2026-02-01', accountId: 'tfsa-cad' },
        { type: 'DEPOSIT', quantity: 2000, price: 1, fee: 0, currency: 'USD', date: '2026-03-01', accountId: 'tfsa-usd' }
    ];

    const summaries = computeOwnerContributionUsage({
        activities,
        accounts,
        accountTypeConfigs,
        convertToCurrency: (amt, from, to) => (from === 'USD' && to === 'CAD' ? amt * 1.4 : amt),
        displayCurrency: 'CAD',
        asOfDate: '2026-05-01'
    });
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].accountCurrency, 'CAD');
    assert.equal(summaries[0].usedNative, 5800); // 3000 CAD + (2000 * 1.4 = 2800 CAD)
    assert.equal(summaries[0].remainingNative, 1200);
});

test('resolveActiveWindows handles overlapping RRSP grace periods and stale-year fallback', () => {
    const rrspLimits = [
        { taxYear: 2026, limitAmount: 32000, windowStart: '2026-01-01', windowEnd: '2027-03-31' },
        { taxYear: 2027, limitAmount: 33500, windowStart: '2027-01-01', windowEnd: '2028-03-31' }
    ];

    // On Feb 15, 2027 both 2026 and 2027 RRSP windows are active (2026 sorted first)
    const overlap = resolveActiveWindows(rrspLimits, '2027-02-15');
    assert.equal(overlap.length, 2);
    assert.equal(overlap[0].taxYear, 2026);
    assert.equal(overlap[1].taxYear, 2027);
    assert.equal(overlap[0].isStaleLimit, false);

    // When only 2025 calendar limit is configured and today is 2027-05-01, projects forward and flags stale
    const stale = resolveActiveWindows([
        { taxYear: 2025, limitAmount: 7000, windowStart: '2025-01-01', windowEnd: '2025-12-31' }
    ], '2027-05-01');
    assert.equal(stale.length, 1);
    assert.equal(stale[0].isStaleLimit, true);
    assert.equal(stale[0].taxYear, 2027);
    assert.equal(stale[0].limitAmount, 7000);
});

test('computeOwnerContributionUsage calculates net external inflows per owner and ignores DRIP/transfer/rebalance sells', () => {
    const accountTypeConfigs: AccountTypeTaxConfig[] = [
        {
            name: 'TFSA',
            currency: 'CAD',
            taxStatus: 'TAX_FREE',
            contributionLimits: [
                { taxYear: 2026, limitAmount: 7000, windowStart: '2026-01-01', windowEnd: '2026-12-31' }
            ]
        }
    ];

    const accounts = [
        { id: 'alex-ws', name: 'alex', type: 'TFSA', currency: 'CAD', isActive: true },
        { id: 'alex-qt', name: 'alex', type: 'TFSA', currency: 'CAD', isActive: true },
        { id: 'jordan-ws', name: 'jordan', type: 'TFSA', currency: 'CAD', isActive: true }
    ];

    const activities = [
        // Alex earns $200 dividend, reinvests $200 DRIP -> $0 room used
        { type: 'DIVIDEND', quantity: 10, price: 20, fee: 0, currency: 'CAD', date: '2026-02-01', accountId: 'alex-ws' },
        { type: 'DRIP', quantity: 4, price: 50, fee: 0, currency: 'CAD', date: '2026-02-01', accountId: 'alex-ws' },
        // Alex transfers in $5000 -> $0 room used
        { type: 'TRANSFER_IN', quantity: 50, price: 100, fee: 0, currency: 'CAD', date: '2026-02-10', accountId: 'alex-ws' },
        // Alex sells $1500 and buys $2500 same account -> only $1000 external inflow
        { type: 'SELL', quantity: 15, price: 100, fee: 0, currency: 'CAD', date: '2026-03-01', accountId: 'alex-ws' },
        { type: 'BUY', quantity: 25, price: 100, fee: 0, currency: 'CAD', date: '2026-03-01', accountId: 'alex-ws' },
        // Alex deposits $2000 in second TFSA (same owner cap shared across accounts)
        { type: 'DEPOSIT', quantity: 2000, price: 1, fee: 0, currency: 'CAD', date: '2026-04-01', accountId: 'alex-qt' },
        // Alex withdraws $500 -> does NOT restore 2026 room
        { type: 'WITHDRAWAL', quantity: 500, price: 1, fee: 0, currency: 'CAD', date: '2026-05-01', accountId: 'alex-qt' },
        // Jordan buys $1200 in own TFSA -> independent owner cap
        { type: 'BUY', quantity: 12, price: 100, fee: 0, currency: 'CAD', date: '2026-04-15', accountId: 'jordan-ws' }
    ];

    const summaries = computeOwnerContributionUsage({
        activities,
        accounts,
        accountTypeConfigs,
        convertToCurrency: (amt) => amt,
        displayCurrency: 'CAD',
        asOfDate: '2026-06-01'
    });

    assert.equal(summaries.length, 2);
    const alex = summaries.find((s) => s.ownerName === 'alex')!;
    const jordan = summaries.find((s) => s.ownerName === 'jordan')!;

    assert.equal(alex.usedNative, 3000); // $1000 net buy + $2000 deposit
    assert.equal(alex.remainingNative, 4000);
    assert.equal(jordan.usedNative, 1200);
    assert.equal(jordan.remainingNative, 5800);
});

test('computeOwnerContributionUsage attributes Jan-Mar RRSP grace-period inflows FIFO to prior year', () => {
    const accountTypeConfigs: AccountTypeTaxConfig[] = [
        {
            name: 'RRSP',
            currency: 'CAD',
            taxStatus: 'TAX_DEFERRED',
            contributionLimits: [
                { taxYear: 2026, limitAmount: 10000, windowStart: '2026-01-01', windowEnd: '2027-03-31' },
                { taxYear: 2027, limitAmount: 12000, windowStart: '2027-01-01', windowEnd: '2028-03-31' }
            ]
        }
    ];

    const accounts = [
        { id: 'alex-rrsp', name: 'alex', type: 'RRSP', currency: 'CAD', isActive: true }
    ];

    const activities = [
        { type: 'DEPOSIT', quantity: 8000, price: 1, fee: 0, currency: 'CAD', date: '2026-09-01', accountId: 'alex-rrsp' },
        // On Feb 10, 2027: $5000 deposit finishes remaining $2000 of 2026 room, spills $3000 into 2027
        { type: 'DEPOSIT', quantity: 5000, price: 1, fee: 0, currency: 'CAD', date: '2027-02-10', accountId: 'alex-rrsp' }
    ];

    const summaries = computeOwnerContributionUsage({
        activities,
        accounts,
        accountTypeConfigs,
        convertToCurrency: (amt) => amt,
        displayCurrency: 'CAD',
        asOfDate: '2027-02-20'
    });

    // Since 2026 is now full, primary automatically advances to 2027 with $3000 used and $9000 left
    assert.equal(summaries[0].taxYear, 2027);
    assert.equal(summaries[0].usedNative, 3000);
    assert.equal(summaries[0].remainingNative, 9000);
});
