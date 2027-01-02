import type { RealizedDisposalEvent } from './tax-lots.ts';
import type { AccountTaxStatus, WashConflictEvent } from './tax-alpha.ts';

export const VALID_TAX_PACK_JURISDICTIONS = ['CA', 'US', 'IN'] as const;
export type TaxPackJurisdiction = (typeof VALID_TAX_PACK_JURISDICTIONS)[number];

export interface TaxPackSymbolMeta {
    symbol: string;
    name?: string | null;
    investmentType?: string | null;
    currency?: string | null;
    fundDomicile?: string | null; // CA, US, IE, IN, etc.
    country?: string | null;
}

export interface TaxPackDividendInput {
    id: string;
    date: string; // YYYY-MM-DD
    symbol: string;
    accountId: string | null;
    amountDisplay: number;
}

export interface T1135ActivityInput {
    id: string;
    date: string; // YYYY-MM-DD
    type: string; // BUY, SELL, DRIP, TRANSFER_IN, TRANSFER_OUT, STOCK_SPLIT, etc.
    symbol: string;
    accountId: string | null;
    quantity: number;
    costBasisDeltaCad: number; // Positive for acquisitions/basis adds, ignored for sales (pro-rata removed)
    proceedsCad?: number;
}

export interface CanadaSchedule3Row {
    activityId: string;
    date: string;
    symbol: string;
    accountLabel: string;
    ownerName: string;
    quantitySold: number;
    grossProceeds: number;
    costBasisAcb: number;
    sellingOutlays: number;
    rawGainLoss: number;
    superficialLossDenied: number;
    netGainLoss: number;
    taxableCapitalGain: number;
    methodUsed: string;
    hasSuperficialLoss: boolean;
}

export interface T1135MonthlyPoint {
    month: string; // YYYY-MM
    monthEndDate: string; // YYYY-MM-DD
    label: string;
    totalForeignCostCad: number;
    exceeds100k: boolean;
    exceeds250k: boolean;
}

export interface T1135CountryRow {
    country: string;
    maxCostCad: number;
    yearEndCostCad: number;
    grossIncomeCad: number;
    gainLossCad: number;
    symbols: string[];
}

export interface CanadaTaxPack {
    jurisdiction: 'CA';
    taxYear: number;
    periodLabel: string;
    startDate: string;
    endDate: string;
    currency: string;
    inclusionRatePct: number;
    schedule3: {
        rows: CanadaSchedule3Row[];
        totalProceeds: number;
        totalCostBasis: number;
        totalOutlays: number;
        totalSuperficialLossDenied: number;
        totalNetGainLoss: number;
        totalTaxableCapitalGain: number;
    };
    t1135: {
        filingStatus: 'NONE' | 'PART_A_SIMPLIFIED' | 'PART_B_DETAILED';
        threshold100k: number;
        threshold250k: number;
        peakMonthEndCostCad: number;
        peakMonth: string | null;
        yearEndCostCad: number;
        excludedRegisteredAccounts: number;
        excludedCanadianDomiciledSymbols: string[];
        includedForeignSymbols: string[];
        monthlySeries: T1135MonthlyPoint[];
        countryBreakdown: T1135CountryRow[];
    };
}

export interface UsForm8949Row {
    activityId: string;
    dateSold: string;
    symbol: string;
    accountLabel: string;
    ownerName: string;
    term: 'SHORT_TERM' | 'LONG_TERM';
    box: 'A' | 'B' | 'D' | 'E';
    quantitySold: number;
    proceeds: number;
    costBasis: number;
    adjustmentCode: string; // 'W' for wash sale, '' otherwise
    washSaleDisallowed: number;
    gainLoss: number;
    methodUsed: string;
}

export interface UsTaxPack {
    jurisdiction: 'US';
    taxYear: number;
    periodLabel: string;
    startDate: string;
    endDate: string;
    currency: string;
    form8949: {
        rows: UsForm8949Row[];
        shortTermNetGainLoss: number;
        longTermNetGainLoss: number;
        totalWashSaleDisallowed: number;
        totalProceeds: number;
        totalCostBasis: number;
        totalNetGainLoss: number;
    };
}

export interface IndiaDisposalRow {
    activityId: string;
    date: string;
    symbol: string;
    accountLabel: string;
    ownerName: string;
    assetBucket: 'EQUITY_STCG' | 'EQUITY_LTCG' | 'DEBT_SLAB';
    quantitySold: number;
    proceeds: number;
    costBasis: number;
    gainLoss: number;
    taxRateLabel: string;
}

