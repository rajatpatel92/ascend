export const VALID_FIXED_INCOME_TYPES = ['GIC', 'FD', 'TBILL', 'BOND', 'PPF', 'EPF', 'SGB'] as const;
export type FixedIncomeType = (typeof VALID_FIXED_INCOME_TYPES)[number];

export const VALID_COMPOUNDING_MODES = [
    'ANNUAL',
    'SEMI_ANNUAL',
    'QUARTERLY',
    'MONTHLY',
    'SIMPLE',
    'AT_MATURITY',
] as const;
export type CompoundingMode = (typeof VALID_COMPOUNDING_MODES)[number];

export const VALID_FIXED_INCOME_REGIONS = ['ALL', 'CA', 'US', 'IN'] as const;
export type FixedIncomeRegion = (typeof VALID_FIXED_INCOME_REGIONS)[number];

export const VALID_LADDER_HORIZONS = [12, 24, 60] as const;
export type LadderHorizonMonths = (typeof VALID_LADDER_HORIZONS)[number];

export type DayCountBasis = 'ACT/365' | 'ACT/ACT' | '30/360';

export interface FixedIncomeRecord {
    id: string;
    ownerId: string;
    accountId: string | null;
    name: string;
    instrumentType: FixedIncomeType;
    issuer: string;
    currency: string;
    principal: number;
    faceValue?: number | null;
    couponRate: number; // Percentage 0..100 (e.g. 5.25 = 5.25%/yr)
    compounding: CompoundingMode;
    issueDate: string | Date;
    maturityDate: string | Date;
    taxTag?: string | null;
    isActive: boolean;
    notes?: string | null;
    accountType?: string | null;
}

export interface FixedIncomeValuation {
    region: Exclude<FixedIncomeRegion, 'ALL'>;
    dayCountBasis: DayCountBasis;
    isDiscount: boolean;
    isMatured: boolean;
    daysElapsed: number;
    daysToMaturity: number;
    totalDays: number;
    accruedInterestNative: number;
    cleanValueNative: number;
    maturityValueNative: number;
    ytmPct: number; // Percentage 0..100
    annualInterestNative: number;
    resolvedTaxTag: string | null;
}

export interface FixedIncomeLadderItem {
    instrumentId: string;
    name: string;
    issuer: string;
    instrumentType: FixedIncomeType;
    currency: string;
    eventType: 'MATURITY' | 'COUPON';
    date: string; // YYYY-MM-DD
    principalDisplay: number;
    interestDisplay: number;
}

export interface FixedIncomeLadderBucket {
    bucketKey: string;
    label: string;
    startDate: string; // YYYY-MM-DD
    endDate: string; // YYYY-MM-DD
    principalMaturing: number;
    couponInterest: number;
    totalCashFlow: number;
    eventCount: number;
    items: FixedIncomeLadderItem[];
}

export interface FixedIncomeLadderResult {
    horizonMonths: LadderHorizonMonths;
    buckets: FixedIncomeLadderBucket[];
    totals: {
        principalMaturing: number;
        couponInterest: number;
        totalCashFlow: number;
    };
}

export interface FixedIncomeSummary {
    activeCount: number;
    totalPrincipalDisplay: number;
    totalAccruedDisplay: number;
    totalValueDisplay: number;
    weightedAvgYtmPct: number;
    annualInterestDisplay: number;
    monthlyRunRateDisplay: number;
    maturingNext90DaysDisplay: number;
    maturingNext90DaysCount: number;
    nextMaturing: {
        id: string;
        name: string;
        issuer: string;
        maturityDate: string;
        daysToMaturity: number;
        valueDisplay: number;
        currency: string;
    } | null;
}

const MS_PER_DAY = 86_400_000;
const YTM_TOLERANCE = 1e-7;
const YTM_MAX_ITERATIONS = 100;

function toUtcDate(input: string | Date): Date {
    if (input instanceof Date && !Number.isNaN(input.getTime())) {
        return new Date(Date.UTC(input.getUTCFullYear(), input.getUTCMonth(), input.getUTCDate()));
    }
    const raw = String(input || '').trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
        const [y, m, d] = raw.slice(0, 10).split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, d));
    }
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
        return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
    }
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function toUtcDateKey(d: Date): string {
    return d.toISOString().slice(0, 10);
}

