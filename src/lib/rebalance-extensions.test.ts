import test from 'node:test';
import assert from 'node:assert/strict';
import {
    allocatePlanAcrossAccounts,
    allocateTradeAcrossAccounts,
    buildEqualWeightTargets,
    classifyAccountTaxStatus,
    computeCategoryRebalancePlan,
    seedCategoryTargetsFromHoldings,
    simulateGlideStep,
    validateGlidePathSchedule,
    type CategoryTargetConfig
} from './rebalance-extensions.ts';
import { buildTaxStatusMap, type OwnerAccountTypeRoomSummary } from './contribution-limits.ts';
import type { PlannedRebalanceRow, RebalanceItem, TargetConfig } from './rebalance-planner.ts';

test('classifyAccountTaxStatus maps Canadian, US, Indian, and Taxable account types', () => {
    assert.equal(classifyAccountTaxStatus('TFSA'), 'TAX_FREE');
    assert.equal(classifyAccountTaxStatus('Roth IRA'), 'TAX_FREE');
    assert.equal(classifyAccountTaxStatus('RRSP'), 'TAX_DEFERRED');
    assert.equal(classifyAccountTaxStatus('401(k)'), 'TAX_DEFERRED');
    assert.equal(classifyAccountTaxStatus('Non-Registered'), 'TAXABLE');
    assert.equal(classifyAccountTaxStatus('Brokerage'), 'TAXABLE');
    assert.equal(classifyAccountTaxStatus('Unassigned'), 'TAXABLE');
});

test('allocateTradeAcrossAccounts prioritizes Tax-Free then Tax-Deferred before Taxable sells', () => {
    const accounts = [
        { accountId: '1', accountName: 'My Taxable', accountType: 'Non-Registered', platformName: 'Questrade', quantity: 50, value: 5000 },
        { accountId: '2', accountName: 'My TFSA', accountType: 'TFSA', platformName: 'Wealthsimple', quantity: 30, value: 3000 },
        { accountId: '3', accountName: 'My RRSP', accountType: 'RRSP', platformName: 'Questrade', quantity: 20, value: 2000 }
    ];

    // Sell $2,500 -> entirely inside TFSA, no taxable warning
    const tfsaOnlySell = allocateTradeAcrossAccounts(accounts, 'SELL', 2500, 25, false);
    assert.equal(tfsaOnlySell.hasTaxableSellWarning, false);
    assert.match(tfsaOnlySell.primaryVenueLabel || '', /My TFSA/);
    assert.equal(tfsaOnlySell.allocations[0].suggestedAction, 'SELL');
    assert.equal(tfsaOnlySell.allocations[0].suggestedValue, 2500);
    assert.equal(tfsaOnlySell.allocations[2].suggestedAction, 'HOLD');

    // Sell $6,000 -> exhausts TFSA ($3,000) + RRSP ($2,000) + spills $1,000 into Non-Registered -> triggers warning
    const spillToTaxable = allocateTradeAcrossAccounts(accounts, 'SELL', 6000, 60, false);
    assert.equal(spillToTaxable.hasTaxableSellWarning, true);
    const taxableAlloc = spillToTaxable.allocations.find((a) => a.accountName === 'My Taxable')!;
    assert.equal(taxableAlloc.suggestedAction, 'SELL');
    assert.equal(taxableAlloc.suggestedValue, 1000);
});