export interface IndiaTaxPack {
    jurisdiction: 'IN';
    taxYear: number; // Start year of FY Apr-Mar (e.g. 2026 => FY 2026-27)
    periodLabel: string;
    startDate: string;
    endDate: string;
    currency: string;
    summary: {
        equityStcgGain: number;
        equityStcgTaxRatePct: number;
        equityStcgEstimatedTax: number;
        equityLtcgGain: number;
        equityLtcgTaxRatePct: number;
        equityLtcgExemptionLimit: number;
        equityLtcgExemptionUsed: number;
        equityLtcgExemptionRemaining: number;
        taxableLtcgAboveExemption: number;
        equityLtcgEstimatedTax: number;
        debtAndUlipSlabGain: number;
        dividendIncome: number;
    };
    rows: IndiaDisposalRow[];
    dividends: TaxPackDividendInput[];
}

export type TaxPackResult = CanadaTaxPack | UsTaxPack | IndiaTaxPack;

export const T1135_PART_A_THRESHOLD_CAD = 100_000;
export const T1135_PART_B_THRESHOLD_CAD = 250_000;
export const INDIA_LTCG_EXEMPTION_INR = 125_000;
const INDIA_STCG_RATE_PCT = 20;
const INDIA_LTCG_RATE_PCT = 12.5;

const DEBT_SLAB_TYPES = new Set(['BOND', 'FIXED_INCOME', 'FIXED INCOME', 'ULIP', 'DEBT', 'GOLD', 'COMMODITY', 'CRYPTO']);
const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function getTaxPackPeriod(jurisdiction: TaxPackJurisdiction, taxYear: number): {
    startDate: string;
    endDate: string;
    periodLabel: string;
} {
    const yr = Math.round(taxYear);
    if (jurisdiction === 'IN') {
        const nextShort = String(yr + 1).slice(-2);
        return {
            startDate: `${yr}-04-01`,
            endDate: `${yr + 1}-03-31`,
            periodLabel: `FY ${yr}–${nextShort} (Apr–Mar)`,
        };
    }
    return {
        startDate: `${yr}-01-01`,
        endDate: `${yr}-12-31`,
        periodLabel: `${yr} Calendar Year`,
    };
}

function isTaxableAccount(accountId: string | null, accountTaxStatusById: Map<string, AccountTaxStatus>): boolean {
    if (!accountId) return true;
    const status = accountTaxStatusById.get(accountId);
    return !status || status === 'TAXABLE';
}

function isWithinPeriod(dateKey: string, startDate: string, endDate: string): boolean {
    const d = dateKey.slice(0, 10);
    return d >= startDate && d <= endDate;
}

/**
 * Classifies whether a holding counts as Specified Foreign Property for CRA Form T1135.
 * Strictly excludes registered accounts AND Canadian-domiciled funds/ETFs (`fundDomicile === 'CA'`).
 */
export function isSpecifiedForeignProperty(meta: TaxPackSymbolMeta | undefined, symbol: string): boolean {
    const upperSym = symbol.trim().toUpperCase();
    const domicile = meta?.fundDomicile?.trim().toUpperCase();
    if (domicile === 'CA' || domicile === 'CANADA') {
        return false;
    }
    if (domicile && domicile.length > 0) {
        return true;
    }
    const cur = meta?.currency?.trim().toUpperCase();
    const isCanadianExchange =
        upperSym.endsWith('.TO') || upperSym.endsWith('.V') || upperSym.endsWith('.NE') || upperSym.endsWith('.CN');
    if (cur === 'CAD' && isCanadianExchange) {
        return false;
    }
    const country = meta?.country?.trim().toUpperCase();
    if (country === 'CANADA' || country === 'CA') {
        return false;
    }
    if (country && country.length > 0 && country !== 'UNSPECIFIED' && country !== 'UNKNOWN') {
        return true;
    }
    if (cur === 'CAD') return false;
    if (isCanadianExchange) {
        return false;
    }
    // Non-CAD direct foreign securities (e.g. AAPL USD, INFY.NS INR) are Specified Foreign Property
    return Boolean(cur && cur !== 'CAD');
}

function resolvePropertyCountry(meta: TaxPackSymbolMeta | undefined): string {
    const c = meta?.country?.trim();
    if (c && c.toLowerCase() !== 'unspecified' && c.toLowerCase() !== 'unknown') return c;
    const dom = meta?.fundDomicile?.trim().toUpperCase();
    if (dom === 'US') return 'United States';
    if (dom === 'IE') return 'Ireland';
    if (dom === 'IN') return 'India';
    if (dom === 'GB' || dom === 'UK') return 'United Kingdom';
    const cur = meta?.currency?.trim().toUpperCase();
    if (cur === 'USD') return 'United States';
    if (cur === 'INR') return 'India';
    if (cur === 'GBP') return 'United Kingdom';
    if (cur === 'EUR') return 'Europe';
    return 'Other Foreign';
}

function buildWashLossKeySet(washConflicts: WashConflictEvent[]): Set<string> {
    const keys = new Set<string>();
    for (const c of washConflicts) {
        if (!c.symbol || !c.lossSaleDate) continue;
        keys.add(`${c.symbol.trim().toUpperCase()}::${c.lossSaleDate.slice(0, 10)}`);
    }
    return keys;
}

