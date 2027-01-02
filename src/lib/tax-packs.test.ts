import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildCanadaTaxPack,
    buildIndiaTaxPack,
    buildTaxPackCsv,
    buildTaxPackCsvExport,
    buildUsTaxPack,
    escapeCsvCell,
    isSpecifiedForeignProperty,
} from './tax-packs.ts';
import type { RealizedDisposalEvent } from './tax-lots.ts';
import type { AccountTaxStatus, WashConflictEvent } from './tax-alpha.ts';

const baseDisposal = (overrides: Partial<RealizedDisposalEvent>): RealizedDisposalEvent => ({
    activityId: 'act-1',
    date: '2026-06-15',
    accountId: 'acc-tax',
    accountLabel: 'Taxable',
    ownerId: 'o1',
    ownerName: 'Rajat',
    symbol: 'AAPL',
    quantitySold: 10,
    proceedsNative: 2000,
    proceedsDisplay: 2000,
    costBasisRemovedNative: 1500,
    costBasisRemovedDisplay: 1500,
    realizedGainNative: 500,
    localPriceGainDisplay: 500,
    fxGainDisplay: 0,
    totalRealizedGainDisplay: 500,
    shortTermGainDisplay: 500,
    longTermGainDisplay: 0,
    holdingTerm: 'SHORT_TERM',
    methodUsed: 'CRA_ACB',
    ...overrides,
});

test('CRA T1135 excludes registered accounts and CA-domiciled ETFs, and flags 100k/250k thresholds accurately', () => {
    const meta = new Map([
        ['XEQT.TO', { symbol: 'XEQT.TO', fundDomicile: 'CA', country: 'Canada', currency: 'CAD' }],
        ['VFV.TO', { symbol: 'VFV.TO', fundDomicile: 'CA', country: 'United States', currency: 'CAD' }],
        ['ZSP.TO', { symbol: 'ZSP.TO', country: 'United States', currency: 'CAD' }], // missing fundDomicile before sync
        ['XUS.TO', { symbol: 'XUS.TO', fundDomicile: 'US', country: 'United States', currency: 'CAD' }], // explicit non-CA domicile
        ['AAPL', { symbol: 'AAPL', country: 'United States', currency: 'USD' }],
        ['SCHB', { symbol: 'SCHB', fundDomicile: 'US', country: 'United States', currency: 'USD' }],
    ]);
    assert.equal(isSpecifiedForeignProperty(meta.get('XEQT.TO'), 'XEQT.TO'), false);
    assert.equal(isSpecifiedForeignProperty(meta.get('VFV.TO'), 'VFV.TO'), false);
    assert.equal(isSpecifiedForeignProperty(meta.get('ZSP.TO'), 'ZSP.TO'), false);
    assert.equal(isSpecifiedForeignProperty(meta.get('XUS.TO'), 'XUS.TO'), true);
    assert.equal(isSpecifiedForeignProperty(meta.get('AAPL'), 'AAPL'), true);
    assert.equal(isSpecifiedForeignProperty(meta.get('SCHB'), 'SCHB'), true);

    const taxStatus = new Map<string, AccountTaxStatus>([
        ['acc-tfsa', 'TAX_FREE'],
        ['acc-rrsp', 'TAX_DEFERRED'],
        ['acc-tax', 'TAXABLE'],
    ]);

    const washConflicts: WashConflictEvent[] = [
        {
            id: 'w1',
            symbol: 'SCHB',
            severity: 'DEFERRED_ACB_ADJUSTMENT',
            lossSaleDate: '2026-08-10',
            conflictDate: '2026-08-20',
            safeRebuyDate: '2026-09-10',
            daysApart: 10,
            lossAmountDisplay: 400,
            conflictScopeLabel: 'Taxable',
            isRegisteredPermanentDenial: false,
            isAnonymized: false,
            reason: 'Repurchased within 30 days',
        },
    ];

    const packPartA = buildCanadaTaxPack({
        taxYear: 2026,
        realizedDisposals: [
            baseDisposal({ activityId: 'd1', date: '2026-08-10', symbol: 'SCHB', totalRealizedGainDisplay: -400 }),
            baseDisposal({ activityId: 'd2', date: '2026-09-01', symbol: 'AAPL', accountId: 'acc-tfsa', totalRealizedGainDisplay: 9999 }), // excluded TFSA
        ],
        washConflicts,
        accountTaxStatusById: taxStatus,
        symbolMetaBySymbol: meta,
        t1135Activities: [
            { id: 't1', date: '2026-01-10', type: 'BUY', symbol: 'XEQT.TO', accountId: 'acc-tax', quantity: 5000, costBasisDeltaCad: 200_000 }, // excluded CA ETF
            { id: 't2', date: '2026-01-10', type: 'BUY', symbol: 'AAPL', accountId: 'acc-rrsp', quantity: 1000, costBasisDeltaCad: 300_000 }, // excluded RRSP
            { id: 't3', date: '2026-02-01', type: 'BUY', symbol: 'AAPL', accountId: 'acc-tax', quantity: 600, costBasisDeltaCad: 150_000 }, // included -> Part A
            { id: 't4', date: '2026-05-01', type: 'SELL', symbol: 'AAPL', accountId: 'acc-tax', quantity: 300, costBasisDeltaCad: 0 }, // drops cost to 75k
        ],
        dividends: [{ id: 'div1', date: '2026-06-01', symbol: 'AAPL', accountId: 'acc-tax', amountDisplay: 500 }],
        registeredAccountCount: 2,
    });

    assert.equal(packPartA.t1135.filingStatus, 'PART_A_SIMPLIFIED');
    assert.equal(packPartA.t1135.peakMonthEndCostCad, 150_000);
    assert.equal(packPartA.t1135.yearEndCostCad, 75_000);
    assert.deepEqual(packPartA.t1135.excludedCanadianDomiciledSymbols, ['XEQT.TO']);
    assert.equal(packPartA.t1135.countryBreakdown[0].grossIncomeCad, 500);
    // Superficial loss denied ($400 loss becomes $0 net gain/loss); TFSA excluded
    assert.equal(packPartA.schedule3.rows.length, 1);
    assert.equal(packPartA.schedule3.rows[0].superficialLossDenied, 400);
    assert.equal(packPartA.schedule3.rows[0].netGainLoss, 0);

    // >250k => Part B Detailed
    const packPartB = buildCanadaTaxPack({
        taxYear: 2026,
        realizedDisposals: [],
        washConflicts: [],
        accountTaxStatusById: taxStatus,
        symbolMetaBySymbol: meta,
        t1135Activities: [
            { id: 'b1', date: '2026-01-10', type: 'BUY', symbol: 'AAPL', accountId: 'acc-tax', quantity: 1000, costBasisDeltaCad: 260_000 },
        ],
        dividends: [],
    });
    assert.equal(packPartB.t1135.filingStatus, 'PART_B_DETAILED');
});