test('computeCategoryRebalancePlan aggregates by investmentType and splits pro-rata across constituents', () => {
    const items: RebalanceItem[] = [
        {
            symbol: 'VFV.TO',
            investmentType: 'ETF',
            currentPercent: 60,
            targetPercent: 0,
            glidePathPercent: null,
            driftPercent: 60,
            currentValue: 6000,
            targetValue: 0,
            driftValue: 6000,
            action: 'SELL',
            actionShares: 60,
            assetPrice: 100,
            assetCurrency: 'CAD'
        },
        {
            symbol: 'XEQT.TO',
            investmentType: 'ETF',
            currentPercent: 20,
            targetPercent: 0,
            glidePathPercent: null,
            driftPercent: 20,
            currentValue: 2000,
            targetValue: 0,
            driftValue: 2000,
            action: 'SELL',
            actionShares: 50,
            assetPrice: 40,
            assetCurrency: 'CAD'
        },
        {
            symbol: 'ZAG.TO',
            investmentType: 'Bond',
            currentPercent: 20,
            targetPercent: 0,
            glidePathPercent: null,
            driftPercent: 20,
            currentValue: 2000,
            targetValue: 0,
            driftValue: 2000,
            action: 'SELL',
            actionShares: 100,
            assetPrice: 20,
            assetCurrency: 'CAD'
        }
    ];

    const categoryTargets: CategoryTargetConfig[] = [
        { investmentType: 'ETF', targetPercentage: 60 },
        { investmentType: 'Bond', targetPercentage: 40 }
    ];

    const result = computeCategoryRebalancePlan(items, categoryTargets, {
        mode: 'FULL',
        newCash: 0,
        tolerancePercent: 1,
        wholeShares: false
    });

    assert.equal(result.rows.length, 2);
    const bond = result.rows.find((r) => r.investmentType === 'Bond')!;
    const etf = result.rows.find((r) => r.investmentType === 'ETF')!;

    assert.equal(bond.currentPercent, 20);
    assert.equal(bond.targetPercent, 40);
    assert.equal(bond.effectiveAction, 'BUY');
    assert.equal(bond.tradeValue, 2000);
    assert.equal(bond.constituents[0].suggestedShares, 100);

    assert.equal(etf.currentPercent, 80);
    assert.equal(etf.effectiveAction, 'SELL');
    assert.equal(etf.tradeValue, 2000);
    // Pro-rata: VFV is 75% of ETF value -> $1,500 (15 shares), XEQT is 25% -> $500 (12.5 shares)
    const vfvSub = etf.constituents.find((c) => c.symbol === 'VFV.TO')!;
    const xeqtSub = etf.constituents.find((c) => c.symbol === 'XEQT.TO')!;
    assert.equal(vfvSub.suggestedValue, 1500);
    assert.equal(vfvSub.suggestedShares, 15);
    assert.equal(xeqtSub.suggestedValue, 500);
    assert.equal(xeqtSub.suggestedShares, 12.5);

    const seeded = seedCategoryTargetsFromHoldings(items);
    assert.equal(seeded[0].investmentType, 'ETF');
    assert.equal(seeded[0].targetPercentage, 80);
    assert.equal(seeded[1].targetPercentage, 20);
});

test('buildEqualWeightTargets produces weights summing exactly to 100.0%', () => {
    const existing: TargetConfig[] = [
        { symbol: 'VFV.TO', targetPercentage: 50, yearlyDriftAdjustment: -1 }
    ];
    const eq = buildEqualWeightTargets(['VFV.TO', 'XEQT.TO', 'ZAG.TO'], existing);
    assert.equal(eq.length, 3);
    assert.equal(eq[0].yearlyDriftAdjustment, -1);
    const sum = Math.round(eq.reduce((s, t) => s + t.targetPercentage, 0) * 10) / 10;
    assert.equal(sum, 100);
});

test('validateGlidePathSchedule and simulateGlideStep check net-zero drift and project +1Y targets', () => {
    const imbalanced: TargetConfig[] = [
        { symbol: 'EQ', targetPercentage: 80, yearlyDriftAdjustment: -1.5, lastAdjustmentDate: '2026-01-15T00:00:00.000Z' },
        { symbol: 'BOND', targetPercentage: 20, yearlyDriftAdjustment: 1.0, lastAdjustmentDate: '2026-01-15T00:00:00.000Z' }
    ];

    const report = validateGlidePathSchedule(imbalanced);
    assert.equal(report.activeCount, 2);
    assert.equal(report.netAnnualDrift, -0.5);
    assert.equal(report.hasNetDriftWarning, true);
    assert.equal(report.lastAdjustedDate, '2026-01-15');
    assert.equal(report.nextAdjustmentDate, '2027-01-15');

    const sim = simulateGlideStep(imbalanced, 1);
    assert.equal(sim.simulatedTargets[0].targetPercentage, 78.5);
    assert.equal(sim.simulatedTargets[1].targetPercentage, 21.0);
    assert.equal(sim.postStepTotal, 99.5);
});

test('buildEqualWeightTargets handles large symbol counts without concentrating weight in index 0', () => {
    const symbols = Array.from({ length: 250 }, (_, i) => `SYM${i}`);
    const eq = buildEqualWeightTargets(symbols, []);
    assert.equal(eq.length, 250);
    const maxWeight = Math.max(...eq.map((t) => t.targetPercentage));
    assert.ok(maxWeight <= 0.5, `Expected equal weights around 0.4%, got max ${maxWeight}`);
    const sum = Math.round(eq.reduce((s, t) => s + t.targetPercentage, 0) * 10) / 10;
    assert.equal(sum, 100);
});

