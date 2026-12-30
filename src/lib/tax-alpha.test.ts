import test from 'node:test';
import assert from 'node:assert/strict';
import {
    scanTaxLossCandidates,
    scanHouseholdWashAndSuperficialEvents,
    checkProposedTradeWashHazard,
    auditAssetLocationAndFwt,
    type TaxAlphaOwnerMeta,
} from './tax-alpha.ts';
import type { OpenTaxLot, RealizedDisposalEvent } from './tax-lots.ts';

test('scanTaxLossCandidates ignores registered accounts, pools CRA_ACB, and splits Local vs FX loss', () => {
    const ownersById = new Map<string, TaxAlphaOwnerMeta>([
        [
            'o-ca',
            {
                id: 'o-ca',
                name: 'Alex',
                taxJurisdiction: 'CA',
                costBasisMethod: 'CRA_ACB',
                marginalTaxRate: 53.53,
                capitalGainsInclusion: 50,
            },
        ],
    ]);

    const openLots: OpenTaxLot[] = [
        {
            lotId: 'l1',
            sourceActivityId: 'a1',
            accountId: 'acc-taxable',
            accountLabel: 'Margin',
            ownerId: 'o-ca',
            ownerName: 'Alex',
            symbol: 'VUN.TO',
            taxBucket: 'TAXABLE',
            acquiredDate: '2025-01-10',
            originalQuantity: 100,
            remainingQuantity: 100,
            unitCostNative: 100,
            totalCostNative: 10_000,
            fxRateAtAcquisitionToDisplay: 1,
            totalCostDisplay: 10_000,
            holdingDays: 700,
            holdingTerm: 'ACB_POOLED',
            isDrip: false,
            methodUsed: 'CRA_ACB',
        },
        {
            lotId: 'l2',
            sourceActivityId: 'a2',
            accountId: 'acc-tfsa',
            accountLabel: 'TFSA',
            ownerId: 'o-ca',
            ownerName: 'Alex',
            symbol: 'VUN.TO',
            taxBucket: 'TAX_FREE',
            acquiredDate: '2025-01-10',
            originalQuantity: 50,
            remainingQuantity: 50,
            unitCostNative: 100,
            totalCostNative: 5_000,
            fxRateAtAcquisitionToDisplay: 1,
            totalCostDisplay: 5_000,
            holdingDays: 700,
            holdingTerm: 'ACB_POOLED',
            isDrip: false,
            methodUsed: 'CRA_ACB',
        },
    ];

    const res = scanTaxLossCandidates({
        openLots,
        ownersById,
        quotesBySymbol: new Map([
            [
                'VUN.TO',
                {
                    price: 80,
                    currency: 'CAD',
                    rateToDisplay: 1,
                    exDividendDate: '2027-01-15',
                },
            ],
        ]),
        proxyPairs: [
            { sourceSymbol: 'VUN.TO', proxySymbol: 'XUU.TO', jurisdiction: 'CA', reason: 'CRSP -> S&P' },
        ],
        historicalDripSymbols: new Set(['VUN.TO']),
        minLossDisplay: 250,
        asOfDate: '2026-12-30',
    });

    assert.equal(res.length, 1);
    assert.equal(res[0].quantity, 100, 'TFSA lot must NOT be included in TLH candidate');
    assert.equal(res[0].unrealizedLossDisplay, -2000);
    assert.equal(res[0].localPriceLossDisplay, -2000);
    assert.equal(res[0].fxLossDisplay, 0);
    // 2000 * 26.77% = 535.40
    assert.ok(Math.abs(res[0].estimatedTaxSavingsDisplay - 535.4) < 0.5);
    assert.equal(res[0].hasDripHazard, true);
    assert.equal(res[0].suggestedProxies[0].proxySymbol, 'XUU.TO');
});