function isLeapYear(year: number): boolean {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function addMonthsUtc(base: Date, months: number): Date {
    const y = base.getUTCFullYear();
    const m = base.getUTCMonth() + months;
    const d = base.getUTCDate();
    const target = new Date(Date.UTC(y, m, 1));
    const maxDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(d, maxDay));
    return target;
}

export function daysBetweenUtc(startInput: string | Date, endInput: string | Date): number {
    const start = toUtcDate(startInput);
    const end = toUtcDate(endInput);
    return Math.round((end.getTime() - start.getTime()) / MS_PER_DAY);
}

/**
 * Exact day-count year fraction supporting ACT/365 (CA/IN), ACT/ACT (ISDA year-split), and US 30/360.
 */
export function computeYearFraction(
    startInput: string | Date,
    endInput: string | Date,
    basis: DayCountBasis = 'ACT/365'
): number {
    const start = toUtcDate(startInput);
    const end = toUtcDate(endInput);
    if (end.getTime() <= start.getTime()) return 0;

    if (basis === '30/360') {
        const y1 = start.getUTCFullYear();
        const m1 = start.getUTCMonth() + 1;
        let d1 = start.getUTCDate();
        const y2 = end.getUTCFullYear();
        const m2 = end.getUTCMonth() + 1;
        let d2 = end.getUTCDate();
        if (d1 === 31) d1 = 30;
        if (d2 === 31 && d1 === 30) d2 = 30;
        const days = (y2 - y1) * 360 + (m2 - m1) * 30 + (d2 - d1);
        return Math.max(0, days / 360);
    }

    if (basis === 'ACT/ACT') {
        const startYear = start.getUTCFullYear();
        const endYear = end.getUTCFullYear();
        if (startYear === endYear) {
            const days = (end.getTime() - start.getTime()) / MS_PER_DAY;
            return days / (isLeapYear(startYear) ? 366 : 365);
        }
        let sum = 0;
        const firstYearEnd = new Date(Date.UTC(startYear + 1, 0, 1));
        sum += (firstYearEnd.getTime() - start.getTime()) / MS_PER_DAY / (isLeapYear(startYear) ? 366 : 365);
        for (let y = startYear + 1; y < endYear; y++) {
            sum += 1;
        }
        const lastYearStart = new Date(Date.UTC(endYear, 0, 1));
        sum += (end.getTime() - lastYearStart.getTime()) / MS_PER_DAY / (isLeapYear(endYear) ? 366 : 365);
        return Math.max(0, sum);
    }

    return Math.max(0, (end.getTime() - start.getTime()) / MS_PER_DAY / 365);
}

export function getCompoundingPeriodsPerYear(mode: CompoundingMode): number {
    switch (mode) {
        case 'ANNUAL':
            return 1;
        case 'SEMI_ANNUAL':
            return 2;
        case 'QUARTERLY':
            return 4;
        case 'MONTHLY':
            return 12;
        case 'SIMPLE':
        case 'AT_MATURITY':
            return 0;
    }
}

export function inferFixedIncomeRegion(
    instrumentType: FixedIncomeType,
    currency: string
): Exclude<FixedIncomeRegion, 'ALL'> {
    if (instrumentType === 'PPF' || instrumentType === 'EPF' || instrumentType === 'SGB' || instrumentType === 'FD') {
        return 'IN';
    }
    if (instrumentType === 'GIC') return 'CA';
    if (instrumentType === 'TBILL') {
        const cur = (currency || '').trim().toUpperCase();
        if (cur === 'CAD') return 'CA';
        if (cur === 'INR') return 'IN';
        return 'US';
    }
    const cur = (currency || '').trim().toUpperCase();
    if (cur === 'CAD') return 'CA';
    if (cur === 'INR') return 'IN';
    return 'US';
}

export function getDefaultDayCountBasis(
    instrumentType: FixedIncomeType,
    currency: string
): DayCountBasis {
    const region = inferFixedIncomeRegion(instrumentType, currency);
    if (region === 'US') {
        return instrumentType === 'BOND' ? '30/360' : 'ACT/ACT';
    }
    return 'ACT/365';
}

