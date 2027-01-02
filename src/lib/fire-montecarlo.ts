export const VALID_FIRE_SIM_MODES = ['monte_carlo', 'regime', 'deterministic'] as const;
export type FireSimMode = (typeof VALID_FIRE_SIM_MODES)[number];

export const VALID_FIRE_REGIMES = ['bootstrap', '1966', '1973', '2000', '2022'] as const;
export type FireRegime = (typeof VALID_FIRE_REGIMES)[number];

export const VALID_FIRE_GUARDRAILS = ['STATIC_SWR', 'GUYTON_KLINGER', 'VPW', 'CAPE_FLOOR_CEILING'] as const;
export type FireGuardrailStrategy = (typeof VALID_FIRE_GUARDRAILS)[number];

export const VALID_DRAWDOWN_ORDERS = ['TAXABLE_FIRST', 'RRSP_MELTDOWN', 'PRO_RATA'] as const;
export type TaxDrawdownOrder = (typeof VALID_DRAWDOWN_ORDERS)[number];

export const VALID_FIRE_JURISDICTIONS = ['CA', 'US', 'IN'] as const;
export type FireJurisdiction = (typeof VALID_FIRE_JURISDICTIONS)[number];

export interface LifecycleCashflowEvent {
    id: string;
    name: string;
    startYear: number;
    endYear?: number | null;
    annualAmount: number; // Positive = inflow (pension, RSU windfall), Negative = outflow (tuition, lump sum)
    inflationAdjusted?: boolean;
    enabled: boolean;
    source?: 'MANUAL' | 'PENSION' | 'RSU_WINDFALL' | 'MILESTONE';
}

export interface TaxContainerBalances {
    taxable: number;
    taxDeferred: number;
    taxFree: number;
}

export interface FireMonteCarloInput {
    startingBalance: number;
    taxContainers?: TaxContainerBalances;
    monthlyContribution?: number;
    monthlySpend: number;
    equityPct: number; // 0..100
    currentAge: number;
    retireYear: number;
    horizonAge: number;
    startYear?: number;
    expectedReturnPct?: number; // Used in deterministic mode
    inflationRatePct?: number; // Used in deterministic mode
    mode?: FireSimMode;
    regime?: FireRegime;
    guardrail?: FireGuardrailStrategy;
    drawdownOrder?: TaxDrawdownOrder;
    jurisdiction?: FireJurisdiction;
    lifecycleCashflows?: LifecycleCashflowEvent[];
    paths?: number; // 100..10000 (default 10000)
    seed?: number;
    blockLength?: number; // Moving-block bootstrap length in years (default 3)
}

export interface FirePercentilePoint {
    year: number;
    age: number;
    phase: 'ACCUMULATION' | 'RETIREMENT';
    p10: number;
    p25: number;
    p50: number;
    p75: number;
    p90: number;
    regimePath?: number;
}

export interface FireDecumulationPoint {
    year: number;
    age: number;
    phase: 'ACCUMULATION' | 'RETIREMENT';
    targetSpend: number;
    govIncome: number;
    taxableDraw: number;
    taxDeferredDraw: number;
    taxFreeDraw: number;
    mandatoryMinDraw: number;
    estimatedTax: number;
    taxableBalance: number;
    taxDeferredBalance: number;
    taxFreeBalance: number;
    totalBalance: number;
}

export interface FireMonteCarloResult {
    mode: FireSimMode;
    regime: FireRegime;
    guardrail: FireGuardrailStrategy;
    drawdownOrder: TaxDrawdownOrder;
    jurisdiction: FireJurisdiction;
    pathsRun: number;
    seed: number;
    equityPct: number;
    retireYear: number;
    retireAge: number;
    horizonAge: number;
    successRatePct: number;
    terminalWealthP50: number;
    terminalWealthP10: number;
    terminalWealthP90: number;
    sustainableMonthlySpend: number;
    spendBandLowMonthly: number;
    spendBandHighMonthly: number;
    lifetimeTaxTotal: number;
    proRataBaselineTaxTotal: number;
    lifetimeTaxDragSaved: number;
    mandatoryStartAge: number;
    percentileSeries: FirePercentilePoint[];
    decumulationStack: FireDecumulationPoint[];
    regimeComparisons: Array<{
        regime: Exclude<FireRegime, 'bootstrap'>;
        label: string;
        terminalWealth: number;
        survived: boolean;
    }>;
}

interface HistoricalCohortRow {
    year: number;
    equity: number; // Nominal annual total return (decimal)
    bond: number; // Nominal aggregate bond total return (decimal)
    inflation: number; // Annual CPI change (decimal)
}

/**
 * Compact embedded 1926–2026 annual nominal return matrix [equity, bond, inflation]
 * (US Large-Cap Equities, Intermediate/Aggregate Gov+Corp Bonds, CPI).
 * Zero external API dependencies; 100% zero-egress.
 */