/**
 * Evaluates Canada CRA Schedule 3 Capital Gains Worksheet and Form T1135 Specified Foreign Property Tracker.
 */
export function buildCanadaTaxPack(params: {
    taxYear: number;
    currency?: string;
    realizedDisposals: RealizedDisposalEvent[];
    washConflicts: WashConflictEvent[];
    accountTaxStatusById: Map<string, AccountTaxStatus>;
    symbolMetaBySymbol: Map<string, TaxPackSymbolMeta>;
    t1135Activities: T1135ActivityInput[];
    dividends: TaxPackDividendInput[];
    feesByActivityId?: Map<string, number>;
    inclusionRatePct?: number | null;
    registeredAccountCount?: number;
}): CanadaTaxPack {
    const { startDate, endDate, periodLabel } = getTaxPackPeriod('CA', params.taxYear);
    const inclusionRatePct =
        typeof params.inclusionRatePct === 'number' && Number.isFinite(params.inclusionRatePct)
            ? Math.max(0, Math.min(100, params.inclusionRatePct))
            : 50;
    const washLossKeys = buildWashLossKeySet(params.washConflicts);

    const schedule3Rows: CanadaSchedule3Row[] = [];
    const foreignGainLossByCountry = new Map<string, number>();

    for (const d of params.realizedDisposals) {
        if (!isTaxableAccount(d.accountId, params.accountTaxStatusById)) continue;
        if (!isWithinPeriod(d.date, startDate, endDate)) continue;

        const upperSym = d.symbol.trim().toUpperCase();
        const sellingOutlays = Math.max(0, params.feesByActivityId?.get(d.activityId) ?? 0);
        const grossProceeds = d.proceedsDisplay + sellingOutlays;
        const rawGainLoss = d.totalRealizedGainDisplay;
        const hasSuperficialLoss =
            rawGainLoss < -0.01 && washLossKeys.has(`${upperSym}::${d.date.slice(0, 10)}`);
        const superficialLossDenied = hasSuperficialLoss ? Math.abs(rawGainLoss) : 0;
        const netGainLoss = rawGainLoss + superficialLossDenied;
        const taxableCapitalGain = netGainLoss * (inclusionRatePct / 100);

        schedule3Rows.push({
            activityId: d.activityId,
            date: d.date.slice(0, 10),
            symbol: upperSym,
            accountLabel: d.accountLabel,
            ownerName: d.ownerName,
            quantitySold: d.quantitySold,
            grossProceeds,
            costBasisAcb: d.costBasisRemovedDisplay,
            sellingOutlays,
            rawGainLoss,
            superficialLossDenied,
            netGainLoss,
            taxableCapitalGain,
            methodUsed: d.methodUsed,
            hasSuperficialLoss,
        });

        const meta = params.symbolMetaBySymbol.get(upperSym);
        if (isSpecifiedForeignProperty(meta, upperSym)) {
            const country = resolvePropertyCountry(meta);
            foreignGainLossByCountry.set(country, (foreignGainLossByCountry.get(country) || 0) + netGainLoss);
        }
    }

    schedule3Rows.sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));

    // Form T1135: Chronological 12 month-end aggregate cost basis (CAD) excluding registered & CA-domiciled funds
    const excludedCanadianDomiciledSet = new Set<string>();
    const includedForeignSet = new Set<string>();
    const foreignActivities: T1135ActivityInput[] = [];

    for (const act of params.t1135Activities) {
        if (!isTaxableAccount(act.accountId, params.accountTaxStatusById)) continue;
        const upperSym = act.symbol.trim().toUpperCase();
        const meta = params.symbolMetaBySymbol.get(upperSym);
        if (!isSpecifiedForeignProperty(meta, upperSym)) {
            if (meta?.fundDomicile?.trim().toUpperCase() === 'CA') {
                excludedCanadianDomiciledSet.add(upperSym);
            }
            continue;
        }
        includedForeignSet.add(upperSym);
        foreignActivities.push({ ...act, symbol: upperSym });
    }
    foreignActivities.sort((a, b) => a.date.localeCompare(b.date));

    const monthEndDates: Array<{ month: string; monthEndDate: string; label: string }> = [];
    for (let m = 0; m < 12; m++) {
        const lastDay = new Date(Date.UTC(params.taxYear, m + 1, 0));
        monthEndDates.push({
            month: `${params.taxYear}-${String(m + 1).padStart(2, '0')}`,
            monthEndDate: lastDay.toISOString().slice(0, 10),
            label: MONTH_LABELS[m],
        });
    }

    const posBySymbol = new Map<string, { qty: number; costCad: number; country: string }>();
    const maxCostByCountry = new Map<string, number>();
    const yearEndCostByCountry = new Map<string, number>();
    const symbolsByCountry = new Map<string, Set<string>>();

    for (const sym of includedForeignSet) {
        const country = resolvePropertyCountry(params.symbolMetaBySymbol.get(sym));
        let set = symbolsByCountry.get(country);
        if (!set) {
            set = new Set<string>();
            symbolsByCountry.set(country, set);
        }
        set.add(sym);
    }

    let actIdx = 0;
    const monthlySeries: T1135MonthlyPoint[] = [];
    let peakMonthEndCostCad = 0;
    let peakMonth: string | null = null;

    const applyActivity = (act: T1135ActivityInput) => {
        const sym = act.symbol;
        let pos = posBySymbol.get(sym);
        if (!pos) {
            pos = { qty: 0, costCad: 0, country: resolvePropertyCountry(params.symbolMetaBySymbol.get(sym)) };
            posBySymbol.set(sym, pos);
        }
        const t = act.type.trim().toUpperCase();
        const absQty = Math.abs(act.quantity);
        if (t === 'STOCK_SPLIT' || t === 'SPLIT') {
            if (absQty > 0 && pos.qty > 0) pos.qty *= absQty;
        } else if (t === 'BUY' || t === 'DRIP' || t === 'TRANSFER_IN' || t === 'ADD' || t === 'DEPOSIT') {
            pos.qty += absQty;
            pos.costCad += Math.max(0, act.costBasisDeltaCad);
        } else if (t === 'SELL' || t === 'TRANSFER_OUT' || t === 'REMOVE' || t === 'WITHDRAWAL') {
            if (pos.qty > 1e-8) {
                const sellRatio = Math.min(1, absQty / pos.qty);
                pos.costCad = Math.max(0, pos.costCad * (1 - sellRatio));
                pos.qty = Math.max(0, pos.qty - absQty);
                if (pos.qty < 1e-8) {
                    pos.qty = 0;
                    pos.costCad = 0;
                }
            }
        } else if (t === 'RETURN_OF_CAPITAL') {
            pos.costCad = Math.max(0, pos.costCad - Math.max(0, act.proceedsCad ?? 0));
        } else if (t === 'PHANTOM_DIST') {
            pos.costCad += Math.max(0, act.costBasisDeltaCad);
        }
    };

    for (const mInfo of monthEndDates) {
        while (actIdx < foreignActivities.length && foreignActivities[actIdx].date.slice(0, 10) <= mInfo.monthEndDate) {
            applyActivity(foreignActivities[actIdx]);
            actIdx += 1;
        }
        const countryTotals = new Map<string, number>();
        let monthTotal = 0;
        for (const pos of posBySymbol.values()) {
            if (pos.costCad <= 0.01) continue;
            monthTotal += pos.costCad;
            countryTotals.set(pos.country, (countryTotals.get(pos.country) || 0) + pos.costCad);
        }
        for (const [country, cost] of countryTotals.entries()) {
            if (cost > (maxCostByCountry.get(country) || 0)) {
                maxCostByCountry.set(country, cost);
            }
        }
        if (monthTotal > peakMonthEndCostCad) {
            peakMonthEndCostCad = monthTotal;
            peakMonth = mInfo.month;
        }
        monthlySeries.push({
            month: mInfo.month,
            monthEndDate: mInfo.monthEndDate,
            label: mInfo.label,
            totalForeignCostCad: monthTotal,
            exceeds100k: monthTotal > T1135_PART_A_THRESHOLD_CAD,
            exceeds250k: monthTotal > T1135_PART_B_THRESHOLD_CAD,
        });
    }

    for (const pos of posBySymbol.values()) {
        if (pos.costCad <= 0.01) continue;
        yearEndCostByCountry.set(pos.country, (yearEndCostByCountry.get(pos.country) || 0) + pos.costCad);
    }

    const grossIncomeByCountry = new Map<string, number>();
    for (const div of params.dividends) {
        if (!isTaxableAccount(div.accountId, params.accountTaxStatusById)) continue;
        if (!isWithinPeriod(div.date, startDate, endDate)) continue;
        const upperSym = div.symbol.trim().toUpperCase();
        const meta = params.symbolMetaBySymbol.get(upperSym);
        if (!isSpecifiedForeignProperty(meta, upperSym)) continue;
        const country = resolvePropertyCountry(meta);
        grossIncomeByCountry.set(country, (grossIncomeByCountry.get(country) || 0) + Math.max(0, div.amountDisplay));
    }

    const allCountries = new Set<string>([
        ...maxCostByCountry.keys(),
        ...yearEndCostByCountry.keys(),
        ...grossIncomeByCountry.keys(),
        ...foreignGainLossByCountry.keys(),
    ]);
    const countryBreakdown: T1135CountryRow[] = Array.from(allCountries)
        .map((country) => ({
            country,
            maxCostCad: maxCostByCountry.get(country) || 0,
            yearEndCostCad: yearEndCostByCountry.get(country) || 0,
            grossIncomeCad: grossIncomeByCountry.get(country) || 0,
            gainLossCad: foreignGainLossByCountry.get(country) || 0,
            symbols: Array.from(symbolsByCountry.get(country) || []).sort(),
        }))
        .sort((a, b) => b.maxCostCad - a.maxCostCad);

    const filingStatus: CanadaTaxPack['t1135']['filingStatus'] =
        peakMonthEndCostCad > T1135_PART_B_THRESHOLD_CAD
            ? 'PART_B_DETAILED'
            : peakMonthEndCostCad > T1135_PART_A_THRESHOLD_CAD
              ? 'PART_A_SIMPLIFIED'
              : 'NONE';

    return {
        jurisdiction: 'CA',
        taxYear: params.taxYear,
        periodLabel,
        startDate,
        endDate,
        currency: params.currency ?? 'CAD',
        inclusionRatePct,
        schedule3: {
            rows: schedule3Rows,
            totalProceeds: schedule3Rows.reduce((s, r) => s + r.grossProceeds, 0),
            totalCostBasis: schedule3Rows.reduce((s, r) => s + r.costBasisAcb, 0),
            totalOutlays: schedule3Rows.reduce((s, r) => s + r.sellingOutlays, 0),
            totalSuperficialLossDenied: schedule3Rows.reduce((s, r) => s + r.superficialLossDenied, 0),
            totalNetGainLoss: schedule3Rows.reduce((s, r) => s + r.netGainLoss, 0),
            totalTaxableCapitalGain: schedule3Rows.reduce((s, r) => s + r.taxableCapitalGain, 0),
        },
        t1135: {
            filingStatus,
            threshold100k: T1135_PART_A_THRESHOLD_CAD,
            threshold250k: T1135_PART_B_THRESHOLD_CAD,
            peakMonthEndCostCad,
            peakMonth,
            yearEndCostCad: monthlySeries[11]?.totalForeignCostCad ?? 0,
            excludedRegisteredAccounts: params.registeredAccountCount ?? 0,
            excludedCanadianDomiciledSymbols: Array.from(excludedCanadianDomiciledSet).sort(),
            includedForeignSymbols: Array.from(includedForeignSet).sort(),
            monthlySeries,
            countryBreakdown,
        },
    };
}