export function suggestDefaultTaxTag(
    instrumentType: FixedIncomeType,
    explicitTag?: string | null,
    accountType?: string | null
): string | null {
    if (typeof explicitTag === 'string' && explicitTag.trim().length > 0) {
        return explicitTag.trim();
    }
    const accUpper = (accountType || '').trim().toUpperCase();
    if (accUpper === 'TFSA') return 'TFSA Tax-Free';
    if (accUpper === 'RRSP') return 'RRSP Deferred';
    if (accUpper === 'FHSA') return 'FHSA Tax-Free';
    if (accUpper === 'ROTH IRA') return 'Roth Tax-Free';
    if (accUpper === 'NRE') return 'NRE Exempt';
    if (instrumentType === 'PPF') return 'PPF EEE';
    if (instrumentType === 'EPF') return 'EPF Tax-Deferred';
    if (instrumentType === 'SGB') return 'SGB Maturity Exempt';
    if (instrumentType === 'TBILL') return 'State Tax-Exempt';
    return null;
}

function isDiscountInstrument(record: Pick<FixedIncomeRecord, 'instrumentType' | 'couponRate' | 'principal' | 'faceValue'>): boolean {
    const hasHigherFace =
        typeof record.faceValue === 'number' &&
        Number.isFinite(record.faceValue) &&
        record.faceValue > record.principal + 1e-6;
    if (record.instrumentType === 'TBILL' && (record.couponRate <= 0 || hasHigherFace)) return true;
    return record.couponRate <= 0 && hasHigherFace;
}

function isCouponPayingInstrument(
    record: Pick<FixedIncomeRecord, 'instrumentType' | 'couponRate' | 'compounding'>
): boolean {
    if (record.couponRate <= 0) return false;
    if (record.instrumentType === 'BOND' || record.instrumentType === 'SGB') {
        return getCompoundingPeriodsPerYear(record.compounding) > 0;
    }
    return false;
}

function findLastCouponDate(issueDate: Date, asOfDate: Date, periodsPerYear: number): Date {
    if (periodsPerYear <= 0 || asOfDate.getTime() <= issueDate.getTime()) return issueDate;
    const stepMonths = Math.max(1, Math.round(12 / periodsPerYear));
    let prev = issueDate;
    for (let k = 1; k <= 1200; k++) {
        const next = addMonthsUtc(issueDate, k * stepMonths);
        if (next.getTime() > asOfDate.getTime()) break;
        prev = next;
    }
    return prev;
}

/**
 * Convergent YTM solver (Newton-Raphson with safeguarded bisection fallback within 1e-7).
 * Returns annualized yield percentage (0..100).
 */