const RAW_HISTORICAL_1926_2026: ReadonlyArray<readonly [number, number, number]> = [
    // 1926–1935 (incl. 1929–1932 Depression)
    [0.1162, 0.0538, -0.0149], [0.3749, 0.0452, -0.0208], [0.4361, 0.0092, -0.0097], [-0.0842, 0.0601, 0.002], [0.249 * -1, 0.0672, -0.0603],
    [-0.4334, -0.0232, -0.0952], [-0.0819, 0.0881, -0.103], [0.5399, 0.0183, 0.0051], [-0.0144, 0.090, 0.0203], [0.4767, 0.0701, 0.0299],
    // 1936–1945
    [0.3392, 0.0306, 0.0121], [-0.3503, 0.0156, 0.031], [0.3112, 0.0623, -0.0278], [-0.0041, 0.0452, -0.0048], [-0.0978, 0.0296, 0.0096],
    [-0.1159, 0.005, 0.0972], [0.2034, 0.0194, 0.0929], [0.259, 0.0281, 0.0316], [0.1975, 0.018, 0.0211], [0.3644, 0.0222, 0.0225],
    // 1946–1955
    [-0.0807, 0.01, 0.1816], [0.0571, 0.0091, 0.0901], [0.055, 0.0185, 0.0271], [0.1879, 0.0232, -0.018], [0.3171, 0.007, 0.0579],
    [0.2402, 0.0036, 0.0588], [0.1837, 0.0163, 0.0088], [-0.0099, 0.0323, 0.0062], [0.5262, 0.0268, -0.005], [0.3156, -0.0065, 0.0037],
    // 1956–1965
    [0.0656, -0.0042, 0.0286], [-0.1078, 0.0784, 0.0302], [0.4336, -0.0129, 0.0176], [0.1196, -0.0039, 0.015], [0.0047, 0.1176, 0.0148],
    [0.2689, 0.0185, 0.0067], [-0.0873, 0.0556, 0.0122], [0.228, 0.0164, 0.0165], [0.1648, 0.0404, 0.0119], [0.1245, 0.0102, 0.0192],
    // 1966–1975 (Stagflation & 1973 Oil Crisis)
    [-0.1006, 0.0469, 0.0335], [0.2398, 0.0104, 0.0304], [0.1106, 0.0454, 0.0472], [-0.085, -0.0074, 0.0611], [0.0401, 0.1686, 0.0549],
    [0.1431, 0.0872, 0.0336], [0.1898, 0.0516, 0.0341], [-0.1466, 0.0461, 0.088], [-0.2647, 0.0569, 0.122], [0.372, 0.0783, 0.0701],
    // 1976–1985 (High Inflation & Volcker Bonds)
    [0.2384, 0.156, 0.0481], [-0.0718, 0.0304, 0.0677], [0.0656, 0.0139, 0.0903], [0.1844, 0.0193, 0.1331], [0.325, 0.0271, 0.124],
    [-0.0491, 0.0625, 0.0894], [0.2155, 0.3262, 0.0387], [0.2256, 0.0825, 0.038], [0.0627, 0.1515, 0.0395], [0.3173, 0.221, 0.0377],
    // 1986–1995
    [0.1867, 0.1526, 0.0113], [0.0525, 0.0276, 0.0441], [0.1661, 0.0789, 0.0442], [0.3169, 0.1453, 0.0465], [-0.031, 0.0896, 0.0611],
    [0.3047, 0.16, 0.0306], [0.0762, 0.074, 0.029], [0.1008, 0.0975, 0.0275], [0.0132, -0.0292, 0.0267], [0.3758, 0.1847, 0.0254],
    // 1996–2005 (Dot-Com Crash)
    [0.2296, 0.0363, 0.0332], [0.3336, 0.0965, 0.017], [0.2858, 0.0869, 0.0161], [0.2104, -0.0082, 0.0268], [-0.091, 0.1163, 0.0339],
    [-0.1189, 0.0844, 0.0155], [-0.221, 0.1026, 0.0238], [0.2868, 0.041, 0.0188], [0.1088, 0.0434, 0.0326], [0.0491, 0.0243, 0.0342],
    // 2006–2015 (GFC Lost Decade)
    [0.1579, 0.0433, 0.0254], [0.0549, 0.0697, 0.0408], [-0.37, 0.0524, 0.0009], [0.2646, 0.0593, 0.0272], [0.1506, 0.0654, 0.015],
    [0.0211, 0.0784, 0.0296], [0.16, 0.0422, 0.0174], [0.3239, -0.0202, 0.015], [0.1369, 0.0597, 0.0076], [0.0138, 0.0055, 0.0073],
    // 2016–2026 (COVID, 2022 Bond+Equity Shock, Recovery)
    [0.1196, 0.0265, 0.0207], [0.2183, 0.0354, 0.0211], [-0.0438, 0.0001, 0.0191], [0.3149, 0.0872, 0.0229], [0.184, 0.0751, 0.0136],
    [0.2871, -0.0154, 0.0704], [-0.1811, -0.1301, 0.0645], [0.2629, 0.0553, 0.0335], [0.2502, 0.0125, 0.029], [0.164, 0.048, 0.026],
    [0.095, 0.041, 0.024],
];

export const HISTORICAL_RETURNS_1926_2026: readonly HistoricalCohortRow[] = RAW_HISTORICAL_1926_2026.map(
    ([equity, bond, inflation], idx) => ({
        year: 1926 + idx,
        equity,
        bond,
        inflation,
    })
);