function splitMixedProceedsAndBasis(
    totalProceeds: number,
    stGain: number,
    ltGain: number
): { stProceeds: number; stCostBasis: number; ltProceeds: number; ltCostBasis: number } {
    const denom = Math.abs(stGain) + Math.abs(ltGain);
    const rawRatio = denom > 0 ? Math.abs(stGain) / denom : 0.5;
    const minStProceeds = Math.max(0, stGain);
    const maxStProceeds = Math.min(totalProceeds, totalProceeds - ltGain);
    const stProceeds =
        minStProceeds <= maxStProceeds
            ? Math.min(maxStProceeds, Math.max(minStProceeds, totalProceeds * rawRatio))
            : Math.max(0, totalProceeds * rawRatio);
    const ltProceeds = Math.max(0, totalProceeds - stProceeds);
    const stCostBasis = Math.max(0, stProceeds - stGain);
    const ltCostBasis = Math.max(0, ltProceeds - ltGain);
    return { stProceeds, stCostBasis, ltProceeds, ltCostBasis };
}

/**
 * Evaluates US IRS Form 8949 / Schedule D Short-Term vs Long-Term disposals with Column (g) wash-sale Code W adjustments.
 */
export function buildUsTaxPack(params: {
    taxYear: number;
    currency?: string;
    realizedDisposals: RealizedDisposalEvent[];
    washConflicts: WashConflictEvent[];
    accountTaxStatusById: Map<string, AccountTaxStatus>;
    coveredByBroker?: boolean;
}): UsTaxPack {
    const { startDate, endDate, periodLabel } = getTaxPackPeriod('US', params.taxYear);
    const washLossKeys = buildWashLossKeySet(params.washConflicts);
    const rows: UsForm8949Row[] = [];

    for (const d of params.realizedDisposals) {
        if (!isTaxableAccount(d.accountId, params.accountTaxStatusById)) continue;
        if (!isWithinPeriod(d.date, startDate, endDate)) continue;

        const upperSym = d.symbol.trim().toUpperCase();
        const isWash = washLossKeys.has(`${upperSym}::${d.date.slice(0, 10)}`);

        const pushLeg = (
            term: 'SHORT_TERM' | 'LONG_TERM',
            rawGain: number,
            proceeds: number,
            costBasis: number,
            qtyShare: number
        ) => {
            const box: 'A' | 'B' | 'D' | 'E' =
                term === 'SHORT_TERM'
                    ? params.coveredByBroker
                        ? 'A'
                        : 'B'
                    : params.coveredByBroker
                      ? 'D'
                      : 'E';
            const washDisallowed = isWash && rawGain < -0.01 ? Math.abs(rawGain) : 0;
            const gainLoss = rawGain + washDisallowed;

            rows.push({
                activityId: d.activityId,
                dateSold: d.date.slice(0, 10),
                symbol: upperSym,
                accountLabel: d.accountLabel,
                ownerName: d.ownerName,
                term,
                box,
                quantitySold: qtyShare,
                proceeds,
                costBasis,
                adjustmentCode: washDisallowed > 0 ? 'W' : '',
                washSaleDisallowed: washDisallowed,
                gainLoss,
                methodUsed: d.methodUsed,
            });
        };

        const hasSt = Math.abs(d.shortTermGainDisplay) > 0.005;
        const hasLt = Math.abs(d.longTermGainDisplay) > 0.005;
        if (hasSt && hasLt) {
            const denom = Math.abs(d.shortTermGainDisplay) + Math.abs(d.longTermGainDisplay);
            const stQtyRatio = denom > 0 ? Math.abs(d.shortTermGainDisplay) / denom : 0.5;
            const split = splitMixedProceedsAndBasis(d.proceedsDisplay, d.shortTermGainDisplay, d.longTermGainDisplay);
            pushLeg('SHORT_TERM', d.shortTermGainDisplay, split.stProceeds, split.stCostBasis, d.quantitySold * stQtyRatio);
            pushLeg('LONG_TERM', d.longTermGainDisplay, split.ltProceeds, split.ltCostBasis, d.quantitySold * (1 - stQtyRatio));
        } else if (d.holdingTerm === 'LONG_TERM' || (hasLt && !hasSt)) {
            pushLeg('LONG_TERM', d.totalRealizedGainDisplay, d.proceedsDisplay, d.costBasisRemovedDisplay, d.quantitySold);
        } else {
            pushLeg('SHORT_TERM', d.totalRealizedGainDisplay, d.proceedsDisplay, d.costBasisRemovedDisplay, d.quantitySold);
        }
    }

    rows.sort((a, b) => a.dateSold.localeCompare(b.dateSold) || a.symbol.localeCompare(b.symbol));

    const shortTermNetGainLoss = rows
        .filter((r) => r.term === 'SHORT_TERM')
        .reduce((s, r) => s + r.gainLoss, 0);
    const longTermNetGainLoss = rows
        .filter((r) => r.term === 'LONG_TERM')
        .reduce((s, r) => s + r.gainLoss, 0);

    return {
        jurisdiction: 'US',
        taxYear: params.taxYear,
        periodLabel,
        startDate,
        endDate,
        currency: params.currency ?? 'USD',
        form8949: {
            rows,
            shortTermNetGainLoss,
            longTermNetGainLoss,
            totalWashSaleDisallowed: rows.reduce((s, r) => s + r.washSaleDisallowed, 0),
            totalProceeds: rows.reduce((s, r) => s + r.proceeds, 0),
            totalCostBasis: rows.reduce((s, r) => s + r.costBasis, 0),
            totalNetGainLoss: shortTermNetGainLoss + longTermNetGainLoss,
        },
    };
}

