import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildFixedIncomeLadder,
    computeYearFraction,
    evaluateFixedIncomeInstrument,
    solveYieldToMaturity,
    summarizeFixedIncomePortfolio,
    type FixedIncomeRecord,
} from './fixed-income.ts';

test('computeYearFraction handles ACT/365, ACT/ACT leap years, and US 30/360 accurately', () => {
    assert.ok(Math.abs(computeYearFraction('2026-01-01', '2027-01-01', 'ACT/365') - 1.0) < 1e-9);
    // 2024 is a leap year (366 days)
    assert.ok(Math.abs(computeYearFraction('2024-01-01', '2025-01-01', 'ACT/ACT') - 1.0) < 1e-9);
    // Half year on 30/360
    assert.ok(Math.abs(computeYearFraction('2026-01-01', '2026-07-01', '30/360') - 0.5) < 1e-9);
});

test('evaluateFixedIncomeInstrument covers GIC, FD, TBILL, BOND, PPF, EPF, SGB and all compounding modes', () => {
    const asOf = new Date('2027-01-01T00:00:00.000Z');

    const gic: FixedIncomeRecord = {
        id: 'gic-1',
        ownerId: 'o1',
        accountId: null,
        name: 'EQ Bank 1Y GIC',
        instrumentType: 'GIC',
        issuer: 'EQ Bank',
        currency: 'CAD',
        principal: 35000,
        couponRate: 5.0,
        compounding: 'ANNUAL',
        issueDate: '2026-02-18',
        maturityDate: '2027-02-18',
        isActive: true,
    };
    const gicEval = evaluateFixedIncomeInstrument(gic, asOf);
    assert.equal(gicEval.region, 'CA');
    assert.equal(gicEval.dayCountBasis, 'ACT/365');
    assert.equal(gicEval.daysToMaturity, 48);
    assert.ok(gicEval.accruedInterestNative > 1500 && gicEval.accruedInterestNative < 1550);
    assert.ok(Math.abs(gicEval.ytmPct - 5.0) < 1e-4);

    // Discount T-Bill: pay 9750, mature at 10000 in 182 days
    const tbill: FixedIncomeRecord = {
        id: 'tb-1',
        ownerId: 'o1',
        accountId: null,
        name: '6M US T-Bill',
        instrumentType: 'TBILL',
        issuer: 'US Treasury',
        currency: 'USD',
        principal: 9750,
        faceValue: 10000,
        couponRate: 0,
        compounding: 'AT_MATURITY',
        issueDate: '2026-10-01',
        maturityDate: '2027-04-01',
        isActive: true,
    };
    const tbEval = evaluateFixedIncomeInstrument(tbill, asOf);
    assert.equal(tbEval.isDiscount, true);
    assert.equal(tbEval.region, 'US');
    assert.equal(tbEval.maturityValueNative, 10000);
    assert.ok(tbEval.accruedInterestNative > 120 && tbEval.accruedInterestNative < 130);
    assert.ok(tbEval.ytmPct > 5.0 && tbEval.ytmPct < 5.3);

    // Par bond yields exact coupon rate
    const bond: FixedIncomeRecord = {
        id: 'bd-1',
        ownerId: 'o1',
        accountId: null,
        name: 'US Corp Bond',
        instrumentType: 'BOND',
        issuer: 'Apple Inc',
        currency: 'USD',
        principal: 10000,
        faceValue: 10000,
        couponRate: 6.0,
        compounding: 'SEMI_ANNUAL',
        issueDate: '2026-01-01',
        maturityDate: '2031-01-01',
        isActive: true,
    };
    const bondEval = evaluateFixedIncomeInstrument(bond, asOf);
    assert.equal(bondEval.dayCountBasis, '30/360');
    assert.ok(Math.abs(bondEval.ytmPct - 6.0) < 1e-5);

    // India PPF, EPF, SGB, FD with compounding modes
    const fdQ: FixedIncomeRecord = {
        id: 'fd-1',
        ownerId: 'o1',
        accountId: null,
        name: 'HDFC NRE FD',
        instrumentType: 'FD',
        issuer: 'HDFC',
        currency: 'INR',
        principal: 500000,
        couponRate: 7.0,
        compounding: 'QUARTERLY',
        issueDate: '2026-01-01',
        maturityDate: '2028-01-01',
        isActive: true,
        accountType: 'NRE',
    };
    const fdEval = evaluateFixedIncomeInstrument(fdQ, asOf);
    assert.equal(fdEval.region, 'IN');
    assert.equal(fdEval.resolvedTaxTag, 'NRE Exempt');
    assert.ok(fdEval.ytmPct > 7.18 && fdEval.ytmPct < 7.2); // (1 + 0.07/4)^4 - 1 = 7.1859%

    const ppf: FixedIncomeRecord = {
        ...fdQ,
        id: 'ppf-1',
        name: 'India PPF',
        instrumentType: 'PPF',
        couponRate: 7.1,
        compounding: 'MONTHLY',
        accountType: null,
    };
    const ppfEval = evaluateFixedIncomeInstrument(ppf, asOf);
    assert.equal(ppfEval.resolvedTaxTag, 'PPF EEE');
    assert.ok(ppfEval.ytmPct > 7.3 && ppfEval.ytmPct < 7.4);

    const epfSimple: FixedIncomeRecord = {
        ...fdQ,
        id: 'epf-1',
        name: 'India EPF',
        instrumentType: 'EPF',
        couponRate: 8.25,
        compounding: 'SIMPLE',
        maturityDate: '2027-01-01',
        accountType: null,
    };
    const epfEval = evaluateFixedIncomeInstrument(epfSimple, asOf);
    assert.equal(epfEval.isMatured, true);
    assert.equal(epfEval.resolvedTaxTag, 'EPF Tax-Deferred');
    assert.ok(Math.abs(epfEval.accruedInterestNative - 41250) < 1e-4);

    const sgb: FixedIncomeRecord = {
        ...fdQ,
        id: 'sgb-1',
        name: 'RBI SGB 2029',
        instrumentType: 'SGB',
        couponRate: 2.5,
        compounding: 'SEMI_ANNUAL',
        maturityDate: '2029-01-01',
        accountType: null,
    };
    const sgbEval = evaluateFixedIncomeInstrument(sgb, asOf);
    assert.equal(sgbEval.resolvedTaxTag, 'SGB Maturity Exempt');
    assert.ok(Math.abs(sgbEval.annualInterestNative - 12500) < 1e-4);
});

