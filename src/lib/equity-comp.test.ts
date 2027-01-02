import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildPostVestActivities,
    buildPostVestImportHash,
    buildQuarterlyWaterfall,
    buildUnvestedEquityConstituents,
    computeEsppPurchasePrice,
    computeGrantSummary,
    computeOptionSpread,
    computeSellToCover,
    computeTrancheMetrics,
    generateVestSchedule,
    sanitizeVestSchedule,
    type EquityGrantRecord,
} from './equity-comp.ts';

test('generateVestSchedule conserves exact integer share totals with cliff + quarterly vesting', () => {
    const schedule = generateVestSchedule({
        grantDate: '2026-01-15',
        totalShares: 100,
        cliffMonths: 12,
        cliffPct: 25,
        totalMonths: 48,
        frequency: 'QUARTERLY',
        idPrefix: 'rsu',
        asOfDate: new Date('2027-01-20T00:00:00.000Z'),
    });

    const total = schedule.reduce((sum, t) => sum + t.shares, 0);
    assert.equal(total, 100);
    assert.equal(schedule[0].vestDate, '2027-01-15');
    assert.equal(schedule[0].shares, 25);
    assert.equal(schedule[0].status, 'VESTED');
    assert.equal(schedule[1].status, 'UNVESTED');
    assert.equal(schedule.length, 13); // 1 cliff + 12 quarterly
});

test('generateVestSchedule handles uneven share counts without losing fractional remainder', () => {
    const schedule = generateVestSchedule({
        grantDate: '2027-01-01',
        totalShares: 10,
        cliffMonths: 0,
        totalMonths: 12,
        frequency: 'QUARTERLY',
    });
    assert.equal(schedule.length, 4);
    assert.equal(schedule.reduce((s, t) => s + t.shares, 0), 10);
});

test('computeEsppPurchasePrice applies lookback min(start, purchase) * (1 - discountPct/100)', () => {
    const rising = computeEsppPurchasePrice(412, 445, 15);
    assert.equal(rising.lookbackBase, 412);
    assert.ok(Math.abs(rising.purchasePrice - 350.2) < 1e-6);
    assert.ok(Math.abs(rising.discountPerShare - 94.8) < 1e-6);

    const falling = computeEsppPurchasePrice(412, 380, 15);
    assert.equal(falling.lookbackBase, 380);
    assert.ok(Math.abs(falling.purchasePrice - 323.0) < 1e-6);
    assert.ok(Math.abs(falling.discountPerShare - 57.0) < 1e-6);
});

test('computeOptionSpread calculates intrinsic value and clamps out-of-the-money spreads to 0', () => {
    const itm = computeOptionSpread(18, 42.5, 200);
    assert.equal(itm.inTheMoney, true);
    assert.equal(itm.spreadPerShare, 24.5);
    assert.equal(itm.totalIntrinsicValue, 4900);

    const otm = computeOptionSpread(50, 42.5, 200);
    assert.equal(otm.inTheMoney, false);
    assert.equal(otm.spreadPerShare, 0);
    assert.equal(otm.totalIntrinsicValue, 0);
});

test('computeSellToCover uses ceil withholding without floating-point overshoot', () => {
    const exact = computeSellToCover(100, 200, 42);
    assert.equal(exact.withheldShares, 42);
    assert.equal(exact.netShares, 58);
    assert.equal(exact.taxWithheldValue, 8400);
    assert.equal(exact.netValue, 11600);

    const fractional = computeSellToCover(40, 445, 42);
    // 40 * 0.42 = 16.8 -> ceil = 17
    assert.equal(fractional.withheldShares, 17);
    assert.equal(fractional.netShares, 23);
    assert.equal(fractional.grossValue, 17800);
    assert.equal(fractional.taxWithheldValue, 7565);
    assert.equal(fractional.netValue, 10235);

    const zero = computeSellToCover(40, 445, 0);
    assert.equal(zero.withheldShares, 0);
    assert.equal(zero.netShares, 40);
});