/**
 * Evaluates India FY (Apr 1 – Mar 31) Capital Gains summary with ₹1,25,000 LTCG exemption meter and dividend summary.
 */
export function buildIndiaTaxPack(params: {
    taxYear: number;
    currency?: string;
    realizedDisposals: RealizedDisposalEvent[];
    accountTaxStatusById: Map<string, AccountTaxStatus>;
    symbolMetaBySymbol: Map<string, TaxPackSymbolMeta>;
    dividends: TaxPackDividendInput[];
}): IndiaTaxPack {
    const { startDate, endDate, periodLabel } = getTaxPackPeriod('IN', params.taxYear);
    const rows: IndiaDisposalRow[] = [];

    let equityStcgGain = 0;
    let equityLtcgGain = 0;
    let debtAndUlipSlabGain = 0;

    for (const d of params.realizedDisposals) {
        if (!isTaxableAccount(d.accountId, params.accountTaxStatusById)) continue;
        if (!isWithinPeriod(d.date, startDate, endDate)) continue;

        const upperSym = d.symbol.trim().toUpperCase();
        const meta = params.symbolMetaBySymbol.get(upperSym);
        const typeUpper = (meta?.investmentType || 'EQUITY').trim().toUpperCase();
        const isDebtOrSlab = DEBT_SLAB_TYPES.has(typeUpper);

        if (isDebtOrSlab) {
            debtAndUlipSlabGain += d.totalRealizedGainDisplay;
            rows.push({
                activityId: d.activityId,
                date: d.date.slice(0, 10),
                symbol: upperSym,
                accountLabel: d.accountLabel,
                ownerName: d.ownerName,
                assetBucket: 'DEBT_SLAB',
                quantitySold: d.quantitySold,
                proceeds: d.proceedsDisplay,
                costBasis: d.costBasisRemovedDisplay,
                gainLoss: d.totalRealizedGainDisplay,
                taxRateLabel: 'Slab Rate',
            });
            continue;
        }

        const hasSt = Math.abs(d.shortTermGainDisplay) > 0.005;
        const hasLt = Math.abs(d.longTermGainDisplay) > 0.005;
        if (hasSt && hasLt) {
            const denom = Math.abs(d.shortTermGainDisplay) + Math.abs(d.longTermGainDisplay);
            const stRatio = denom > 0 ? Math.abs(d.shortTermGainDisplay) / denom : 0.5;
            const split = splitMixedProceedsAndBasis(d.proceedsDisplay, d.shortTermGainDisplay, d.longTermGainDisplay);
            equityStcgGain += d.shortTermGainDisplay;
            equityLtcgGain += d.longTermGainDisplay;
            rows.push({
                activityId: d.activityId,
                date: d.date.slice(0, 10),
                symbol: upperSym,
                accountLabel: d.accountLabel,
                ownerName: d.ownerName,
                assetBucket: 'EQUITY_STCG',
                quantitySold: d.quantitySold * stRatio,
                proceeds: split.stProceeds,
                costBasis: split.stCostBasis,
                gainLoss: d.shortTermGainDisplay,
                taxRateLabel: `${INDIA_STCG_RATE_PCT}%`,
            });
            rows.push({
                activityId: d.activityId,
                date: d.date.slice(0, 10),
                symbol: upperSym,
                accountLabel: d.accountLabel,
                ownerName: d.ownerName,
                assetBucket: 'EQUITY_LTCG',
                quantitySold: d.quantitySold * (1 - stRatio),
                proceeds: split.ltProceeds,
                costBasis: split.ltCostBasis,
                gainLoss: d.longTermGainDisplay,
                taxRateLabel: `${INDIA_LTCG_RATE_PCT}%`,
            });
        } else if (d.holdingTerm === 'LONG_TERM' || (hasLt && !hasSt)) {
            equityLtcgGain += d.totalRealizedGainDisplay;
            rows.push({
                activityId: d.activityId,
                date: d.date.slice(0, 10),
                symbol: upperSym,
                accountLabel: d.accountLabel,
                ownerName: d.ownerName,
                assetBucket: 'EQUITY_LTCG',
                quantitySold: d.quantitySold,
                proceeds: d.proceedsDisplay,
                costBasis: d.costBasisRemovedDisplay,
                gainLoss: d.totalRealizedGainDisplay,
                taxRateLabel: `${INDIA_LTCG_RATE_PCT}%`,
            });
        } else {
            equityStcgGain += d.totalRealizedGainDisplay;
            rows.push({
                activityId: d.activityId,
                date: d.date.slice(0, 10),
                symbol: upperSym,
                accountLabel: d.accountLabel,
                ownerName: d.ownerName,
                assetBucket: 'EQUITY_STCG',
                quantitySold: d.quantitySold,
                proceeds: d.proceedsDisplay,
                costBasis: d.costBasisRemovedDisplay,
                gainLoss: d.totalRealizedGainDisplay,
                taxRateLabel: `${INDIA_STCG_RATE_PCT}%`,
            });
        }
    }

    rows.sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));

    const fyDividends = params.dividends
        .filter((d) => isTaxableAccount(d.accountId, params.accountTaxStatusById) && isWithinPeriod(d.date, startDate, endDate))
        .sort((a, b) => a.date.localeCompare(b.date));
    const dividendIncome = fyDividends.reduce((s, d) => s + Math.max(0, d.amountDisplay), 0);

    const exemptionUsed = Math.min(INDIA_LTCG_EXEMPTION_INR, Math.max(0, equityLtcgGain));
    const exemptionRemaining = Math.max(0, INDIA_LTCG_EXEMPTION_INR - exemptionUsed);
    const taxableLtcgAboveExemption = Math.max(0, equityLtcgGain - INDIA_LTCG_EXEMPTION_INR);

    return {
        jurisdiction: 'IN',
        taxYear: params.taxYear,
        periodLabel,
        startDate,
        endDate,
        currency: params.currency ?? 'INR',
        summary: {
            equityStcgGain,
            equityStcgTaxRatePct: INDIA_STCG_RATE_PCT,
            equityStcgEstimatedTax: Math.max(0, equityStcgGain) * (INDIA_STCG_RATE_PCT / 100),
            equityLtcgGain,
            equityLtcgTaxRatePct: INDIA_LTCG_RATE_PCT,
            equityLtcgExemptionLimit: INDIA_LTCG_EXEMPTION_INR,
            equityLtcgExemptionUsed: exemptionUsed,
            equityLtcgExemptionRemaining: exemptionRemaining,
            taxableLtcgAboveExemption,
            equityLtcgEstimatedTax: taxableLtcgAboveExemption * (INDIA_LTCG_RATE_PCT / 100),
            debtAndUlipSlabGain,
            dividendIncome,
        },
        rows,
        dividends: fyDividends,
    };
}