export function solveYieldToMaturity(params: {
    principal: number;
    faceValue?: number | null;
    couponRatePct: number;
    compounding: CompoundingMode;
    instrumentType: FixedIncomeType;
    issueDate: string | Date;
    maturityDate: string | Date;
    dayCountBasis?: DayCountBasis;
    currency?: string;
}): number {
    const principal = Number.isFinite(params.principal) && params.principal > 0 ? params.principal : 0;
    if (principal <= 0) return 0;

    const redemption =
        typeof params.faceValue === 'number' && Number.isFinite(params.faceValue) && params.faceValue > 0
            ? params.faceValue
            : principal;
    const rate = Math.max(0, Number.isFinite(params.couponRatePct) ? params.couponRatePct : 0) / 100;
    const basis = params.dayCountBasis ?? getDefaultDayCountBasis(params.instrumentType, params.currency ?? 'CAD');
    const totalYears = computeYearFraction(params.issueDate, params.maturityDate, basis);
    if (totalYears <= 1e-6) {
        return Math.max(0, rate * 100);
    }

    const discount = isDiscountInstrument({
        instrumentType: params.instrumentType,
        couponRate: params.couponRatePct,
        principal,
        faceValue: params.faceValue,
    });

    if (discount) {
        if (redemption <= principal) return 0;
        return (Math.pow(redemption / principal, 1 / totalYears) - 1) * 100;
    }

    const m = getCompoundingPeriodsPerYear(params.compounding);
    const couponPaying = isCouponPayingInstrument({
        instrumentType: params.instrumentType,
        couponRate: params.couponRatePct,
        compounding: params.compounding,
    });

    if (!couponPaying) {
        let maturityVal = redemption;
        if (params.compounding === 'SIMPLE') {
            maturityVal = principal * (1 + rate * totalYears);
        } else if (params.compounding === 'AT_MATURITY' || m === 0) {
            maturityVal = principal * Math.pow(1 + rate, totalYears);
        } else {
            maturityVal = principal * Math.pow(1 + rate / m, m * totalYears);
        }
        if (maturityVal <= 0) return 0;
        return (Math.pow(maturityVal / principal, 1 / totalYears) - 1) * 100;
    }

    // Periodic coupon-paying bond / SGB: solve nominal yield y compounded m times/year via safeguarded Newton-Raphson
    const nPeriods = Math.max(1e-6, totalYears * m);
    const wholePeriods = Math.floor(nPeriods + 1e-9);
    const fractionalRemainder = Math.max(0, nPeriods - wholePeriods);
    const couponPerPeriod = (redemption * rate) / m;

    const cashflows: Array<{ t: number; amount: number }> = [];
    for (let k = 1; k <= wholePeriods; k++) {
        cashflows.push({ t: k, amount: couponPerPeriod });
    }
    if (fractionalRemainder > 1e-6) {
        cashflows.push({ t: nPeriods, amount: couponPerPeriod * fractionalRemainder + redemption });
    } else if (cashflows.length > 0) {
        cashflows[cashflows.length - 1].amount += redemption;
    } else {
        cashflows.push({ t: nPeriods, amount: redemption });
    }

    const npv = (y: number): number => {
        const base = 1 + y / m;
        if (base <= 1e-9) return Infinity;
        let pv = -principal;
        for (const cf of cashflows) {
            pv += cf.amount / Math.pow(base, cf.t);
        }
        return pv;
    };

    const npvDeriv = (y: number): number => {
        const base = 1 + y / m;
        if (base <= 1e-9) return -Infinity;
        let deriv = 0;
        for (const cf of cashflows) {
            deriv -= (cf.t / m) * (cf.amount / Math.pow(base, cf.t + 1));
        }
        return deriv;
    };

    let lo = -0.95 * m;
    let hi = Math.max(2.0, rate * 4 + 0.5);
    while (npv(hi) > 0 && hi < 50) {
        hi *= 2;
    }
    if (npv(lo) < 0) return -95;
    if (npv(hi) > 0) return hi * 100;

    let guess = Math.max(lo + 1e-6, Math.min(hi - 1e-6, rate > 0 ? rate : 0.05));
    for (let i = 0; i < YTM_MAX_ITERATIONS; i++) {
        const f = npv(guess);
        if (Math.abs(f) < YTM_TOLERANCE || (hi - lo) / 2 < YTM_TOLERANCE) {
            return guess * 100;
        }
        if (f > 0) {
            lo = guess;
        } else {
            hi = guess;
        }
        const df = npvDeriv(guess);
        const newton = Number.isFinite(df) && Math.abs(df) > 1e-12 ? guess - f / df : NaN;
        if (Number.isFinite(newton) && newton > lo && newton < hi) {
            guess = newton;
        } else {
            guess = (lo + hi) / 2;
        }
    }

    return ((lo + hi) / 2) * 100;
}

/**
 * Evaluates accrued interest, clean valuation, maturity payout, YTM, and annual run-rate in native currency.
 */