test('buildQuarterlyWaterfall aggregates RSU, ESPP, and NSO tranches across 8 quarters with FX conversion', () => {
    const grants: EquityGrantRecord[] = [
        {
            id: 'g-rsu',
            ownerId: 'o1',
            accountId: null,
            symbol: 'MSFT',
            grantType: 'RSU',
            grantName: '2025 Refresh',
            grantDate: '2025-02-15',
            totalShares: 80,
            vestedShares: 0,
            withholdingTaxPct: 42,
            currency: 'USD',
            vestSchedule: [
                { id: 't1', vestDate: '2027-02-15', shares: 40, status: 'UNVESTED' },
                { id: 't2', vestDate: '2027-05-15', shares: 40, status: 'POSTED' }, // excluded
            ],
        },
        {
            id: 'g-espp',
            ownerId: 'o1',
            accountId: null,
            symbol: 'MSFT',
            grantType: 'ESPP',
            grantName: 'H1 2027 ESPP',
            grantDate: '2027-01-01',
            totalShares: 38,
            vestedShares: 0,
            offeringStartPrice: 412,
            esppDiscountPct: 15,
            withholdingTaxPct: 0,
            currency: 'USD',
            vestSchedule: [
                { id: 'e1', vestDate: '2027-06-30', shares: 38, status: 'UNVESTED' },
            ],
        },
    ];

    const waterfall = buildQuarterlyWaterfall(grants, {
        priceBySymbol: { MSFT: 445 },
        fxToTarget: (amt, cur) => (cur === 'USD' ? amt * 1.4 : amt),
        startDate: new Date('2027-01-01T00:00:00.000Z'),
        quarters: 8,
    });

    assert.equal(waterfall.length, 8);
    assert.equal(waterfall[0].quarterKey, '2027-Q1');
    assert.equal(waterfall[0].label, 'Q1 27');
    assert.equal(waterfall[0].rsuNetValue, 23 * 445 * 1.4);
    assert.equal(waterfall[0].rsuTaxWithheld, 17 * 445 * 1.4);
    // Q2 27 has ESPP only (t2 RSU is already POSTED)
    assert.equal(waterfall[1].rsuGrossValue, 0);
    assert.ok(Math.abs(waterfall[1].esppGainValue - (445 - 412 * 0.85) * 38 * 1.4) < 1e-4);

    const summary = computeGrantSummary(grants[0], 445);
    assert.equal(summary.postedShares, 40);
    assert.equal(summary.unvestedShares, 40);
    assert.equal(summary.nextTranche?.id, 't1');
});

test('buildPostVestActivities produces deterministic importHash BUY + SELL_TAX legs', () => {
    const rsuGrant: EquityGrantRecord = {
        id: 'grant-1',
        ownerId: 'o1',
        accountId: 'acc-1',
        symbol: 'msft',
        grantType: 'RSU',
        grantName: '2025 Refresh',
        grantDate: '2025-02-15',
        totalShares: 40,
        vestedShares: 0,
        withholdingTaxPct: 42,
        currency: 'USD',
        vestSchedule: [{ id: 'tr-1', vestDate: '2027-02-15', shares: 40, status: 'VESTED' }],
    };

    const planA = buildPostVestActivities({
        grant: rsuGrant,
        tranche: rsuGrant.vestSchedule[0],
        vestFmv: 445,
    });
    const planB = buildPostVestActivities({
        grant: rsuGrant,
        tranche: rsuGrant.vestSchedule[0],
        vestFmv: 445,
    });

    assert.equal(planA.importHash, planB.importHash);
    assert.equal(planA.importHash, buildPostVestImportHash('grant-1', 'tr-1', 'BUY'));
    assert.equal(planA.activities.length, 2);
    assert.equal(planA.activities[0].type, 'BUY');
    assert.equal(planA.activities[0].quantity, 40);
    assert.equal(planA.activities[0].price, 445);
    assert.equal(planA.activities[1].type, 'SELL');
    assert.equal(planA.activities[1].quantity, 17);
    assert.equal(planA.activities[1].price, 445);
    assert.equal(planA.activities[1].importHash, buildPostVestImportHash('grant-1', 'tr-1', 'SELL_TAX'));
});

