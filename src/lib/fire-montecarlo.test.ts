import test from 'node:test';
import assert from 'node:assert/strict';
import {
    HISTORICAL_RETURNS_1926_2026,
    getMandatoryMinWithdrawalFactor,
    runFireMonteCarlo,
    type FireGuardrailStrategy,
    type FireRegime,
} from './fire-montecarlo.ts';

test('embedded historical cohort table covers 1926–2026 (101 rows)', () => {
    assert.equal(HISTORICAL_RETURNS_1926_2026.length, 101);
    assert.equal(HISTORICAL_RETURNS_1926_2026[0].year, 1926);
    assert.equal(HISTORICAL_RETURNS_1926_2026[100].year, 2026);
    const y2022 = HISTORICAL_RETURNS_1926_2026.find((r) => r.year === 2022)!;
    assert.ok(y2022.equity < -0.15 && y2022.bond < -0.1);
});

test('runFireMonteCarlo is deterministic with identical seed and completes 10,000 paths fast', () => {
    const t0 = performance.now();
    const runA = runFireMonteCarlo({
        startingBalance: 1_200_000,
        monthlyContribution: 2500,
        monthlySpend: 5500,
        equityPct: 78,
        currentAge: 38,
        retireYear: 2036,
        horizonAge: 85,
        startYear: 2027,
        paths: 10000,
        seed: 424242,
    });
    const elapsedMs = performance.now() - t0;

    const runB = runFireMonteCarlo({
        startingBalance: 1_200_000,
        monthlyContribution: 2500,
        monthlySpend: 5500,
        equityPct: 78,
        currentAge: 38,
        retireYear: 2036,
        horizonAge: 85,
        startYear: 2027,
        paths: 10000,
        seed: 424242,
    });

    assert.equal(runA.pathsRun, 10000);
    assert.equal(runA.successRatePct, runB.successRatePct);
    assert.equal(runA.terminalWealthP50, runB.terminalWealthP50);
    assert.equal(runA.terminalWealthP10, runB.terminalWealthP10);
    assert.ok(elapsedMs < 500, `Expected 10k paths < 500ms, got ${elapsedMs.toFixed(1)}ms`);
    assert.ok(runA.terminalWealthP10 <= runA.terminalWealthP50 && runA.terminalWealthP50 <= runA.terminalWealthP90);
});

test('supports all 5 regimes and all 4 withdrawal guardrails cleanly', () => {
    const regimes: FireRegime[] = ['bootstrap', '1966', '1973', '2000', '2022'];
    for (const regime of regimes) {
        const res = runFireMonteCarlo({
            startingBalance: 1_500_000,
            monthlySpend: 5000,
            equityPct: 75,
            currentAge: 45,
            retireYear: 2027,
            horizonAge: 85,
            startYear: 2027,
            mode: regime === 'bootstrap' ? 'monte_carlo' : 'regime',
            regime,
            paths: 200,
            seed: 99,
        });
        assert.equal(res.percentileSeries.length, 41);
        assert.equal(res.regimeComparisons.length, 4);
        assert.ok(Number.isFinite(res.terminalWealthP50));
    }

    const guardrails: FireGuardrailStrategy[] = ['STATIC_SWR', 'GUYTON_KLINGER', 'VPW', 'CAPE_FLOOR_CEILING'];
    for (const guardrail of guardrails) {
        const res = runFireMonteCarlo({
            startingBalance: 1_500_000,
            monthlySpend: 5000,
            equityPct: 70,
            currentAge: 50,
            retireYear: 2027,
            horizonAge: 85,
            startYear: 2027,
            mode: 'deterministic',
            guardrail,
            expectedReturnPct: 6.5,
            inflationRatePct: 2.5,
        });
        assert.ok(res.spendBandLowMonthly <= res.sustainableMonthlySpend);
        assert.ok(res.spendBandHighMonthly >= res.sustainableMonthlySpend);
    }
});