test('solveYieldToMaturity converges within 1e-7 for discount and premium coupon bonds and safe edge cases', () => {
    // 5-year 5% semi-annual bond bought at discount (950 for 1000 face) -> YTM > 5%
    const discYtm = solveYieldToMaturity({
        principal: 950,
        faceValue: 1000,
        couponRatePct: 5,
        compounding: 'SEMI_ANNUAL',
        instrumentType: 'BOND',
        issueDate: '2027-01-01',
        maturityDate: '2032-01-01',
        dayCountBasis: '30/360',
    });
    assert.ok(discYtm > 6.1 && discYtm < 6.25, `Unexpected discount YTM: ${discYtm}`);

    // Premium bond (1050 for 1000 face) -> YTM < 5%
    const premYtm = solveYieldToMaturity({
        principal: 1050,
        faceValue: 1000,
        couponRatePct: 5,
        compounding: 'SEMI_ANNUAL',
        instrumentType: 'BOND',
        issueDate: '2027-01-01',
        maturityDate: '2032-01-01',
        dayCountBasis: '30/360',
    });
    assert.ok(premYtm > 3.8 && premYtm < 3.95, `Unexpected premium YTM: ${premYtm}`);

    // Edge cases: zero principal, matured date, zero coupon
    assert.equal(
        solveYieldToMaturity({
            principal: 0,
            couponRatePct: 5,
            compounding: 'ANNUAL',
            instrumentType: 'GIC',
            issueDate: '2026-01-01',
            maturityDate: '2027-01-01',
        }),
        0
    );
    assert.equal(
        solveYieldToMaturity({
            principal: 10000,
            couponRatePct: 4.5,
            compounding: 'ANNUAL',
            instrumentType: 'GIC',
            issueDate: '2027-01-01',
            maturityDate: '2027-01-01',
        }),
        4.5
    );
});