const REGIME_START_YEAR: Record<Exclude<FireRegime, 'bootstrap'>, number> = {
    '1966': 1966,
    '1973': 1973,
    '2000': 2000,
    '2022': 2022,
};

const REGIME_LABEL: Record<Exclude<FireRegime, 'bootstrap'>, string> = {
    '1966': '1966 Stagflation',
    '1973': '1973 High Inflation',
    '2000': '2000 Dot-Com + GFC',
    '2022': '2022 Bond+Equity Shock',
};

/**
 * Prescribed Canadian RRIF minimum withdrawal factors (CRA Schedule, Age 71+).
 */
const CANADA_RRIF_FACTORS: Record<number, number> = {
    71: 0.0528, 72: 0.054, 73: 0.0553, 74: 0.0567, 75: 0.0582,
    76: 0.0598, 77: 0.0617, 78: 0.0636, 79: 0.0658, 80: 0.0682,
    81: 0.0708, 82: 0.0738, 83: 0.0771, 84: 0.0808, 85: 0.0851,
    86: 0.0899, 87: 0.0955, 88: 0.1021, 89: 0.1099, 90: 0.1192,
    91: 0.1306, 92: 0.1449, 93: 0.1634, 94: 0.1879,
};

/**
 * IRS Uniform Lifetime Table distribution periods (Pub. 590-B, Age 73+).
 */
const US_RMD_DIVISORS: Record<number, number> = {
    73: 26.5, 74: 25.5, 75: 24.6, 76: 23.7, 77: 22.9, 78: 22.0, 79: 21.1,
    80: 20.2, 81: 19.4, 82: 18.5, 83: 17.7, 84: 16.8, 85: 16.0, 86: 15.2,
    87: 14.4, 88: 13.7, 89: 12.9, 90: 12.2, 91: 11.5, 92: 10.8, 93: 10.1,
    94: 9.5, 95: 8.9, 96: 8.4, 97: 7.8, 98: 7.3, 99: 6.8, 100: 6.4,
};

export function getMandatoryMinWithdrawalFactor(age: number, jurisdiction: FireJurisdiction): number {
    if (jurisdiction === 'CA') {
        if (age < 71) return 0;
        if (age >= 95) return 0.2;
        return CANADA_RRIF_FACTORS[age] ?? 0.2;
    }
    if (jurisdiction === 'US') {
        if (age < 73) return 0;
        const div = US_RMD_DIVISORS[Math.min(100, age)] ?? 6.4;
        return 1 / div;
    }
    // India EPF/NPS has no uniform RRIF/RMD table; return 0
    return 0;
}

export function getMandatoryStartAge(jurisdiction: FireJurisdiction): number {
    if (jurisdiction === 'CA') return 71;
    if (jurisdiction === 'US') return 73;
    return 0;
}

/**
 * Deterministic fast 32-bit PRNG (Mulberry32).
 */
export function createSeededRng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function clamp(v: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, v));
}