test('US Form 8949 splits Short-Term/Long-Term disposals and applies Column (g) wash Code W', () => {
    const taxStatus = new Map<string, AccountTaxStatus>([['acc-tax', 'TAXABLE']]);
    const usPack = buildUsTaxPack({
        taxYear: 2026,
        realizedDisposals: [
            baseDisposal({
                activityId: 'u1',
                date: '2026-04-10',
                symbol: 'VTI',
                proceedsDisplay: 2000,
                costBasisRemovedDisplay: 1400,
                holdingTerm: 'MIXED',
                shortTermGainDisplay: -300,
                longTermGainDisplay: 900,
                totalRealizedGainDisplay: 600,
            }),
        ],
        washConflicts: [
            {
                id: 'w-us',
                symbol: 'VTI',
                severity: 'DEFERRED_ACB_ADJUSTMENT',
                lossSaleDate: '2026-04-10',
                conflictDate: '2026-04-20',
                safeRebuyDate: '2026-05-11',
                daysApart: 10,
                lossAmountDisplay: 300,
                conflictScopeLabel: 'Taxable',
                isRegisteredPermanentDenial: false,
                isAnonymized: false,
                reason: 'Wash sale',
            },
        ],
        accountTaxStatusById: taxStatus,
    });

    assert.equal(usPack.form8949.rows.length, 2);
    const stRow = usPack.form8949.rows.find((r) => r.term === 'SHORT_TERM')!;
    const ltRow = usPack.form8949.rows.find((r) => r.term === 'LONG_TERM')!;
    assert.equal(stRow.adjustmentCode, 'W');
    assert.equal(stRow.washSaleDisallowed, 300);
    assert.equal(stRow.gainLoss, 0);
    assert.equal(stRow.box, 'B');
    assert.equal(ltRow.gainLoss, 900);
    assert.equal(ltRow.box, 'E');
    // Verify exact Form 8949 identity (d) - (e) + (g) === (h) on BOTH legs and exact totals
    assert.ok(Math.abs(stRow.proceeds - stRow.costBasis + stRow.washSaleDisallowed - stRow.gainLoss) < 1e-6);
    assert.ok(Math.abs(ltRow.proceeds - ltRow.costBasis + ltRow.washSaleDisallowed - ltRow.gainLoss) < 1e-6);
    assert.ok(Math.abs(usPack.form8949.totalProceeds - 2000) < 1e-6);
    assert.ok(Math.abs(usPack.form8949.totalCostBasis - 1400) < 1e-6);
});