test('scanHouseholdWashAndSuperficialEvents flags permanent TFSA denial and anonymizes spouse accounts for restricted users', () => {
    const realizedDisposals: RealizedDisposalEvent[] = [
        {
            activityId: 'sale-1',
            date: '2026-12-15',
            accountId: 'acc-alex-tax',
            accountLabel: 'Alex Margin',
            ownerId: 'o-alex',
            ownerName: 'Alex',
            symbol: 'XEQT.TO',
            quantitySold: 50,
            proceedsNative: 1500,
            proceedsDisplay: 1500,
            costBasisRemovedNative: 2000,
            costBasisRemovedDisplay: 2000,
            realizedGainNative: -500,
            localPriceGainDisplay: -500,
            fxGainDisplay: 0,
            totalRealizedGainDisplay: -500,
            shortTermGainDisplay: 0,
            longTermGainDisplay: -500,
            holdingTerm: 'ACB_POOLED',
            methodUsed: 'CRA_ACB',
        },
    ];

    const result = scanHouseholdWashAndSuperficialEvents({
        realizedDisposals,
        allHouseholdActivities: [
            {
                id: 'buy-spouse-tfsa',
                date: '2026-12-22',
                type: 'BUY',
                symbol: 'XEQT.TO',
                quantity: 20,
                accountId: 'acc-spouse-tfsa',
                accountLabel: 'Spouse Secret TFSA',
                taxStatus: 'TAX_FREE',
            },
        ],
        accountTaxStatusById: new Map([
            ['acc-alex-tax', 'TAXABLE'],
            ['acc-spouse-tfsa', 'TAX_FREE'],
        ]),
        accessibleAccountIds: new Set(['acc-alex-tax']), // Restricted user cannot see Spouse Secret TFSA!
        quotesBySymbol: new Map(),
        proxyPairs: [],
        historicalDripSymbols: new Set(),
        ownerJurisdiction: 'CA',
        asOfDate: '2026-12-30',
    });

    assert.equal(result.conflicts.length, 1);
    assert.equal(result.conflicts[0].severity, 'PERMANENT_REGISTERED_DENIAL');
    assert.equal(result.conflicts[0].isRegisteredPermanentDenial, true);
    assert.equal(result.conflicts[0].isAnonymized, true);
    assert.ok(!result.conflicts[0].conflictScopeLabel.includes('Spouse'));
    assert.ok(!result.conflicts[0].reason.includes('Spouse'));
    assert.equal(result.activeCooldowns.length, 1);
    assert.equal(result.activeCooldowns[0].safeRebuyDate, '2027-01-15');
});

test('scanHouseholdWashAndSuperficialEvents hides spouse-only tickers outside visibleSymbols while keeping anonymized conflicts for visible tickers', () => {
    const realizedDisposals: RealizedDisposalEvent[] = [
        {
            activityId: 'sale-visible',
            date: '2026-12-15',
            accountId: 'acc-alex-tax',
            accountLabel: 'Alex Margin',
            ownerId: 'o-alex',
            ownerName: 'Alex',
            symbol: 'XEQT.TO',
            quantitySold: 10,
            proceedsNative: 300,
            proceedsDisplay: 300,
            costBasisRemovedNative: 400,
            costBasisRemovedDisplay: 400,
            realizedGainNative: -100,
            localPriceGainDisplay: -100,
            fxGainDisplay: 0,
            totalRealizedGainDisplay: -100,
            shortTermGainDisplay: 0,
            longTermGainDisplay: -100,
            holdingTerm: 'ACB_POOLED',
            methodUsed: 'CRA_ACB',
        },
        {
            activityId: 'sale-spouse-only',
            date: '2026-12-18',
            accountId: 'acc-spouse-tax',
            accountLabel: 'Spouse Margin',
            ownerId: 'o-spouse',
            ownerName: 'Spouse',
            symbol: 'SPOUSEONLY',
            quantitySold: 10,
            proceedsNative: 500,
            proceedsDisplay: 500,
            costBasisRemovedNative: 800,
            costBasisRemovedDisplay: 800,
            realizedGainNative: -300,
            localPriceGainDisplay: -300,
            fxGainDisplay: 0,
            totalRealizedGainDisplay: -300,
            shortTermGainDisplay: 0,
            longTermGainDisplay: -300,
            holdingTerm: 'ACB_POOLED',
            methodUsed: 'CRA_ACB',
        },
    ];

    const res = scanHouseholdWashAndSuperficialEvents({
        realizedDisposals,
        allHouseholdActivities: [
            {
                id: 'buy-spouse-xeqt',
                date: '2026-12-20',
                type: 'BUY',
                symbol: 'XEQT.TO',
                quantity: 5,
                accountId: 'acc-spouse-tfsa',
                accountLabel: 'Spouse TFSA',
                taxStatus: 'TAX_FREE',
            },
            {
                id: 'buy-spouse-only',
                date: '2026-12-21',
                type: 'BUY',
                symbol: 'SPOUSEONLY',
                quantity: 5,
                accountId: 'acc-spouse-tfsa',
                accountLabel: 'Spouse TFSA',
                taxStatus: 'TAX_FREE',
            },
        ],
        accountTaxStatusById: new Map([
            ['acc-alex-tax', 'TAXABLE'],
            ['acc-spouse-tax', 'TAXABLE'],
            ['acc-spouse-tfsa', 'TAX_FREE'],
        ]),
        accessibleAccountIds: new Set(['acc-alex-tax']),
        visibleSymbols: new Set(['XEQT.TO']),
        quotesBySymbol: new Map([
            ['SPOUSEONLY', { price: 50, currency: 'CAD', rateToDisplay: 1, exDividendDate: '2027-01-05' }],
            ['XEQT.TO', { price: 30, currency: 'CAD', rateToDisplay: 1, exDividendDate: '2027-01-05' }],
        ]),
        proxyPairs: [],
        historicalDripSymbols: new Set(['SPOUSEONLY', 'XEQT.TO']),
        ownerJurisdiction: 'CA',
        asOfDate: '2026-12-30',
    });

    assert.deepEqual(res.activeCooldowns.map((c) => c.symbol), ['XEQT.TO']);
    assert.deepEqual(res.conflicts.map((c) => c.symbol), ['XEQT.TO']);
    assert.equal(res.conflicts[0].isAnonymized, true);
    assert.deepEqual(res.dripHazards.map((d) => d.symbol), ['XEQT.TO']);
});