test('simulateGlideStep clamps simulated targets within [0%, 100%]', () => {
    const targets: TargetConfig[] = [
        { symbol: 'BOND', targetPercentage: 95, yearlyDriftAdjustment: 10 },
        { symbol: 'EQ', targetPercentage: 5, yearlyDriftAdjustment: -10 }
    ];
    const sim = simulateGlideStep(targets, 1);
    assert.equal(sim.simulatedTargets[0].targetPercentage, 100);
    assert.equal(sim.simulatedTargets[1].targetPercentage, 0);
});

test('computeCategoryRebalancePlan uses priceInTargetCurrency and caps SELL shares at held shares', () => {
    const items: RebalanceItem[] = [
        {
            symbol: 'AAPL',
            investmentType: 'Stock',
            currentPercent: 100,
            targetPercent: 0,
            glidePathPercent: null,
            driftPercent: 100,
            currentValue: 1400, // 10 shares @ 140 CAD (100 USD)
            targetValue: 0,
            driftValue: 0,
            action: 'HOLD',
            actionShares: 0,
            assetPrice: 100,
            priceInTargetCurrency: 140,
            assetCurrency: 'USD',
            accounts: [
                { accountId: null, accountName: 'TFSA', accountType: 'TFSA', platformName: 'WS', quantity: 10, value: 1400 }
            ]
        }
    ];
    const result = computeCategoryRebalancePlan(
        items,
        [{ investmentType: 'Stock', targetPercentage: 0 }],
        { mode: 'FULL', newCash: 0, tolerancePercent: 0, wholeShares: false }
    );
    assert.equal(result.rows[0].constituents[0].suggestedShares, 10);
    assert.equal(result.rows[0].constituents[0].suggestedValue, 1400);
});

test('classifyAccountTaxStatus prefers user-configured DB taxStatusMap over hardcoded defaults', () => {
    const map = buildTaxStatusMap([
        { name: 'HSA', currency: 'USD', taxStatus: 'TAX_FREE' },
        { name: 'TFSA', currency: 'CAD', taxStatus: 'TAXABLE' } // user override
    ]);
    assert.equal(classifyAccountTaxStatus('HSA', map, 'USD'), 'TAX_FREE');
    assert.equal(classifyAccountTaxStatus('TFSA', map, 'CAD'), 'TAXABLE');
    assert.equal(classifyAccountTaxStatus('RRSP', map, 'CAD'), 'TAX_DEFERRED'); // fallback when missing
});