export function evaluateFixedIncomeInstrument(
    record: FixedIncomeRecord,
    asOfDate: Date = new Date(),
    basisOverride?: DayCountBasis
): FixedIncomeValuation {
    const issue = toUtcDate(record.issueDate);
    const maturity = toUtcDate(record.maturityDate);
    const asOf = toUtcDate(asOfDate);
    const effectiveAsOf = asOf.getTime() < issue.getTime() ? issue : asOf.getTime() > maturity.getTime() ? maturity : asOf;

    const region = inferFixedIncomeRegion(record.instrumentType, record.currency);
    const dayCountBasis = basisOverride ?? getDefaultDayCountBasis(record.instrumentType, record.currency);
    const principal = Number.isFinite(record.principal) && record.principal >= 0 ? record.principal : 0;
    const redemption =
        typeof record.faceValue === 'number' && Number.isFinite(record.faceValue) && record.faceValue > 0
            ? record.faceValue
            : principal;
    const rate = Math.max(0, Number.isFinite(record.couponRate) ? record.couponRate : 0) / 100;
    const discount = isDiscountInstrument(record);
    const couponPaying = isCouponPayingInstrument(record);
    const m = getCompoundingPeriodsPerYear(record.compounding);

    const totalDays = Math.max(0, daysBetweenUtc(issue, maturity));
    const daysElapsed = Math.max(0, daysBetweenUtc(issue, effectiveAsOf));
    const daysToMaturity = Math.max(0, daysBetweenUtc(asOf, maturity));
    const isMatured = asOf.getTime() >= maturity.getTime();

    const totalFrac = computeYearFraction(issue, maturity, dayCountBasis);
    const elapsedFrac = computeYearFraction(issue, effectiveAsOf, dayCountBasis);

    let accruedInterestNative = 0;
    let maturityValueNative = redemption;

    if (discount) {
        const totalDiscount = Math.max(0, redemption - principal);
        accruedInterestNative = totalFrac > 0 ? totalDiscount * Math.min(1, elapsedFrac / totalFrac) : 0;
        maturityValueNative = redemption;
    } else if (couponPaying) {
        const lastCoupon = findLastCouponDate(issue, effectiveAsOf, m);
        accruedInterestNative = redemption * rate * computeYearFraction(lastCoupon, effectiveAsOf, dayCountBasis);
        maturityValueNative = redemption;
    } else if (record.compounding === 'SIMPLE') {
        accruedInterestNative = principal * rate * elapsedFrac;
        maturityValueNative = principal * (1 + rate * totalFrac);
    } else if (record.compounding === 'AT_MATURITY' || m === 0) {
        accruedInterestNative = principal * (Math.pow(1 + rate, elapsedFrac) - 1);
        maturityValueNative = principal * Math.pow(1 + rate, totalFrac);
    } else {
        accruedInterestNative = principal * (Math.pow(1 + rate / m, m * elapsedFrac) - 1);
        maturityValueNative = principal * Math.pow(1 + rate / m, m * totalFrac);
    }

    const ytmPct = solveYieldToMaturity({
        principal,
        faceValue: record.faceValue,
        couponRatePct: record.couponRate,
        compounding: record.compounding,
        instrumentType: record.instrumentType,
        issueDate: issue,
        maturityDate: maturity,
        dayCountBasis,
        currency: record.currency,
    });

    let annualInterestNative = 0;
    if (record.isActive && !isMatured && principal > 0) {
        if (discount) {
            annualInterestNative = totalFrac > 0 ? Math.max(0, redemption - principal) / totalFrac : 0;
        } else if (couponPaying) {
            annualInterestNative = redemption * rate;
        } else {
            annualInterestNative = principal * (Math.max(0, ytmPct) / 100);
        }
    }

    return {
        region,
        dayCountBasis,
        isDiscount: discount,
        isMatured,
        daysElapsed,
        daysToMaturity,
        totalDays,
        accruedInterestNative,
        cleanValueNative: principal + accruedInterestNative,
        maturityValueNative,
        ytmPct,
        annualInterestNative,
        resolvedTaxTag: suggestDefaultTaxTag(record.instrumentType, record.taxTag, record.accountType),
    };
}

/**
 * Generates periodic coupon payment dates strictly after `issueDate` and up to/including `maturityDate`.
 */