test('India FY Apr-Mar enforces financial-year boundary and ₹1,25,000 LTCG exemption meter', () => {
    const taxStatus = new Map<string, AccountTaxStatus>([['acc-tax', 'TAXABLE']]);
    const meta = new Map([
        ['INFY.NS', { symbol: 'INFY.NS', investmentType: 'Equity', currency: 'INR' }],
        ['BOND.NS', { symbol: 'BOND.NS', investmentType: 'BOND', currency: 'INR' }],
    ]);

    const inPack = buildIndiaTaxPack({
        taxYear: 2026, // Apr 1, 2026 – Mar 31, 2027
        realizedDisposals: [
            baseDisposal({ activityId: 'i-prev', date: '2026-03-31', symbol: 'INFY.NS', totalRealizedGainDisplay: 99999 }), // prior FY excluded
            baseDisposal({ activityId: 'i-st', date: '2026-05-10', symbol: 'INFY.NS', holdingTerm: 'SHORT_TERM', shortTermGainDisplay: 50_000, longTermGainDisplay: 0, totalRealizedGainDisplay: 50_000 }),
            baseDisposal({ activityId: 'i-lt', date: '2027-02-15', symbol: 'INFY.NS', holdingTerm: 'LONG_TERM', shortTermGainDisplay: 0, longTermGainDisplay: 200_000, totalRealizedGainDisplay: 200_000 }),
            baseDisposal({ activityId: 'i-debt', date: '2027-03-31', symbol: 'BOND.NS', holdingTerm: 'LONG_TERM', shortTermGainDisplay: 0, longTermGainDisplay: 20_000, totalRealizedGainDisplay: 20_000 }),
        ],
        accountTaxStatusById: taxStatus,
        symbolMetaBySymbol: meta,
        dividends: [
            { id: 'd1', date: '2026-03-20', symbol: 'INFY.NS', accountId: 'acc-tax', amountDisplay: 5000 }, // excluded prior FY
            { id: 'd2', date: '2026-09-10', symbol: 'INFY.NS', accountId: 'acc-tax', amountDisplay: 12000 },
        ],
    });

    assert.equal(inPack.summary.equityStcgGain, 50_000);
    assert.equal(inPack.summary.equityStcgEstimatedTax, 10_000); // 20%
    assert.equal(inPack.summary.equityLtcgGain, 200_000);
    assert.equal(inPack.summary.equityLtcgExemptionUsed, 125_000);
    assert.equal(inPack.summary.equityLtcgExemptionRemaining, 0);
    assert.equal(inPack.summary.taxableLtcgAboveExemption, 75_000);
    assert.equal(inPack.summary.equityLtcgEstimatedTax, 9375); // 12.5% of 75k
    assert.equal(inPack.summary.debtAndUlipSlabGain, 20_000);
    assert.equal(inPack.summary.dividendIncome, 12_000);
});

test('CSV export neutralizes formula injection while preserving pure numeric negative values', () => {
    assert.equal(escapeCsvCell('=CMD|"/C calc"!A0'), `"'=CMD|""/C calc""!A0"`);
    assert.equal(escapeCsvCell('+1+2'), "'+1+2");
    assert.equal(escapeCsvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)");
    assert.equal(escapeCsvCell('\tbad'), "'\tbad");
    assert.equal(escapeCsvCell('-cmd'), "'-cmd");
    assert.equal(escapeCsvCell(' -cmd'), "' -cmd");
    assert.equal(escapeCsvCell(-400.25), '-400.25');
    assert.equal(escapeCsvCell('-400.25'), '-400.25');

    const csv = buildTaxPackCsv(['Symbol', 'Formula', 'Loss'], [['AAPL', '=1+1', -123.45]]);
    assert.equal(csv, "Symbol,Formula,Loss\r\nAAPL,'=1+1,-123.45");

    const pack = buildUsTaxPack({
        taxYear: 2026,
        realizedDisposals: [baseDisposal({ symbol: '=EVIL', totalRealizedGainDisplay: -50, shortTermGainDisplay: -50 })],
        washConflicts: [],
        accountTaxStatusById: new Map([['acc-tax', 'TAXABLE']]),
    });
    const exported = buildTaxPackCsvExport(pack);
    assert.equal(exported.filename, 'ascend-irs-form-8949-2026.csv');
    assert.ok(exported.csv.includes("'=EVIL"));
});