test('allocatePlanAcrossAccounts uses internal sell proceeds first and auto-spills capped buys across accounts', () => {
    const eligibleAccounts = [
        { id: 'tfsa-1', name: 'alex', type: 'TFSA', currency: 'CAD', platformName: 'WS', taxStatus: 'TAX_FREE' as const },
        { id: 'rrsp-1', name: 'alex', type: 'RRSP', currency: 'CAD', platformName: 'QT', taxStatus: 'TAX_DEFERRED' as const },
        { id: 'tax-1', name: 'alex', type: 'Margin', currency: 'CAD', platformName: 'IBKR', taxStatus: 'TAXABLE' as const }
    ];

    const roomSummaries: OwnerAccountTypeRoomSummary[] = [
        {
            bucketKey: 'ALEX::TFSA::CAD',
            ownerName: 'alex',
            accountType: 'TFSA',
            accountCurrency: 'CAD',
            taxStatus: 'TAX_FREE',
            hasLimit: true,
            taxYear: 2026,
            windowStart: '2026-01-01',
            windowEnd: '2026-12-31',
            isStaleLimit: false,
            limitNative: 7000,
            usedNative: 5500,
            remainingNative: 1500,
            limitDisplay: 7000,
            usedDisplay: 5500,
            remainingDisplay: 1500,
            plannedContributionDisplay: 0,
            remainingAfterDisplay: 1500,
            isCapReached: false
        }
    ];

    const rows: PlannedRebalanceRow[] = [
        {
            symbol: 'OVER',
            currentPercent: 60,
            targetPercent: 50,
            glidePathPercent: null,
            driftPercent: 10,
            currentValue: 6000,
            targetValue: 5000,
            driftValue: 1000,
            action: 'SELL',
            actionShares: 10,
            assetPrice: 100,
            assetCurrency: 'CAD',
            priceInTargetCurrency: 100,
            effectiveAction: 'SELL',
            tradeValue: 1000,
            tradeShares: 10,
            postTradeValue: 5000,
            postTradePercent: 50,
            postTradeDriftPercent: 0,
            isOutOfBand: true,
            isUntargeted: false,
            accounts: [
                { accountId: 'tfsa-1', accountName: 'alex', accountType: 'TFSA', accountCurrency: 'CAD', taxStatus: 'TAX_FREE', platformName: 'WS', quantity: 60, value: 6000 }
            ]
        },
        {
            symbol: 'UNDER',
            currentPercent: 40,
            targetPercent: 50,
            glidePathPercent: null,
            driftPercent: -10,
            currentValue: 4000,
            targetValue: 5000,
            driftValue: -1000,
            action: 'BUY',
            actionShares: 35,
            assetPrice: 100,
            assetCurrency: 'CAD',
            priceInTargetCurrency: 100,
            effectiveAction: 'BUY',
            tradeValue: 3500,
            tradeShares: 35,
            postTradeValue: 7500,
            postTradePercent: 50,
            postTradeDriftPercent: 0,
            isOutOfBand: true,
            isUntargeted: false,
            accounts: [
                { accountId: 'tfsa-1', accountName: 'alex', accountType: 'TFSA', accountCurrency: 'CAD', taxStatus: 'TAX_FREE', platformName: 'WS', quantity: 40, value: 4000 }
            ]
        }
    ];

    const result = allocatePlanAcrossAccounts({
        rows,
        eligibleAccounts,
        roomSummaries,
        wholeShares: true,
        formatMoney: (v) => `$${v.toFixed(0)}`
    });

    // $1,000 internal proceeds from OVER sell in TFSA + $1,500 remaining TFSA room = $2,500 in TFSA
    // Remaining $1,000 auto-spills to RRSP (even though RRSP holds 0 shares of UNDER)
    const underGuidance = result.guidanceBySymbol.get('UNDER')!;
    assert.equal(underGuidance.hasContributionCapSpill, true);
    assert.equal(result.capSpillCount, 1);

    const tfsaAlloc = underGuidance.allocations.find((a) => a.accountType === 'TFSA')!;
    const rrspAlloc = underGuidance.allocations.find((a) => a.accountType === 'RRSP')!;
    assert.equal(tfsaAlloc.suggestedValue, 2500);
    assert.equal(rrspAlloc.suggestedValue, 1000);
    assert.equal(rrspAlloc.fundingSource, 'OVERFLOW');

    const postTfsaRoom = result.postPlanRoomSummaries.find((r) => r.bucketKey === 'ALEX::TFSA::CAD')!;
    assert.equal(postTfsaRoom.plannedContributionDisplay, 1500);
    assert.equal(postTfsaRoom.remainingAfterDisplay, 0);
    assert.equal(postTfsaRoom.isCapReached, true);
    // TFSA received both $1,000 internal proceeds + $1,500 new contribution -> MIXED funding badge
    assert.equal(tfsaAlloc.fundingSource, 'MIXED');
    assert.equal(tfsaAlloc.internalProceedsValue, 1000);
    assert.equal(tfsaAlloc.newContributionValue, 1500);
});