test('checkProposedTradeWashHazard respects India no-statutory-wash rule', () => {
    const realizedDisposals: RealizedDisposalEvent[] = [
        {
            activityId: 'sale-in',
            date: '2026-12-20',
            accountId: 'acc-in',
            accountLabel: 'Zerodha',
            ownerId: 'o-in',
            ownerName: 'Raj',
            symbol: 'NIFTYBEES.NS',
            quantitySold: 10,
            proceedsNative: 2500,
            proceedsDisplay: 2500,
            costBasisRemovedNative: 3000,
            costBasisRemovedDisplay: 3000,
            realizedGainNative: -500,
            localPriceGainDisplay: -500,
            fxGainDisplay: 0,
            totalRealizedGainDisplay: -500,
            shortTermGainDisplay: -500,
            longTermGainDisplay: 0,
            holdingTerm: 'SHORT_TERM',
            methodUsed: 'INDIA_FIFO',
        },
    ];
    const checkIn = checkProposedTradeWashHazard({
        symbol: 'NIFTYBEES.NS',
        date: '2026-12-25',
        type: 'BUY',
        accountId: 'acc-in',
        accountTaxStatus: 'TAXABLE',
        realizedDisposals,
        accountTaxStatusById: new Map([['acc-in', 'TAXABLE']]),
        accessibleAccountIds: null,
        proxyPairs: [],
        ownerJurisdiction: 'IN',
    });
    assert.equal(checkIn.isHazard, false);
});

test('auditAssetLocationAndFwt detects CA TFSA 15% IRS leak and marks RRSP Treaty XXI optimal', () => {
    const audit = auditAssetLocationAndFwt([
        {
            symbol: 'SCHD',
            investmentType: 'ETF',
            accountId: 'a1',
            accountLabel: 'Alex TFSA',
            accountType: 'TFSA',
            taxStatus: 'TAX_FREE',
            ownerJurisdiction: 'CA',
            valueDisplay: 100_000,
            dividendYield: 0.04,
            fundDomicile: 'US',
        },
        {
            symbol: 'VTI',
            investmentType: 'ETF',
            accountId: 'a2',
            accountLabel: 'Alex RRSP',
            accountType: 'RRSP',
            taxStatus: 'TAX_DEFERRED',
            ownerJurisdiction: 'CA',
            valueDisplay: 100_000,
            dividendYield: 0.015,
            fundDomicile: 'US',
        },
    ]);

    assert.equal(audit.efficiencyScore, 50);
    // 100,000 * 0.04 * 0.15 = 600/yr leak on SCHD in TFSA
    assert.ok(Math.abs(audit.totalAnnualLeakDisplay - 600) < 0.01);
    assert.equal(audit.playbook.length, 1);
    assert.equal(audit.playbook[0].ruleCode, 'CA_TFSA_US_FWT_LEAK');
});

test('auditAssetLocationAndFwt parses canonical AllocationWeightEntry[] countryAllocations for CA wrappers', () => {
    const audit = auditAssetLocationAndFwt([
        {
            symbol: 'TEC.TO',
            investmentType: 'ETF',
            accountId: 'rrsp-1',
            accountLabel: 'Alex RRSP',
            accountType: 'RRSP',
            taxStatus: 'TAX_DEFERRED',
            ownerJurisdiction: 'CA',
            valueDisplay: 50_000,
            dividendYield: 0.01,
            countryAllocations: [{ 'United States': 0.8946 }, { Japan: 0.04 }],
        },
        {
            symbol: 'ZEA.TO',
            investmentType: 'ETF',
            accountId: 'tfsa-1',
            accountLabel: 'Alex TFSA',
            accountType: 'TFSA',
            taxStatus: 'TAX_FREE',
            ownerJurisdiction: 'CA',
            valueDisplay: 50_000,
            dividendYield: 0.03,
            countryAllocations: [
                { Japan: 0.22 },
                { 'United Kingdom': 0.14 },
                { France: 0.11 },
                { Switzerland: 0.09 },
            ],
        },
    ]);

    assert.ok(audit.efficiencyScore < 100, `Expected efficiencyScore < 100, got ${audit.efficiencyScore}`);
    assert.ok(audit.totalAnnualLeakDisplay > 0, `Expected non-zero FWT leak, got ${audit.totalAnnualLeakDisplay}`);
    const tec = audit.items.find((i) => i.symbol === 'TEC.TO');
    const zea = audit.items.find((i) => i.symbol === 'ZEA.TO');
    assert.equal(tec?.ruleCode, 'CA_WRAPPER_IN_RRSP_L1_FWT');
    assert.equal(zea?.ruleCode, 'CA_TWO_TIER_INTL_FWT');
});