test('enforces Canada RRIF (Age 71) and US RMD (Age 73) mandatory minimums and keeps containers non-negative', () => {
    assert.equal(getMandatoryMinWithdrawalFactor(70, 'CA'), 0);
    assert.ok(Math.abs(getMandatoryMinWithdrawalFactor(71, 'CA') - 0.0528) < 1e-6);
    assert.equal(getMandatoryMinWithdrawalFactor(95, 'CA'), 0.2);

    assert.equal(getMandatoryMinWithdrawalFactor(72, 'US'), 0);
    assert.ok(Math.abs(getMandatoryMinWithdrawalFactor(73, 'US') - 1 / 26.5) < 1e-6);

    const caRes = runFireMonteCarlo({
        startingBalance: 1_200_000,
        taxContainers: { taxable: 300_000, taxDeferred: 650_000, taxFree: 250_000 },
        monthlySpend: 4500,
        equityPct: 60,
        currentAge: 65,
        retireYear: 2027,
        horizonAge: 85,
        startYear: 2027,
        mode: 'deterministic',
        drawdownOrder: 'TAXABLE_FIRST',
        jurisdiction: 'CA',
        expectedReturnPct: 6.5,
        inflationRatePct: 2.5,
    });

    assert.equal(caRes.mandatoryStartAge, 71);
    const age70 = caRes.decumulationStack.find((d) => d.age === 70)!;
    const age71 = caRes.decumulationStack.find((d) => d.age === 71)!;
    assert.equal(age70.mandatoryMinDraw, 0);
    assert.ok(age71.mandatoryMinDraw > 0);
    assert.ok(
        caRes.decumulationStack.every(
            (d) => d.taxableBalance >= 0 && d.taxDeferredBalance >= 0 && d.taxFreeBalance >= 0
        )
    );
});

test('toggling lifecycle cashflows materially impacts terminal wealth', () => {
    const base = runFireMonteCarlo({
        startingBalance: 800_000,
        monthlySpend: 4500,
        equityPct: 70,
        currentAge: 50,
        retireYear: 2027,
        horizonAge: 80,
        startYear: 2027,
        mode: 'deterministic',
        lifecycleCashflows: [
            { id: 'cpp', name: 'CPP + OAS', startYear: 2042, annualAmount: 22000, enabled: false, source: 'PENSION' },
        ],
    });
    const withPension = runFireMonteCarlo({
        startingBalance: 800_000,
        monthlySpend: 4500,
        equityPct: 70,
        currentAge: 50,
        retireYear: 2027,
        horizonAge: 80,
        startYear: 2027,
        mode: 'deterministic',
        lifecycleCashflows: [
            { id: 'cpp', name: 'CPP + OAS', startYear: 2042, annualAmount: 22000, enabled: true, source: 'PENSION' },
        ],
    });
    assert.ok(withPension.terminalWealthP50 > base.terminalWealthP50 + 200_000);
});

test('mode=regime with regime=bootstrap resolves consistently to 2000 cohort across series and tax stack', () => {
    const shared = {
        startingBalance: 1_200_000,
        taxContainers: { taxable: 400_000, taxDeferred: 600_000, taxFree: 200_000 },
        monthlySpend: 4500,
        equityPct: 75,
        currentAge: 45,
        retireYear: 2027,
        horizonAge: 80,
        startYear: 2027,
        mode: 'regime' as const,
        jurisdiction: 'CA' as const,
    };
    const fromBootstrap = runFireMonteCarlo({ ...shared, regime: 'bootstrap' });
    const explicit2000 = runFireMonteCarlo({ ...shared, regime: '2000' });

    assert.equal(fromBootstrap.regime, '2000');
    assert.equal(fromBootstrap.percentileSeries[0].regimePath, explicit2000.percentileSeries[0].regimePath);
    assert.equal(fromBootstrap.terminalWealthP50, explicit2000.terminalWealthP50);
    assert.equal(fromBootstrap.lifetimeTaxTotal, explicit2000.lifetimeTaxTotal);
    assert.equal(fromBootstrap.lifetimeTaxDragSaved, explicit2000.lifetimeTaxDragSaved);
    assert.deepEqual(fromBootstrap.decumulationStack, explicit2000.decumulationStack);
});