function buildCouponScheduleDates(issueDate: Date, maturityDate: Date, periodsPerYear: number): Date[] {
    if (periodsPerYear <= 0 || maturityDate.getTime() <= issueDate.getTime()) return [];
    const stepMonths = Math.max(1, Math.round(12 / periodsPerYear));
    const dates: Date[] = [];
    for (let k = 1; k <= 1200; k++) {
        const d = addMonthsUtc(issueDate, k * stepMonths);
        if (d.getTime() > maturityDate.getTime()) break;
        dates.push(d);
    }
    if (dates.length === 0 || dates[dates.length - 1].getTime() < maturityDate.getTime()) {
        dates.push(maturityDate);
    }
    return dates;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Builds a 12-month (monthly), 24-month (quarterly), or 60-month (annual) maturity & coupon cash-flow ladder.
 */
export function buildFixedIncomeLadder(
    records: FixedIncomeRecord[],
    params: {
        horizonMonths?: LadderHorizonMonths;
        asOfDate?: Date;
        fxToTarget: (amount: number, currency: string) => number;
    }
): FixedIncomeLadderResult {
    const horizonMonths: LadderHorizonMonths =
        params.horizonMonths === 24 || params.horizonMonths === 60 ? params.horizonMonths : 12;
    const asOf = toUtcDate(params.asOfDate ?? new Date());
    const startYear = asOf.getUTCFullYear();
    const startMonth = asOf.getUTCMonth();

    const buckets: FixedIncomeLadderBucket[] = [];

    if (horizonMonths === 12) {
        for (let i = 0; i < 12; i++) {
            const s = new Date(Date.UTC(startYear, startMonth + i, 1));
            const e = new Date(Date.UTC(startYear, startMonth + i + 1, 0));
            const yr = String(s.getUTCFullYear()).slice(-2);
            buckets.push({
                bucketKey: `${s.getUTCFullYear()}-${String(s.getUTCMonth() + 1).padStart(2, '0')}`,
                label: `${MONTH_SHORT[s.getUTCMonth()]} ${yr}`,
                startDate: toUtcDateKey(s),
                endDate: toUtcDateKey(e),
                principalMaturing: 0,
                couponInterest: 0,
                totalCashFlow: 0,
                eventCount: 0,
                items: [],
            });
        }
    } else if (horizonMonths === 24) {
        const startQuarter = Math.floor(startMonth / 3);
        for (let i = 0; i < 8; i++) {
            const totalQ = startQuarter + i;
            const y = startYear + Math.floor(totalQ / 4);
            const q = (totalQ % 4) + 1;
            const s = new Date(Date.UTC(y, (q - 1) * 3, 1));
            const e = new Date(Date.UTC(y, q * 3, 0));
            buckets.push({
                bucketKey: `${y}-Q${q}`,
                label: `Q${q} ${String(y).slice(-2)}`,
                startDate: toUtcDateKey(s),
                endDate: toUtcDateKey(e),
                principalMaturing: 0,
                couponInterest: 0,
                totalCashFlow: 0,
                eventCount: 0,
                items: [],
            });
        }
    } else {
        for (let i = 0; i < 5; i++) {
            const y = startYear + i;
            buckets.push({
                bucketKey: String(y),
                label: String(y),
                startDate: `${y}-01-01`,
                endDate: `${y}-12-31`,
                principalMaturing: 0,
                couponInterest: 0,
                totalCashFlow: 0,
                eventCount: 0,
                items: [],
            });
        }
    }

    const windowStartKey = buckets[0].startDate;
    const windowEndKey = buckets[buckets.length - 1].endDate;
    const asOfKey = toUtcDateKey(asOf);

    const findBucket = (dateKey: string): FixedIncomeLadderBucket | undefined => {
        if (dateKey < asOfKey || dateKey < windowStartKey || dateKey > windowEndKey) return undefined;
        return buckets.find((b) => dateKey >= b.startDate && dateKey <= b.endDate);
    };

    for (const rec of records) {
        if (!rec.isActive) continue;
        const issue = toUtcDate(rec.issueDate);
        const maturity = toUtcDate(rec.maturityDate);
        const matKey = toUtcDateKey(maturity);
        const evalRes = evaluateFixedIncomeInstrument(rec, asOf);
        const redemption =
            typeof rec.faceValue === 'number' && Number.isFinite(rec.faceValue) && rec.faceValue > 0
                ? rec.faceValue
                : rec.principal;
        const rate = Math.max(0, Number.isFinite(rec.couponRate) ? rec.couponRate : 0) / 100;
        const m = getCompoundingPeriodsPerYear(rec.compounding);

        // Maturity event: coupon bonds redeem at faceValue (redemption); cumulative deposits & T-Bills split principal + accrued/maturity interest
        const matBucket = findBucket(matKey);
        if (matBucket) {
            const isCoupon = isCouponPayingInstrument(rec);
            const principalMaturingNative = isCoupon ? redemption : rec.principal;
            const principalDisp = params.fxToTarget(principalMaturingNative, rec.currency);
            const interestAtMaturityNative = isCoupon
                ? 0
                : Math.max(0, evalRes.maturityValueNative - rec.principal);
            const interestDisp = params.fxToTarget(interestAtMaturityNative, rec.currency);
            matBucket.principalMaturing += principalDisp;
            matBucket.couponInterest += interestDisp;
            matBucket.totalCashFlow += principalDisp + interestDisp;
            matBucket.eventCount += 1;
            matBucket.items.push({
                instrumentId: rec.id,
                name: rec.name,
                issuer: rec.issuer,
                instrumentType: rec.instrumentType,
                currency: rec.currency.toUpperCase(),
                eventType: 'MATURITY',
                date: matKey,
                principalDisplay: principalDisp,
                interestDisplay: interestDisp,
            });
        }

        // Periodic coupon payouts for coupon-paying instruments (BOND / SGB)
        if (isCouponPayingInstrument(rec) && m > 0) {
            const couponDates = buildCouponScheduleDates(issue, maturity, m);
            const couponAmountNative = (redemption * rate) / m;
            const couponDisp = params.fxToTarget(couponAmountNative, rec.currency);
            if (couponDisp > 0.001) {
                for (const cDate of couponDates) {
                    const cKey = toUtcDateKey(cDate);
                    const b = findBucket(cKey);
                    if (!b) continue;
                    b.couponInterest += couponDisp;
                    b.totalCashFlow += couponDisp;
                    b.eventCount += 1;
                    b.items.push({
                        instrumentId: rec.id,
                        name: rec.name,
                        issuer: rec.issuer,
                        instrumentType: rec.instrumentType,
                        currency: rec.currency.toUpperCase(),
                        eventType: 'COUPON',
                        date: cKey,
                        principalDisplay: 0,
                        interestDisplay: couponDisp,
                    });
                }
            }
        }
    }

    return {
        horizonMonths,
        buckets,
        totals: {
            principalMaturing: buckets.reduce((s, b) => s + b.principalMaturing, 0),
            couponInterest: buckets.reduce((s, b) => s + b.couponInterest, 0),
            totalCashFlow: buckets.reduce((s, b) => s + b.totalCashFlow, 0),
        },
    };
}

/**
 * Aggregates portfolio-level fixed-income KPIs in target display currency.
 */
export function summarizeFixedIncomePortfolio(
    evaluated: Array<{
        record: FixedIncomeRecord;
        valuation: FixedIncomeValuation;
        principalDisplay: number;
        accruedDisplay: number;
        cleanValueDisplay: number;
        annualInterestDisplay: number;
    }>
): FixedIncomeSummary {
    const active = evaluated.filter((item) => item.record.isActive && !item.valuation.isMatured);
    const totalPrincipalDisplay = active.reduce((s, i) => s + i.principalDisplay, 0);
    const totalAccruedDisplay = active.reduce((s, i) => s + i.accruedDisplay, 0);
    const totalValueDisplay = active.reduce((s, i) => s + i.cleanValueDisplay, 0);
    const weightedYtmSum = active.reduce((s, i) => s + i.cleanValueDisplay * i.valuation.ytmPct, 0);
    const weightedAvgYtmPct = totalValueDisplay > 0 ? weightedYtmSum / totalValueDisplay : 0;
    const annualInterestDisplay = active.reduce((s, i) => s + i.annualInterestDisplay, 0);

    const getMaturingDisplay = (i: (typeof active)[number]): number => {
        const useFace = isCouponPayingInstrument(i.record) || isDiscountInstrument(i.record);
        if (!useFace || i.record.principal <= 0) return i.principalDisplay;
        const redemption =
            typeof i.record.faceValue === 'number' && Number.isFinite(i.record.faceValue) && i.record.faceValue > 0
                ? i.record.faceValue
                : i.record.principal;
        return i.principalDisplay * (redemption / i.record.principal);
    };

    const next90 = active
        .filter((i) => i.valuation.daysToMaturity >= 0 && i.valuation.daysToMaturity <= 90)
        .sort((a, b) => a.valuation.daysToMaturity - b.valuation.daysToMaturity);
    const maturingNext90DaysDisplay = next90.reduce((s, i) => s + getMaturingDisplay(i), 0);

    const upcomingSorted = [...active].sort((a, b) => a.valuation.daysToMaturity - b.valuation.daysToMaturity);
    const next = upcomingSorted[0] ?? null;

    return {
        activeCount: active.length,
        totalPrincipalDisplay,
        totalAccruedDisplay,
        totalValueDisplay,
        weightedAvgYtmPct,
        annualInterestDisplay,
        monthlyRunRateDisplay: annualInterestDisplay / 12,
        maturingNext90DaysDisplay,
        maturingNext90DaysCount: next90.length,
        nextMaturing: next
            ? {
                  id: next.record.id,
                  name: next.record.name,
                  issuer: next.record.issuer,
                  maturityDate: toUtcDateKey(toUtcDate(next.record.maturityDate)),
                  daysToMaturity: next.valuation.daysToMaturity,
                  valueDisplay: getMaturingDisplay(next),
                  currency: next.record.currency.toUpperCase(),
              }
            : null,
    };
}