const PURE_NUMBER_RE = /^-?\d+(\.\d+)?$/;

/**
 * Escapes a single CSV cell per RFC-4180 while neutralizing spreadsheet formula injection
 * (`=`, `+`, `-`, `@`, `\t`, `\r`). Pure finite numeric strings (including negative gains/losses)
 * remain numeric so accountants can sum columns cleanly in Excel / Google Sheets.
 */
export function escapeCsvCell(value: string | number | null | undefined): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return '';
        return String(Math.round(value * 10000) / 10000);
    }
    let str = String(value);
    if (str.length > 0 && /^([\t\r]|[ ]*[=+\-@])/.test(str) && !PURE_NUMBER_RE.test(str.trim())) {
        str = `'${str}`;
    }
    if (/[",\n\r]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

/**
 * Builds an RFC-4180 CSV document with formula-injection protection.
 */
export function buildTaxPackCsv(
    headers: string[],
    rows: Array<Array<string | number | null | undefined>>
): string {
    const lines = [headers.map((h) => escapeCsvCell(h)).join(',')];
    for (const row of rows) {
        lines.push(row.map((cell) => escapeCsvCell(cell)).join(','));
    }
    return lines.join('\r\n');
}

/**
 * Renders a jurisdiction-specific downloadable CSV export matching the Tax Filing Pack JSON.
 */
export function buildTaxPackCsvExport(pack: TaxPackResult): { filename: string; csv: string } {
    if (pack.jurisdiction === 'CA') {
        const headers = [
            'Section',
            'Date',
            'Symbol / Country',
            'Account / Detail',
            'Owner',
            'Quantity',
            'Proceeds / Max Cost CAD',
            'Cost Basis / Year-End Cost CAD',
            'Outlays / Gross Income CAD',
            'Superficial Loss Denied',
            'Net Gain / Loss',
            'Taxable Capital Gain',
        ];
        const rows: Array<Array<string | number>> = [];
        for (const r of pack.schedule3.rows) {
            rows.push([
                'SCHEDULE_3',
                r.date,
                r.symbol,
                r.accountLabel,
                r.ownerName,
                r.quantitySold,
                r.grossProceeds,
                r.costBasisAcb,
                r.sellingOutlays,
                r.superficialLossDenied,
                r.netGainLoss,
                r.taxableCapitalGain,
            ]);
        }
        for (const c of pack.t1135.countryBreakdown) {
            rows.push([
                `T1135_${pack.t1135.filingStatus}`,
                pack.endDate,
                c.country,
                c.symbols.join(' '),
                '',
                '',
                c.maxCostCad,
                c.yearEndCostCad,
                c.grossIncomeCad,
                0,
                c.gainLossCad,
                '',
            ]);
        }
        return {
            filename: `ascend-cra-tax-pack-${pack.taxYear}.csv`,
            csv: buildTaxPackCsv(headers, rows),
        };
    }

    if (pack.jurisdiction === 'US') {
        const headers = [
            'Box',
            'Term',
            'Date Sold',
            'Symbol',
            'Account',
            'Owner',
            'Quantity',
            'Proceeds (d)',
            'Cost Basis (e)',
            'Code (f)',
            'Wash Disallowed (g)',
            'Gain or Loss (h)',
            'Method',
        ];
        const rows = pack.form8949.rows.map((r) => [
            r.box,
            r.term,
            r.dateSold,
            r.symbol,
            r.accountLabel,
            r.ownerName,
            r.quantitySold,
            r.proceeds,
            r.costBasis,
            r.adjustmentCode,
            r.washSaleDisallowed,
            r.gainLoss,
            r.methodUsed,
        ]);
        return {
            filename: `ascend-irs-form-8949-${pack.taxYear}.csv`,
            csv: buildTaxPackCsv(headers, rows),
        };
    }

    const headers = [
        'Section',
        'Date',
        'Symbol',
        'Account',
        'Owner',
        'Bucket / Rate',
        'Quantity',
        'Proceeds / Dividend',
        'Cost Basis',
        'Gain / Loss',
    ];
    const rows: Array<Array<string | number>> = pack.rows.map((r) => [
        r.assetBucket,
        r.date,
        r.symbol,
        r.accountLabel,
        r.ownerName,
        r.taxRateLabel,
        r.quantitySold,
        r.proceeds,
        r.costBasis,
        r.gainLoss,
    ]);
    for (const d of pack.dividends) {
        rows.push(['DIVIDEND', d.date, d.symbol, '', '', 'Slab Rate', '', d.amountDisplay, '', '']);
    }
    return {
        filename: `ascend-india-fy-${pack.taxYear}-${String(pack.taxYear + 1).slice(-2)}.csv`,
        csv: buildTaxPackCsv(headers, rows),
    };
}