test('allocatePlanAcrossAccounts detects whole-share cap exhaustion when leftover room < 1 share', () => {
    const eligibleAccounts = [
        { id: 'tfsa-1', name: 'alex', type: 'TFSA', currency: 'CAD', platformName: 'WS', taxStatus: 'TAX_FREE' as const },
        { id: 'tax-1', name: 'alex', type: 'Margin', currency: 'CAD', platformName: 'IBKR', taxStatus: 'TAXABLE' as const }
    ];
    const roomSummaries: OwnerAccountTypeRoomSummary[] = [
        {
            bucketKey: 'ALEX::TFSA::CAD',
            ownerName: 'alex',
            accountType: 'TFSA',
            accountCurrency: 'CAD',
            taxStatus: 'TAX_FREE',
            hasLimit: true,
            taxYear: 2026,
            windowStart: '2026-01-01',
            windowEnd: '2026-12-31',
            isStaleLimit: false,
            limitNative: 7000,
            usedNative: 6450,
            remainingNative: 550, // Can buy 5 shares @ $100, leaving $50 < $100
            limitDisplay: 7000,
            usedDisplay: 6450,
            remainingDisplay: 550,
            plannedContributionDisplay: 0,
            remainingAfterDisplay: 550,
            isCapReached: false
        }
    ];
    const rows: PlannedRebalanceRow[] = [
        {
            symbol: 'ETF',
            currentPercent: 0,
            targetPercent: 100,
            glidePathPercent: null,
            driftPercent: -100,
            currentValue: 0,
            targetValue: 1000,
            driftValue: -1000,
            action: 'BUY',
            actionShares: 10,
            assetPrice: 100,
            assetCurrency: 'CAD',
            priceInTargetCurrency: 100,
            effectiveAction: 'BUY',
            tradeValue: 1000,
            tradeShares: 10,
            postTradeValue: 1000,
            postTradePercent: 100,
            postTradeDriftPercent: 0,
            isOutOfBand: true,
            isUntargeted: false,
            accounts: []
        }
    ];

    const result = allocatePlanAcrossAccounts({
        rows,
        eligibleAccounts,
        roomSummaries,
        wholeShares: true
    });
    const guidance = result.guidanceBySymbol.get('ETF')!;
    assert.equal(guidance.hasContributionCapSpill, true);
    assert.equal(result.capSpillCount, 1);
    const tfsa = guidance.allocations.find((a) => a.accountType === 'TFSA')!;
    const taxable = guidance.allocations.find((a) => a.accountType === 'Margin')!;
    assert.equal(tfsa.suggestedShares, 5);
    assert.equal(taxable.suggestedShares, 5);
    assert.equal(taxable.fundingSource, 'OVERFLOW');
});

test('allocatePlanAcrossAccounts consumes tracked idle cash as INTERNAL_CASH with $0 contribution room deducted', () => {
    const eligibleAccounts: EligibleAccountInfo[] = [
        {
            id: 'tfsa-1',
            name: 'Alex',
            type: 'TFSA',
            currency: 'CAD',
            platformName: 'Wealthsimple',
            taxStatus: 'TAX_FREE',
        },
        {
            id: 'margin-1',
            name: 'Alex',
            type: 'Margin',
            currency: 'CAD',
            platformName: 'Wealthsimple',
            taxStatus: 'TAXABLE',
        },
    ];
    const roomSummaries: OwnerAccountTypeRoomSummary[] = [
        {
            bucketKey: 'ALEX::TFSA::CAD',
            ownerName: 'Alex',
            accountType: 'TFSA',
            currency: 'CAD',
            taxStatus: 'TAX_FREE',
            taxYear: 2026,
            windowStart: '2026-01-01',
            windowEnd: '2026-12-31',
            hasLimit: true,
            limitDisplay: 7000,
            usedDisplay: 7000,
            remainingDisplay: 0, // TFSA annual room is exhausted!
            isExceeded: false,
            overlappingNextWindow: null,
        } as OwnerAccountTypeRoomSummary,
    ];
    const rows = [
        {
            symbol: 'XEQT.TO',
            currentPercent: 0,
            targetPercent: 100,
            glidePathPercent: null,
            driftPercent: -100,
            currentValue: 0,
            targetValue: 1000,
            driftValue: -1000,
            action: 'BUY',
            actionShares: 10,
            assetPrice: 100,
            assetCurrency: 'CAD',
            priceInTargetCurrency: 100,
            effectiveAction: 'BUY' as const,
            tradeValue: 1000,
            tradeShares: 10,
            postTradeValue: 1000,
            postTradePercent: 100,
            postTradeDriftPercent: 0,
            isOutOfBand: true,
            isUntargeted: false,
            accounts: [],
        },
    ];

    const result = allocatePlanAcrossAccounts({
        rows,
        eligibleAccounts,
        roomSummaries,
        idleCashByAccount: [{ accountId: 'tfsa-1', cashDisplay: 600 }],
        wholeShares: true,
    });
    const guidance = result.guidanceBySymbol.get('XEQT.TO')!;
    const tfsa = guidance.allocations.find((a) => a.accountType === 'TFSA')!;
    const taxable = guidance.allocations.find((a) => a.accountType === 'Margin')!;
    assert.equal(tfsa.suggestedShares, 6);
    assert.equal(tfsa.fundingSource, 'INTERNAL_CASH');
    assert.equal(tfsa.internalCashValue, 600);
    assert.equal(tfsa.newContributionValue, 0);
    assert.equal(taxable.suggestedShares, 4);
    assert.equal(taxable.fundingSource, 'OVERFLOW');
});