test('buildFixedIncomeLadder buckets 12M, 24M, and 60M cashflows without double-counting coupons', () => {
    const asOf = new Date('2027-01-01T00:00:00.000Z');
    const records: FixedIncomeRecord[] = [
        {
            id: 'gic-feb',
            ownerId: 'o1',
            accountId: null,
            name: 'EQ GIC',
            instrumentType: 'GIC',
            issuer: 'EQ Bank',
            currency: 'CAD',
            principal: 35000,
            couponRate: 5,
            compounding: 'ANNUAL',
            issueDate: '2026-02-15',
            maturityDate: '2027-02-15',
            isActive: true,
        },
        {
            id: 'bond-semi',
            ownerId: 'o1',
            accountId: null,
            name: 'US Bond',
            instrumentType: 'BOND',
            issuer: 'Treasury',
            currency: 'USD',
            principal: 10000,
            faceValue: 10000,
            couponRate: 4,
            compounding: 'SEMI_ANNUAL',
            issueDate: '2026-09-01',
            maturityDate: '2028-09-01',
            isActive: true,
        },
    ];

    const fx = (amt: number, cur: string) => (cur === 'USD' ? amt * 1.4 : amt);
    const l12 = buildFixedIncomeLadder(records, { horizonMonths: 12, asOfDate: asOf, fxToTarget: fx });
    assert.equal(l12.buckets.length, 12);
    // Feb 2027 bucket has GIC maturity principal 35,000 + interest 1,750
    const feb = l12.buckets.find((b) => b.bucketKey === '2027-02')!;
    assert.equal(feb.principalMaturing, 35000);
    assert.ok(Math.abs(feb.couponInterest - 1750) < 1e-3);
    // Mar & Sep 2027 have semi-annual bond coupons of 200 USD * 1.4 = 280 CAD
    const mar = l12.buckets.find((b) => b.bucketKey === '2027-03')!;
    assert.ok(Math.abs(mar.couponInterest - 280) < 1e-3);
    const sep = l12.buckets.find((b) => b.bucketKey === '2027-09')!;
    assert.ok(Math.abs(sep.couponInterest - 280) < 1e-3);

    const l24 = buildFixedIncomeLadder(records, { horizonMonths: 24, asOfDate: asOf, fxToTarget: fx });
    assert.equal(l24.buckets.length, 8);
    // Bond matures Q3 2028: principal 14,000 CAD + final coupon 280 CAD
    const q328 = l24.buckets.find((b) => b.bucketKey === '2028-Q3')!;
    assert.ok(Math.abs(q328.principalMaturing - 14000) < 1e-3);
    assert.ok(Math.abs(q328.couponInterest - 280) < 1e-3);

    const l60 = buildFixedIncomeLadder(records, { horizonMonths: 60, asOfDate: asOf, fxToTarget: fx });
    assert.equal(l60.buckets.length, 5);

    const summary = summarizeFixedIncomePortfolio(
        records.map((record) => {
            const valuation = evaluateFixedIncomeInstrument(record, asOf);
            return {
                record,
                valuation,
                principalDisplay: fx(record.principal, record.currency),
                accruedDisplay: fx(valuation.accruedInterestNative, record.currency),
                cleanValueDisplay: fx(valuation.cleanValueNative, record.currency),
                annualInterestDisplay: fx(valuation.annualInterestNative, record.currency),
            };
        })
    );
    assert.equal(summary.activeCount, 2);
    assert.equal(summary.maturingNext90DaysCount, 1);
    assert.equal(summary.maturingNext90DaysDisplay, 35000);
    assert.equal(summary.nextMaturing?.id, 'gic-feb');
});

test('non-par coupon bond and T-Bill mature at faceValue in ladder and 90-day summary', () => {
    const asOf = new Date('2027-01-01T00:00:00.000Z');
    const records: FixedIncomeRecord[] = [
        {
            id: 'bond-disc',
            ownerId: 'o1',
            accountId: null,
            name: 'Discount Bond',
            instrumentType: 'BOND',
            issuer: 'Gov',
            currency: 'USD',
            principal: 9500,
            faceValue: 10000,
            couponRate: 4,
            compounding: 'SEMI_ANNUAL',
            issueDate: '2026-08-01',
            maturityDate: '2027-02-01',
            isActive: true,
        },
        {
            id: 'bond-prem',
            ownerId: 'o1',
            accountId: null,
            name: 'Premium Bond',
            instrumentType: 'BOND',
            issuer: 'Corp',
            currency: 'USD',
            principal: 10500,
            faceValue: 10000,
            couponRate: 6,
            compounding: 'SEMI_ANNUAL',
            issueDate: '2026-09-01',
            maturityDate: '2027-03-01',
            isActive: true,
        },
        {
            id: 'tbill-90',
            ownerId: 'o1',
            accountId: null,
            name: '3M T-Bill',
            instrumentType: 'TBILL',
            issuer: 'US Treasury',
            currency: 'USD',
            principal: 9850,
            faceValue: 10000,
            couponRate: 0,
            compounding: 'AT_MATURITY',
            issueDate: '2026-12-15',
            maturityDate: '2027-03-15',
            isActive: true,
        },
    ];

    const fx = (amt: number) => amt;
    const ladder = buildFixedIncomeLadder(records, { horizonMonths: 12, asOfDate: asOf, fxToTarget: fx });
    const feb = ladder.buckets.find((b) => b.bucketKey === '2027-02')!;
    const mar = ladder.buckets.find((b) => b.bucketKey === '2027-03')!;

    assert.equal(feb.principalMaturing, 10000);
    assert.ok(Math.abs(feb.couponInterest - 200) < 1e-4);
    assert.equal(mar.principalMaturing, 19850); // 10000 bond redemption + 9850 T-Bill principal
    assert.ok(Math.abs(mar.couponInterest - 450) < 1e-4); // 300 bond coupon + 150 T-Bill discount

    const summary = summarizeFixedIncomePortfolio(
        records.map((record) => {
            const valuation = evaluateFixedIncomeInstrument(record, asOf);
            return {
                record,
                valuation,
                principalDisplay: record.principal,
                accruedDisplay: valuation.accruedInterestNative,
                cleanValueDisplay: valuation.cleanValueNative,
                annualInterestDisplay: valuation.annualInterestNative,
            };
        })
    );
    assert.equal(summary.maturingNext90DaysCount, 3);
    assert.equal(summary.maturingNext90DaysDisplay, 30000);
    assert.equal(summary.nextMaturing?.valueDisplay, 10000);
});