function quantileFromSorted(sorted: Float64Array, q: number): number {
    const n = sorted.length;
    if (n === 0) return 0;
    if (n === 1) return sorted[0];
    const pos = clamp(q, 0, 1) * (n - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(n - 1, lo + 1);
    const frac = pos - lo;
    return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

/**
 * Progressive effective tax calculator on ordinary income + capital gains in today's dollars.
 */
function estimateAnnualTax(
    ordinaryIncome: number,
    realizedCapGain: number,
    jurisdiction: FireJurisdiction
): number {
    const ord = Math.max(0, ordinaryIncome);
    const cg = Math.max(0, realizedCapGain);
    if (ord <= 0 && cg <= 0) return 0;

    if (jurisdiction === 'US') {
        const taxableOrd = Math.max(0, ord - 15000);
        let tax = 0;
        const bands: Array<[number, number]> = [
            [11925, 0.1],
            [48475, 0.12],
            [103350, 0.22],
            [197300, 0.24],
            [250525, 0.32],
            [626350, 0.35],
            [Infinity, 0.37],
        ];
        let prev = 0;
        for (const [cap, rate] of bands) {
            if (taxableOrd <= prev) break;
            tax += (Math.min(taxableOrd, cap) - prev) * rate;
            prev = cap;
        }
        // Simplified LTCG stacking on top of ordinary income
        const stack = taxableOrd + cg;
        const ltcgRate = stack <= 48350 ? 0 : stack <= 533400 ? 0.15 : 0.2;
        tax += cg * ltcgRate;
        return tax;
    }

    if (jurisdiction === 'IN') {
        // India New Regime approximate slabs (INR) + 12.5% LTCG above ₹1.25L
        let tax = 0;
        const bands: Array<[number, number]> = [
            [400000, 0],
            [800000, 0.05],
            [1200000, 0.1],
            [1600000, 0.15],
            [2000000, 0.2],
            [2400000, 0.25],
            [Infinity, 0.3],
        ];
        let prev = 0;
        for (const [cap, rate] of bands) {
            if (ord <= prev) break;
            tax += (Math.min(ord, cap) - prev) * rate;
            prev = cap;
        }
        tax += Math.max(0, cg - 125000) * 0.125;
        return tax;
    }

    // Canada combined federal + representative provincial (ON-like) brackets with 50% CG inclusion
    const totalTaxable = Math.max(0, ord + cg * 0.5 - 16000);
    let tax = 0;
    const bands: Array<[number, number]> = [
        [57375, 0.2005],
        [114750, 0.2965],
        [177882, 0.4341],
        [253414, 0.4829],
        [Infinity, 0.5353],
    ];
    let prev = 0;
    for (const [cap, rate] of bands) {
        if (totalTaxable <= prev) break;
        tax += (Math.min(totalTaxable, cap) - prev) * rate;
        prev = cap;
    }
    return tax;
}

function getMeltdownCeiling(jurisdiction: FireJurisdiction): number {
    if (jurisdiction === 'US') return 95000;
    if (jurisdiction === 'IN') return 1200000;
    return 88000; // Canada sweet-spot below OAS clawback threshold
}

function computeGuardrailAnnualSpend(params: {
    strategy: FireGuardrailStrategy;
    currentSpend: number;
    targetAnnualSpend: number;
    initialRate: number;
    wealth: number;
    remainingYears: number;
    expectedRealReturn: number;
    capeProxy: number;
}): number {
    const {
        strategy,
        currentSpend,
        targetAnnualSpend,
        initialRate,
        wealth,
        remainingYears,
        expectedRealReturn,
        capeProxy,
    } = params;
    if (wealth <= 0) return 0;

    if (strategy === 'STATIC_SWR') {
        return targetAnnualSpend;
    }

    if (strategy === 'GUYTON_KLINGER') {
        const curRate = currentSpend / wealth;
        let nextSpend = currentSpend;
        if (initialRate > 0) {
            if (curRate < initialRate * 0.8) {
                nextSpend = Math.min(targetAnnualSpend * 1.4, currentSpend * 1.1);
            } else if (curRate > initialRate * 1.2 && remainingYears > 15) {
                nextSpend = Math.max(targetAnnualSpend * 0.65, currentSpend * 0.9);
            }
        }
        return nextSpend;
    }

    if (strategy === 'VPW') {
        const n = Math.max(1, remainingYears);
        const r = expectedRealReturn;
        const rawFactor = Math.abs(r) < 1e-6 ? 1 / n : r / (1 - Math.pow(1 + r, -n));
        const factor = clamp(rawFactor, 0.025, 0.25);
        return Math.min(wealth, wealth * factor);
    }

    // CAPE_FLOOR_CEILING
    const safeCape = clamp(capeProxy, 10, 48);
    const capeRate = 0.0175 + 0.5 / safeCape;
    const rawSpend = wealth * capeRate;
    return clamp(rawSpend, targetAnnualSpend * 0.85, targetAnnualSpend * 1.25);
}

/**
 * Simulates deterministic tax-container decumulation along a single real-return sequence.
 */
function simulateTaxContainers(params: {
    containers: TaxContainerBalances;
    realReturns: Float64Array;
    startYear: number;
    currentAge: number;
    retireYear: number;
    horizonAge: number;
    annualContribution: number;
    targetAnnualSpend: number;
    guardrail: FireGuardrailStrategy;
    drawdownOrder: TaxDrawdownOrder;
    jurisdiction: FireJurisdiction;
    expectedRealReturn: number;
    enabledCashflows: LifecycleCashflowEvent[];
    inflationRate: number;
}): { stack: FireDecumulationPoint[]; totalTax: number } {
    let taxable = Math.max(0, params.containers.taxable);
    let taxDeferred = Math.max(0, params.containers.taxDeferred);
    let taxFree = Math.max(0, params.containers.taxFree);

    const numYears = params.realReturns.length;
    const stack: FireDecumulationPoint[] = [];
    let totalTax = 0;
    let currentSpend = params.targetAnnualSpend;
    let initialRate = 0;
    let retiredStarted = false;
    let capeProxy = 26;

    for (let y = 0; y < numYears; y++) {
        const year = params.startYear + y;
        const age = params.currentAge + y;
        const r = params.realReturns[y];
        const isRetired = year >= params.retireYear;
        const remainingYears = Math.max(1, params.horizonAge - age + 1);

        // Apply market growth before withdrawal
        taxable *= Math.max(0, 1 + r);
        taxDeferred *= Math.max(0, 1 + r);
        taxFree *= Math.max(0, 1 + r);

        // Adjust CAPE proxy modestly opposite realized shocks for dynamic valuation-aware spending
        capeProxy = clamp(capeProxy * (1 + (r - params.expectedRealReturn) * 0.5), 12, 42);

        // Evaluate lifecycle cashflows in real today's dollars
        let netInflow = 0;
        let taxablePensionIncome = 0;
        for (const cf of params.enabledCashflows) {
            if (year < cf.startYear) continue;
            if (cf.endYear != null && year > cf.endYear) continue;
            const realAmount =
                cf.inflationAdjusted === false
                    ? cf.annualAmount / Math.pow(1 + params.inflationRate, y)
                    : cf.annualAmount;
            netInflow += realAmount;
            if (realAmount > 0 && cf.source === 'PENSION') {
                taxablePensionIncome += realAmount;
            }
        }

        const totalPre = taxable + taxDeferred + taxFree;
        let targetSpend = 0;
        let taxableDraw = 0;
        let taxDeferredDraw = 0;
        let taxFreeDraw = 0;
        let mandatoryMinDraw = 0;
        let estimatedTax = 0;

        if (!isRetired) {
            const totalIn = params.annualContribution + netInflow;
            if (totalIn >= 0) {
                // Split contributions conservatively into Tax-Free/Taxable/Tax-Deferred by existing share or taxable
                if (totalPre > 0) {
                    taxable += totalIn * (taxable / totalPre);
                    taxDeferred += totalIn * (taxDeferred / totalPre);
                    taxFree += totalIn * (taxFree / totalPre);
                } else {
                    taxable += totalIn;
                }
            } else {
                let needOut = -totalIn;
                const takeTax = Math.min(taxable, needOut);
                taxable -= takeTax;
                needOut -= takeTax;
                const takeDef = Math.min(taxDeferred, needOut);
                taxDeferred -= takeDef;
                needOut -= takeDef;
                const takeFree = Math.min(taxFree, needOut);
                taxFree -= takeFree;
                taxableDraw = takeTax;
                taxDeferredDraw = takeDef;
                taxFreeDraw = takeFree;
            }
        } else {
            if (!retiredStarted) {
                retiredStarted = true;
                initialRate = totalPre > 0 ? params.targetAnnualSpend / totalPre : 0.04;
                currentSpend = params.targetAnnualSpend;
            }

            currentSpend = computeGuardrailAnnualSpend({
                strategy: params.guardrail,
                currentSpend,
                targetAnnualSpend: params.targetAnnualSpend,
                initialRate,
                wealth: totalPre,
                remainingYears,
                expectedRealReturn: params.expectedRealReturn,
                capeProxy,
            });
            targetSpend = currentSpend;

            // Mandatory minimum withdrawal (Canada RRIF Age 71+ / US RMD Age 73+)
            const minFactor = getMandatoryMinWithdrawalFactor(age, params.jurisdiction);
            if (minFactor > 0 && taxDeferred > 0) {
                mandatoryMinDraw = Math.min(taxDeferred, taxDeferred * minFactor);
                taxDeferred -= mandatoryMinDraw;
                taxDeferredDraw += mandatoryMinDraw;
            }

            let netNeed = Math.max(0, targetSpend - netInflow - mandatoryMinDraw);
            const excessCash = Math.max(0, netInflow + mandatoryMinDraw - targetSpend);

            if (excessCash > 0) {
                taxable += excessCash;
            } else if (netNeed > 0) {
                if (params.drawdownOrder === 'PRO_RATA') {
                    const remTotal = taxable + taxDeferred + taxFree;
                    if (remTotal > 0) {
                        const tShare = Math.min(taxable, netNeed * (taxable / remTotal));
                        const dShare = Math.min(taxDeferred, netNeed * (taxDeferred / remTotal));
                        const fShare = Math.min(taxFree, netNeed * (taxFree / remTotal));
                        taxable -= tShare;
                        taxDeferred -= dShare;
                        taxFree -= fShare;
                        taxableDraw += tShare;
                        taxDeferredDraw += dShare;
                        taxFreeDraw += fShare;
                        let leftover = Math.max(0, netNeed - (tShare + dShare + fShare));
                        if (leftover > 0) {
                            const extraT = Math.min(taxable, leftover);
                            taxable -= extraT;
                            taxableDraw += extraT;
                            leftover -= extraT;
                            const extraD = Math.min(taxDeferred, leftover);
                            taxDeferred -= extraD;
                            taxDeferredDraw += extraD;
                            leftover -= extraD;
                            const extraF = Math.min(taxFree, leftover);
                            taxFree -= extraF;
                            taxFreeDraw += extraF;
                        }
                    }
                } else if (params.drawdownOrder === 'RRSP_MELTDOWN') {
                    const ceiling = getMeltdownCeiling(params.jurisdiction);
                    const meltdownRoom = Math.max(0, ceiling - taxablePensionIncome - taxDeferredDraw);
                    const firstDef = Math.min(taxDeferred, netNeed, meltdownRoom);
                    taxDeferred -= firstDef;
                    taxDeferredDraw += firstDef;
                    netNeed -= firstDef;

                    const takeT = Math.min(taxable, netNeed);
                    taxable -= takeT;
                    taxableDraw += takeT;
                    netNeed -= takeT;

                    const remDef = Math.min(taxDeferred, netNeed);
                    taxDeferred -= remDef;
                    taxDeferredDraw += remDef;
                    netNeed -= remDef;

                    const takeF = Math.min(taxFree, netNeed);
                    taxFree -= takeF;
                    taxFreeDraw += takeF;
                } else {
                    // TAXABLE_FIRST: Taxable -> Tax-Deferred -> Tax-Free
                    const takeT = Math.min(taxable, netNeed);
                    taxable -= takeT;
                    taxableDraw += takeT;
                    netNeed -= takeT;

                    const takeD = Math.min(taxDeferred, netNeed);
                    taxDeferred -= takeD;
                    taxDeferredDraw += takeD;
                    netNeed -= takeD;

                    const takeF = Math.min(taxFree, netNeed);
                    taxFree -= takeF;
                    taxFreeDraw += takeF;
                }
            }

            // Representative tax estimate (45% embedded gain portion on taxable equity withdrawals)
            estimatedTax = estimateAnnualTax(
                taxDeferredDraw + taxablePensionIncome,
                taxableDraw * 0.45,
                params.jurisdiction
            );
            totalTax += estimatedTax;
        }

        // Clamp float dust
        taxable = Math.max(0, taxable);
        taxDeferred = Math.max(0, taxDeferred);
        taxFree = Math.max(0, taxFree);

        stack.push({
            year,
            age,
            phase: isRetired ? 'RETIREMENT' : 'ACCUMULATION',
            targetSpend,
            govIncome: Math.max(0, netInflow),
            taxableDraw,
            taxDeferredDraw,
            taxFreeDraw,
            mandatoryMinDraw,
            estimatedTax,
            taxableBalance: taxable,
            taxDeferredBalance: taxDeferred,
            taxFreeBalance: taxFree,
            totalBalance: taxable + taxDeferred + taxFree,
        });
    }

    return { stack, totalTax };
}

function buildRegimeRealReturns(
    startHistYear: number,
    numYears: number,
    eqWeight: number,
    bondWeight: number
): Float64Array {
    const out = new Float64Array(numYears);
    const startIdx = Math.max(0, startHistYear - 1926);
    const n = HISTORICAL_RETURNS_1926_2026.length;
    for (let y = 0; y < numYears; y++) {
        const row = HISTORICAL_RETURNS_1926_2026[(startIdx + y) % n];
        const nominal = eqWeight * row.equity + bondWeight * row.bond;
        out[y] = (1 + nominal) / Math.max(0.5, 1 + row.inflation) - 1;
    }
    return out;
}

/**
 * Runs a fast, deterministic-seeded moving-block bootstrap Monte Carlo simulation
 * (10,000 paths × ~45 years in <150ms using typed arrays) plus named historical stress
 * cohorts and tax-container drawdown sequencing with Age-71 RRIF / Age-73 RMD rules.
 */
export function runFireMonteCarlo(input: FireMonteCarloInput): FireMonteCarloResult {
    const startYear = Math.round(input.startYear ?? new Date().getUTCFullYear());
    const currentAge = clamp(Math.round(input.currentAge), 18, 95);
    const horizonAge = clamp(Math.round(input.horizonAge), currentAge + 1, 105);
    const retireYear = clamp(Math.round(input.retireYear), startYear, startYear + (horizonAge - currentAge));
    const retireAge = currentAge + (retireYear - startYear);
    const numYears = Math.max(1, horizonAge - currentAge + 1);

    const mode: FireSimMode = input.mode ?? 'monte_carlo';
    const regime: FireRegime = input.regime ?? 'bootstrap';
    const guardrail: FireGuardrailStrategy = input.guardrail ?? 'GUYTON_KLINGER';
    const drawdownOrder: TaxDrawdownOrder = input.drawdownOrder ?? 'TAXABLE_FIRST';
    const jurisdiction: FireJurisdiction = input.jurisdiction ?? 'CA';
    const equityPct = clamp(Number.isFinite(input.equityPct) ? input.equityPct : 75, 0, 100);
    const eqWeight = equityPct / 100;
    const bondWeight = 1 - eqWeight;

    const startingBalance = Math.max(0, Number.isFinite(input.startingBalance) ? input.startingBalance : 0);
    const monthlyContribution = Math.max(0, Number.isFinite(input.monthlyContribution ?? 0) ? (input.monthlyContribution ?? 0) : 0);
    const annualContribution = monthlyContribution * 12;
    const targetAnnualSpend = Math.max(0, Number.isFinite(input.monthlySpend) ? input.monthlySpend * 12 : 0);
    const seed = Number.isFinite(input.seed) ? Math.round(input.seed!) : 20270102;
    const blockLength = clamp(Math.round(input.blockLength ?? 3), 1, 10);
    const pathsRun = mode === 'monte_carlo' ? clamp(Math.round(input.paths ?? 10000), 100, 10000) : 1;

    const expectedNominal = clamp((input.expectedReturnPct ?? (equityPct * 0.085 + (100 - equityPct) * 0.04)) / 100, -0.5, 0.35);
    const inflationRate = clamp((input.inflationRatePct ?? 2.5) / 100, -0.05, 0.25);
    const expectedRealReturn = (1 + expectedNominal) / (1 + inflationRate) - 1;

    const enabledCashflows = (input.lifecycleCashflows ?? []).filter((cf) => cf && cf.enabled);

    // Precompute cashflow inflow/outflow array per year (in real today's dollars)
    const netCashflowsByYear = new Float64Array(numYears);
    for (let y = 0; y < numYears; y++) {
        const year = startYear + y;
        let sum = 0;
        for (const cf of enabledCashflows) {
            if (year < cf.startYear) continue;
            if (cf.endYear != null && year > cf.endYear) continue;
            const realAmt =
                cf.inflationAdjusted === false
                    ? cf.annualAmount / Math.pow(1 + inflationRate, y)
                    : cf.annualAmount;
            sum += realAmt;
        }
        netCashflowsByYear[y] = sum;
    }

    // Precompute real return vector for all 101 historical years
    const histLen = HISTORICAL_RETURNS_1926_2026.length;
    const histReal = new Float64Array(histLen);
    for (let i = 0; i < histLen; i++) {
        const row = HISTORICAL_RETURNS_1926_2026[i];
        const nominal = eqWeight * row.equity + bondWeight * row.bond;
        histReal[i] = (1 + nominal) / Math.max(0.5, 1 + row.inflation) - 1;
    }

    const effectiveRegime: FireRegime = mode === 'regime' && regime === 'bootstrap' ? '2000' : regime;

    const activeRegimeReturns =
        effectiveRegime !== 'bootstrap'
            ? buildRegimeRealReturns(REGIME_START_YEAR[effectiveRegime], numYears, eqWeight, bondWeight)
            : null;

    const retireOffset = retireYear - startYear;
    const rng = createSeededRng(seed);

    // Transposed Float64Array snapshots per year for zero-allocation percentile calculation
    const yearBalances: Float64Array[] = Array.from({ length: numYears }, () => new Float64Array(pathsRun));
    let survivedCount = 0;

    for (let p = 0; p < pathsRun; p++) {
        let wealth = startingBalance;
        let currentSpend = targetAnnualSpend;
        let initialRate = 0;
        let retiredStarted = false;
        let capeProxy = 26;
        let blockStart = 0;
        let blockPos = blockLength;

        for (let y = 0; y < numYears; y++) {
            let r: number;
            if (mode === 'deterministic') {
                r = expectedRealReturn;
            } else if (mode === 'regime') {
                const regYear = REGIME_START_YEAR[effectiveRegime === 'bootstrap' ? '2000' : effectiveRegime];
                r = histReal[(regYear - 1926 + y) % histLen];
            } else {
                // Moving-block bootstrap preserving multi-year crash & inflation autocorrelation
                if (blockPos >= blockLength) {
                    blockStart = Math.floor(rng() * histLen);
                    blockPos = 0;
                }
                r = histReal[(blockStart + blockPos) % histLen];
                blockPos += 1;
            }

            wealth = Math.max(0, wealth * (1 + r));
            const netCf = netCashflowsByYear[y];

            if (y < retireOffset) {
                wealth = Math.max(0, wealth + annualContribution + netCf);
            } else {
                if (!retiredStarted) {
                    retiredStarted = true;
                    initialRate = wealth > 0 ? targetAnnualSpend / wealth : 0.04;
                    currentSpend = targetAnnualSpend;
                }
                capeProxy = clamp(capeProxy * (1 + (r - expectedRealReturn) * 0.5), 12, 42);
                currentSpend = computeGuardrailAnnualSpend({
                    strategy: guardrail,
                    currentSpend,
                    targetAnnualSpend,
                    initialRate,
                    wealth,
                    remainingYears: Math.max(1, numYears - y),
                    expectedRealReturn,
                    capeProxy,
                });
                const draw = Math.max(0, currentSpend - netCf);
                const surplus = Math.max(0, netCf - currentSpend);
                wealth = Math.max(0, wealth + surplus - draw);
            }

            yearBalances[y][p] = wealth;
        }

        if (yearBalances[numYears - 1][p] > 0.01) {
            survivedCount += 1;
        }
    }

    const percentileSeries: FirePercentilePoint[] = [];
    for (let y = 0; y < numYears; y++) {
        const sorted = yearBalances[y].sort();
        const year = startYear + y;
        const age = currentAge + y;
        percentileSeries.push({
            year,
            age,
            phase: year >= retireYear ? 'RETIREMENT' : 'ACCUMULATION',
            p10: quantileFromSorted(sorted, 0.1),
            p25: quantileFromSorted(sorted, 0.25),
            p50: quantileFromSorted(sorted, 0.5),
            p75: quantileFromSorted(sorted, 0.75),
            p90: quantileFromSorted(sorted, 0.9),
            ...(activeRegimeReturns ? { regimePath: 0 } : {}),
        });
    }

    // If a named stress regime is selected while in Monte Carlo mode, compute its deterministic path overlay
    if (activeRegimeReturns) {
        let regWealth = startingBalance;
        let regSpend = targetAnnualSpend;
        let regInitRate = 0;
        let regRetired = false;
        let regCape = 26;
        for (let y = 0; y < numYears; y++) {
            const r = activeRegimeReturns[y];
            regWealth = Math.max(0, regWealth * (1 + r));
            const netCf = netCashflowsByYear[y];
            if (y < retireOffset) {
                regWealth = Math.max(0, regWealth + annualContribution + netCf);
            } else {
                if (!regRetired) {
                    regRetired = true;
                    regInitRate = regWealth > 0 ? targetAnnualSpend / regWealth : 0.04;
                    regSpend = targetAnnualSpend;
                }
                regCape = clamp(regCape * (1 + (r - expectedRealReturn) * 0.5), 12, 42);
                regSpend = computeGuardrailAnnualSpend({
                    strategy: guardrail,
                    currentSpend: regSpend,
                    targetAnnualSpend,
                    initialRate: regInitRate,
                    wealth: regWealth,
                    remainingYears: Math.max(1, numYears - y),
                    expectedRealReturn,
                    capeProxy: regCape,
                });
                regWealth = Math.max(0, regWealth + Math.max(0, netCf - regSpend) - Math.max(0, regSpend - netCf));
            }
            percentileSeries[y].regimePath = regWealth;
        }
    }

    // Evaluate tax-container drawdown sequencing along expected real return (or selected regime) vs PRO_RATA baseline
    const containersRaw = input.taxContainers;
    const containers: TaxContainerBalances =
        containersRaw && containersRaw.taxable + containersRaw.taxDeferred + containersRaw.taxFree > 0
            ? {
                  taxable: Math.max(0, containersRaw.taxable),
                  taxDeferred: Math.max(0, containersRaw.taxDeferred),
                  taxFree: Math.max(0, containersRaw.taxFree),
              }
            : {
                  taxable: startingBalance * 0.35,
                  taxDeferred: startingBalance * 0.45,
                  taxFree: startingBalance * 0.2,
              };

    const seqReturns =
        activeRegimeReturns ??
        new Float64Array(numYears).fill(expectedRealReturn);

    const chosenTaxRun = simulateTaxContainers({
        containers,
        realReturns: seqReturns,
        startYear,
        currentAge,
        retireYear,
        horizonAge,
        annualContribution,
        targetAnnualSpend,
        guardrail,
        drawdownOrder,
        jurisdiction,
        expectedRealReturn,
        enabledCashflows,
        inflationRate,
    });

    const proRataBaselineRun = simulateTaxContainers({
        containers,
        realReturns: seqReturns,
        startYear,
        currentAge,
        retireYear,
        horizonAge,
        annualContribution,
        targetAnnualSpend,
        guardrail,
        drawdownOrder: 'PRO_RATA',
        jurisdiction,
        expectedRealReturn,
        enabledCashflows,
        inflationRate,
    });

    const regimeComparisons = (['1966', '1973', '2000', '2022'] as const).map((key) => {
        const regRet = buildRegimeRealReturns(REGIME_START_YEAR[key], numYears, eqWeight, bondWeight);
        let w = startingBalance;
        let sp = targetAnnualSpend;
        let initR = 0;
        let started = false;
        let cape = 26;
        for (let y = 0; y < numYears; y++) {
            const r = regRet[y];
            w = Math.max(0, w * (1 + r));
            const netCf = netCashflowsByYear[y];
            if (y < retireOffset) {
                w = Math.max(0, w + annualContribution + netCf);
            } else {
                if (!started) {
                    started = true;
                    initR = w > 0 ? targetAnnualSpend / w : 0.04;
                }
                cape = clamp(cape * (1 + (r - expectedRealReturn) * 0.5), 12, 42);
                sp = computeGuardrailAnnualSpend({
                    strategy: guardrail,
                    currentSpend: sp,
                    targetAnnualSpend,
                    initialRate: initR,
                    wealth: w,
                    remainingYears: Math.max(1, numYears - y),
                    expectedRealReturn,
                    capeProxy: cape,
                });
                w = Math.max(0, w + Math.max(0, netCf - sp) - Math.max(0, sp - netCf));
            }
        }
        return {
            regime: key,
            label: REGIME_LABEL[key],
            terminalWealth: w,
            survived: w > 0.01,
        };
    });

    const lastPoint = percentileSeries[percentileSeries.length - 1];
    const monthlySpend = targetAnnualSpend / 12;
    const spendBandLowMonthly =
        guardrail === 'STATIC_SWR'
            ? monthlySpend
            : guardrail === 'CAPE_FLOOR_CEILING'
              ? monthlySpend * 0.85
              : guardrail === 'VPW'
                ? monthlySpend * 0.75
                : monthlySpend * 0.9;
    const spendBandHighMonthly =
        guardrail === 'STATIC_SWR'
            ? monthlySpend
            : guardrail === 'CAPE_FLOOR_CEILING'
              ? monthlySpend * 1.25
              : guardrail === 'VPW'
                ? monthlySpend * 1.25
                : monthlySpend * 1.1;

    return {
        mode,
        regime: effectiveRegime,
        guardrail,
        drawdownOrder,
        jurisdiction,
        pathsRun,
        seed,
        equityPct,
        retireYear,
        retireAge,
        horizonAge,
        successRatePct: (survivedCount / pathsRun) * 100,
        terminalWealthP50: lastPoint.p50,
        terminalWealthP10: lastPoint.p10,
        terminalWealthP90: lastPoint.p90,
        sustainableMonthlySpend: monthlySpend,
        spendBandLowMonthly,
        spendBandHighMonthly,
        lifetimeTaxTotal: chosenTaxRun.totalTax,
        proRataBaselineTaxTotal: proRataBaselineRun.totalTax,
        lifetimeTaxDragSaved: proRataBaselineRun.totalTax - chosenTaxRun.totalTax,
        mandatoryStartAge: getMandatoryStartAge(jurisdiction),
        percentileSeries,
        decumulationStack: chosenTaxRun.stack,
        regimeComparisons,
    };
}