test('buildUnvestedEquityConstituents emits only unvested equity and option spread in target currency', () => {
    const grants: EquityGrantRecord[] = [
        {
            id: 'g1',
            ownerId: 'o1',
            accountId: null,
            symbol: 'MSFT',
            grantType: 'RSU',
            grantName: 'RSU',
            grantDate: '2026-01-01',
            totalShares: 100,
            vestedShares: 40,
            withholdingTaxPct: 42,
            currency: 'USD',
            vestSchedule: [
                { id: 'v1', vestDate: '2026-06-01', shares: 40, status: 'VESTED' },
                { id: 'v2', vestDate: '2027-06-01', shares: 60, status: 'UNVESTED' },
            ],
        },
        {
            id: 'g2',
            ownerId: 'o1',
            accountId: null,
            symbol: 'ACME',
            grantType: 'NSO',
            grantName: 'NSO',
            grantDate: '2026-01-01',
            totalShares: 100,
            vestedShares: 0,
            strikePrice: 20,
            withholdingTaxPct: 35,
            currency: 'USD',
            vestSchedule: [{ id: 'n1', vestDate: '2027-06-01', shares: 100, status: 'UNVESTED' }],
        },
    ];

    const constituents = buildUnvestedEquityConstituents(
        grants,
        { MSFT: 400, ACME: 30 },
        (amt, cur) => (cur === 'USD' ? amt * 1.4 : amt),
        'CAD'
    );
    assert.equal(constituents.length, 2);
    const msft = constituents.find((c) => c.symbol === 'MSFT');
    const acme = constituents.find((c) => c.symbol === 'ACME');
    assert.ok(msft && Math.abs(msft.value - 60 * 400 * 1.4) < 1e-6);
    assert.ok(acme && Math.abs(acme.value - 100 * 10 * 1.4) < 1e-6);
});

test('priceByGrantId prevents same-symbol multi-currency collision, NSO computes withheldShares, and schedule caps at 240', () => {
    const grants: EquityGrantRecord[] = [
        {
            id: 'g-usd',
            ownerId: 'o1',
            accountId: null,
            symbol: 'SHOP',
            grantType: 'RSU',
            grantName: 'US RSU',
            grantDate: '2026-01-01',
            totalShares: 10,
            vestedShares: 0,
            withholdingTaxPct: 0,
            currency: 'USD',
            vestSchedule: [{ id: 'u1', vestDate: '2027-03-01', shares: 10, status: 'UNVESTED' }],
        },
        {
            id: 'g-cad',
            ownerId: 'o1',
            accountId: null,
            symbol: 'SHOP',
            grantType: 'RSU',
            grantName: 'CA RSU',
            grantDate: '2026-01-01',
            totalShares: 10,
            vestedShares: 0,
            withholdingTaxPct: 0,
            currency: 'CAD',
            vestSchedule: [{ id: 'c1', vestDate: '2027-03-01', shares: 10, status: 'UNVESTED' }],
        },
    ];

    // USD spot = 100 USD, CAD equivalent = 140 CAD; display currency = CAD (USD * 1.4)
    const wf = buildQuarterlyWaterfall(grants, {
        priceBySymbol: { SHOP: 100 },
        priceByGrantId: { 'g-usd': 100, 'g-cad': 140 },
        fxToTarget: (amt, cur) => (cur === 'USD' ? amt * 1.4 : amt),
        startDate: new Date('2027-01-01T00:00:00.000Z'),
        quarters: 4,
    });
    // Both grants contribute 10 * 140 CAD = 1400 CAD each -> 2800 CAD total
    assert.ok(Math.abs(wf[0].rsuGrossValue - 2800) < 1e-4);

    // NSO withheldShares matches post-vest spread * tax / FMV ceil
    const nsoMetrics = computeTrancheMetrics(
        { grantType: 'NSO', strikePrice: 20, withholdingTaxPct: 40 },
        100,
        40
    );
    // spread = 2000, tax = 800, 800 / 40 = 20 shares
    assert.equal(nsoMetrics.withheldShares, 20);
    assert.equal(nsoMetrics.netShares, 80);

    // Cap sanitizeVestSchedule at 240
    const oversized = Array.from({ length: 300 }, (_, i) => ({
        id: `t-${i}`,
        vestDate: '2027-01-15',
        shares: 1,
        status: 'UNVESTED',
    }));
    assert.equal(sanitizeVestSchedule(oversized).length, 240);
});

